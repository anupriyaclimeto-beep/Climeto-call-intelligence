/**
 * Migration 009: Adds feedback column to tasks table for executive/manager remarks.
 */
export const id = '009_task_feedback';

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
  const cols = getExistingColumns(db, 'tasks');
  if (!cols.has('feedback')) {
    db.run("ALTER TABLE tasks ADD COLUMN feedback TEXT DEFAULT ''");
  }
}

