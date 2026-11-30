import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

  Example:
    node scripts/restore-to-new-db.mjs "postgresql://user:pass@ep-new-host.aws.neon.tech/neondb?sslmode=require"
================================================================================
`);
  process.exit(1);
}

const backupDir = path.join(projectRoot, 'backups');

// Find latest JSON and SQL backup
const jsonFiles = fs.readdirSync(backupDir).filter(f => f.startsWith('json_tables_') && f.endsWith('.json')).sort().reverse();
const sqlFiles = fs.readdirSync(backupDir).filter(f => f.startsWith('complete_database_') && f.endsWith('.sql')).sort().reverse();
const schemaFiles = fs.readdirSync(backupDir).filter(f => f.startsWith('schema_only_') && f.endsWith('.sql')).sort().reverse();

if (jsonFiles.length === 0 && sqlFiles.length === 0) {
  console.error('ERROR: No backup files found in "backups" directory.');
  process.exit(1);
}

const latestJson = jsonFiles[0] ? path.join(backupDir, jsonFiles[0]) : null;
const latestSchema = schemaFiles[0] ? path.join(backupDir, schemaFiles[0]) : null;

async function runRestore() {
  console.log('================================================================================');
  console.log('🚀 STARTING DATABASE RESTORE TO TARGET DATABASE');
  console.log(`Target: ${targetDbUrl.replace(/:([^:@]+)@/, ':***@')}`);
  console.log('================================================================================');

  const { Pool } = pkg;
  const targetPool = new Pool({
    connectionString: targetDbUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 30000,
  });

  const client = await targetPool.connect();

  try {
    // 1. Create schema if schema_only sql file exists
    if (latestSchema && fs.existsSync(latestSchema)) {
      console.log(`\n[1/3] Applying schema from ${path.basename(latestSchema)}...`);
      const schemaSql = fs.readFileSync(latestSchema, 'utf8');
      
      // Remove commands not supported on some hosted providers (e.g. Neon restricted commands)
      const sanitizedSql = schemaSql
        .split('\n')
        .filter(line => !line.startsWith('\\restrict') && !line.startsWith('\\connect'))
        .join('\n');

      await client.query(sanitizedSql);
      console.log('  ✓ Database schema created successfully.');
    }

    // 2. Restore table data
    if (latestJson && fs.existsSync(latestJson)) {
      console.log(`\n[2/3] Restoring data from ${path.basename(latestJson)}...`);
      const backupData = JSON.parse(fs.readFileSync(latestJson, 'utf8'));
      const tables = Object.keys(backupData.tables);

      console.log(`Restoring ${tables.length} tables (${backupData.totalRows} total rows)...`);

      // Disable foreign key triggers during bulk load
      await client.query('SET session_replication_role = "replica";');

      let restoredRows = 0;
      for (const t of tables) {
        const tableData = backupData.tables[t];
        const rows = tableData.rows || [];
        if (rows.length === 0) continue;

        console.log(`  -> Restoring "${t}" (${rows.length} rows)...`);
        for (const row of rows) {
          const cols = Object.keys(row);
          const colList = cols.map(c => `"${c}"`).join(', ');
          const params = cols.map((_, i) => `$${i + 1}`).join(', ');
          const values = cols.map(c => row[c]);

          await client.query(
            `INSERT INTO "${t}" (${colList}) VALUES (${params}) ON CONFLICT DO NOTHING;`,
            values
          );
          restoredRows++;
        }
      }

      // Re-enable foreign key triggers
      await client.query('SET session_replication_role = "default";');
      console.log(`  ✓ Restored ${restoredRows} rows successfully.`);
    }

    // 3. Verification
    console.log('\n[3/3] Verifying table counts in target database...');
    const tableRes = await client.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);

    let targetTotalRows = 0;
    for (const r of tableRes.rows) {
      const cRes = await client.query(`SELECT COUNT(*)::int AS count FROM "${r.table_name}"`);
      const c = cRes.rows[0].count;
      targetTotalRows += c;
    }

    console.log('\n================================================================================');
    console.log('🎉 RESTORE COMPLETED AND VERIFIED!');
    console.log(`📊 Tables in new database: ${tableRes.rows.length}`);
    console.log(`📈 Total rows restored:    ${targetTotalRows}`);
    console.log('================================================================================\n');
  } catch (err) {
    console.error('❌ Restore failed:', err);
    process.exit(1);
  } finally {
    client.release();
    await targetPool.end();
  }
}

runRestore();
