// server/src/db/tenantManager.ts
import crypto from 'node:crypto';
import { env } from '../env.ts';
import { connectDb, connectPg, migrate, type DB } from './index.ts';

export const DEVELOPER_PLATFORM_TENANT_ID = 't_developer_platform';

interface CachedTenantPool {
  db: DB;
  urlHash: string;
  databaseName: string | null;
  databaseHost: string | null;
  lastUsedAt: number;
}

interface TenantDbMeta {
  id: string;
  databaseName: string | null;
  databaseHost: string | null;
  encryptedDatabaseUrl: string | null;
  provisioningStatus: string | null;
}

let masterDbInstance: DB | null = null;
let legacySharedDbInstance: DB | null = null;
let idleSweepTimer: ReturnType<typeof setInterval> | null = null;

const tenantPools = new Map<string, CachedTenantPool>();
const inFlightPoolConnects = new Map<string, Promise<DB>>();
const migratedTenantKeys = new Set<string>();
const tenantMetaCache = new Map<string, { meta: TenantDbMeta | null; cachedAt: number }>();
const META_CACHE_TTL_MS = 15_000;

function deriveEncryptionKey(): Buffer {
  const raw = env.dbEncryptionKey || env.jwtSecret || 'default-dev-key-change-me';
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptTenantDbUrl(plainUrl: string): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainUrl, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptTenantDbUrl(payload: string, quiet = false): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    // Allow plain postgres URI fallback only if unencrypted legacy value stored
    if (payload.startsWith('postgres://') || payload.startsWith('postgresql://')) return payload;
    return null;
  }
  try {
    const [, ivHex, tagHex, encHex] = parts;
    const key = deriveEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
    return plain.toString('utf8');
  } catch (err: any) {
    if (!quiet) {
      console.error('[TenantManager] Failed to decrypt tenant DB URL:', err?.message || err);
    }
    return null;
  }
}

function buildSameClusterFallbackUrl(meta: TenantDbMeta, masterDbOverride?: DB): string | null {
  if (!meta.databaseName) return null;
  const baseUrl = (
    (masterDbOverride as any)?.connectionUrl ||
    env.masterDatabaseUrl ||
    env.databaseUrl ||
    ''
  ).trim();
  if (!baseUrl || (!baseUrl.startsWith('postgres://') && !baseUrl.startsWith('postgresql://'))) {
    return null;
  }
  try {
    const parsed = new URL(baseUrl);
    if (meta.databaseHost && parsed.host !== meta.databaseHost) {
      return null;
    }
    parsed.pathname = `/${meta.databaseName.replace(/^\/+/, '')}`;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function invalidateTenantMetaCache(tenantId?: string) {
  if (tenantId) tenantMetaCache.delete(tenantId);
  else tenantMetaCache.clear();
}

function startIdleSweep() {
  if (idleSweepTimer) return;
  const sweepMs = Math.min(60_000, Math.max(15_000, Math.floor(env.tenantPoolIdleEvictMs / 4)));
  idleSweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [tid, entry] of tenantPools.entries()) {
      if (now - entry.lastUsedAt > env.tenantPoolIdleEvictMs) {
        tenantPools.delete(tid);
        entry.db.close().catch(() => {});
      }
    }
  }, sweepMs);
  idleSweepTimer.unref?.();
}

function evictLeastRecentlyUsedPoolIfNeeded() {
  if (tenantPools.size < env.tenantPoolMaxActive) return;
  let oldestKey: string | null = null;
  let oldestTime = Infinity;
  for (const [tid, entry] of tenantPools.entries()) {
    if (entry.lastUsedAt < oldestTime) {
      oldestTime = entry.lastUsedAt;
      oldestKey = tid;
    }
  }
  if (oldestKey) {
    const entry = tenantPools.get(oldestKey);
    tenantPools.delete(oldestKey);
    entry?.db.close().catch(() => {});
  }
}

export async function initDatabaseManager(existingMasterDb?: DB): Promise<{ masterDb: DB; applied: number[] }> {
  if (existingMasterDb) {
    masterDbInstance = existingMasterDb;
    legacySharedDbInstance = existingMasterDb;
    startIdleSweep();
    return { masterDb: existingMasterDb, applied: [] };
  }
  const masterUrl = env.masterDatabaseUrl || env.databaseUrl;
  if (!masterUrl) {
    throw new Error('MASTER_DATABASE_URL or DATABASE_URL must be configured.');
  }
  const masterDb = await connectDb(masterUrl);
  const applied = await migrate(masterDb);
  masterDbInstance = masterDb;
  if (env.databaseUrl && env.databaseUrl !== masterUrl) {
    legacySharedDbInstance = await connectPg(env.databaseUrl, {
      max: env.tenantPoolMax,
      idleTimeoutMillis: env.tenantPoolIdleTimeoutMs,
    });
  } else {
    legacySharedDbInstance = masterDb;
  }
  startIdleSweep();
  return { masterDb, applied };
}

export function getMasterDb(): DB {
  if (!masterDbInstance) {
    throw new Error('Master DB has not been initialized. Call initDatabaseManager() first.');
  }
  return masterDbInstance;
}

export function getLegacySharedDb(): DB {
  if (!legacySharedDbInstance) {
    return getMasterDb();
  }
  return legacySharedDbInstance;
}

async function getTenantDbMetadata(tenantId: string, masterDbOverride?: DB): Promise<TenantDbMeta | null> {
  if (!masterDbOverride) {
    const cached = tenantMetaCache.get(tenantId);
    if (cached && Date.now() - cached.cachedAt < META_CACHE_TTL_MS) {
      return cached.meta;
    }
  }
  const db = masterDbOverride ?? getMasterDb();
  try {
    const row = await db.one<any>(
      `SELECT id, database_name, database_host, encrypted_database_url, provisioning_status
       FROM tenants WHERE id = ? LIMIT 1`,
      [tenantId],
    );
    const meta: TenantDbMeta | null = row
      ? {
          id: row.id,
          databaseName: row.databaseName ?? row.database_name ?? null,
          databaseHost: row.databaseHost ?? row.database_host ?? null,
          encryptedDatabaseUrl: row.encryptedDatabaseUrl ?? row.encrypted_database_url ?? null,
          provisioningStatus: row.provisioningStatus ?? row.provisioning_status ?? null,
        }
      : null;
    if (!masterDbOverride) {
      tenantMetaCache.set(tenantId, { meta, cachedAt: Date.now() });
    }
    return meta;
  } catch {
    return null;
  }
}

export async function getTenantDb(tenantId: string, masterDbOverride?: DB): Promise<DB> {
  if (!tenantId || tenantId === DEVELOPER_PLATFORM_TENANT_ID) {
    return masterDbOverride ?? getMasterDb();
  }
  const meta = await getTenantDbMetadata(tenantId, masterDbOverride);
  if (!meta || !meta.encryptedDatabaseUrl) {
    return masterDbOverride && masterDbOverride !== masterDbInstance
      ? masterDbOverride
      : getLegacySharedDb();
  }
  const plainUrl =
    decryptTenantDbUrl(meta.encryptedDatabaseUrl, Boolean(meta.databaseName)) ??
    buildSameClusterFallbackUrl(meta, masterDbOverride);
  if (!plainUrl) {
    decryptTenantDbUrl(meta.encryptedDatabaseUrl, false);
    throw new Error(`Unable to decrypt database connection credentials for tenant ${tenantId}. Check DB_ENCRYPTION_KEY.`);
  }
  const urlHash = crypto.createHash('sha256').update(plainUrl).digest('hex');
  const existing = tenantPools.get(tenantId);
  if (existing && existing.urlHash === urlHash) {
    existing.lastUsedAt = Date.now();
    return existing.db;
  }
  if (existing && existing.urlHash !== urlHash) {
    tenantPools.delete(tenantId);
    existing.db.close().catch(() => {});
  }
  const inFlightKey = `${tenantId}:${urlHash}`;
  const pendingConnect = inFlightPoolConnects.get(inFlightKey);
  if (pendingConnect) return pendingConnect;
  const connectPromise = (async () => {
    evictLeastRecentlyUsedPoolIfNeeded();
    const db = await connectPg(plainUrl, {
      max: env.tenantPoolMax,
      idleTimeoutMillis: env.tenantPoolIdleTimeoutMs,
      connectionTimeoutMillis: 20_000,
      warmPing: false,
    });
    if (!migratedTenantKeys.has(inFlightKey)) {
      await migrate(db, { tenantId });
      migratedTenantKeys.add(inFlightKey);
    }
    tenantPools.set(tenantId, {
      db,
      urlHash,
      databaseName: meta.databaseName,
      databaseHost: meta.databaseHost,
      lastUsedAt: Date.now(),
    });
    return db;
  })();
  inFlightPoolConnects.set(inFlightKey, connectPromise);
  try {
    return await connectPromise;
  } finally {
    inFlightPoolConnects.delete(inFlightKey);
  }
}

export async function evictTenantPool(tenantId: string): Promise<void> {
  invalidateTenantMetaCache(tenantId);
  const existing = tenantPools.get(tenantId);
  if (existing) {
    tenantPools.delete(tenantId);
    await existing.db.close().catch(() => {});
  }
  for (const k of [...migratedTenantKeys]) {
    if (k.startsWith(`${tenantId}:`)) migratedTenantKeys.delete(k);
  }
}

export function getActiveTenantPoolStats(): Array<{
  tenantId: string;
  databaseName: string | null;
  databaseHost: string | null;
  lastUsedAt: string;
}> {
  return [...tenantPools.entries()].map(([tenantId, entry]) => ({
    tenantId,
    databaseName: entry.databaseName,
    databaseHost: entry.databaseHost,
    lastUsedAt: new Date(entry.lastUsedAt).toISOString(),
  }));
}

export async function closeAllTenantPools(): Promise<void> {
  if (idleSweepTimer) {
    clearInterval(idleSweepTimer);
    idleSweepTimer = null;
  }
  const closers: Promise<void>[] = [];
  for (const [tid, entry] of tenantPools.entries()) {
    tenantPools.delete(tid);
    closers.push(entry.db.close().catch(() => {}));
  }
  if (legacySharedDbInstance && legacySharedDbInstance !== masterDbInstance) {
    closers.push(legacySharedDbInstance.close().catch(() => {}));
  }
  if (masterDbInstance) {
    closers.push(masterDbInstance.close().catch(() => {}));
  }
  await Promise.all(closers);
  masterDbInstance = null;
  legacySharedDbInstance = null;
}

export async function syncUserToDirectory(
  masterDb: DB,
  user: {
    tenantId: string;
    userId: string;
    email?: string | null;
    username?: string | null;
    employeeCode?: string | null;
    role: string;
    active?: boolean;
  },
): Promise<void> {
  const email = user.email ? String(user.email).trim().toLowerCase() : null;
  const username = user.username ? String(user.username).trim().toLowerCase() : null;
  const empCode = user.employeeCode ? String(user.employeeCode).trim() : user.userId;
  const active = user.active !== false;
  try {
    await masterDb.exec(
      `INSERT INTO master_user_directory (id, tenant_id, user_id, email, username, employee_code, role, active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, now())
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         email = COALESCE(EXCLUDED.email, master_user_directory.email),
         username = COALESCE(EXCLUDED.username, master_user_directory.username),
         employee_code = COALESCE(EXCLUDED.employee_code, master_user_directory.employee_code),
         role = EXCLUDED.role,
         active = EXCLUDED.active,
         updated_at = now()`,
      [`mud_${user.userId}`, user.tenantId, user.userId, email, username, empCode, user.role, active],
    );
  } catch (err: any) {
    console.warn('[TenantManager] syncUserToDirectory warning:', err?.message || err);
  }
}

export async function removeUserFromDirectory(masterDb: DB, tenantId: string, userId: string): Promise<void> {
  try {
    await masterDb.exec('DELETE FROM master_user_directory WHERE tenant_id = ? AND user_id = ?', [tenantId, userId]);
  } catch { /* ignore */ }
}

export async function resolveLoginCandidatesFromMaster(
  masterDb: DB,
  rawLogin: string,
): Promise<Array<{ tenantId: string; userId: string; role: string }>> {
  const lower = rawLogin.trim().toLowerCase();
  const upper = rawLogin.trim().toUpperCase();
  const cleanUser = lower.startsWith('@') ? lower.slice(1) : lower;
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawLogin.trim());
  try {
    if (isEmail) {
      return await masterDb.query<{ tenantId: string; userId: string; role: string }>(
        `SELECT tenant_id, user_id, role FROM master_user_directory
         WHERE lower(email) = ? ORDER BY updated_at DESC`,
        [lower],
      );
    }
    return await masterDb.query<{ tenantId: string; userId: string; role: string }>(
      `SELECT tenant_id, user_id, role FROM master_user_directory
       WHERE lower(username) = ?
          OR upper(employee_code) = ?
          OR lower(user_id) = ?
          OR lower(email) = ?
       ORDER BY updated_at DESC`,
      [cleanUser, upper, lower, `${cleanUser}@billing.local`],
    );
  } catch {
    return [];
  }
}

export async function syncBillShareToMaster(
  masterDb: DB,
  shareToken: string | null | undefined,
  kind: 'invoice' | 'payment',
  tenantId: string,
  recordId: string,
): Promise<void> {
  const tok = String(shareToken || '').trim();
  if (!tok) return;
  try {
    await masterDb.exec(
      `INSERT INTO master_bill_shares (share_token, kind, tenant_id, record_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (share_token, kind) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, record_id = EXCLUDED.record_id`,
      [tok, kind, tenantId, recordId],
    );
  } catch { /* ignore */ }
}

export async function resolveBillShareTenantFromMaster(
  masterDb: DB,
  rawToken: string,
  kind: 'invoice' | 'payment',
): Promise<string | null> {
  try {
    const candidates = [rawToken];
    if (rawToken.length >= 8) {
      candidates.push(
        rawToken.replace(/0/g, 'O'),
        rawToken.replace(/O/g, '0'),
        rawToken.replace(/o/g, 'c'),
        rawToken.replace(/c/g, 'o'),
      );
    }
    const row = await masterDb.one<{ tenantId: string }>(
      `SELECT tenant_id FROM master_bill_shares
       WHERE kind = ? AND (share_token IN (${candidates.map(() => '?').join(',')}) OR lower(share_token) = lower(?))
       LIMIT 1`,
      [kind, ...candidates, rawToken],
    );
    return row?.tenantId ?? null;
  } catch {
    return null;
  }
}
