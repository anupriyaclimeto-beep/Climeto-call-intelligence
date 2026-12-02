/**
 * Migration 011: Adds Web + EPR Category enrichment cache columns to client_intel table.
 */
export const id = '011_web_enrichment';

function getExistingColumns(db, tableName) {
  const stmt = db.prepare(`PRAGMA table_info(${tableName})`);
  const cols = new Set();
  while (stmt.step()) {
    const row = stmt.getAsObject();
    if (row.name) cols.add(String(row.name));
  }
  stmt.free();
  return cols;
}

export function up(db) {
  const cols = getExistingColumns(db, 'client_intel');
  if (!cols.has('epr_profile_json')) {
    db.run('ALTER TABLE client_intel ADD COLUMN epr_profile_json TEXT');
  }
  if (!cols.has('web_enriched_at')) {
    db.run('ALTER TABLE client_intel ADD COLUMN web_enriched_at TEXT');
  }
}

