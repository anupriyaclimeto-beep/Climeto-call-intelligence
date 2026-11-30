/**
 * Migration 008: Executive Tasks table with idempotent auto-sync from Calls, WhatsApp, and Emails.
 */
export const id = '008_tasks';

export function up(db) {
  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      source_key TEXT UNIQUE,
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_id TEXT DEFAULT '',
      lead_id TEXT DEFAULT '',
      executive_name TEXT NOT NULL DEFAULT 'Sales Executive',
      executive_email TEXT DEFAULT '',
      client_name TEXT DEFAULT '',
      client_phone TEXT DEFAULT '',
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'pending',
      due_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.run('CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);');
  db.run('CREATE INDEX IF NOT EXISTS idx_tasks_exec ON tasks(executive_name);');
  db.run('CREATE INDEX IF NOT EXISTS idx_tasks_source ON tasks(source_type);');
  db.run('CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_at);');
}

