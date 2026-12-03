#!/usr/bin/env node
/**
 * cleanup_mock_client_intel.js
 *
 * Removes mock/seed call data from workspace.db.
 * Creates a timestamped backup FIRST — safe to run multiple times.
 *
 * Run from repo root:
 *   node backend/scripts/cleanup_mock_client_intel.js
 *
 * Or from backend/ directory:
 *   node scripts/cleanup_mock_client_intel.js
 *
 * To restore from backup:
 *   copy "backend/data/workspace.db.backup-<timestamp>.db" "backend/data/workspace.db"
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolve DB path whether run from repo root or backend/
const dbPath = fs.existsSync(path.resolve(__dirname, '../data/workspace.db'))
  ? path.resolve(__dirname, '../data/workspace.db')
  : path.resolve(process.cwd(), 'backend/data/workspace.db');

if (!fs.existsSync(dbPath)) {
  console.error(`❌ Database not found at: ${dbPath}`);
  console.error('   Run from repo root: node backend/scripts/cleanup_mock_client_intel.js');
  process.exit(1);
}

// Mock seed call IDs — call-01 through call-10
const MOCK_CALL_IDS = ['call-01', 'call-02', 'call-03', 'call-04', 'call-05',
                        'call-06', 'call-07', 'call-08', 'call-09', 'call-10'];

// Mock seed lead IDs (from db.js seed data)
const MOCK_LEAD_IDS = ['lead-1', 'lead-2', 'lead-3'];

// ── 1. Create timestamped backup ─────────────────────────────────────────────
const backupPath = `${dbPath}.backup-${Date.now()}.db`;
fs.copyFileSync(dbPath, backupPath);
console.log(`✅ Backup created: ${backupPath}`);

// ── 2. Load DB ────────────────────────────────────────────────────────────────
const { default: initSqlJs } = await import('sql.js');
const SQL = await initSqlJs();
const buf = fs.readFileSync(dbPath);
const db = new SQL.Database(buf);

// Helper: count rows in a table
function countRows(table) {
  try {
    const res = db.exec(`SELECT COUNT(*) FROM ${table}`);
    return res[0]?.values?.[0]?.[0] ?? 0;
  } catch {
    return '(table missing)';
  }
}

const placeholders = MOCK_CALL_IDS.map(() => '?').join(',');
const leadPlaceholders = MOCK_LEAD_IDS.map(() => '?').join(',');

// ── 3. Count before ───────────────────────────────────────────────────────────
const beforeCalls         = countRows('calls');
const beforeClientIntel   = countRows('client_intel');
const beforeExtractions   = countRows('call_extractions');
const beforeLeads         = countRows('leads');

console.log('\n📊 Before cleanup:');
console.log(`   calls:            ${beforeCalls}`);
console.log(`   client_intel:     ${beforeClientIntel}`);
console.log(`   call_extractions: ${beforeExtractions}`);
console.log(`   leads:            ${beforeLeads}`);

// ── 4. Delete mock rows ───────────────────────────────────────────────────────
// Delete call_extractions for mock calls
db.run(`DELETE FROM call_extractions WHERE call_id IN (${placeholders})`, MOCK_CALL_IDS);

// Delete client_intel rows linked to mock calls (by call_id or target_id)
db.run(
  `DELETE FROM client_intel WHERE call_id IN (${placeholders}) OR target_id IN (${placeholders})`,
  [...MOCK_CALL_IDS, ...MOCK_CALL_IDS],
);

// Delete followups/change logs linked to mock calls (if tables exist)
try {
  db.run(`DELETE FROM followups WHERE source_call_id IN (${placeholders}) OR client_id IN (${placeholders})`, [...MOCK_CALL_IDS, ...MOCK_CALL_IDS]);
  db.run(`DELETE FROM field_change_log WHERE source_call_id IN (${placeholders}) OR client_id IN (${placeholders})`, [...MOCK_CALL_IDS, ...MOCK_CALL_IDS]);
} catch {}

// Delete mock calls themselves
db.run(`DELETE FROM calls WHERE id IN (${placeholders})`, MOCK_CALL_IDS);

// Delete mock leads
db.run(`DELETE FROM leads WHERE id IN (${leadPlaceholders})`, MOCK_LEAD_IDS);

// ── 5. Count after ────────────────────────────────────────────────────────────
const afterCalls         = countRows('calls');
const afterClientIntel   = countRows('client_intel');
const afterExtractions   = countRows('call_extractions');
const afterLeads         = countRows('leads');

console.log('\n📊 After cleanup:');
console.log(`   calls:            ${beforeCalls} → ${afterCalls}  (removed ${beforeCalls - afterCalls})`);
console.log(`   client_intel:     ${beforeClientIntel} → ${afterClientIntel}  (removed ${beforeClientIntel - afterClientIntel})`);
console.log(`   call_extractions: ${beforeExtractions} → ${afterExtractions}  (removed ${beforeExtractions - afterExtractions})`);
console.log(`   leads:            ${beforeLeads} → ${afterLeads}  (removed ${beforeLeads - afterLeads})`);

// ── 6. Save DB ────────────────────────────────────────────────────────────────
fs.writeFileSync(dbPath, Buffer.from(db.export()));
console.log('\n✅ Cleanup complete. workspace.db saved.');
console.log(`\n📋 To restore: copy "${backupPath}" over "${dbPath}"`);
console.log('\n🚀 Now restart the backend server — it will auto-pull real calls from Supabase on startup.');
