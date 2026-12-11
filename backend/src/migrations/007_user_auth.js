/**
 * Migration 007: Role-based user authentication columns on users table.
 * Adds password_hash, is_active, and last_login_at safely without losing existing users.
 */
export const id = '007_user_auth';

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
  const cols = getExistingColumns(db, 'users');
  if (!cols.has('password_hash')) {
    db.run('ALTER TABLE users ADD COLUMN password_hash TEXT');
  }
  if (!cols.has('is_active')) {
    db.run('ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1');
  }
  if (!cols.has('last_login_at')) {
    db.run('ALTER TABLE users ADD COLUMN last_login_at TEXT');
  }
}

