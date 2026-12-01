/**
 * Migration 010: Client Timeline, Follow-ups, and Field Change Log
 * 
 * Supports:
 * - Deterministic follow-up scheduling from calls
 * - Historical client call timeline
 * - Field value audit logging across sequential interactions
 * - Client manual notes
 */
export const id = '010_client_timeline_followups';

export function up(db) {
  db.run(`
    CREATE TABLE IF NOT EXISTS followups (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      source_call_id TEXT,
      action TEXT NOT NULL,
      due_at TEXT,
      date_confidence TEXT NOT NULL DEFAULT 'unclear',
      original_quote TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      assigned_to TEXT,
      created_by TEXT NOT NULL DEFAULT 'ai',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_followups_due_at ON followups(due_at);
    CREATE INDEX IF NOT EXISTS idx_followups_client_id ON followups(client_id);
    CREATE INDEX IF NOT EXISTS idx_followups_status ON followups(status);
    CREATE INDEX IF NOT EXISTS idx_followups_source_call ON followups(source_call_id);

    CREATE TABLE IF NOT EXISTS field_change_log (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      field_name TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      source_call_id TEXT,
      changed_at TEXT NOT NULL,
      changed_by TEXT NOT NULL DEFAULT 'ai'
    );

    CREATE INDEX IF NOT EXISTS idx_field_change_client ON field_change_log(client_id);
    CREATE INDEX IF NOT EXISTS idx_field_change_time ON field_change_log(changed_at);

    CREATE TABLE IF NOT EXISTS client_notes (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      note TEXT NOT NULL,
      author TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_client_notes_client ON client_notes(client_id);

    CREATE INDEX IF NOT EXISTS idx_calls_client_phone ON calls(client_phone);
    CREATE INDEX IF NOT EXISTS idx_calls_created_at ON calls(created_at);
  `);
}
