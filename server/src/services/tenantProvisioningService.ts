// server/src/services/tenantProvisioningService.ts
import fs from 'node:fs';
import path from 'node:path';
import { j, migrate, type DB } from '../db/index.ts';
import { env } from '../env.ts';
import {
  decryptTenantDbUrl,
  encryptTenantDbUrl,
  evictTenantPool,
  getTenantDb,
  invalidateTenantMetaCache,
} from '../db/tenantManager.ts';
import { newId } from '../security.ts';
import { createOrReuseNeonDatabase, deleteNeonDatabase, isNeonProvisioningConfigured } from './neonService.ts';

function sanitizeDbSlug(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'tenant_db';
}

async function tryDirectClusterDatabaseCreate(masterDb: DB, tenantId: string) {
  const masterUrl = ((masterDb as any).connectionUrl || env.masterDatabaseUrl || env.databaseUrl || '').trim();
  if (!masterUrl || masterUrl.includes('127.0.0.1') || masterUrl.includes('localhost')) {
    return null;
  }
  const roleInfo = await masterDb.one<{ rolcreatedb?: boolean }>(
    'SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user',
  ).catch(() => null);
  if (!roleInfo?.rolcreatedb) return null;

  const dbName = sanitizeDbSlug(`tenant_${tenantId}`);
  const exists = await masterDb.one('SELECT 1 AS x FROM pg_database WHERE datname = ?', [dbName]);
  if (!exists) {
    await masterDb.exec(`CREATE DATABASE "${dbName}"`);
  }
  const parsed = new URL(masterUrl);
  parsed.pathname = `/${dbName}`;
  return {
    databaseName: dbName,
    databaseHost: parsed.host,
    connectionUri: parsed.toString(),
  };
}

export interface ProvisioningResult {
  tenantId: string;
  provisioningStatus: string;
  databaseName: string | null;
  databaseHost: string | null;
  appliedMigrations: number[];
  reusedExisting: boolean;
  error?: string;
}

const inFlightProvisions = new Map<string, Promise<ProvisioningResult>>();

async function logProvisionStep(
  masterDb: DB,
  tenantId: string,
  status: string,
  step: string,
  extra: { databaseName?: string | null; databaseHost?: string | null; errorMessage?: string | null } = {},
) {
  try {
    await masterDb.exec(
      `INSERT INTO tenant_provisioning_logs (id, tenant_id, status, database_name, database_host, step, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        newId('tpl'),
        tenantId,
        status,
        extra.databaseName ?? null,
        extra.databaseHost ?? null,
        step,
        extra.errorMessage ?? null,
      ],
    );
  } catch (err: any) {
    console.warn('[Provisioning] Failed to write provisioning log:', err?.message || err);
  }
}

async function seedTenantDatabase(masterDb: DB, tenantDb: DB, tenant: any) {
  const tenantId = tenant.id;
  const shopName = tenant.shopName ?? tenant.shop_name ?? tenant.name ?? 'Store';
  const locs = (() => {
    const raw = tenant.locations;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      try { const p = JSON.parse(raw); if (Array.isArray(p)) return p; } catch {}
    }
    return ['MAIN'];
  })();

  await tenantDb.tx(async (q) => {
    await q.exec(
      `INSERT INTO tenants (
        id, name, shop_name, owner_name, email, owner_email, mobile_number, phone,
        business_type, gstin, state_code, address, upi_id, invoice_prefix, language, locations,
        plan, subscription_plan, pro_store_option, subscription_status, payment_status, provisioning_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, 'active')
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        shop_name = EXCLUDED.shop_name,
        owner_name = EXCLUDED.owner_name,
        email = EXCLUDED.email,
        owner_email = EXCLUDED.owner_email,
        phone = EXCLUDED.phone,
        subscription_plan = EXCLUDED.subscription_plan,
        subscription_status = EXCLUDED.subscription_status,
        payment_status = EXCLUDED.payment_status`,
      [
        tenantId,
        shopName,
        shopName,
        tenant.ownerName ?? tenant.owner_name ?? null,
        tenant.email ?? tenant.owner_email ?? null,
        tenant.ownerEmail ?? tenant.owner_email ?? tenant.email ?? null,
        tenant.mobileNumber ?? tenant.mobile_number ?? tenant.phone ?? null,
        tenant.phone ?? tenant.mobileNumber ?? tenant.mobile_number ?? null,
        tenant.businessType ?? tenant.business_type ?? 'retail',
        tenant.gstin ?? null,
        tenant.stateCode ?? tenant.state_code ?? '33',
        tenant.address ?? null,
        tenant.upiId ?? tenant.upi_id ?? null,
        tenant.invoicePrefix ?? tenant.invoice_prefix ?? 'INV',
        tenant.language ?? 'en',
        j(locs),
        tenant.plan ?? 'standard',
        tenant.subscriptionPlan ?? tenant.subscription_plan ?? 'STANDARD',
        tenant.proStoreOption ?? tenant.pro_store_option ?? null,
        tenant.subscriptionStatus ?? tenant.subscription_status ?? 'active',
        tenant.paymentStatus ?? tenant.payment_status ?? 'paid',
      ],
    );

    // Seed initial owner user into isolated DB (if present in master users)
    const ownerUsers = await masterDb.query<any>(
      'SELECT * FROM users WHERE tenant_id = ? AND deleted_at IS NULL',
      [tenantId],
    );
    for (const u of ownerUsers) {
      await q.exec(
        `INSERT INTO users (id, tenant_id, name, email, username, phone, password_hash, role, active, status, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
        [
          u.id,
          tenantId,
          u.name,
          u.email ?? null,
          u.username ?? null,
          u.phone ?? null,
          u.passwordHash ?? u.password_hash ?? tenant.pendingAdminPasswordHash ?? tenant.pending_admin_password_hash ?? '',
          u.role ?? 'owner',
          u.active !== false,
          u.status ?? 'ACTIVE',
          Boolean(u.mustChangePassword ?? u.must_change_password),
        ],
      );
    }

    // Seed default branches
    for (const loc of locs) {
      const code = String(loc).trim().toUpperCase();
      if (!code) continue;
      await q.exec(
        `INSERT INTO branches (id, tenant_id, code, name, address, phone, active, counters)
         VALUES (?, ?, ?, ?, ?, ?, TRUE, '["COUNTER-1"]')
         ON CONFLICT (tenant_id, code) DO NOTHING`,
        [newId('br'), tenantId, code, `${shopName} (${code})`, tenant.address ?? null, tenant.phone ?? null],
      );
    }
  });
}

export async function provisionTenantDatabase(
  masterDb: DB,
  tenantId: string,
  opts: { forceRetry?: boolean; actorId?: string; actorName?: string } = {},
): Promise<ProvisioningResult> {
  const existingPromise = inFlightProvisions.get(tenantId);
  if (existingPromise) return existingPromise;

  const run = async (): Promise<ProvisioningResult> => {
    const tenant = await masterDb.one<any>('SELECT * FROM tenants WHERE id = ?', [tenantId]);
    if (!tenant) {
      throw new Error(`Tenant ${tenantId} not found.`);
    }

    const existingEncUrl = tenant.encryptedDatabaseUrl ?? tenant.encrypted_database_url ?? null;
    const existingDbName = tenant.databaseName ?? tenant.database_name ?? null;
    const existingHost = tenant.databaseHost ?? tenant.database_host ?? null;

    if (existingEncUrl && !opts.forceRetry) {
      const decrypted = decryptTenantDbUrl(existingEncUrl);
      if (decrypted) {
        const tenantDb = await getTenantDb(tenantId, masterDb);
        const applied = await migrate(tenantDb, { tenantId });
        await seedTenantDatabase(masterDb, tenantDb, tenant);
        await masterDb.exec(
          `UPDATE tenants SET provisioning_status = 'active', provisioning_error = NULL, provisioned_at = COALESCE(provisioned_at, now()), updated_at = now() WHERE id = ?`,
          [tenantId],
        );
        invalidateTenantMetaCache(tenantId);
        await logProvisionStep(masterDb, tenantId, 'active', 'reused_existing_db', {
          databaseName: existingDbName,
          databaseHost: existingHost,
        });
        return {
          tenantId,
          provisioningStatus: 'active',
          databaseName: existingDbName,
          databaseHost: existingHost,
          appliedMigrations: applied,
          reusedExisting: true,
        };
      }
    }

    const masterConnUrl = String((masterDb as any).connectionUrl || '').trim();
    const isLocalMasterDb = Boolean(
      masterConnUrl && (masterConnUrl.includes('127.0.0.1') || masterConnUrl.includes('localhost')),
    );
    if (isLocalMasterDb) {
      await logProvisionStep(masterDb, tenantId, 'legacy_shared', 'local_db_skip_remote_neon_provisioning', {});
      await masterDb.exec(
        `UPDATE tenants SET provisioning_status = 'legacy_shared', provisioning_error = NULL, updated_at = now() WHERE id = ?`,
        [tenantId],
      );
      invalidateTenantMetaCache(tenantId);
      return {
        tenantId,
        provisioningStatus: 'legacy_shared',
        databaseName: null,
        databaseHost: null,
        appliedMigrations: [],
        reusedExisting: true,
      };
    }

    const hasNeonApi = isNeonProvisioningConfigured();
    let clusterFallback: { databaseName: string; databaseHost: string; connectionUri: string } | null = null;

    if (!hasNeonApi) {
      clusterFallback = await tryDirectClusterDatabaseCreate(masterDb, tenantId).catch(() => null);
      if (!clusterFallback) {
        await logProvisionStep(masterDb, tenantId, 'legacy_shared', 'neon_not_configured_using_shared', {});
        await masterDb.exec(
          `UPDATE tenants SET provisioning_status = 'legacy_shared', provisioning_error = NULL, updated_at = now() WHERE id = ?`,
          [tenantId],
        );
        invalidateTenantMetaCache(tenantId);
        return {
          tenantId,
          provisioningStatus: 'legacy_shared',
          databaseName: null,
          databaseHost: null,
          appliedMigrations: [],
          reusedExisting: true,
        };
      }
    }

    await masterDb.exec(
      `UPDATE tenants SET provisioning_status = 'provisioning', provisioning_error = NULL, updated_at = now() WHERE id = ?`,
      [tenantId],
    );
    await logProvisionStep(
      masterDb,
      tenantId,
      'provisioning',
      hasNeonApi ? 'creating_neon_database' : 'creating_cluster_database',
    );

    try {
      const neonRes = hasNeonApi
        ? await createOrReuseNeonDatabase(tenantId, tenant.shopName ?? tenant.shop_name ?? tenant.name)
        : clusterFallback!;
      const encryptedUrl = encryptTenantDbUrl(neonRes.connectionUri);

      await masterDb.exec(
        `UPDATE tenants
         SET database_name = ?, database_host = ?, encrypted_database_url = ?, provisioning_status = 'migrating', provisioning_error = NULL, updated_at = now()
         WHERE id = ?`,
        [neonRes.databaseName, neonRes.databaseHost, encryptedUrl, tenantId],
      );
      invalidateTenantMetaCache(tenantId);
      await logProvisionStep(masterDb, tenantId, 'migrating', 'neon_db_ready_running_migrations', {
        databaseName: neonRes.databaseName,
        databaseHost: neonRes.databaseHost,
      });

      const tenantDb = await getTenantDb(tenantId, masterDb);
      const applied = await migrate(tenantDb, { tenantId });
      await seedTenantDatabase(masterDb, tenantDb, tenant);

      await masterDb.exec(
        `UPDATE tenants SET provisioning_status = 'active', provisioning_error = NULL, provisioned_at = now(), updated_at = now() WHERE id = ?`,
        [tenantId],
      );
      invalidateTenantMetaCache(tenantId);
      await logProvisionStep(masterDb, tenantId, 'active', 'provisioning_completed', {
        databaseName: neonRes.databaseName,
        databaseHost: neonRes.databaseHost,
      });

      return {
        tenantId,
        provisioningStatus: 'active',
        databaseName: neonRes.databaseName,
        databaseHost: neonRes.databaseHost,
        appliedMigrations: applied,
        reusedExisting: false,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      await masterDb.exec(
        `UPDATE tenants SET provisioning_status = 'failed', provisioning_error = ?, updated_at = now() WHERE id = ?`,
        [msg, tenantId],
      ).catch(() => {});
      invalidateTenantMetaCache(tenantId);
      await logProvisionStep(masterDb, tenantId, 'failed', 'provisioning_failed', { errorMessage: msg });
      return {
        tenantId,
        provisioningStatus: 'failed',
        databaseName: existingDbName,
        databaseHost: existingHost,
        appliedMigrations: [],
        reusedExisting: false,
        error: msg,
      };
    }
  };

  const p = run();
  inFlightProvisions.set(tenantId, p);
  try {
    return await p;
  } finally {
    inFlightProvisions.delete(tenantId);
  }
}

export async function migrateSingleTenantDatabase(masterDb: DB, tenantId: string) {
  const tenant = await masterDb.one<any>('SELECT id, database_name, database_host FROM tenants WHERE id = ?', [tenantId]);
  if (!tenant) throw new Error('Tenant not found.');
  const tenantDb = await getTenantDb(tenantId, masterDb);
  const applied = await migrate(tenantDb, { tenantId });
  await logProvisionStep(masterDb, tenantId, 'active', 'manual_migration_run', {
    databaseName: tenant.databaseName ?? tenant.database_name ?? null,
    databaseHost: tenant.databaseHost ?? tenant.database_host ?? null,
  });
  return {
    tenantId,
    databaseName: tenant.databaseName ?? tenant.database_name ?? 'shared',
    appliedMigrations: applied,
  };
}

export async function backupCustomerDatabase(masterDb: DB, tenantId: string, createdBy: string) {
  const tenant = await masterDb.one<any>('SELECT id, name, shop_name, database_name FROM tenants WHERE id = ?', [tenantId]);
  if (!tenant) throw new Error('Tenant not found.');

  const tenantDb = await getTenantDb(tenantId, masterDb);
  const backupId = newId('tbr');
  const dbName = tenant.databaseName ?? tenant.database_name ?? 'shared_db';
  const backupDir = path.resolve(process.cwd(), 'backups', 'tenants', tenantId);
  fs.mkdirSync(backupDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(backupDir, `backup-${ts}.json`);

  try {
    const tablesRes = await tenantDb.query<{ tableName: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    const snapshot: Record<string, any[]> = {};
    let totalRows = 0;
    const isIsolated = Boolean(tenant.databaseName ?? tenant.database_name);

    for (const row of tablesRes) {
      const tName = row.tableName ?? (row as any).table_name;
      if (!tName) continue;
      // On isolated DB dump full table; on shared DB filter by tenant_id when column exists
      let rows: any[] = [];
      if (isIsolated) {
        rows = await tenantDb.query(`SELECT * FROM "${tName}"`);
      } else {
        const hasTenantCol = await tenantDb.one<{ c: number }>(
          `SELECT count(*)::int AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? AND column_name = 'tenant_id'`,
          [tName],
        );
        if (Number(hasTenantCol?.c || 0) > 0) {
          rows = await tenantDb.query(`SELECT * FROM "${tName}" WHERE tenant_id = ?`, [tenantId]);
        } else if (tName === 'tenants') {
          rows = await tenantDb.query(`SELECT * FROM tenants WHERE id = ?`, [tenantId]);
        } else {
          continue;
        }
      }
      snapshot[tName] = rows;
      totalRows += rows.length;
    }

    fs.writeFileSync(
      filePath,
      JSON.stringify({ backupId, tenantId, databaseName: dbName, createdAt: new Date().toISOString(), tables: snapshot }, null, 2),
      'utf8',
    );

    await masterDb.exec(
      `INSERT INTO tenant_backup_records (id, tenant_id, database_name, status, table_count, total_rows, file_path, created_by)
       VALUES (?, ?, ?, 'completed', ?, ?, ?, ?)`,
      [backupId, tenantId, dbName, Object.keys(snapshot).length, totalRows, filePath, createdBy],
    );

    return await masterDb.one('SELECT * FROM tenant_backup_records WHERE id = ?', [backupId]);
  } catch (err: any) {
    await masterDb.exec(
      `INSERT INTO tenant_backup_records (id, tenant_id, database_name, status, table_count, total_rows, error_message, created_by)
       VALUES (?, ?, ?, 'failed', 0, 0, ?, ?)`,
      [backupId, tenantId, dbName, err?.message || String(err), createdBy],
    ).catch(() => {});
    throw err;
  }
}

export async function listTenantBackups(masterDb: DB, tenantId: string) {
  return masterDb.query(
    `SELECT * FROM tenant_backup_records WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`,
    [tenantId],
  );
}

export async function listProvisioningLogs(masterDb: DB, tenantId: string) {
  return masterDb.query(
    `SELECT * FROM tenant_provisioning_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`,
    [tenantId],
  );
}

export async function deleteTenantDatabase(
  masterDb: DB,
  tenantId: string,
  opts: { deleteTenantRecord?: boolean; actorId?: string; actorName?: string } = {},
) {
  const tenant = await masterDb.one<any>('SELECT id, database_name FROM tenants WHERE id = ?', [tenantId]);
  if (!tenant) throw new Error('Tenant not found.');

  const dbName = tenant.databaseName ?? tenant.database_name ?? null;
  await evictTenantPool(tenantId);

  if (dbName && dbName !== 'neondb' && dbName !== 'postgres') {
    const sharedRefs = await masterDb.one<{ cnt: number }>(
      'SELECT count(*)::int AS cnt FROM tenants WHERE database_name = ? AND id != ?',
      [dbName, tenantId],
    );
    if ((sharedRefs?.cnt ?? 0) === 0) {
      if (isNeonProvisioningConfigured()) {
        await deleteNeonDatabase(dbName).catch((err: any) => {
          console.warn('[Provisioning] Neon delete warning:', err?.message || err);
        });
      } else {
        const safeDrop = sanitizeDbSlug(dbName);
        if (safeDrop === dbName) {
          await masterDb.exec(`DROP DATABASE IF EXISTS "${safeDrop}" WITH (FORCE)`).catch((err: any) => {
            console.warn('[Provisioning] Cluster DROP DATABASE warning:', err?.message || err);
          });
        }
      }
    }
  }

  if (opts.deleteTenantRecord) {
    await masterDb.exec('DELETE FROM tenants WHERE id = ?', [tenantId]);
    return { tenantId, deletedDatabase: dbName, deletedTenantRecord: true };
  }

  await masterDb.exec(
    `UPDATE tenants
     SET database_name = NULL, database_host = NULL, encrypted_database_url = NULL,
         provisioning_status = 'deleted', provisioning_error = NULL, updated_at = now()
     WHERE id = ?`,
    [tenantId],
  );
  await logProvisionStep(masterDb, tenantId, 'deleted', 'database_deleted', { databaseName: dbName });
  return { tenantId, deletedDatabase: dbName, deletedTenantRecord: false };
}
