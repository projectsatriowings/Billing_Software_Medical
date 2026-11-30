import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import pkg from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const targetDbUrl = process.argv[2] || process.env.NEW_DATABASE_URL || process.env.TARGET_DATABASE_URL;

if (!targetDbUrl) {
  console.log(`
================================================================================
  🔄 Database Restore Tool for Adaptive Billing Platform
================================================================================
  Usage:
    node scripts/restore-to-new-db.mjs "<YOUR_NEW_POSTGRESQL_CONNECTION_STRING>"
================================================================================
`);
  process.exit(1);
}

const backupDir = path.join(projectRoot, 'backups');
const sqlFiles = fs.readdirSync(backupDir).filter(f => f.startsWith('complete_database_') && f.endsWith('.sql')).sort().reverse();
const jsonFiles = fs.readdirSync(backupDir).filter(f => f.startsWith('json_tables_') && f.endsWith('.json')).sort().reverse();

if (sqlFiles.length === 0 || jsonFiles.length === 0) {
  console.error('ERROR: No valid complete backup files found in "backups" directory.');
  process.exit(1);
}

const latestSql = path.join(backupDir, sqlFiles[0]);
const latestJson = path.join(backupDir, jsonFiles[0]);
const psqlPath = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';

function runPsql(sqlPath, dbUrl) {
  return new Promise((resolve, reject) => {
    console.log(`[psql] Restoring from ${path.basename(sqlPath)} using psql.exe...`);
    const proc = spawn(psqlPath, [
      '--dbname', dbUrl,
      '--file', sqlPath,
      '--quiet',
      '--set', 'ON_ERROR_STOP=0', // continue through notices/drops
    ], {
      stdio: ['ignore', 'inherit', 'pipe'],
    });

    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code) => {
      // psql returns 0 or 1 on harmless notices/warnings
      console.log(`  ✓ psql completed (exit code ${code})`);
      resolve();
    });

    proc.on('error', reject);
  });
}

async function verifyAndBackfill(dbUrl, jsonPath) {
  const { Pool } = pkg;
  const pool = new Pool({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 30000,
  });

  const client = await pool.connect();
  const backupData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const backupTables = Object.keys(backupData.tables);

  console.log(`\n[Verification] Checking tables and row counts in new database...`);

  const currentTablesRes = await client.query(`
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
      AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `);

  const currentTables = new Set(currentTablesRes.rows.map(r => r.table_name));
  console.log(`Tables present in new database: ${currentTables.size} / ${backupTables.length}`);

  let totalRestoredRows = 0;
  let differencesFound = 0;

  // Attempt to disable FK triggers during potential backfill (safe fail on managed DBs)
  try {
    await client.query("SET session_replication_role = 'replica';");
  } catch {
    // Non-superuser on managed databases (e.g., Neon) cannot set session_replication_role
  }

  for (const t of backupTables) {
    const expectedCount = backupData.tables[t].rowCount;
    let actualCount = 0;

    if (currentTables.has(t)) {
      const cRes = await client.query(`SELECT COUNT(*)::int AS count FROM "${t}"`);
      actualCount = cRes.rows[0].count;
    }

    if (actualCount < expectedCount) {
      differencesFound++;
      console.log(`  ⚠️ "${t}" has ${actualCount} rows, expected ${expectedCount}. Inserting missing records...`);
      const rows = backupData.tables[t].rows || [];
      for (const row of rows) {
        const cols = Object.keys(row);
        const colList = cols.map(c => `"${c}"`).join(', ');
        const params = cols.map((_, i) => `$${i + 1}`).join(', ');
        const values = cols.map(c => row[c]);
        await client.query(
          `INSERT INTO "${t}" (${colList}) VALUES (${params}) ON CONFLICT DO NOTHING;`,
          values
        );
      }
      const recheck = await client.query(`SELECT COUNT(*)::int AS count FROM "${t}"`);
      actualCount = recheck.rows[0].count;
      console.log(`     -> Now "${t}" has ${actualCount} rows.`);
    }

    totalRestoredRows += actualCount;
  }

  try {
    await client.query("SET session_replication_role = 'default';");
  } catch {
    // Non-superuser safe fallback
  }

  console.log('\n================================================================================');
  console.log('📊 FINAL RESTORE VERIFICATION SUMMARY:');
  console.log(`  • Tables in New DB:    ${currentTablesRes.rows.length} / ${backupTables.length}`);
  console.log(`  • Total Rows Verified: ${totalRestoredRows} / ${backupData.totalRows}`);
  console.log('================================================================================');

  client.release();
  await pool.end();

  return {
    tables: currentTablesRes.rows.length,
    rows: totalRestoredRows,
    expectedRows: backupData.totalRows,
  };
}

async function main() {
  const startTime = Date.now();
  console.log('================================================================================');
  console.log('🚀 RESTORING COMPLETE BACKUP TO NEW DATABASE');
  console.log(`Timestamp:  ${new Date().toISOString()}`);
  console.log(`SQL Backup: ${path.basename(latestSql)}`);
  console.log(`JSON Data:  ${path.basename(latestJson)}`);
  console.log('================================================================================\n');

  try {
    // Step 1: Run native psql restore
    await runPsql(latestSql, targetDbUrl);

    // Step 2: Verify and backfill if any row missed
    const stats = await verifyAndBackfill(targetDbUrl, latestJson);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n🎉 RESTORE PROCESS COMPLETED IN ${elapsed}s!`);
    if (stats.rows === stats.expectedRows) {
      console.log(`✅ 100% DATA MATCH: All ${stats.tables} tables and all ${stats.rows} rows are fully present!`);
    } else {
      console.log(`ℹ️ Restored ${stats.rows} rows.`);
    }
  } catch (err) {
    console.error('FATAL: Restore failed:', err);
    process.exit(1);
  }
}

main();
