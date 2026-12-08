// server/src/services/neonService.ts
// Neon API v2 client for automated isolated database / project provisioning.
import { env } from '../env.ts';

const NEON_API_BASE = 'https://console.neon.tech/api/v2';

export interface NeonProvisionResult {
  databaseName: string;
  databaseHost: string;
  connectionUri: string;
  projectId: string;
  branchId: string;
  roleName: string;
}

export function isNeonProvisioningConfigured(): boolean {
  if (!env.neonApiKey) return false;
  if (env.neonProvisionMode === 'database') {
    return Boolean(env.neonProjectId);
  }
  return true;
}

async function neonFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  if (!env.neonApiKey) {
    throw new Error('NEON_API_KEY is not configured.');
  }
  const res = await fetch(`${NEON_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.neonApiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) {
    const msg = json?.message || json?.error || text || `Neon API error (${res.status})`;
    const err: any = new Error(msg);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json as T;
}

function sanitizeDbIdentifier(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 48) || 'tenant_db';
}

export async function createOrReuseNeonDatabase(tenantId: string, shopName?: string): Promise<NeonProvisionResult> {
  if (!isNeonProvisioningConfigured()) {
    throw new Error('Neon provisioning is not configured. Set NEON_API_KEY and NEON_PROJECT_ID in .env.');
  }

  const safeSlug = sanitizeDbIdentifier(`tenant_${tenantId}`);

  if (env.neonProvisionMode === 'database') {
    const projectId = env.neonProjectId;
    let branchId = env.neonBranchId;
    if (!branchId) {
      const branches = await neonFetch<{ branches: Array<{ id: string; primary?: boolean; default?: boolean }> }>(
        `/projects/${encodeURIComponent(projectId)}/branches`,
      );
      const primary = branches.branches?.find((b) => b.primary || b.default) || branches.branches?.[0];
      if (!primary) throw new Error(`No Neon branches found for project ${projectId}.`);
      branchId = primary.id;
    }

    // List roles to pick owner role
    const rolesRes = await neonFetch<{ roles: Array<{ name: string; protected?: boolean }> }>(
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/roles`,
    );
    const ownerRole =
      rolesRes.roles?.find((r) => r.name === 'neondb_owner') ||
      rolesRes.roles?.find((r) => !r.protected) ||
      rolesRes.roles?.[0];
    if (!ownerRole) throw new Error('No database role available on Neon branch.');

    // Check existing databases first (idempotent reuse)
    const dbsRes = await neonFetch<{ databases: Array<{ name: string; owner_name: string }> }>(
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/databases`,
    );
    const existing = dbsRes.databases?.find((d) => d.name === safeSlug);
    if (!existing) {
      try {
        await neonFetch(
          `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/databases`,
          {
            method: 'POST',
            body: JSON.stringify({
              database: {
                name: safeSlug,
                owner_name: ownerRole.name,
              },
            }),
          },
        );
      } catch (err: any) {
        // 409 means already created concurrently
        if (err?.status !== 409) throw err;
      }
    }

    const uriRes = await neonFetch<{ uri: string }>(
      `/projects/${encodeURIComponent(projectId)}/connection_uri?branch_id=${encodeURIComponent(branchId)}&database_name=${encodeURIComponent(safeSlug)}&role_name=${encodeURIComponent(ownerRole.name)}&pooled=true`,
    );
    const parsed = new URL(uriRes.uri);
    return {
      databaseName: safeSlug,
      databaseHost: parsed.host,
      connectionUri: uriRes.uri,
      projectId,
      branchId,
      roleName: ownerRole.name,
    };
  }

  // Project-per-tenant mode
  const projectName = `${(shopName || 'tenant').slice(0, 32)}-${tenantId.slice(-8)}`;
  const created = await neonFetch<{
    project: { id: string };
    branch: { id: string };
    databases: Array<{ name: string; owner_name: string }>;
    connection_uris: Array<{ connection_uri: string }>;
  }>('/projects', {
    method: 'POST',
    body: JSON.stringify({
      project: {
        name: projectName,
        region_id: env.neonRegionId,
        pg_version: env.neonPgVersion,
      },
    }),
  });
  const uri = created.connection_uris?.[0]?.connection_uri;
  if (!uri) throw new Error('Neon project created but no connection_uri was returned.');
  const parsed = new URL(uri);
  const dbName = created.databases?.[0]?.name || 'neondb';
  const roleName = created.databases?.[0]?.owner_name || 'neondb_owner';
  return {
    databaseName: dbName,
    databaseHost: parsed.host,
    connectionUri: uri,
    projectId: created.project.id,
    branchId: created.branch.id,
    roleName,
  };
}

export async function deleteNeonDatabase(databaseName: string): Promise<void> {
  if (!isNeonProvisioningConfigured() || !databaseName) return;
  if (env.neonProvisionMode !== 'database') return;
  const projectId = env.neonProjectId;
  let branchId = env.neonBranchId;
  if (!branchId) {
    const branches = await neonFetch<{ branches: Array<{ id: string; primary?: boolean; default?: boolean }> }>(
      `/projects/${encodeURIComponent(projectId)}/branches`,
    );
    const primary = branches.branches?.find((b) => b.primary || b.default) || branches.branches?.[0];
    branchId = primary?.id || '';
  }
  if (!branchId) return;
  await neonFetch(
    `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/databases/${encodeURIComponent(databaseName)}`,
    { method: 'DELETE' },
  );
}
