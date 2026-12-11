import { id as migration001Id, up as migration001Up } from './001_campaign_events.js';
import { id as migration002Id, up as migration002Up } from './002_zoho_accounts.js';
import { id as migration003Id, up as migration003Up } from './003_zoho_emails.js';
import { id as migration004Id, up as migration004Up } from './004_whatsapp_messages.js';
import { id as migration005Id, up as migration005Up } from './005_pitch_training.js';
import { id as migration006Id, up as migration006Up } from './006_knowledge_docs.js';
import { id as migration007Id, up as migration007Up } from './007_client_intel.js';
import { id as migration007AuthId, up as migration007AuthUp } from './007_user_auth.js';
import { id as migration008Id, up as migration008Up } from './008_company_dossier.js';
import { id as migration008TasksId, up as migration008TasksUp } from './008_tasks.js';
import { id as migration009Id, up as migration009Up } from './009_call_extractions.js';
import { id as migration009FeedbackId, up as migration009FeedbackUp } from './009_task_feedback.js';
import { id as migration010Id, up as migration010Up } from './010_client_timeline_followups.js';
import { id as migration011Id, up as migration011Up } from './011_web_enrichment.js';

const migrations = [
  { id: migration001Id, up: migration001Up },
  { id: migration002Id, up: migration002Up },
  { id: migration003Id, up: migration003Up },
  { id: migration004Id, up: migration004Up },
  { id: migration005Id, up: migration005Up },
  { id: migration006Id, up: migration006Up },
  { id: migration007Id, up: migration007Up },
  { id: migration007AuthId, up: migration007AuthUp },
  { id: migration008Id, up: migration008Up },
  { id: migration008TasksId, up: migration008TasksUp },
  { id: migration009Id, up: migration009Up },
  { id: migration009FeedbackId, up: migration009FeedbackUp },
  { id: migration010Id, up: migration010Up },
  { id: migration011Id, up: migration011Up },
];

function all(db, query, params = []) {
  const statement = db.prepare(query);
  statement.bind(params);
  const rows = [];
  while (statement.step()) {
    rows.push(statement.getAsObject());
  }
  statement.free();
  return rows;
}

/**
 * Run pending migrations once on boot. Existing data is preserved.
 */
export function runMigrations(db, { persist } = {}) {
  db.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    all(db, 'SELECT id FROM schema_migrations').map((row) => row.id),
  );

  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    migration.up(db);
    db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [
      migration.id,
      new Date().toISOString(),
    ]);
  }

  if (typeof persist === 'function') persist();
}
