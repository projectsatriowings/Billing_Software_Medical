import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import dotenv from 'dotenv';
import pkg from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env') });

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('ERROR: DATABASE_URL not found in .env');
  process.exit(1);
}

const backupDir = path.join(projectRoot, 'backups');
if (!fs.existsSync(backupDir)) {
  fs.mkdirSync(backupDir, { recursive: true });
}

// Clean up any empty 0-byte sql files
fs.readdirSync(backupDir).forEach(f => {
  const p = path.join(backupDir, f);
  if (fs.statSync(p).size === 0) {
    fs.unlinkSync(p);
  }
});

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const fullDumpPath = path.join(backupDir, `complete_database_${timestamp}.sql`);
const schemaDumpPath = path.join(backupDir, `schema_only_${timestamp}.sql`);
const dataDumpPath = path.join(backupDir, `data_only_${timestamp}.sql`);
const jsonBackupPath = path.join(backupDir, `json_tables_${timestamp}.json`);
const summaryMdPath = path.join(backupDir, `backup_verification_${timestamp}.md`);

const pgDumpPath = 'C:\\Program Files\\PostgreSQL\\18\\bin\\pg_dump.exe';

function runPgDumpToFile(args, outputPath) {
  return new Promise((resolve, reject) => {
    console.log(`\n[pg_dump] Generating ${path.basename(outputPath)}...`);
    const proc = spawn(pgDumpPath, ['-f', outputPath, ...args], {
      stdio: ['ignore', 'inherit', 'pipe'],
    });

    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code) => {
      if (code === 0) {
        const stats = fs.statSync(outputPath);
        console.log(`  ✓ Successfully wrote ${path.basename(outputPath)} (${(stats.size / 1024).toFixed(1)} KB)`);
        resolve();
      } else {
        console.error(`  ✗ pg_dump failed with exit code ${code}:`, stderr);
        reject(new Error(stderr || `pg_dump error ${code}`));
      }
    });

    proc.on('error', reject);
  });
}

async function exportJsonAndSqlInserts() {
  const { Pool } = pkg;
  const pool = new Pool({ connectionString: dbUrl });

  console.log('\n[Export] Fetching all tables and row counts from PostgreSQL...');
  const tableRes = await pool.query(`
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
      AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `);

  const tables = tableRes.rows.map(r => r.table_name);
  console.log(`Found ${tables.length} tables in public schema.`);

  const backupData = {
    generatedAt: new Date().toISOString(),
    sourceDatabaseUrl: dbUrl.replace(/:([^:@]+)@/, ':***@'),
    totalTables: tables.length,
    totalRows: 0,
    tables: {},
  };

  const rowsPerTable = [];

  for (const t of tables) {
    const res = await pool.query(`SELECT * FROM "${t}"`);
    backupData.tables[t] = {
      rowCount: res.rows.length,
      rows: res.rows,
    };
    backupData.totalRows += res.rows.length;
    rowsPerTable.push({ table: t, count: res.rows.length });
    if (res.rows.length > 0) {
      console.log(`  -> "${t}": ${res.rows.length} rows`);
    }
  }

  await pool.end();

  // Save JSON
  fs.writeFileSync(jsonBackupPath, JSON.stringify(backupData, null, 2), 'utf8');
  console.log(`  ✓ Created ${path.basename(jsonBackupPath)} (${(fs.statSync(jsonBackupPath).size / 1024).toFixed(1)} KB)`);

  // Write Markdown summary report
  let md = `# Database Backup Verification Report\n\n`;
  md += `- **Generated At:** ${new Date().toISOString()}\n`;
  md += `- **Total Tables:** ${tables.length}\n`;
  md += `- **Total Rows:** ${backupData.totalRows}\n\n`;
  md += `## Backup Files Created\n\n`;
  md += `1. **Complete SQL Dump (Schema + Data):** \`${path.basename(fullDumpPath)}\`\n`;
  md += `2. **Schema-Only Dump (DDL):** \`${path.basename(schemaDumpPath)}\`\n`;
  md += `3. **Data-Only Dump:** \`${path.basename(dataDumpPath)}\`\n`;
  md += `4. **Full JSON Database:** \`${path.basename(jsonBackupPath)}\`\n\n`;
  md += `## Table-by-Table Row Counts\n\n`;
  md += `| # | Table Name | Rows in Backup |\n`;
  md += `|---|---|---|\n`;
  rowsPerTable.forEach((item, idx) => {
    md += `| ${idx + 1} | \`${item.table}\` | ${item.count} |\n`;
  });
  md += `\n**Verified Total: ${backupData.totalRows} rows across all ${tables.length} tables.**\n`;

  fs.writeFileSync(summaryMdPath, md, 'utf8');
  console.log(`  ✓ Created ${path.basename(summaryMdPath)}`);

  return { totalTables: tables.length, totalRows: backupData.totalRows };
}

async function main() {
  const startTime = Date.now();
  console.log('========================================================');
  console.log('🚀 STARTING FULL DATABASE BACKUP');
  console.log(`Time: ${new Date().toISOString()}`);
  console.log('========================================================');

  try {
    // 1. Full database dump (Schema + Data)
    await runPgDumpToFile([
      '--dbname', dbUrl,
      '--no-owner',
      '--no-privileges',
      '--clean',
      '--if-exists',
    ], fullDumpPath);

    // 2. Schema-only dump
    await runPgDumpToFile([
      '--dbname', dbUrl,
      '--schema-only',
      '--no-owner',
      '--no-privileges',
      '--clean',
      '--if-exists',
    ], schemaDumpPath);

    // 3. Data-only dump
    await runPgDumpToFile([
      '--dbname', dbUrl,
      '--data-only',
      '--no-owner',
      '--no-privileges',
    ], dataDumpPath);

    // 4. JSON Table Export & Full Row Verification
    const stats = await exportJsonAndSqlInserts();

    const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('\n========================================================');
    console.log('🎉 ALL BACKUPS COMPLETED SUCCESSFULLY!');
    console.log(`⏱️ Duration:     ${durationSec}s`);
    console.log(`📁 Directory:    ${backupDir}`);
    console.log(`📊 Tables:       ${stats.totalTables}`);
    console.log(`📈 Rows:         ${stats.totalRows}`);
    console.log('========================================================\n');
  } catch (err) {
    console.error('\n❌ FATAL: Backup process failed:', err);
    process.exit(1);
  }
}

main();
