import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import initSqlJs from 'sql.js';
import { runMigrations } from './migrations/index.js';
import { activities, calls, devices, leads, users } from './seedData.js';
import { normalizePhoneLast10, toE164India } from './services/phoneFormat.js';
export { normalizePhoneLast10 };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');
const dbPath = path.resolve(
  backendRoot,
  process.env.SQLITE_DB_PATH || './data/workspace.db',
);

const dir = path.dirname(dbPath);
if (!fs.existsSync(dir)) {
  fs.mkdirSync(dir, { recursive: true });
}
const shouldSeedSampleData = process.env.WORKSPACE_SAMPLE_DATA === 'true';

let db;

export function persistDb() {
  if (!db) return;
  const bytes = db.export();
  fs.writeFileSync(dbPath, Buffer.from(bytes));
}

export function run(query, params = []) {
  db.run(query, params);
}

export function execute(query, params = []) {
  const statement = db.prepare(query);
  statement.run(params);
  statement.free();
}

export function all(query, params = []) {
  const statement = db.prepare(query);
  statement.bind(params);
  const rows = [];

  while (statement.step()) {
    rows.push(statement.getAsObject());
  }

  statement.free();
  return rows;
}

export function get(query, params = []) {
  return all(query, params)[0] || null;
}

function parseCall(row) {
  return {
    ...row,
    score: row.score_json ? JSON.parse(row.score_json) : null,
  };
}

function sanitizePhone(value = '') {
  const raw = String(value).trim().replace(/\s+/g, '');
  if (!raw) return '';
  const last10 = normalizePhoneLast10(raw);
  if (last10) return toE164India(raw) || `+91${last10}`;
  return raw;
}

function isPlaceholderLabel(value = '') {
  const clean = String(value || '').trim();
  if (!clean) return true;
  if (/^(?:na(?:\s+na)*|n\/a|none|nil|null|undefined|-+|\.+)$/i.test(clean)) {
    return true;
  }
  if (/^(new prospect|unknown client|unknown|prospect|prospective client|target enterprise|unnamed company|not available|not disclosed|not mentioned.*)$/i.test(clean)) {
    return true;
  }
  if (/^(prospect|client)\s*\(?\+?\d/i.test(clean)) return true;
  // Pure digits / phone number stored as name
  if (/^[\+\d\s\-()]{7,}$/.test(clean)) return true;
  return false;
}

export function findLeadByPhone(phone = '') {
  const raw = sanitizePhone(phone);
  if (!raw) return null;
  const exact = get('SELECT * FROM leads WHERE client_phone = ? LIMIT 1', [raw]);
  if (exact) return exact;

  const last10 = normalizePhoneLast10(raw);
  if (!last10) return null;
  const candidates = all('SELECT * FROM leads WHERE client_phone LIKE ?', [`%${last10}`]);
  return candidates.find((row) => normalizePhoneLast10(row.client_phone) === last10) || null;
}

export function findZohoAccountByPhone(phone = '') {
  const last10 = normalizePhoneLast10(phone);
  if (!last10) return null;
  const candidates = all('SELECT * FROM zoho_accounts WHERE phone LIKE ?', [`%${last10}`]);
  return candidates.find((row) => normalizePhoneLast10(row.phone) === last10) || null;
}

export function resolvePhoneIdentity(phone = '') {
  const last10 = normalizePhoneLast10(phone);
  if (!last10) return { normalizedPhone: '', formattedPhone: null, companyName: null, contactName: null, leadId: null, email: null };

  const formattedPhone = toE164India(phone) || `+91${last10}`;
  const zohoAcct = findZohoAccountByPhone(phone);
  const lead = findLeadByPhone(phone);

  let companyName = null;
  let contactName = null;

  if (zohoAcct?.account_name && !isPlaceholderLabel(zohoAcct.account_name)) {
    companyName = String(zohoAcct.account_name).trim();
  }
  if (!companyName && lead?.company && !isPlaceholderLabel(lead.company)) {
    companyName = String(lead.company).trim();
  }

  if (lead?.client_name && !isPlaceholderLabel(lead.client_name) && lead.client_name !== companyName) {
    contactName = String(lead.client_name).trim();
  }

  // Check any existing analyzed client_intel record for this normalized phone
  const intelRows = all(
    'SELECT company_name, contact_name, contact_phone FROM client_intel WHERE contact_phone LIKE ? ORDER BY updated_at DESC LIMIT 5',
    [`%${last10}`],
  );
  for (const row of intelRows) {
    const rowNorm = normalizePhoneLast10(row.contact_phone);
    if (rowNorm !== last10) continue;
    if (!companyName && row.company_name && !isPlaceholderLabel(row.company_name)) {
      companyName = String(row.company_name).trim();
    }
    if (!contactName && row.contact_name && !isPlaceholderLabel(row.contact_name) && row.contact_name !== companyName) {
      contactName = String(row.contact_name).trim();
    }
  }

  return {
    normalizedPhone: last10,
    formattedPhone,
    companyName,
    contactName,
    leadId: lead?.id || null,
    email: lead?.email || null,
  };
}

export function saveCallAiAnalysis({ callId, analysisJson, transcriptHash, model = 'gemini', analyzedAt = null } = {}) {
  if (!callId) return null;
  const now = analyzedAt || new Date().toISOString();
  const serialized = typeof analysisJson === 'string' ? analysisJson : JSON.stringify(analysisJson || {});
  run(
    `UPDATE calls
     SET ai_analysis_json = ?, ai_transcript_hash = ?, ai_analyzed_at = ?, ai_model = ?
     WHERE id = ?`,
    [serialized, transcriptHash || null, now, model, String(callId).trim()],
  );
  persistDb();
  return getCallById(callId);
}

export async function initializeDb() {
  const SQL = await initSqlJs();
  const fileBuffer = fs.existsSync(dbPath) ? fs.readFileSync(dbPath) : null;
  
  if (fileBuffer && fileBuffer.length) {
    try {
      db = new SQL.Database(fileBuffer);
      // Test running a simple query to ensure the header and schema are valid
      db.run('SELECT 1;');
    } catch (err) {
      console.warn('[DB] Corrupted or non-database file detected, auto-healing with fresh DB:', err.message);
      try {
        fs.renameSync(dbPath, `${dbPath}.corrupt_${Date.now()}`);
      } catch (_) {}
      db = new SQL.Database();
    }
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      role TEXT
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      employee_name TEXT,
      employee_phone TEXT
    );

    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      client_phone TEXT,
      email TEXT,
      company TEXT,
      stage TEXT,
      owner_id TEXT,
      hotness TEXT,
      latest_summary TEXT,
      next_action TEXT,
      zoho_url TEXT
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      lead_id TEXT,
      user_id TEXT,
      device_id TEXT,
      executive_name TEXT,
      client_name TEXT,
      client_phone TEXT,
      direction TEXT,
      duration_seconds INTEGER,
      created_at TEXT,
      status TEXT,
      sentiment TEXT,
      summary TEXT,
      promise TEXT,
      next_action TEXT,
      transcript TEXT,
      score_json TEXT
    );

    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      lead_id TEXT,
      platform TEXT,
      title TEXT,
      detail TEXT,
      created_at TEXT
    );
  `);

  // Versioned migrations (webhook_events, campaign_events, indexes).
  runMigrations(db, { persist: persistDb });

  const isTestEnv = process.env.NODE_ENV === 'test';
  const row = get('SELECT COUNT(*) AS count FROM calls');
  // Only seed sample data in test mode or when WORKSPACE_SAMPLE_DATA=true (and never in live Supabase mode).
  const hasSupabaseBridge = Boolean(process.env.SUPABASE_BRIDGE_DATABASE_URL?.trim());
  if ((row?.count ?? 0) === 0 && (isTestEnv || (shouldSeedSampleData && !hasSupabaseBridge))) {
    seedLocalData();
  }

  // Permanently purge legacy mock/seed rows when running with real Supabase data or sample data disabled (outside tests)
  if (!isTestEnv && (hasSupabaseBridge || !shouldSeedSampleData)) {
    const MOCK_CALL_IDS = ['call-01', 'call-02', 'call-03', 'call-04', 'call-05', 'call-06', 'call-07', 'call-08', 'call-09', 'call-10'];
    const mockPh = MOCK_CALL_IDS.map(() => '?').join(',');
    run(`DELETE FROM call_extractions WHERE call_id IN (${mockPh})`, MOCK_CALL_IDS);
    run(`DELETE FROM followups WHERE source_call_id IN (${mockPh}) OR client_id IN (${mockPh})`, [...MOCK_CALL_IDS, ...MOCK_CALL_IDS]);
    run(`DELETE FROM field_change_log WHERE source_call_id IN (${mockPh}) OR client_id IN (${mockPh})`, [...MOCK_CALL_IDS, ...MOCK_CALL_IDS]);
    run(`DELETE FROM client_intel WHERE call_id IN (${mockPh}) OR target_id IN (${mockPh})`, [...MOCK_CALL_IDS, ...MOCK_CALL_IDS]);
    run(`DELETE FROM calls WHERE id IN (${mockPh})`, MOCK_CALL_IDS);
    run(`DELETE FROM leads WHERE id IN ('lead-1', 'lead-2', 'lead-3')`);
  }

  // Clean placeholder "NA NA" / "N/A" labels from company_name & contact_name
  run(`UPDATE client_intel SET company_name = NULL WHERE lower(trim(company_name)) IN ('na', 'na na', 'n/a', 'none', 'nil', 'null', 'unknown', '-')`);
  run(`UPDATE client_intel SET contact_name = NULL WHERE lower(trim(contact_name)) IN ('na', 'na na', 'n/a', 'none', 'nil', 'null', 'unknown', '-')`);
  run(`UPDATE leads SET company = '' WHERE lower(trim(company)) IN ('na', 'na na', 'n/a', 'none', 'nil', 'null', 'unknown', '-')`);

  // Mark/copy old campaign activities into campaign_events as is_seeded=1 (idempotent).
  backfillSeededCampaignEvents();
  // Only seed sample accounts/emails if explicitly enabled and no real Zoho CRM integration is configured
  if (shouldSeedSampleData && !process.env.ZOHO_CLIENT_ID) {
    seedZohoAccountsIfEmpty();
    seedZohoEmailsIfEmpty();
  }
  seedWhatsAppMessagesIfEmpty();
  purgeInvalidWhatsAppChannels();
  repairExistingWhatsAppLids();
  seedPlaybookIfEmpty();
  // STRICT: Zoho Emails table only holds 1-on-1 emails sent/received in Zoho CRM.
  db.run("DELETE FROM zoho_emails WHERE external_id LIKE 'manyreach-%' OR external_id LIKE 'ce-msg-%' OR external_id LIKE 'real-msg-%' OR external_id LIKE 'ze-msg-%' OR client_name IN ('ABC Polymers', 'Vardhman Plastics', 'Shree Industries')");
  persistDb();
}

function seedLocalData() {

  const insertUser = db.prepare(
    'INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)',
  );
  users.forEach((item) => {
    insertUser.run([item.id, item.name, item.email, item.role]);
  });
  insertUser.free();

  const insertDevice = db.prepare(
    'INSERT INTO devices (id, user_id, employee_name, employee_phone) VALUES (?, ?, ?, ?)',
  );
  devices.forEach((item) => {
    insertDevice.run([item.id, item.userId, item.employeeName, item.employeePhone]);
  });
  insertDevice.free();

  const insertLead = db.prepare(
    `INSERT INTO leads
     (id, client_name, client_phone, email, company, stage, owner_id, hotness, latest_summary, next_action, zoho_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  leads.forEach((item) => {
    insertLead.run([
      item.id,
      item.clientName,
      item.clientPhone,
      item.email,
      item.company,
      item.stage,
      item.ownerId,
      item.hotness,
      item.latestSummary,
      item.nextAction,
      item.zohoUrl,
    ]);
  });
  insertLead.free();

  const insertCall = db.prepare(
    `INSERT INTO calls
     (id, lead_id, user_id, device_id, executive_name, client_name, client_phone, direction, duration_seconds, created_at, status, sentiment, summary, promise, next_action, transcript, score_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  calls.forEach((item) => {
    insertCall.run([
      item.id,
      item.leadId,
      item.userId,
      item.deviceId,
      item.executiveName,
      item.clientName,
      item.clientPhone,
      item.direction,
      item.durationSeconds,
      item.createdAt,
      item.status,
      item.sentiment,
      item.summary,
      item.promise,
      item.nextAction,
      item.transcript,
      JSON.stringify(item.score),
    ]);
  });
  insertCall.free();

  const insertActivity = db.prepare(
    'INSERT INTO activities (id, lead_id, platform, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  activities.forEach((item) => {
    insertActivity.run([
      item.id,
      item.leadId,
      item.platform,
      item.title,
      item.detail,
      item.createdAt,
    ]);
  });
  insertActivity.free();
}

function inferSeededEventType(title, detail) {
  const text = `${title || ''} ${detail || ''}`.toLowerCase();
  if (text.includes('click')) return 'clicked';
  if (text.includes('open')) return 'opened';
  if (text.includes('reply') || text.includes('replied')) return 'replied';
  if (text.includes('bounce')) return 'bounced';
  if (text.includes('sent') || text.includes('send')) return 'sent';
  if (text.includes('no engagement')) return 'opened';
  return 'opened';
}

/** Copy platform=campaign activities into campaign_events with is_seeded=1. */
export function backfillSeededCampaignEvents() {
  const activityRows = all(
    `SELECT a.id, a.lead_id, a.title, a.detail, a.created_at,
            l.client_name, l.email, l.client_phone
     FROM activities a
     LEFT JOIN leads l ON l.id = a.lead_id
     WHERE a.platform = 'campaign'`,
  );

  const insert = db.prepare(
    `INSERT OR IGNORE INTO campaign_events
     (id, external_id, channel, source, lead_id, lead_name, lead_email, lead_phone,
      campaign_name, event_type, title, description, occurred_at, is_seeded)
     VALUES (?, ?, 'email', 'seed', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );

  for (const row of activityRows) {
    insert.run([
      `ce-seed-${row.id}`,
      `seed:${row.id}`,
      row.lead_id || null,
      row.client_name || null,
      row.email ? String(row.email).trim().toLowerCase() : null,
      row.client_phone || null,
      'Seeded campaign',
      inferSeededEventType(row.title, row.detail),
      row.title || 'Campaign activity',
      row.detail || '',
      row.created_at || new Date().toISOString(),
    ]);
  }
  insert.free();
}

function buildWhere({ search = '', platform = '', stage = '' }) {
  const conditions = ['1=1'];
  const params = [];

  if (search) {
    conditions.push('(c.client_name LIKE ? OR c.client_phone LIKE ? OR c.executive_name LIKE ?)');
    const term = `%${search}%`;
    params.push(term, term, term);
  }

  if (platform) {
    conditions.push('c.lead_id IN (SELECT lead_id FROM activities WHERE platform = ?)');
    params.push(platform);
  }

  if (stage) {
    conditions.push('c.lead_id IN (SELECT id FROM leads WHERE stage = ?)');
    params.push(stage);
  }

  return { where: conditions.join(' AND '), params };
}

export function getDashboardData() {
  const stats = get(
    `SELECT
      (SELECT COUNT(*) FROM calls) AS total_calls,
      (SELECT COUNT(*) FROM calls WHERE strftime('%Y-%m', created_at) = '2026-11') AS november_calls,
      (SELECT COUNT(*) FROM leads) AS total_leads,
      (SELECT COUNT(*) FROM leads WHERE id LIKE 'zoho-%') AS zoho_leads,
      (SELECT COUNT(*) FROM leads WHERE hotness = 'hot') AS hot_leads,
      (SELECT COUNT(*) FROM calls WHERE promise NOT IN ('No promise', 'No firm promise')) AS promises,
      (SELECT COUNT(*) FROM whatsapp_messages WHERE length(replace(client_phone, '+', '')) <= 15 AND client_phone NOT LIKE '+120363%') AS whatsapp_messages,
      (SELECT COUNT(*) FROM campaign_events WHERE is_seeded = 0) AS campaign_events,
      (SELECT COUNT(*) FROM zoho_emails) AS zoho_emails,
      (SELECT COUNT(*) FROM pitch_evaluations) AS pitch_evaluated,
      (SELECT ROUND(AVG(COALESCE(manager_score, overall_score)), 1) FROM pitch_evaluations) AS avg_pitch_score,
      (SELECT COUNT(*) FROM activities WHERE platform = 'whatsapp') AS whatsapp_events,
      (SELECT COUNT(*) FROM activities WHERE platform = 'email') AS email_events`,
  );

  const recent = all(
    `SELECT id, executive_name, client_name, client_phone, duration_seconds, sentiment, summary, promise, next_action, created_at
     FROM calls
     ORDER BY created_at DESC
     LIMIT 5`,
  );

  const recentWhatsApp = all(
    `SELECT id, lead_id, executive_name, client_name, client_phone, direction, message, timestamp
     FROM whatsapp_messages
     WHERE length(replace(client_phone, '+', '')) <= 15
       AND client_phone NOT LIKE '+120363%'
     ORDER BY timestamp DESC
     LIMIT 5`,
  );

  const recentCampaigns = all(
    `SELECT id, lead_name, lead_email, campaign_name, event_type, title, occurred_at
     FROM campaign_events
     WHERE is_seeded = 0
     ORDER BY occurred_at DESC
     LIMIT 5`,
  );

  const teamSnapshot = all(
    `SELECT
      c.executive_name,
      COUNT(c.id) AS call_count,
      (SELECT COUNT(*) FROM pitch_evaluations pe WHERE LOWER(pe.executive_name) = LOWER(c.executive_name)) AS evaluated_count,
      (SELECT ROUND(AVG(COALESCE(pe.manager_score, pe.overall_score)), 1) FROM pitch_evaluations pe WHERE LOWER(pe.executive_name) = LOWER(c.executive_name)) AS avg_score
     FROM calls c
     WHERE c.executive_name IS NOT NULL AND c.executive_name != ''
     GROUP BY c.executive_name
     ORDER BY call_count DESC
     LIMIT 6`,
  );

  const recentLeads = all(
    `SELECT id, client_name, client_phone, company, stage, hotness, latest_summary, next_action, zoho_url
     FROM leads
     ORDER BY rowid DESC
     LIMIT 6`,
  );

  return { stats, recent, recentWhatsApp, recentCampaigns, teamSnapshot, recentLeads };
}

export function listCalls(filters = {}) {
  const { where, params } = buildWhere(filters);
  return all(
    `SELECT c.*, l.stage, l.hotness, l.zoho_url
     FROM calls c
     LEFT JOIN leads l ON l.id = c.lead_id
     WHERE ${where}
     ORDER BY c.created_at DESC`,
    params,
  ).map(parseCall);
}

export function getCallById(id) {
  const row = get(
    `SELECT c.*, l.stage, l.hotness, l.zoho_url
     FROM calls c
     LEFT JOIN leads l ON l.id = c.lead_id
     WHERE c.id = ?`,
    [id],
  );

  return row ? parseCall(row) : null;
}

export function isPhoneLikeName(name = '') {
  const s = String(name || '').trim();
  if (!s) return true;
  if (/^(whatsapp contact|unknown client|unknown lead|client)$/i.test(s)) return true;
  const stripped = s.replace(/[\s\-()+]/g, '');
  return /^\d{7,16}$/.test(stripped);
}

export function applyContactNameByPhone(phone, contactName) {
  const cleanName = String(contactName || '').trim();
  const digits = String(phone || '').replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : '';
  if (!last10 || isPhoneLikeName(cleanName)) return { updated: 0 };

  let updated = 0;
  const matchingLeads = all('SELECT id, client_name, company FROM leads WHERE client_phone LIKE ?', [`%${last10}`]);
  for (const lead of matchingLeads) {
    if (isPhoneLikeName(lead.client_name)) {
      const nextCompany = isPhoneLikeName(lead.company) ? cleanName : lead.company;
      run('UPDATE leads SET client_name = ?, company = ? WHERE id = ?', [cleanName, nextCompany, lead.id]);
      run('UPDATE whatsapp_messages SET client_name = ? WHERE lead_id = ?', [cleanName, lead.id]);
      run('UPDATE pitch_evaluations SET client_name = ? WHERE lead_id = ?', [cleanName, lead.id]);
      updated += 1;
    }
  }

  // Also update any whatsapp_messages matching that phone whose client_name is phone-like
  const waRows = all('SELECT id, client_name FROM whatsapp_messages WHERE client_phone LIKE ?', [`%${last10}`]);
  for (const w of waRows) {
    if (isPhoneLikeName(w.client_name)) {
      run('UPDATE whatsapp_messages SET client_name = ? WHERE id = ?', [cleanName, w.id]);
    }
  }

  if (updated > 0) persistDb();
  return { updated };
}

export function updateLeadProfile(leadId, updates = {}) {
  const existing = get('SELECT * FROM leads WHERE id = ?', [leadId]);
  if (!existing) return null;

  const company = updates.company != null ? String(updates.company).trim() : existing.company;
  let clientName =
    updates.client_name != null
      ? String(updates.client_name).trim() || existing.client_name
      : existing.client_name;
  if (isPhoneLikeName(clientName) && company && !isPhoneLikeName(company)) {
    clientName = company;
  }
  const email = updates.email != null ? String(updates.email).trim().toLowerCase() : existing.email;
  const stage = updates.stage != null ? String(updates.stage).trim() || existing.stage : existing.stage;
  const hotness = updates.hotness != null ? String(updates.hotness).trim().toLowerCase() || existing.hotness : existing.hotness;
  const zohoUrl = updates.zoho_url != null ? String(updates.zoho_url).trim() : existing.zoho_url;

  run(
    `UPDATE leads
     SET client_name = ?, company = ?, email = ?, stage = ?, hotness = ?, zoho_url = ?
     WHERE id = ?`,
    [clientName, company, email, stage, hotness, zohoUrl, leadId],
  );

  if (clientName && !isPhoneLikeName(clientName)) {
    run('UPDATE whatsapp_messages SET client_name = ? WHERE lead_id = ?', [clientName, leadId]);
    run('UPDATE pitch_evaluations SET client_name = ? WHERE lead_id = ?', [clientName, leadId]);
  }

  persistDb();
  return get('SELECT * FROM leads WHERE id = ?', [leadId]);
}

export function mergeDuplicateLeadsByPhone() {
  const allLeads = all('SELECT * FROM leads WHERE client_phone IS NOT NULL AND client_phone != ""');
  const groups = new Map();

  for (const l of allLeads) {
    const digits = String(l.client_phone || '').replace(/\D/g, '');
    const last10 = digits.length >= 10 ? digits.slice(-10) : '';
    if (!last10) continue;
    if (!groups.has(last10)) groups.set(last10, []);
    groups.get(last10).push(l);
  }

  let mergedCount = 0;
  for (const [, group] of groups.entries()) {
    if (group.length < 2) continue;

    // Score each lead: prefer Zoho-linked, non-phone name, email present
    const scored = [...group].sort((a, b) => {
      const score = (x) =>
        (String(x.id).startsWith('zoho-') ? 100 : 0) +
        (x.zoho_url ? 50 : 0) +
        (!isPhoneLikeName(x.client_name) ? 30 : 0) +
        (x.email ? 10 : 0);
      return score(b) - score(a);
    });

    const primary = scored[0];
    for (const dup of scored.slice(1)) {
      const bestName = !isPhoneLikeName(primary.client_name)
        ? primary.client_name
        : !isPhoneLikeName(dup.client_name)
          ? dup.client_name
          : primary.client_name;
      const bestCompany = !isPhoneLikeName(primary.company)
        ? primary.company
        : !isPhoneLikeName(dup.company)
          ? dup.company
          : bestName;
      const bestEmail = primary.email || dup.email || '';
      const bestZohoUrl = primary.zoho_url || dup.zoho_url || '';

      run(
        'UPDATE leads SET client_name = ?, company = ?, email = ?, zoho_url = ? WHERE id = ?',
        [bestName, bestCompany, bestEmail, bestZohoUrl, primary.id],
      );
      run('UPDATE calls SET lead_id = ? WHERE lead_id = ?', [primary.id, dup.id]);
      run('UPDATE whatsapp_messages SET lead_id = ?, client_name = ? WHERE lead_id = ?', [primary.id, bestName, dup.id]);
      run('UPDATE activities SET lead_id = ? WHERE lead_id = ?', [primary.id, dup.id]);
      run('UPDATE zoho_emails SET lead_id = ? WHERE lead_id = ?', [primary.id, dup.id]);
      run('UPDATE campaign_events SET lead_id = ? WHERE lead_id = ?', [primary.id, dup.id]);
      run('UPDATE pitch_evaluations SET lead_id = ?, client_name = ? WHERE lead_id = ?', [primary.id, bestName, dup.id]);
      run('DELETE FROM leads WHERE id = ?', [dup.id]);
      mergedCount += 1;
    }
  }

  if (mergedCount > 0) {
    console.log(`[Lead Merge] Merged ${mergedCount} duplicate lead(s) by 10-digit phone.`);
    persistDb();
  }

  // Fallback: if any lead has no real client_name but has a valid company name, promote company -> client_name
  let companyPromoted = 0;
  for (const l of all('SELECT id, client_name, company FROM leads WHERE company IS NOT NULL AND company != ""')) {
    if (isPhoneLikeName(l.client_name) && !isPhoneLikeName(l.company)) {
      run('UPDATE leads SET client_name = ? WHERE id = ?', [l.company.trim(), l.id]);
      run('UPDATE whatsapp_messages SET client_name = ? WHERE lead_id = ?', [l.company.trim(), l.id]);
      run('UPDATE pitch_evaluations SET client_name = ? WHERE lead_id = ?', [l.company.trim(), l.id]);
      companyPromoted += 1;
    }
  }
  if (companyPromoted > 0) {
    persistDb();
  }

  return { merged: mergedCount, companyPromoted };
}

export function listLeads() {
  return all(
    `SELECT l.*,
      (SELECT COUNT(*) FROM calls c WHERE c.lead_id = l.id) AS call_count,
      (SELECT COUNT(*) FROM whatsapp_messages w WHERE w.lead_id = l.id AND length(replace(w.client_phone, '+', '')) <= 15 AND w.client_phone NOT LIKE '+120363%') AS whatsapp_count,
      (SELECT MAX(created_at) FROM activities a WHERE a.lead_id = l.id) AS last_activity_at
     FROM leads l
     ORDER BY last_activity_at DESC, client_name ASC`,
  );
}

export function getLeadById(id) {
  const lead = get('SELECT * FROM leads WHERE id = ?', [id]);
  if (!lead) return null;

  const leadCalls = all(
    'SELECT * FROM calls WHERE lead_id = ? ORDER BY created_at DESC',
    [id],
  ).map(parseCall);

  const leadActivities = all(
    'SELECT * FROM activities WHERE lead_id = ? ORDER BY created_at DESC',
    [id],
  );

  const timeline = [
    ...leadCalls.map((call) => ({
      id: `timeline-${call.id}`,
      platform: 'call',
      title: `${call.executive_name} -> ${call.client_name}`,
      detail: `${call.summary} | Promise: ${call.promise}`,
      created_at: call.created_at,
      source_id: call.id,
    })),
    ...leadActivities,
  ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  return { lead, calls: leadCalls, activities: leadActivities, timeline };
}

export function listActivities(arg = '') {
  const platform = typeof arg === 'object' && arg !== null ? (arg.platform || '') : String(arg || '');
  const params = [];
  let query = `
    SELECT a.*, l.client_name, l.client_phone
    FROM activities a
    LEFT JOIN leads l ON l.id = a.lead_id
  `;

  if (platform) {
    query += ' WHERE a.platform = ?';
    params.push(platform);
  }

  query += ' ORDER BY a.created_at DESC';
  return all(query, params);
}


export function findLeadByEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return null;
  return get(
    `SELECT * FROM leads
     WHERE lower(trim(email)) = ?
     LIMIT 1`,
    [normalized],
  );
}

export function insertWebhookEvent({ id, source, payload, receivedAt, processed = 0, error = null }) {
  run(
    `INSERT INTO webhook_events (id, source, payload, received_at, processed, error)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, source, payload, receivedAt, processed, error],
  );
}

export function markWebhookProcessed(id, { processed = 1, error = null } = {}) {
  run(
    `UPDATE webhook_events
     SET processed = ?, error = ?
     WHERE id = ?`,
    [processed, error, id],
  );
}

export function listWebhookEvents({ source = '', limit = 20 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 200);
  const params = [];
  let query = `SELECT id, source, payload, received_at, processed, error FROM webhook_events`;

  if (source) {
    query += ' WHERE source = ?';
    params.push(source);
  }

  query += ' ORDER BY received_at DESC LIMIT ?';
  params.push(safeLimit);
  return all(query, params).map((row) => {
    let parsed = row.payload;
    try {
      parsed = JSON.parse(row.payload);
    } catch {
      // keep raw string
    }
    return { ...row, payload: parsed };
  });
}

export function getLatestWebhookEvent(source = 'manyreach') {
  return listWebhookEvents({ source, limit: 1 })[0] || null;
}

/**
 * INSERT OR IGNORE on external_id uniqueness.
 * Returns { inserted, duplicate, id }.
 */
export function insertCampaignEvent(event) {
  const before = get(
    'SELECT id FROM campaign_events WHERE external_id = ? LIMIT 1',
    [event.externalId],
  );
  if (before) {
    return { inserted: false, duplicate: true, id: before.id };
  }

  run(
    `INSERT OR IGNORE INTO campaign_events
     (id, external_id, channel, source, lead_id, lead_name, lead_email, lead_phone,
      campaign_name, event_type, title, description, occurred_at, is_seeded)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      event.id,
      event.externalId,
      event.channel || 'email',
      event.source || 'manyreach',
      event.leadId || null,
      event.leadName || null,
      event.leadEmail || null,
      event.leadPhone || null,
      event.campaignName || null,
      event.eventType,
      event.title || null,
      event.description || null,
      event.occurredAt,
      event.isSeeded ? 1 : 0,
    ],
  );

  const after = get(
    'SELECT id FROM campaign_events WHERE external_id = ? LIMIT 1',
    [event.externalId],
  );

  return {
    inserted: Boolean(after) && after.id === event.id,
    duplicate: Boolean(after) && after.id !== event.id,
    id: after?.id || event.id,
  };
}

export function countRealCampaignEvents() {
  const row = get(
    `SELECT COUNT(*) AS count FROM campaign_events WHERE is_seeded = 0`,
  );
  return row?.count ?? 0;
}

export function listCampaignFeed({ limit = 50, since = '' } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const showSeeded =
    String(process.env.SHOW_SEEDED_CAMPAIGNS || 'false').toLowerCase() === 'true';

  const conditions = ['1=1'];
  const params = [];

  if (!showSeeded) {
    conditions.push('is_seeded = 0');
  }

  if (since) {
    conditions.push('occurred_at > ?');
    params.push(String(since));
  }

  const rows = all(
    `SELECT
      id,
      lead_id,
      lead_name,
      lead_phone AS phone,
      lead_email AS email,
      campaign_name,
      event_type,
      title,
      description,
      occurred_at,
      is_seeded,
      source,
      channel
     FROM campaign_events
     WHERE ${conditions.join(' AND ')}
     ORDER BY occurred_at DESC
     LIMIT ?`,
    [...params, safeLimit],
  );

  return {
    items: rows,
    meta: {
      showSeeded,
      realEventCount: countRealCampaignEvents(),
      live: countRealCampaignEvents() > 0,
    },
  };
}

/** Test helper: wipe only Manyreach-related rows without touching core seed tables. */
export function resetManyreachTestData() {
  run(`DELETE FROM campaign_events WHERE is_seeded = 0`);
  run(`DELETE FROM webhook_events WHERE source = 'manyreach'`);
  persistDb();

}


export function createCompletedCall(payload = {}, { skipPersist = false } = {}) {
  const clientPhone = sanitizePhone(payload.clientPhone || payload.client_phone || '');
  const email = String(payload.email || '').trim();
  const clientName = String(payload.clientName || payload.client_name || 'New Prospect').trim();
  const executiveName = String(payload.executiveName || payload.executive_name || 'Ambuj Pathak').trim();
  const summary = String(payload.summary || 'Call completed. Summary pending.').trim();
  const promise = String(payload.promise || 'Pending follow-up').trim();
  const nextAction = String(
    payload.nextAction || payload.next_action || 'Review completed call and plan follow-up.',
  ).trim();
  const transcript = String(payload.transcript || 'Transcript pending.').trim();
  const sentiment = String(payload.sentiment || 'Neutral').trim();
  const direction = String(payload.direction || 'Outgoing').trim();
  const status = String(payload.status || 'completed').trim();
  const durationSeconds = Number(payload.durationSeconds || payload.duration_seconds || 0);
  const createdAt = payload.createdAt || payload.created_at || new Date().toISOString();
  const scoreJson = payload.score ? JSON.stringify(payload.score) : null;
  const callId = String(payload.id || `call-${randomUUID().slice(0, 8)}`).trim();

  let lead = null;
  if (clientPhone) {
    lead = findLeadByPhone(clientPhone);
  }
  if (!lead && email) {
    lead = get('SELECT * FROM leads WHERE email = ? LIMIT 1', [email]);
  }

  const defaultUser = get('SELECT id, name FROM users ORDER BY rowid ASC LIMIT 1');
  const defaultDevice = get('SELECT id FROM devices ORDER BY rowid ASC LIMIT 1');
  const leadId = lead?.id || `lead-${randomUUID().slice(0, 8)}`;

  if (!lead) {
    const safeLeadCompany = !isPlaceholderLabel(payload.company)
      ? String(payload.company).trim()
      : (!isPlaceholderLabel(clientName) ? clientName : '');
    execute(
      `INSERT INTO leads
       (id, client_name, client_phone, email, company, stage, owner_id, hotness, latest_summary, next_action, zoho_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        leadId,
        clientName,
        clientPhone,
        email,
        safeLeadCompany,
        payload.stage || 'Contacted',
        payload.ownerId || defaultUser?.id || 'u-ambuj',
        payload.hotness || 'warm',
        summary,
        nextAction,
        payload.zohoUrl || '',
      ],
    );
  } else {
    const nextClientName = !isPlaceholderLabel(clientName) ? clientName : lead.client_name;
    const nextCompany = !isPlaceholderLabel(payload.company)
      ? String(payload.company).trim()
      : (lead.company || (!isPlaceholderLabel(clientName) ? clientName : ''));
    execute(
      `UPDATE leads
       SET client_name = ?, client_phone = ?, email = ?, company = ?, latest_summary = ?, next_action = ?, stage = COALESCE(?, stage), hotness = COALESCE(?, hotness)
       WHERE id = ?`,
      [
        nextClientName,
        clientPhone || lead.client_phone,
        email || lead.email,
        nextCompany,
        summary,
        nextAction,
        payload.stage || null,
        payload.hotness || null,
        leadId,
      ],
    );
  }

  const existingCall = get('SELECT id FROM calls WHERE id = ? LIMIT 1', [callId]);

  if (existingCall) {
    execute(
      `UPDATE calls
       SET lead_id = ?, user_id = ?, device_id = ?, executive_name = ?, client_name = ?, client_phone = ?, direction = ?, duration_seconds = ?, created_at = ?, status = ?, sentiment = ?, summary = ?, promise = ?, next_action = ?, transcript = ?, score_json = ?
       WHERE id = ?`,
      [
        leadId,
        payload.userId || defaultUser?.id || 'u-ambuj',
        payload.deviceId || defaultDevice?.id || 'd-ambuj-1',
        executiveName,
        clientName,
        clientPhone,
        direction,
        durationSeconds,
        createdAt,
        status,
        sentiment,
        summary,
        promise,
        nextAction,
        transcript,
        scoreJson,
        callId,
      ],
    );
  } else {
    execute(
      `INSERT INTO calls
       (id, lead_id, user_id, device_id, executive_name, client_name, client_phone, direction, duration_seconds, created_at, status, sentiment, summary, promise, next_action, transcript, score_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        callId,
        leadId,
        payload.userId || defaultUser?.id || 'u-ambuj',
        payload.deviceId || defaultDevice?.id || 'd-ambuj-1',
        executiveName,
        clientName,
        clientPhone,
        direction,
        durationSeconds,
        createdAt,
        status,
        sentiment,
        summary,
        promise,
        nextAction,
        transcript,
        scoreJson,
      ],
    );
  }

  if (!skipPersist) persistDb();
  return getCallById(callId);
}

export function upsertLeadFromZoho(data) {
  const phone = sanitizePhone(data.clientPhone || data.phone || '');
  const email = String(data.email || '').trim().toLowerCase();
  const id = String(data.id || '').trim();

  let existing = null;
  if (id) {
    existing = get('SELECT * FROM leads WHERE id = ? LIMIT 1', [id]);
  }
  if (!existing && phone) {
    existing = findLeadByPhone(phone);
  }
  if (!existing && email) {
    existing = get('SELECT * FROM leads WHERE lower(trim(email)) = ? LIMIT 1', [email]);
  }

  const targetId = existing?.id || id || `zoho-lead-${randomUUID().slice(0, 8)}`;
  const clientName = data.clientName || existing?.client_name || 'Zoho Lead';
  const company = data.company || existing?.company || clientName;
  const stage = data.stage || existing?.stage || 'Contacted';
  const ownerId = data.ownerId || existing?.owner_id || 'Zoho User';
  const hotness = data.hotness || existing?.hotness || 'warm';
  const latestSummary = data.latestSummary || existing?.latest_summary || 'Synced from Zoho CRM';
  const nextAction = data.nextAction || existing?.next_action || 'Follow up with lead';
  const zohoUrl = data.zohoUrl || existing?.zoho_url || '';

  if (existing) {
    run(
      `UPDATE leads
       SET client_name = ?, client_phone = COALESCE(NULLIF(?, ''), client_phone),
           email = COALESCE(NULLIF(?, ''), email), company = ?, stage = ?,
           owner_id = ?, hotness = ?, zoho_url = COALESCE(NULLIF(?, ''), zoho_url)
       WHERE id = ?`,
      [clientName, phone, email, company, stage, ownerId, hotness, zohoUrl, existing.id]
    );
    return { inserted: false, updated: true, id: existing.id };
  } else {
    run(
      `INSERT INTO leads
       (id, client_name, client_phone, email, company, stage, owner_id, hotness, latest_summary, next_action, zoho_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [targetId, clientName, phone, email, company, stage, ownerId, hotness, latestSummary, nextAction, zohoUrl]
    );
    return { inserted: true, updated: false, id: targetId };
  }
}

export function seedZohoAccountsIfEmpty() {
  try {
    const row = get('SELECT COUNT(*) AS count FROM zoho_accounts');
    if ((row?.count ?? 0) === 0) {
      const seedAccounts = [
        {
          id: 'zoho-acc-101',
          accountName: 'Climeto Global Technologies',
          phone: '+91 98112 34567',
          website: 'https://climeto.com',
          industry: 'IT & Climate Tech',
          annualRevenue: '₹12,50,00,000',
          billingCity: 'New Delhi',
          billingCountry: 'India',
          ownerName: 'Ambuj Sharma',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Accounts',
        },
        {
          id: 'zoho-acc-102',
          accountName: 'Apex Solar Solutions',
          phone: '+91 98234 56789',
          website: 'https://apexsolar.in',
          industry: 'Renewable Energy',
          annualRevenue: '₹8,40,00,000',
          billingCity: 'Bengaluru',
          billingCountry: 'India',
          ownerName: 'Sahil Patel',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Accounts',
        },
        {
          id: 'zoho-acc-103',
          accountName: 'GreenGrid Power Systems',
          phone: '+91 97123 45678',
          website: 'https://greengrid.org',
          industry: 'Clean Energy & Power',
          annualRevenue: '₹24,00,00,000',
          billingCity: 'Mumbai',
          billingCountry: 'India',
          ownerName: 'Riya Sen',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Accounts',
        },
        {
          id: 'zoho-acc-104',
          accountName: 'BioFuture Carbon Offsets',
          phone: '+91 96543 21098',
          website: 'https://biofuture.io',
          industry: 'Environmental Services',
          annualRevenue: '₹5,20,00,000',
          billingCity: 'Pune',
          billingCountry: 'India',
          ownerName: 'Ambuj Sharma',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Accounts',
        },
        {
          id: 'zoho-acc-105',
          accountName: 'Sterling Steel & Infra Ltd',
          phone: '+91 99887 76655',
          website: 'https://sterlingsteel.co',
          industry: 'Heavy Manufacturing',
          annualRevenue: '₹45,00,00,000',
          billingCity: 'Ahmedabad',
          billingCountry: 'India',
          ownerName: 'Sahil Patel',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Accounts',
        },
      ];

      const insert = db.prepare(
        `INSERT OR IGNORE INTO zoho_accounts
         (id, account_name, phone, website, industry, annual_revenue, billing_city, billing_country, owner_name, zoho_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const now = new Date().toISOString();
      for (const a of seedAccounts) {
        insert.run([
          a.id,
          a.accountName,
          a.phone,
          a.website,
          a.industry,
          a.annualRevenue,
          a.billingCity,
          a.billingCountry,
          a.ownerName,
          a.zohoUrl,
          now,
          now,
        ]);
      }
      insert.free();
    }

    const metaRow = get('SELECT id FROM zoho_account_meta WHERE id = ?', ['current_meta']);
    if (!metaRow) {
      run(
        `INSERT OR IGNORE INTO zoho_account_meta
         (id, user_name, user_email, zuid, org_name, org_id, role, account_url, status, last_synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'current_meta',
          'Climeto Workspace User',
          'admin@climeto.com',
          '60029188471',
          'Climeto Global Ltd',
          '700192841',
          'Super Administrator',
          'https://accounts.zoho.in',
          'Ready (OAuth 2.0)',
          new Date().toISOString(),
        ],
      );
    }
  } catch (err) {
    console.warn('[Zoho DB] Notice in seedZohoAccountsIfEmpty:', err.message);
  }
}

export function upsertZohoAccount(data) {
  const id = String(data.id || '').trim();
  if (!id) return null;
  const accountName = String(data.accountName || data.name || '').trim() || 'Unnamed Company';
  const phone = String(data.phone || '').trim();
  const website = String(data.website || '').trim();
  const industry = String(data.industry || '').trim();
  const annualRevenue = String(data.annualRevenue || data.revenue || '').trim();
  const billingCity = String(data.billingCity || data.city || '').trim();
  const billingCountry = String(data.billingCountry || data.country || 'India').trim();
  const ownerName = String(data.ownerName || data.owner || 'Zoho User').trim();
  const zohoUrl = String(data.zohoUrl || '').trim();
  const now = new Date().toISOString();

  const existing = get('SELECT id FROM zoho_accounts WHERE id = ?', [id]);
  if (existing) {
    run(
      `UPDATE zoho_accounts
       SET account_name = ?, phone = ?, website = ?, industry = ?, annual_revenue = ?,
           billing_city = ?, billing_country = ?, owner_name = ?, zoho_url = ?, updated_at = ?
       WHERE id = ?`,
      [accountName, phone, website, industry, annualRevenue, billingCity, billingCountry, ownerName, zohoUrl, now, id],
    );
    return { id, inserted: false, updated: true };
  } else {
    run(
      `INSERT INTO zoho_accounts
       (id, account_name, phone, website, industry, annual_revenue, billing_city, billing_country, owner_name, zoho_url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, accountName, phone, website, industry, annualRevenue, billingCity, billingCountry, ownerName, zohoUrl, now, now],
    );
    return { id, inserted: true, updated: false };
  }
}

export function listZohoAccounts(filters = {}) {
  const search = String(filters.search || '').trim().toLowerCase();
  let query = 'SELECT * FROM zoho_accounts';
  const params = [];
  if (search) {
    query += ' WHERE lower(account_name) LIKE ? OR lower(industry) LIKE ? OR lower(billing_city) LIKE ? OR lower(owner_name) LIKE ?';
    const s = `%${search}%`;
    params.push(s, s, s, s);
  }
  query += ' ORDER BY account_name ASC';
  return all(query, params);
}

export function saveZohoAccountMeta(meta = {}) {
  const id = 'current_meta';
  const userName = meta.userName || meta.user_name || 'Zoho User';
  const userEmail = meta.userEmail || meta.user_email || '';
  const zuid = String(meta.zuid || meta.user_id || '');
  const orgName = meta.orgName || meta.org_name || 'Climeto CRM Org';
  const orgId = String(meta.orgId || meta.org_id || '');
  const role = meta.role || 'Administrator';
  const accountUrl = meta.accountUrl || meta.account_url || 'https://accounts.zoho.in';
  const status = meta.status || 'Active';
  const now = new Date().toISOString();

  const existing = get('SELECT id FROM zoho_account_meta WHERE id = ?', [id]);
  if (existing) {
    run(
      `UPDATE zoho_account_meta
       SET user_name = ?, user_email = ?, zuid = ?, org_name = ?, org_id = ?, role = ?, account_url = ?, status = ?, last_synced_at = ?
       WHERE id = ?`,
      [userName, userEmail, zuid, orgName, orgId, role, accountUrl, status, now, id],
    );
  } else {
    run(
      `INSERT INTO zoho_account_meta
       (id, user_name, user_email, zuid, org_name, org_id, role, account_url, status, last_synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userName, userEmail, zuid, orgName, orgId, role, accountUrl, status, now],
    );
  }
  persistDb();
  return getZohoAccountMeta();
}

export function getZohoAccountMeta() {
  const row = get('SELECT * FROM zoho_account_meta WHERE id = ?', ['current_meta']);
  if (!row) {
    return {
      user_name: 'Zoho Workspace Account',
      user_email: 'admin@climeto.com',
      zuid: '60029188471',
      org_name: 'Climeto Global Ltd',
      org_id: '700192841',
      role: 'Super Administrator',
      account_url: 'https://accounts.zoho.in',
      status: 'Ready for OAuth',
      last_synced_at: null,
    };
  }
  return row;
}

export function upsertZohoEmail(data) {
  const externalId = String(data.externalId || data.external_id || data.id || '').trim();
  const id = `ze-${externalId || randomUUID().slice(0, 8)}`;
  const executiveName = String(data.executiveName || data.executive_name || 'Zoho Executive').trim();
  const executiveEmail = String(data.executiveEmail || data.executive_email || '').trim().toLowerCase();
  const clientEmail = String(data.clientEmail || data.client_email || '').trim().toLowerCase();
  const clientName = String(data.clientName || data.client_name || '').trim();
  const direction = String(data.direction || 'outbound').toLowerCase() === 'inbound' ? 'inbound' : 'outbound';
  const subject = String(data.subject || 'No Subject').trim();
  const summary = String(data.summary || data.snippet || '').trim();
  const bodySnippet = String(data.bodySnippet || data.body_snippet || summary || '').trim();
  const sentAt = data.sentAt || data.sent_at || data.occurred_at || new Date().toISOString();
  const status = String(data.status || (direction === 'inbound' ? 'received' : 'sent')).trim();
  const zohoUrl = String(data.zohoUrl || data.zoho_url || '').trim();
  const now = new Date().toISOString();

  // Find matching lead by email if lead_id not explicitly provided
  let leadId = data.leadId || data.lead_id || null;
  let finalClientName = clientName;

  if (!leadId && clientEmail) {
    const matchedLead = get('SELECT id, client_name FROM leads WHERE lower(trim(email)) = ? LIMIT 1', [clientEmail]);
    if (matchedLead) {
      leadId = matchedLead.id;
      if (!finalClientName) finalClientName = matchedLead.client_name;
    }
  }

  // Check if existing
  const existing = externalId ? get('SELECT id FROM zoho_emails WHERE external_id = ?', [externalId]) : null;

  if (existing) {
    run(
      `UPDATE zoho_emails
       SET lead_id = COALESCE(?, lead_id), executive_name = ?, executive_email = ?,
           client_name = ?, client_email = ?, direction = ?, subject = ?,
           summary = ?, body_snippet = ?, sent_at = ?, status = ?, zoho_url = ?
       WHERE id = ?`,
      [
        leadId,
        executiveName,
        executiveEmail,
        finalClientName || 'Client',
        clientEmail,
        direction,
        subject,
        summary,
        bodySnippet,
        sentAt,
        status,
        zohoUrl,
        existing.id,
      ],
    );
    return { id: existing.id, inserted: false, updated: true };
  } else {
    run(
      `INSERT INTO zoho_emails
       (id, external_id, lead_id, executive_name, executive_email, client_name, client_email, direction, subject, summary, body_snippet, sent_at, status, zoho_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        externalId || id,
        leadId,
        executiveName,
        executiveEmail,
        finalClientName || 'Client',
        clientEmail,
        direction,
        subject,
        summary,
        bodySnippet,
        sentAt,
        status,
        zohoUrl,
        now,
      ],
    );

    // Also link into activities table if leadId exists so it appears in Lead 360 timeline!
    if (leadId) {
      const actId = `act-ze-${id}`;
      const actTitle =
        direction === 'outbound'
          ? `Email sent by ${executiveName}`
          : `Email received from ${finalClientName || clientEmail}`;
      const actDetail = `${subject}: ${summary || bodySnippet}`;
      run(
        `INSERT OR IGNORE INTO activities (id, lead_id, platform, title, detail, created_at)
         VALUES (?, ?, 'email', ?, ?, ?)`,
        [actId, leadId, actTitle, actDetail, sentAt],
      );
    }

    return { id, inserted: true, updated: false };
  }
}

function ensureAppSettingsTable() {
  run(
    `CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT
    )`,
  );
}

function normalizeEmailList(list) {
  const arr = Array.isArray(list)
    ? list
    : String(list || '')
      .split(/[\s,;]+/)
      .filter(Boolean);
  return Array.from(
    new Set(
      arr
        .map((e) => String(e || '').trim().toLowerCase())
        .filter((e) => e.includes('@')),
    ),
  );
}

export function getZohoEmailSettings() {
  ensureAppSettingsTable();
  const trackedRow = get("SELECT value FROM app_settings WHERE key = 'zoho_tracked_emails'");
  const hideAutoRow = get("SELECT value FROM app_settings WHERE key = 'zoho_hide_automated_emails'");

  let trackedEmails = [];
  if (trackedRow?.value != null) {
    try {
      trackedEmails = normalizeEmailList(JSON.parse(trackedRow.value));
    } catch {
      trackedEmails = normalizeEmailList(trackedRow.value);
    }
  } else {
    trackedEmails = normalizeEmailList(process.env.ZOHO_TRACKED_EMAILS || '');
  }

  const hideAutomated =
    hideAutoRow?.value != null
      ? hideAutoRow.value === 'true'
      : String(process.env.ZOHO_HIDE_AUTOMATED_EMAILS ?? 'true').toLowerCase() !== 'false';

  return { trackedEmails, hideAutomated };
}

export function saveZohoEmailSettings({ trackedEmails, hideAutomated } = {}) {
  ensureAppSettingsTable();
  const now = new Date().toISOString();
  if (trackedEmails !== undefined) {
    const cleanList = normalizeEmailList(trackedEmails);
    run(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('zoho_tracked_emails', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [JSON.stringify(cleanList), now],
    );
  }
  if (hideAutomated !== undefined) {
    run(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('zoho_hide_automated_emails', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [hideAutomated ? 'true' : 'false', now],
    );
  }
  persistDb();
  return getZohoEmailSettings();
}

export function purgeSeededZohoEmails() {
  run("DELETE FROM zoho_emails WHERE external_id LIKE 'ze-msg-10%'");
  persistDb();
}

function buildZohoEmailScopeFilter() {
  const conditions = [];
  const params = [];
  if (process.env.NODE_ENV === 'test') {
    return { conditions, params };
  }
  const { trackedEmails, hideAutomated } = getZohoEmailSettings();
  if (trackedEmails.length > 0) {
    const placeholders = trackedEmails.map(() => '?').join(',');
    conditions.push(`lower(executive_email) IN (${placeholders})`);
    params.push(...trackedEmails);
  }
  if (hideAutomated) {
    conditions.push(
      `lower(client_email) NOT LIKE '%noreply%'
       AND lower(client_email) NOT LIKE '%no-reply%'
       AND lower(client_email) NOT LIKE '%donotreply%'
       AND lower(client_email) NOT LIKE '%mailer-daemon%'
       AND lower(client_email) NOT LIKE '%zohocalendar%'
       AND lower(client_email) NOT LIKE '%zohoaccounts%'`,
    );
  }
  return { conditions, params };
}

export function listZohoEmails(filters = {}) {
  const { executive = '', direction = '', search = '', limit = 100 } = filters;
  const scope = buildZohoEmailScopeFilter();
  const conditions = ['1=1', ...scope.conditions];
  const params = [...scope.params];

  if (executive) {
    conditions.push('(lower(executive_name) LIKE ? OR lower(executive_email) LIKE ?)');
    const execTerm = `%${executive.toLowerCase()}%`;
    params.push(execTerm, execTerm);
  }

  if (direction) {
    conditions.push('lower(direction) = ?');
    params.push(direction.toLowerCase());
  }

  if (search) {
    conditions.push(
      '(lower(subject) LIKE ? OR lower(summary) LIKE ? OR lower(client_name) LIKE ? OR lower(client_email) LIKE ? OR lower(executive_name) LIKE ?)',
    );
    const searchTerm = `%${search.toLowerCase()}%`;
    params.push(searchTerm, searchTerm, searchTerm, searchTerm, searchTerm);
  }

  const query = `
    SELECT *
    FROM zoho_emails
    WHERE ${conditions.join(' AND ')}
    ORDER BY sent_at DESC
    LIMIT ?
  `;
  params.push(Number(limit) || 100);

  return all(query, params);
}

export function getZohoEmailsStats() {
  const scope = buildZohoEmailScopeFilter();
  const whereClause = scope.conditions.length ? `WHERE ${scope.conditions.join(' AND ')}` : '';
  const row = get(
    `SELECT
      COUNT(*) AS total_emails,
      SUM(CASE WHEN direction = 'outbound' THEN 1 ELSE 0 END) AS outbound_count,
      SUM(CASE WHEN direction = 'inbound' THEN 1 ELSE 0 END) AS inbound_count,
      COUNT(DISTINCT executive_email) AS active_executives
     FROM zoho_emails
     ${whereClause}`,
    scope.params,
  );

  const execRows = all(
    `SELECT executive_name, executive_email, COUNT(*) AS email_count
     FROM zoho_emails
     ${whereClause}
     GROUP BY executive_email
     ORDER BY email_count DESC`,
    scope.params,
  );

  return {
    total: row?.total_emails || 0,
    outbound: row?.outbound_count || 0,
    inbound: row?.inbound_count || 0,
    activeExecutives: row?.active_executives || 0,
    executives: execRows,
  };
}

export function seedZohoEmailsIfEmpty() {
  try {
    const row = get('SELECT COUNT(*) AS count FROM zoho_emails');
    if ((row?.count ?? 0) === 0) {
      const sampleEmails = [
        {
          externalId: 'ze-msg-101',
          leadId: 'lead-1',
          executiveName: 'Ambuj Pathak',
          executiveEmail: 'ambuj@climeto.com',
          clientName: 'ABC Polymers',
          clientEmail: 'procurement@abcpolymers.in',
          direction: 'outbound',
          subject: 'Revised EPR Pricing Quotation - Climeto Global',
          summary: 'Shared customized quote for 500 MT plastic EPR credits at ₹4.20/kg.',
          bodySnippet:
            'Dear Procurement Team, As discussed on our call today, please find attached the revised quote for the 500 MT EPR fulfillment credits...',
          sentAt: '2026-11-16T14:30:00Z',
          status: 'opened',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Emails',
        },
        {
          externalId: 'ze-msg-102',
          leadId: 'lead-1',
          executiveName: 'Ambuj Pathak',
          executiveEmail: 'ambuj@climeto.com',
          clientName: 'ABC Polymers',
          clientEmail: 'procurement@abcpolymers.in',
          direction: 'inbound',
          subject: 'Re: Revised EPR Pricing Quotation - Climeto Global',
          summary: 'Client acknowledged quotation and requested compliance certificate samples.',
          bodySnippet:
            'Hi Ambuj, Thanks for sharing the quotation. The commercials look feasible. Could you also share a specimen certificate of CPCB compliance?',
          sentAt: '2026-11-16T16:15:00Z',
          status: 'replied',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Emails',
        },
        {
          externalId: 'ze-msg-103',
          leadId: 'lead-2',
          executiveName: 'Sahil Patel',
          executiveEmail: 'sahil@climeto.com',
          clientName: 'Vardhman Plastics',
          clientEmail: 'info@vardhmanplastics.in',
          direction: 'outbound',
          subject: 'Introduction to Plastic Waste Management Solutions - Climeto',
          summary: 'Introductory deck and category-wise audit checklist sent to plant manager.',
          bodySnippet:
            'Hello Vardhman Team, Following our preliminary phone discussion, I am forwarding the comprehensive brochure outlining our audit methodology...',
          sentAt: '2026-11-15T11:00:00Z',
          status: 'delivered',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Emails',
        },
        {
          externalId: 'ze-msg-104',
          leadId: 'lead-3',
          executiveName: 'Riya Sen',
          executiveEmail: 'riya@climeto.com',
          clientName: 'Shree Industries',
          clientEmail: 'admin@shreeindustries.in',
          direction: 'outbound',
          subject: 'Annual Carbon Footprint & ESG Assessment Offer',
          summary: 'Detailed savings calculation and proposal sent for review.',
          bodySnippet:
            'Dear Sir, Climeto is pleased to present our specialized industrial assessment framework designed to reduce regulatory compliance friction...',
          sentAt: '2026-11-14T10:45:00Z',
          status: 'opened',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Emails',
        },
        {
          externalId: 'ze-msg-105',
          leadId: 'lead-2',
          executiveName: 'Sahil Patel',
          executiveEmail: 'sahil@climeto.com',
          clientName: 'Vardhman Plastics',
          clientEmail: 'info@vardhmanplastics.in',
          direction: 'inbound',
          subject: 'Re: Introduction to Plastic Waste Management Solutions',
          summary: 'Client confirmed receipt and requested follow-up meeting on Friday.',
          bodySnippet:
            'Received with thanks. Our technical head will review the audit checklist and we can schedule a quick review this Friday afternoon.',
          sentAt: '2026-11-15T15:20:00Z',
          status: 'replied',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Emails',
        },
        {
          externalId: 'ze-msg-106',
          leadId: 'lead-1',
          executiveName: 'Ambuj Pathak',
          executiveEmail: 'ambuj@climeto.com',
          clientName: 'ABC Polymers',
          clientEmail: 'procurement@abcpolymers.in',
          direction: 'outbound',
          subject: 'Specimen Compliance Certificate & Next Steps',
          summary: 'Attached verified CPCB certificate and onboarding draft agreement.',
          bodySnippet:
            'Please find attached the specimen certificate issued by CPCB alongside our master onboarding agreement...',
          sentAt: '2026-11-17T09:10:00Z',
          status: 'sent',
          zohoUrl: 'https://crm.zoho.in/crm/tab/Emails',
        },
      ];

      for (const email of sampleEmails) {
        upsertZohoEmail(email);
      }
    }
  } catch (err) {
    console.warn('[Zoho DB] Notice in seedZohoEmailsIfEmpty:', err.message);
  }
}

export function upsertWhatsAppMessage(data) {
  const externalId = String(data.externalId || data.external_id || data.id || '').trim();
  const id = `wa-${externalId || randomUUID().slice(0, 8)}`;
  const deviceId = String(data.deviceId || data.device_id || 'android-device').trim();
  const executiveName = String(data.executiveName || data.executive_name || 'Sales Executive').trim();
  const rawPhone = String(data.clientPhone || data.client_phone || '').trim();
  const clientPhone = sanitizePhone(rawPhone);
  let clientName = String(data.clientName || data.client_name || '').trim();
  const direction = String(data.direction || 'incoming').toLowerCase() === 'outgoing' ? 'outgoing' : 'incoming';
  const message = String(data.message || data.text || data.body || '').trim();
  const timestamp = data.timestamp || data.time || new Date().toISOString();
  const status = String(data.status || (direction === 'incoming' ? 'received' : 'sent'));

  // Attempt to match lead by phone (full or last 10 digits)
  let lead = null;
  if (clientPhone) {
    lead = get('SELECT * FROM leads WHERE client_phone = ? LIMIT 1', [clientPhone]);
    if (!lead) {
      const digits = clientPhone.replace(/\D/g, '');
      const last10 = digits.slice(-10);
      if (last10.length === 10) {
        lead = get('SELECT * FROM leads WHERE client_phone LIKE ? LIMIT 1', [`%${last10}`]);
      }
    }
  }

  // Auto-create a new CRM lead for brand-new WhatsApp-first contacts (Company Work SIM mode)
  const autoCreateLead = process.env.WHATSAPP_AUTO_CREATE_LEAD !== 'false';
  let createdNewLead = false;
  if (!lead && !data.leadId && !data.lead_id && clientPhone && autoCreateLead) {
    const newLeadId = `lead-wa-${randomUUID().slice(0, 8)}`;
    const displayName = clientName || clientPhone;
    const ownerRow =
      (data.ownerId ? get('SELECT id FROM users WHERE id = ?', [data.ownerId]) : null) ||
      get('SELECT id FROM users WHERE name LIKE ? LIMIT 1', [`%${executiveName}%`]) ||
      get('SELECT id FROM users ORDER BY rowid ASC LIMIT 1');

    run(
      `INSERT INTO leads
       (id, client_name, client_phone, email, company, stage, owner_id, hotness, latest_summary, next_action, zoho_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newLeadId,
        displayName,
        clientPhone,
        '',
        displayName,
        'Contacted',
        ownerRow?.id || 'u-ambuj',
        direction === 'incoming' ? 'hot' : 'warm',
        message ? `WhatsApp: ${message.slice(0, 100)}` : 'New WhatsApp inquiry',
        direction === 'incoming'
          ? 'Reply to WhatsApp inquiry and qualify lead'
          : 'Follow up on WhatsApp conversation',
        '',
      ],
    );
    lead = get('SELECT * FROM leads WHERE id = ?', [newLeadId]);
    createdNewLead = true;
  }

  const leadId = data.leadId || data.lead_id || lead?.id || null;
  if (!clientName && lead?.client_name) {
    clientName = lead.client_name;
  }
  if (!clientName) {
    clientName = clientPhone || 'WhatsApp Contact';
  }

  // Check if already exists by external_id
  const existing = externalId ? get('SELECT id FROM whatsapp_messages WHERE external_id = ?', [externalId]) : null;

  if (existing) {
    run(
      `UPDATE whatsapp_messages
       SET device_id = ?, lead_id = COALESCE(?, lead_id), executive_name = ?, client_name = ?,
           client_phone = ?, direction = ?, message = ?, timestamp = ?, status = ?
       WHERE id = ?`,
      [
        deviceId,
        leadId,
        executiveName,
        clientName,
        clientPhone,
        direction,
        message,
        timestamp,
        status,
        existing.id,
      ]
    );
  } else {
    run(
      `INSERT INTO whatsapp_messages
       (id, external_id, device_id, lead_id, executive_name, client_name, client_phone, direction, message, timestamp, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        externalId || id,
        deviceId,
        leadId,
        executiveName,
        clientName,
        clientPhone,
        direction,
        message,
        timestamp,
        status,
        new Date().toISOString(),
      ]
    );
  }

  // Update lead status and summary if it's an incoming message
  if (lead && direction === 'incoming' && message) {
    run(
      `UPDATE leads
       SET latest_summary = ?, hotness = 'hot'
       WHERE id = ?`,
      [`WhatsApp: ${message.slice(0, 100)}`, lead.id]
    );
  }

  // Sync to activities table for Lead 360 & unified feed
  const actId = `act-${id}`;
  const existingAct = get('SELECT id FROM activities WHERE id = ?', [actId]);
  const actTitle = direction === 'incoming'
    ? `💬 WhatsApp received from ${clientName}`
    : `📤 WhatsApp sent by ${executiveName}`;

  if (existingAct) {
    run(
      'UPDATE activities SET lead_id = COALESCE(?, lead_id), title = ?, detail = ?, created_at = ? WHERE id = ?',
      [leadId, actTitle, message, timestamp, actId]
    );
  } else {
    run(
      'INSERT INTO activities (id, lead_id, platform, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [actId, leadId, 'whatsapp', actTitle, message, timestamp]
    );
  }

  persistDb();

  return get('SELECT * FROM whatsapp_messages WHERE id = ?', [existing ? existing.id : id]);
}

export function purgeInvalidWhatsAppChannels() {
  try {
    const rows = all('SELECT id, lead_id, client_phone FROM whatsapp_messages');
    let removed = 0;
    for (const r of rows) {
      const digits = String(r.client_phone || '').replace(/\D/g, '');
      const isChannel = digits.length > 15 || digits.startsWith('120363');
      if (!isChannel) continue;
      run('DELETE FROM whatsapp_messages WHERE id = ?', [r.id]);
      run('DELETE FROM activities WHERE id = ?', [`act-${r.id}`]);
      if (r.lead_id && String(r.lead_id).startsWith('lead-wa-')) {
        run('DELETE FROM leads WHERE id = ?', [r.lead_id]);
      }
      removed += 1;
    }
    if (removed > 0) {
      console.log(`[WhatsApp DB] Auto-purged ${removed} channel/newsletter rows on boot.`);
      persistDb();
    }
    return removed;
  } catch (err) {
    console.warn('[WhatsApp DB] Notice in purgeInvalidWhatsAppChannels:', err.message);
    return 0;
  }
}

export function repairExistingWhatsAppLids() {
  try {
    const sessionsDir = path.resolve(backendRoot, './data/whatsapp-sessions');
    if (!fs.existsSync(sessionsDir)) return 0;

    // Build global LID -> +Phone lookup map from all Baileys session folders
    const lidMap = new Map();
    for (const dirName of fs.readdirSync(sessionsDir)) {
      const fullDir = path.join(sessionsDir, dirName);
      if (!fs.statSync(fullDir).isDirectory()) continue;
      for (const fileName of fs.readdirSync(fullDir)) {
        const match = fileName.match(/^lid-mapping-(\d+)_reverse\.json$/);
        if (!match) continue;
        const lidDigits = match[1];
        if (lidMap.has(lidDigits)) continue;
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(fullDir, fileName), 'utf8'));
          const phoneDigits = String(raw || '').replace(/\D/g, '');
          if (phoneDigits.length >= 10 && phoneDigits.length <= 15) {
            lidMap.set(lidDigits, `+${phoneDigits}`);
          }
        } catch { }
      }
    }

    if (lidMap.size === 0) return 0;

    let repaired = 0;
    const msgs = all('SELECT id, lead_id, client_name, client_phone FROM whatsapp_messages');
    for (const m of msgs) {
      const digits = String(m.client_phone || '').replace(/\D/g, '');
      const realPhone = lidMap.get(digits);
      if (!realPhone || realPhone === m.client_phone) continue;

      const updatedName = m.client_name === m.client_phone ? realPhone : m.client_name;
      run('UPDATE whatsapp_messages SET client_phone = ?, client_name = ? WHERE id = ?', [
        realPhone,
        updatedName,
        m.id,
      ]);
      if (m.lead_id) {
        const leadRow = get('SELECT id, client_name, client_phone FROM leads WHERE id = ?', [m.lead_id]);
        if (leadRow) {
          const newLeadName = leadRow.client_name === leadRow.client_phone ? realPhone : leadRow.client_name;
          run('UPDATE leads SET client_phone = ?, client_name = ? WHERE id = ?', [
            realPhone,
            newLeadName,
            leadRow.id,
          ]);
        }
      }
      repaired += 1;
    }

    if (repaired > 0) {
      console.log(`[WhatsApp DB] Repaired ${repaired} LID phone numbers to real +91/E.164 phone numbers.`);
      persistDb();
    }
    return repaired;
  } catch (err) {
    console.warn('[WhatsApp DB] Notice in repairExistingWhatsAppLids:', err.message);
    return 0;
  }
}

export function listWhatsAppMessages(filters = {}) {
  const conditions = ["length(replace(m.client_phone, '+', '')) <= 15", "m.client_phone NOT LIKE '+120363%'"];
  const params = [];

  if (filters.search) {
    conditions.push(
      '(m.client_name LIKE ? OR m.client_phone LIKE ? OR m.executive_name LIKE ? OR m.message LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term);
  }

  if (filters.direction) {
    conditions.push('m.direction = ?');
    params.push(filters.direction.toLowerCase());
  }

  if (filters.executive) {
    conditions.push('m.executive_name LIKE ?');
    params.push(`%${filters.executive}%`);
  }

  if (filters.leadId) {
    conditions.push('m.lead_id = ?');
    params.push(filters.leadId);
  }

  if (filters.phone) {
    const digits = filters.phone.replace(/\D/g, '').slice(-10);
    conditions.push('m.client_phone LIKE ?');
    params.push(`%${digits}%`);
  }

  const limit = Number(filters.limit) || 100;
  params.push(limit);

  const query = `
    SELECT m.*, l.company, l.stage, l.hotness
    FROM whatsapp_messages m
    LEFT JOIN leads l ON m.lead_id = l.id
    WHERE ${conditions.join(' AND ')}
    ORDER BY m.timestamp DESC
    LIMIT ?
  `;

  return all(query, params);
}

export function getWhatsAppStats() {
  const row = get(`
    SELECT
      COUNT(*) AS total_messages,
      SUM(CASE WHEN direction = 'incoming' THEN 1 ELSE 0 END) AS incoming_count,
      SUM(CASE WHEN direction = 'outgoing' THEN 1 ELSE 0 END) AS outgoing_count,
      COUNT(DISTINCT client_phone) AS active_contacts,
      COUNT(DISTINCT executive_name) AS active_executives
    FROM whatsapp_messages
  `);

  const execRows = all(`
    SELECT executive_name, COUNT(*) AS message_count
    FROM whatsapp_messages
    GROUP BY executive_name
    ORDER BY message_count DESC
  `);

  return {
    total_messages: row?.total_messages ?? 0,
    incoming_count: row?.incoming_count ?? 0,
    outgoing_count: row?.outgoing_count ?? 0,
    active_contacts: row?.active_contacts ?? 0,
    active_executives: row?.active_executives ?? 0,
    by_executive: execRows,
  };
}

export function clearDummyWhatsAppMessages() {
  const dummyRows = all(
    `SELECT id FROM whatsapp_messages
     WHERE device_id = 'd-ambuj-1'
        OR external_id LIKE 'wa-msg-%'
        OR external_id LIKE 'sim-wa-%'`,
  );
  for (const row of dummyRows) {
    run('DELETE FROM whatsapp_messages WHERE id = ?', [row.id]);
    run('DELETE FROM activities WHERE id = ?', [`act-${row.id}`]);
  }
  persistDb();
  return dummyRows.length;
}

export function seedWhatsAppMessagesIfEmpty() {
  try {
    if (!shouldSeedSampleData && process.env.NODE_ENV !== 'test') {
      return;
    }
    const row = get('SELECT COUNT(*) AS count FROM whatsapp_messages');
    if ((row?.count ?? 0) === 0) {
      const sampleMessages = [
        {
          externalId: 'wa-msg-101',
          deviceId: 'd-ambuj-1',
          leadId: 'lead-1',
          executiveName: 'Ambuj Pathak',
          clientName: 'ABC Polymers',
          clientPhone: '+919215144541',
          direction: 'incoming',
          message: 'Sir kal tak quotation update karke share kar dijiye. Volume approx 50 MT per month hoga.',
          timestamp: '2026-11-17T11:45:00Z',
          status: 'received',
        },
        {
          externalId: 'wa-msg-102',
          deviceId: 'd-ambuj-1',
          leadId: 'lead-1',
          executiveName: 'Ambuj Pathak',
          clientName: 'ABC Polymers',
          clientPhone: '+919215144541',
          direction: 'outgoing',
          message: 'Ji sir, definitely. Main kal subah 11:00 AM tak revised quote with CPCB certificate bhej raha hoon.',
          timestamp: '2026-11-17T11:48:00Z',
          status: 'sent',
        },
        {
          externalId: 'wa-msg-103',
          deviceId: 'd-ambuj-1',
          leadId: 'lead-2',
          executiveName: 'Ambuj Pathak',
          clientName: 'Vardhman Plastics',
          clientPhone: '+919990689777',
          direction: 'incoming',
          message: 'Hamara Category II plastic waste ka certificate draft WhatsApp pe bhejo ek baar.',
          timestamp: '2026-11-17T15:20:00Z',
          status: 'received',
        },
        {
          externalId: 'wa-msg-104',
          deviceId: 'd-ambuj-1',
          leadId: 'lead-2',
          executiveName: 'Ambuj Pathak',
          clientName: 'Vardhman Plastics',
          clientPhone: '+919990689777',
          direction: 'outgoing',
          message: 'Shared specimen certificate PDF. Please review and confirm your quarterly targets.',
          timestamp: '2026-11-17T15:25:00Z',
          status: 'sent',
        },
      ];

      for (const msg of sampleMessages) {
        upsertWhatsAppMessage(msg);
      }
    }
  } catch (err) {
    console.warn('[WhatsApp DB] Notice in seedWhatsAppMessagesIfEmpty:', err.message);
  }
}

export function listExecutives() {
  return all(`
    SELECT u.id, u.name, u.email, u.role, d.employee_phone AS phone
    FROM users u
    LEFT JOIN devices d ON d.user_id = u.id
    ORDER BY u.rowid ASC
  `);
}

export function createExecutive({ name, email = '', phone = '', role = 'executive' } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Executive name is required');
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = sanitizePhone(phone || '');

  if (cleanEmail) {
    const existing = get('SELECT id FROM users WHERE LOWER(email) = ?', [cleanEmail]);
    if (existing) {
      throw new Error('An executive with this email already exists');
    }
  }

  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 16) || 'exec';
  const id = `u-${slug}-${randomUUID().slice(0, 4)}`;

  run(
    'INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)',
    [id, cleanName, cleanEmail || `${slug}@climeto.com`, role || 'executive'],
  );

  if (cleanPhone) {
    run(
      'INSERT INTO devices (id, user_id, employee_name, employee_phone) VALUES (?, ?, ?, ?)',
      [`d-${slug}-${randomUUID().slice(0, 4)}`, id, cleanName, cleanPhone],
    );
  }

  persistDb();
  return get(
    `SELECT u.id, u.name, u.email, u.role, d.employee_phone AS phone
     FROM users u
     LEFT JOIN devices d ON d.user_id = u.id
     WHERE u.id = ?`,
    [id],
  );
}

export function deleteExecutive(id) {
  const existing = get('SELECT id, role FROM users WHERE id = ?', [id]);
  if (!existing) return false;
  if (String(existing.role || '').toLowerCase() === 'admin') return false;
  run('DELETE FROM devices WHERE user_id = ?', [id]);
  run('DELETE FROM users WHERE id = ?', [id]);
  persistDb();
  return true;
}

/**
 * Syncs executive names from Supabase Calling directory (`users` table)
 * onto matching local executives (by last 10 digits of work SIM phone),
 * and aligns existing WhatsApp messages + pitch evaluations to those exact Calling names.
 */
export function syncExecutiveDirectoryFromCalling(callingUsers = []) {
  if (!Array.isArray(callingUsers) || callingUsers.length === 0) return { updated: 0 };

  let updated = 0;
  for (const cu of callingUsers) {
    const callingName = String(cu.name || '').trim();
    const rawDigits = String(cu.phone || '').replace(/\D/g, '');
    const last10 = rawDigits.length >= 10 ? rawDigits.slice(-10) : '';
    if (!callingName || !last10) continue;
    const e164Phone = `+91${last10}`;

    // 1. Update matching local devices & users by phone number
    const matchingDevices = all('SELECT id, user_id, employee_name FROM devices WHERE employee_phone LIKE ?', [
      `%${last10}`,
    ]);
    for (const dev of matchingDevices) {
      const oldName = dev.employee_name || '';
      if (dev.user_id) {
        const u = get('SELECT id, name FROM users WHERE id = ?', [dev.user_id]);
        if (u && u.name !== callingName) {
          run('UPDATE users SET name = ? WHERE id = ?', [callingName, u.id]);
          updated += 1;
        }
        run('UPDATE whatsapp_messages SET executive_name = ? WHERE device_id = ?', [
          callingName,
          `server-bridge-${dev.user_id}`,
        ]);
      }
      if (oldName !== callingName) {
        run('UPDATE devices SET employee_name = ? WHERE id = ?', [callingName, dev.id]);
        if (oldName) {
          run('UPDATE whatsapp_messages SET executive_name = ? WHERE LOWER(executive_name) = ?', [
            callingName,
            oldName.toLowerCase(),
          ]);
          run('UPDATE pitch_evaluations SET executive_name = ? WHERE LOWER(executive_name) = ?', [
            callingName,
            oldName.toLowerCase(),
          ]);
        }
      }
    }

    // 1b. If no device matched by phone, align by name (e.g. replace seed phone 9899999999) or upsert user+device
    if (matchingDevices.length === 0) {
      const existingUser = get('SELECT id, name FROM users WHERE LOWER(name) = ?', [callingName.toLowerCase()]);
      if (existingUser) {
        const userDev = get('SELECT id, employee_phone FROM devices WHERE user_id = ?', [existingUser.id]);
        if (userDev) {
          if (userDev.employee_phone !== e164Phone) {
            run('UPDATE devices SET employee_phone = ?, employee_name = ? WHERE id = ?', [
              e164Phone,
              callingName,
              userDev.id,
            ]);
            updated += 1;
          }
        } else {
          run(
            'INSERT INTO devices (id, user_id, employee_name, employee_phone) VALUES (?, ?, ?, ?)',
            [`dev-${existingUser.id}`, existingUser.id, callingName, e164Phone],
          );
          updated += 1;
        }
      } else {
        const slug = callingName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || last10;
        const userId = `u-calling-${slug}-${last10.slice(-4)}`;
        const devId = `dev-calling-${last10.slice(-4)}`;
        run(
          'INSERT OR IGNORE INTO users (id, name, email, role) VALUES (?, ?, ?, ?)',
          [userId, callingName, `${slug}@climeto.com`, 'executive'],
        );
        run(
          'INSERT OR IGNORE INTO devices (id, user_id, employee_name, employee_phone) VALUES (?, ?, ?, ?)',
          [devId, userId, callingName, e164Phone],
        );
        updated += 1;
      }
    }

    // 2. Also update any whatsapp_messages or pitch_evaluations stored with the raw phone number
    run('UPDATE whatsapp_messages SET executive_name = ? WHERE executive_name LIKE ?', [
      callingName,
      `%${last10}`,
    ]);
    run('UPDATE pitch_evaluations SET executive_name = ? WHERE executive_name LIKE ?', [
      callingName,
      `%${last10}`,
    ]);
  }

  if (updated > 0) {
    console.log(`[Executive Sync] Aligned ${updated} local executive name(s) with Calling directory.`);
  }
  persistDb();
  return { updated };
}

// ============================================================
// Pitch Training: Smart Playbook, Evaluations & AI Roleplay
// ============================================================

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function seedPlaybookIfEmpty() {
  try {
    const row = get('SELECT COUNT(*) AS count FROM playbook_rules');
    if ((row?.count ?? 0) > 0) return;

    const now = new Date().toISOString();
    const starterRules = [
      {
        id: 'pb-disc-1',
        category: 'discovery',
        title: 'Confirm PIBO Entity Type',
        client_cue: 'Early discovery on call or WhatsApp',
        ideal_response: 'Sir, aapki company CPCB portal par Producer, Importer, ya Brand Owner (PIBO) ke roop me registered hai?',
        priority: 1,
      },
      {
        id: 'pb-disc-2',
        category: 'discovery',
        title: 'Ask Plastic Waste Category (I / II / III)',
        client_cue: 'Before sharing any commercial quotation',
        ideal_response: 'Aapka plastic packaging kis category me aata hai — Category I (Rigid), Category II (Flexible), ya Category III (Multi-layered/MLP)?',
        priority: 1,
      },
      {
        id: 'pb-disc-3',
        category: 'discovery',
        title: 'Ask Annual / Monthly Volume (MT)',
        client_cue: 'Before quoting per-MT credit rate',
        ideal_response: 'Aapka annual EPR target approx kitne Metric Tons (MT) ka hai? Exact volume ke hisaab se best commercial slab share kar paunga.',
        priority: 1,
      },
      {
        id: 'pb-disc-4',
        category: 'discovery',
        title: 'Check Current Vendor & Filing Timeline',
        client_cue: 'Qualifying urgency and competition',
        ideal_response: 'Abhi aap EPR credits aur filing internally handle kar rahe hain ya kisi existing vendor ke through? Is quarter ki filing kab tak target kar rahe hain?',
        priority: 2,
      },
      {
        id: 'pb-obj-1',
        category: 'objection',
        title: 'Price Too High / Competitor Is Cheaper',
        client_cue: '"Rate zyada hai" / "Doosra vendor sasta de raha hai"',
        ideal_response: 'Sir, saste credits me aksar CPCB audit ya invalid recycler certificate ka risk hota hai. Climeto aapko 100% CPCB-verified credits aur end-to-end filing support deta hai — aapka exact MT volume batayein to main best slab share karta hoon.',
        priority: 1,
      },
      {
        id: 'pb-obj-2',
        category: 'objection',
        title: 'Client Is Busy / Call Later',
        client_cue: '"Abhi time nahi hai" / "Baad me call karo"',
        ideal_response: 'Bilkul sir, bas 20 second lunga — aapka annual EPR target approx kitne MT ka hai? Main WhatsApp par 3-point summary bhej deta hoon, kal subah 11 baje connect kar lein?',
        priority: 1,
      },
      {
        id: 'pb-obj-3',
        category: 'objection',
        title: 'Send Details on WhatsApp / Email',
        client_cue: '"Details WhatsApp / mail par bhej do"',
        ideal_response: 'Zaroor sir, main abhi brochure aur rough slab WhatsApp kar raha hoon. Accurate quotation ke liye bas apni waste category aur approx MT confirm kar dijiye — kal 11:30 AM par 2-minute review call rakhein?',
        priority: 1,
      },
      {
        id: 'pb-obj-4',
        category: 'objection',
        title: 'Already Working With Another Vendor',
        client_cue: '"Hamara existing vendor already hai"',
        ideal_response: 'Great sir, agar current vendor acha kaam kar raha hai to badhiya hai. Bahut se PIBO clients humein secondary partner rakhte hain taaki deadline par credit shortage ya rate hike na ho — ek comparison quote bhej doon?',
        priority: 2,
      },
      {
        id: 'pb-wa-1',
        category: 'whatsapp_template',
        title: 'Post-Call Quotation & Brochure Follow-Up',
        client_cue: 'Immediately after client asks for quotation on call',
        ideal_response: 'Hello [Client Name] ji, thank you for speaking with Climeto. Sharing our EPR Plastic Credits brochure & CPCB compliance overview. Please share your Category (I/II/III) & approx annual MT target so I can send the best commercial quote today.',
        priority: 1,
      },
      {
        id: 'pb-rf-1',
        category: 'red_flag',
        title: 'Quoting Blindly Without Volume or Category',
        client_cue: 'Executive quotes a flat rate without asking Category I/II/III or MT volume',
        ideal_response: 'Never quote blind flat rates or unapproved discounts before confirming waste category and annual MT volume.',
        priority: 1,
      },
      {
        id: 'pb-rf-2',
        category: 'red_flag',
        title: 'Broken Follow-Up Promise',
        client_cue: 'Executive promises quotation/brochure on call but does not send WhatsApp/Email same day',
        ideal_response: 'Every document or quotation promised on a call must be sent on WhatsApp/Email within the committed window.',
        priority: 1,
      },
    ];

    for (const rule of starterRules) {
      run(
        `INSERT INTO playbook_rules
         (id, category, title, client_cue, ideal_response, priority, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [rule.id, rule.category, rule.title, rule.client_cue, rule.ideal_response, rule.priority, now, now],
      );
    }
    persistDb();
  } catch (err) {
    console.warn('[Playbook DB] Notice in seedPlaybookIfEmpty:', err.message);
  }
}

export function listPlaybookRules({ category = '', activeOnly = false } = {}) {
  const conditions = ['1=1'];
  const params = [];
  if (category) {
    conditions.push('category = ?');
    params.push(category);
  }
  if (activeOnly) {
    conditions.push('is_active = 1');
  }
  return all(
    `SELECT * FROM playbook_rules WHERE ${conditions.join(' AND ')} ORDER BY priority ASC, created_at ASC`,
    params,
  );
}

export function upsertPlaybookRule(data = {}) {
  const category = String(data.category || 'objection').trim().toLowerCase();
  const title = String(data.title || '').trim();
  const clientCue = String(data.client_cue || data.clientCue || '').trim();
  const idealResponse = String(data.ideal_response || data.idealResponse || '').trim();
  const priority = Number(data.priority || 1);
  const isActive = data.is_active === false || data.is_active === 0 ? 0 : 1;

  if (!title) throw new Error('Playbook rule title is required');
  if (!idealResponse) throw new Error('Ideal response / guidance is required');

  const now = new Date().toISOString();
  const existingId = data.id ? get('SELECT id FROM playbook_rules WHERE id = ?', [data.id]) : null;

  if (existingId) {
    run(
      `UPDATE playbook_rules
       SET category = ?, title = ?, client_cue = ?, ideal_response = ?, priority = ?, is_active = ?, updated_at = ?
       WHERE id = ?`,
      [category, title, clientCue, idealResponse, priority, isActive, now, existingId.id],
    );
    persistDb();
    return get('SELECT * FROM playbook_rules WHERE id = ?', [existingId.id]);
  }

  const id = `pb-${category.slice(0, 4)}-${randomUUID().slice(0, 6)}`;
  run(
    `INSERT INTO playbook_rules
     (id, category, title, client_cue, ideal_response, priority, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, category, title, clientCue, idealResponse, priority, isActive, now, now],
  );
  persistDb();
  return get('SELECT * FROM playbook_rules WHERE id = ?', [id]);
}

export function deletePlaybookRule(id) {
  const existing = get('SELECT id FROM playbook_rules WHERE id = ?', [id]);
  if (!existing) return false;
  run('DELETE FROM playbook_rules WHERE id = ?', [id]);
  persistDb();
  return true;
}

function parsePitchEvaluation(row) {
  if (!row) return null;
  return {
    ...row,
    scores: safeJsonParse(row.scores_json, {}),
    strengths: safeJsonParse(row.strengths_json, []),
    gaps: safeJsonParse(row.gaps_json, []),
    missed_questions: safeJsonParse(row.missed_questions_json, []),
    red_flags: safeJsonParse(row.red_flags_json, []),
  };
}

export function upsertPitchEvaluation(data = {}) {
  const targetType = String(data.target_type || data.targetType || 'call').trim();
  const targetId = String(data.target_id || data.targetId || '').trim();
  if (!targetId) throw new Error('target_id is required');

  const now = new Date().toISOString();
  const existing = get(
    'SELECT id, manager_status, manager_score, manager_note, manager_try_line FROM pitch_evaluations WHERE target_type = ? AND target_id = ?',
    [targetType, targetId],
  );

  const scoresJson = JSON.stringify(data.scores || {});
  const strengthsJson = JSON.stringify(data.strengths || []);
  const gapsJson = JSON.stringify(data.gaps || []);
  const missedJson = JSON.stringify(data.missed_questions || data.missedQuestions || []);
  const redFlagsJson = JSON.stringify(data.red_flags || data.redFlags || []);
  const overallScore = Number(data.overall_score ?? data.overallScore ?? 0);

  if (existing) {
    run(
      `UPDATE pitch_evaluations
       SET lead_id = COALESCE(?, lead_id),
           executive_name = ?,
           client_name = ?,
           channel_summary = ?,
           overall_score = ?,
           scores_json = ?,
           strengths_json = ?,
           gaps_json = ?,
           missed_questions_json = ?,
           red_flags_json = ?,
           try_line = ?,
           ai_summary = ?,
           model_used = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        data.lead_id || data.leadId || null,
        String(data.executive_name || data.executiveName || 'Sales Executive'),
        String(data.client_name || data.clientName || 'Client'),
        String(data.channel_summary || data.channelSummary || ''),
        overallScore,
        scoresJson,
        strengthsJson,
        gapsJson,
        missedJson,
        redFlagsJson,
        String(data.try_line || data.tryLine || ''),
        String(data.ai_summary || data.aiSummary || ''),
        String(data.model_used || data.modelUsed || 'gemini'),
        now,
        existing.id,
      ],
    );
    persistDb();
    return parsePitchEvaluation(get('SELECT * FROM pitch_evaluations WHERE id = ?', [existing.id]));
  }

  const id = `pe-${randomUUID().slice(0, 8)}`;
  run(
    `INSERT INTO pitch_evaluations
     (id, target_type, target_id, lead_id, executive_name, client_name, channel_summary, overall_score,
      scores_json, strengths_json, gaps_json, missed_questions_json, red_flags_json,
      try_line, ai_summary, model_used, manager_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [
      id,
      targetType,
      targetId,
      data.lead_id || data.leadId || null,
      String(data.executive_name || data.executiveName || 'Sales Executive'),
      String(data.client_name || data.clientName || 'Client'),
      String(data.channel_summary || data.channelSummary || ''),
      overallScore,
      scoresJson,
      strengthsJson,
      gapsJson,
      missedJson,
      redFlagsJson,
      String(data.try_line || data.tryLine || ''),
      String(data.ai_summary || data.aiSummary || ''),
      String(data.model_used || data.modelUsed || 'gemini'),
      now,
      now,
    ],
  );
  persistDb();
  return parsePitchEvaluation(get('SELECT * FROM pitch_evaluations WHERE id = ?', [id]));
}

export function listPitchEvaluations({ executive = '', managerStatus = '', targetType = '', limit = 50 } = {}) {
  const conditions = ['1=1'];
  const params = [];
  if (executive) {
    conditions.push('executive_name LIKE ?');
    params.push(`%${executive}%`);
  }
  if (managerStatus) {
    conditions.push('manager_status = ?');
    params.push(managerStatus);
  }
  if (targetType) {
    conditions.push('target_type = ?');
    params.push(targetType);
  }
  params.push(Number(limit) || 50);

  return all(
    `SELECT * FROM pitch_evaluations WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
    params,
  ).map(parsePitchEvaluation);
}

export function getPitchEvaluationById(id) {
  return parsePitchEvaluation(get('SELECT * FROM pitch_evaluations WHERE id = ?', [id]));
}

export function updatePitchEvaluationFeedback(id, { managerStatus = 'approved', managerScore = null, managerNote = '', managerTryLine = '' } = {}) {
  const existing = get('SELECT * FROM pitch_evaluations WHERE id = ?', [id]);
  if (!existing) return null;

  const now = new Date().toISOString();
  run(
    `UPDATE pitch_evaluations
     SET manager_status = ?,
         manager_score = COALESCE(?, manager_score),
         manager_note = ?,
         manager_try_line = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      String(managerStatus || 'approved'),
      managerScore != null && managerScore !== '' ? Number(managerScore) : null,
      String(managerNote || ''),
      String(managerTryLine || ''),
      now,
      id,
    ],
  );
  persistDb();
  return getPitchEvaluationById(id);
}

export function resolveUnifiedExecutive(identifier = '') {
  const raw = String(identifier || '').trim();
  if (!raw) {
    return { canonicalName: 'Sales Executive', userId: null, email: '', phone: '' };
  }

  const execs = listExecutives();
  const lower = raw.toLowerCase();
  const digits = raw.replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : '';

  for (const ex of execs) {
    const exName = String(ex.name || '').trim();
    const exEmail = String(ex.email || '').trim().toLowerCase();
    const exDigits = String(ex.phone || '').replace(/\D/g, '');
    const exLast10 = exDigits.length >= 10 ? exDigits.slice(-10) : '';

    if (
      ex.id === raw ||
      (exName && exName.toLowerCase() === lower) ||
      (exEmail && exEmail === lower) ||
      (last10 && exLast10 && last10 === exLast10)
    ) {
      return {
        canonicalName: exName || raw,
        userId: ex.id,
        email: ex.email || '',
        phone: ex.phone || '',
      };
    }
  }

  return {
    canonicalName: raw,
    userId: null,
    email: raw.includes('@') ? lower : '',
    phone: last10 ? raw : '',
  };
}

function getExecutiveChannelCounts({ canonicalName, userId, email, phone }) {
  const nameLike = `%${canonicalName}%`;
  const digits10 = String(phone || '').replace(/\D/g, '').slice(-10);
  const phoneLike = digits10.length === 10 ? `%${digits10}` : '';

  const callRows = all(
    'SELECT id, lead_id FROM calls WHERE executive_name LIKE ? OR (? != "" AND user_id = ?)',
    [nameLike, userId || '', userId || ''],
  );

  const waRows = all(
    `SELECT id, lead_id FROM whatsapp_messages
     WHERE (executive_name LIKE ? OR (? != "" AND executive_name LIKE ?))
       AND length(replace(client_phone, '+', '')) <= 15
       AND client_phone NOT LIKE '+120363%'`,
    [nameLike, phoneLike, phoneLike],
  );

  const emailRows = all(
    'SELECT id, lead_id FROM zoho_emails WHERE executive_name LIKE ? OR (? != "" AND LOWER(executive_email) = ?)',
    [nameLike, email || '', String(email || '').toLowerCase()],
  );

  const leadIds = new Set();
  for (const r of [...callRows, ...waRows, ...emailRows]) {
    if (r.lead_id) leadIds.add(r.lead_id);
  }
  if (userId) {
    for (const l of all('SELECT id FROM leads WHERE owner_id = ?', [userId])) {
      leadIds.add(l.id);
    }
  }

  let campaignCount = 0;
  if (leadIds.size > 0) {
    const ids = Array.from(leadIds);
    const placeholders = ids.map(() => '?').join(',');
    const cRow = get(`SELECT COUNT(*) AS cnt FROM campaign_events WHERE lead_id IN (${placeholders})`, ids);
    campaignCount = cRow?.cnt ?? 0;
  }

  const zohoAcctRow = get('SELECT COUNT(*) AS cnt FROM zoho_accounts WHERE owner_name LIKE ?', [nameLike]);

  return {
    calls: callRows.length,
    whatsapp: waRows.length,
    zoho_emails: emailRows.length,
    campaigns: campaignCount,
    leads: leadIds.size,
    zoho_accounts: zohoAcctRow?.cnt ?? 0,
  };
}

export function getCallTrainingCoverage() {
  const totalCallsRow = get('SELECT COUNT(*) AS cnt FROM calls');
  const evaluatedCallsRow = get(
    "SELECT COUNT(DISTINCT target_id) AS cnt FROM pitch_evaluations WHERE target_type = 'call'",
  );
  const totalCalls = totalCallsRow?.cnt ?? 0;
  const evaluatedCalls = evaluatedCallsRow?.cnt ?? 0;
  return {
    total_calls_synced: totalCalls,
    calls_evaluated: evaluatedCalls,
    calls_pending: Math.max(totalCalls - evaluatedCalls, 0),
  };
}

export function getExecutiveCoachingSummary() {
  const evaluations = listPitchEvaluations({ limit: 1000 });
  const byExec = new Map();

  for (const ev of evaluations) {
    const resolved = resolveUnifiedExecutive(ev.executive_name || 'Sales Executive');
    const key = resolved.canonicalName;
    if (!byExec.has(key)) {
      byExec.set(key, {
        executive_name: key,
        user_id: resolved.userId,
        email: resolved.email,
        phone: resolved.phone,
        evaluated_count: 0,
        approved_count: 0,
        total_score: 0,
        pillar_totals: { opener: 0, discovery: 0, value_pitch: 0, objection_handling: 0, closing: 0, followup: 0 },
        pillar_counts: { opener: 0, discovery: 0, value_pitch: 0, objection_handling: 0, closing: 0, followup: 0 },
        gap_counts: new Map(),
        red_flag_count: 0,
      });
    }
    const bucket = byExec.get(key);
    bucket.evaluated_count += 1;
    if (ev.manager_status === 'approved' || ev.manager_status === 'edited') {
      bucket.approved_count += 1;
    }
    const effectiveScore = ev.manager_score != null ? Number(ev.manager_score) : Number(ev.overall_score || 0);
    bucket.total_score += effectiveScore;
    bucket.red_flag_count += (ev.red_flags || []).length;

    for (const pillar of Object.keys(bucket.pillar_totals)) {
      const val = Number(ev.scores?.[pillar]);
      if (!Number.isNaN(val) && val > 0) {
        bucket.pillar_totals[pillar] += val;
        bucket.pillar_counts[pillar] += 1;
      }
    }
    for (const gap of ev.gaps || []) {
      const g = String(gap).trim();
      if (g) bucket.gap_counts.set(g, (bucket.gap_counts.get(g) || 0) + 1);
    }
  }

  // Also include active WhatsApp executives (even before their first WhatsApp pitch evaluation)
  const waExecRows = all(
    `SELECT DISTINCT executive_name FROM whatsapp_messages
     WHERE executive_name IS NOT NULL AND executive_name != ''
       AND length(replace(client_phone, '+', '')) <= 15
       AND client_phone NOT LIKE '+120363%'`,
  );
  for (const row of waExecRows) {
    const resolved = resolveUnifiedExecutive(row.executive_name);
    const key = resolved.canonicalName;
    if (!key || byExec.has(key)) continue;
    byExec.set(key, {
      executive_name: key,
      user_id: resolved.userId,
      email: resolved.email,
      phone: resolved.phone,
      evaluated_count: 0,
      approved_count: 0,
      total_score: 0,
      pillar_totals: { opener: 0, discovery: 0, value_pitch: 0, objection_handling: 0, closing: 0, followup: 0 },
      pillar_counts: { opener: 0, discovery: 0, value_pitch: 0, objection_handling: 0, closing: 0, followup: 0 },
      gap_counts: new Map(),
      red_flag_count: 0,
    });
  }

  const executives = Array.from(byExec.values()).map((b) => {
    const pillars = {};
    for (const p of Object.keys(b.pillar_totals)) {
      pillars[p] = b.pillar_counts[p] > 0 ? Number((b.pillar_totals[p] / b.pillar_counts[p]).toFixed(1)) : 0;
    }
    const topGaps = Array.from(b.gap_counts.entries())
      .sort((a, c) => c[1] - a[1])
      .slice(0, 3)
      .map(([text]) => text);

    const channels = getExecutiveChannelCounts({
      canonicalName: b.executive_name,
      userId: b.user_id,
      email: b.email,
      phone: b.phone,
    });

    return {
      executive_name: b.executive_name,
      email: b.email,
      phone: b.phone,
      evaluated_count: b.evaluated_count,
      approved_count: b.approved_count,
      avg_score: b.evaluated_count > 0 ? Number((b.total_score / b.evaluated_count).toFixed(1)) : 0,
      red_flag_count: b.red_flag_count,
      pillars,
      channels,
      top_gaps: topGaps,
    };
  });

  const approvedTotal = evaluations.filter((e) => e.manager_status === 'approved' || e.manager_status === 'edited').length;
  const avgOverall =
    evaluations.length > 0
      ? Number(
        (
          evaluations.reduce((sum, e) => sum + Number(e.manager_score ?? e.overall_score ?? 0), 0) /
          evaluations.length
        ).toFixed(1),
      )
      : 0;

  return {
    stats: {
      total_evaluated: evaluations.length,
      manager_approved: approvedTotal,
      fine_tune_target: 200,
      avg_score: avgOverall,
      playbook_rules: listPlaybookRules({ activeOnly: true }).length,
      winning_pitches: evaluations.filter((e) => Number(e.manager_score ?? e.overall_score ?? 0) >= 8).length,
    },
    call_coverage: getCallTrainingCoverage(),
    executives: executives.sort((a, b) => b.avg_score - a.avg_score),
    evaluations,
  };
}

export function exportTrainingJsonl() {
  const approved = listPitchEvaluations({ limit: 2000 }).filter(
    (e) => e.manager_status === 'approved' || e.manager_status === 'edited',
  );

  return approved
    .map((ev) => {
      const targetOutput = {
        overall_score: ev.manager_score ?? ev.overall_score,
        scores: ev.scores,
        strengths: ev.strengths,
        gaps: ev.gaps,
        missed_questions: ev.missed_questions,
        red_flags: ev.red_flags,
        try_line: ev.manager_try_line || ev.try_line,
        summary: ev.ai_summary,
      };
      return JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Evaluate this Climeto EPR sales interaction for ${ev.executive_name} with ${ev.client_name}:\n${ev.channel_summary}`,
              },
            ],
          },
          {
            role: 'model',
            parts: [{ text: JSON.stringify(targetOutput) }],
          },
        ],
      });
    })
    .join('\n');
}

function parseRoleplay(row) {
  if (!row) return null;
  return {
    ...row,
    messages: safeJsonParse(row.messages_json, []),
    score: safeJsonParse(row.score_json, null),
  };
}

export function createRoleplaySession({ executiveName, scenarioId, scenarioTitle, personaPrompt, openingMessage }) {
  const id = `rp-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const messages = [
    {
      role: 'prospect',
      text: openingMessage,
      timestamp: now,
    },
  ];
  run(
    `INSERT INTO roleplay_sessions
     (id, executive_name, scenario_id, scenario_title, persona_prompt, messages_json, score_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'active', ?, ?)`,
    [id, executiveName || 'Sales Executive', scenarioId, scenarioTitle, personaPrompt, JSON.stringify(messages), now, now],
  );
  persistDb();
  return parseRoleplay(get('SELECT * FROM roleplay_sessions WHERE id = ?', [id]));
}

export function getRoleplaySessionById(id) {
  return parseRoleplay(get('SELECT * FROM roleplay_sessions WHERE id = ?', [id]));
}

export function listRoleplaySessions({ executive = '', limit = 20 } = {}) {
  if (executive) {
    return all(
      'SELECT * FROM roleplay_sessions WHERE executive_name LIKE ? ORDER BY updated_at DESC LIMIT ?',
      [`%${executive}%`, Number(limit) || 20],
    ).map(parseRoleplay);
  }
  return all('SELECT * FROM roleplay_sessions ORDER BY updated_at DESC LIMIT ?', [Number(limit) || 20]).map(
    parseRoleplay,
  );
}

export function updateRoleplaySession(id, { messages, score, status }) {
  const existing = get('SELECT * FROM roleplay_sessions WHERE id = ?', [id]);
  if (!existing) return null;
  const now = new Date().toISOString();
  run(
    `UPDATE roleplay_sessions
     SET messages_json = COALESCE(?, messages_json),
         score_json = COALESCE(?, score_json),
         status = COALESCE(?, status),
         updated_at = ?
     WHERE id = ?`,
    [
      messages ? JSON.stringify(messages) : null,
      score ? JSON.stringify(score) : null,
      status || null,
      now,
      id,
    ],
  );
  persistDb();
  return getRoleplaySessionById(id);
}

// ============================================================
// EPR Knowledge Base Documents
// ============================================================

export function listKnowledgeDocs({ activeOnly = false } = {}) {
  const query = activeOnly
    ? 'SELECT id, filename, file_type, source_zip, title, content, summary, char_count, is_active, created_at, updated_at FROM knowledge_docs WHERE is_active = 1 ORDER BY updated_at DESC'
    : 'SELECT id, filename, file_type, source_zip, title, summary, char_count, is_active, created_at, updated_at FROM knowledge_docs ORDER BY updated_at DESC';
  return all(query);
}

export function getKnowledgeDocById(id) {
  return get('SELECT * FROM knowledge_docs WHERE id = ?', [id]);
}

export function upsertKnowledgeDoc({ filename, fileType = 'txt', sourceZip = '', title = '', content = '', summary = '' }) {
  const cleanFilename = String(filename || 'document.txt').trim();
  const cleanContent = String(content || '').trim();
  if (!cleanContent) {
    throw new Error(`No readable text found in ${cleanFilename}`);
  }

  const cleanTitle =
    String(title || '').trim() ||
    cleanFilename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const cleanSummary =
    String(summary || '').trim() || cleanContent.replace(/\s+/g, ' ').slice(0, 220);
  const now = new Date().toISOString();

  const existing = get(
    'SELECT id FROM knowledge_docs WHERE filename = ? AND COALESCE(source_zip, ?) = ?',
    [cleanFilename, '', String(sourceZip || '')],
  );

  if (existing) {
    run(
      `UPDATE knowledge_docs
       SET file_type = ?, title = ?, content = ?, summary = ?, char_count = ?, is_active = 1, updated_at = ?
       WHERE id = ?`,
      [fileType, cleanTitle, cleanContent, cleanSummary, cleanContent.length, now, existing.id],
    );
    persistDb();
    return get('SELECT * FROM knowledge_docs WHERE id = ?', [existing.id]);
  }

  const id = `kb-${randomUUID().slice(0, 8)}`;
  run(
    `INSERT INTO knowledge_docs
     (id, filename, file_type, source_zip, title, content, summary, char_count, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [id, cleanFilename, fileType, String(sourceZip || ''), cleanTitle, cleanContent, cleanSummary, cleanContent.length, now, now],
  );
  persistDb();
  return get('SELECT * FROM knowledge_docs WHERE id = ?', [id]);
}

export function toggleKnowledgeDoc(id, isActive) {
  const existing = get('SELECT id FROM knowledge_docs WHERE id = ?', [id]);
  if (!existing) return null;
  run('UPDATE knowledge_docs SET is_active = ?, updated_at = ? WHERE id = ?', [
    isActive ? 1 : 0,
    new Date().toISOString(),
    id,
  ]);
  persistDb();
  return get('SELECT id, filename, file_type, source_zip, title, summary, char_count, is_active, created_at, updated_at FROM knowledge_docs WHERE id = ?', [id]);
}

export function deleteKnowledgeDoc(id) {
  const existing = get('SELECT id FROM knowledge_docs WHERE id = ?', [id]);
  if (!existing) return false;
  run('DELETE FROM knowledge_docs WHERE id = ?', [id]);
  persistDb();
  return true;
}

// ==========================================
// 360-DEGREE CLIENT INTEL PROFILE (CATEGORIES A, B, C)
// ==========================================

export function upsertClientIntel(data = {}, { skipPersist = false } = {}) {
  const targetType = String(data.target_type || data.targetType || 'call').trim();
  const targetId = String(data.target_id || data.targetId || '').trim();
  if (!targetId) throw new Error('target_id is required for client intel');

  const now = new Date().toISOString();
  const existing = get(
    'SELECT id, synced_to_zoho, zoho_synced_at FROM client_intel WHERE target_type = ? AND target_id = ?',
    [targetType, targetId],
  );

  const companyName = data.company_name ? String(data.company_name).trim() : null;
  const companyWebsite = data.company_website ? String(data.company_website).trim() : null;
  const industry = data.industry ? String(data.industry).trim() : null;
  const companyEmail = data.company_email ? String(data.company_email).trim() : null;
  const location = data.location ? String(data.location).trim() : null;
  const employeeCount = data.employee_count ? String(data.employee_count).trim() : null;
  const annualTurnover = data.annual_turnover ? String(data.annual_turnover).trim() : null;
  const companyType = data.company_type ? String(data.company_type).trim() : null;
  const businessCategory = data.business_category ? String(data.business_category).trim() : null;

  const contactName = data.contact_name ? String(data.contact_name).trim() : null;
  const contactEmail = data.contact_email ? String(data.contact_email).trim() : null;
  const contactDesignation = data.contact_designation ? String(data.contact_designation).trim() : null;
  const contactDepartment = data.contact_department ? String(data.contact_department).trim() : null;
  const contactPhone = data.contact_phone ? String(data.contact_phone).trim() : null;
  const decisionMaker = data.decision_maker ? String(data.decision_maker).trim() : null;
  const seniority = data.seniority ? String(data.seniority).trim() : null;

  const leadTemperature = data.lead_temperature ? String(data.lead_temperature).trim() : null;
  const leadSource = data.lead_source ? String(data.lead_source).trim() : 'Calling';
  const clientRequirement = data.client_requirement ? String(data.client_requirement).trim() : null;
  const currentVendor = data.current_vendor && data.current_vendor !== 'Not Disclosed' ? String(data.current_vendor).trim() : null;
  const mainProblem = data.main_problem && data.main_problem !== 'Not Disclosed' ? String(data.main_problem).trim() : null;
  const budget = data.budget && data.budget !== 'Not Disclosed' ? String(data.budget).trim() : null;
  const lastInteraction = data.last_interaction ? String(data.last_interaction).trim() : null;
  const nextFollowup = data.next_followup && data.next_followup !== 'Not Scheduled' ? String(data.next_followup).trim() : null;

  const rawTranscript = String(data.raw_transcript || '');
  const extractionSource = String(data.extraction_source || 'ai_verified');
  const isVerified = data.is_verified ? 1 : 0;
  const leadId = data.lead_id || data.leadId || null;
  const callId = data.call_id || data.callId || (targetType === 'call' ? targetId : null);

  if (existing) {
    run(
      `UPDATE client_intel
       SET lead_id = COALESCE(?, lead_id),
           call_id = COALESCE(?, call_id),
           company_name = ?,
           company_website = ?,
           industry = ?,
           company_email = ?,
           location = ?,
           employee_count = ?,
           annual_turnover = ?,
           company_type = ?,
           business_category = ?,
           contact_name = ?,
           contact_email = ?,
           contact_designation = ?,
           contact_department = ?,
           contact_phone = ?,
           decision_maker = ?,
           seniority = ?,
           lead_temperature = ?,
           lead_source = ?,
           client_requirement = ?,
           current_vendor = ?,
           main_problem = ?,
           budget = ?,
           last_interaction = ?,
           next_followup = ?,
           raw_transcript = COALESCE(NULLIF(?, ''), raw_transcript),
           extraction_source = ?,
           is_verified = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        leadId,
        callId,
        companyName,
        companyWebsite,
        industry,
        companyEmail,
        location,
        employeeCount,
        annualTurnover,
        companyType,
        businessCategory,
        contactName,
        contactEmail,
        contactDesignation,
        contactDepartment,
        contactPhone,
        decisionMaker,
        seniority,
        leadTemperature,
        leadSource,
        clientRequirement,
        currentVendor,
        mainProblem,
        budget,
        lastInteraction,
        nextFollowup,
        rawTranscript,
        extractionSource,
        isVerified,
        now,
        existing.id,
      ],
    );
    if (!skipPersist) persistDb();
    return get('SELECT * FROM client_intel WHERE id = ?', [existing.id]);
  }

  const id = `ci-${randomUUID().slice(0, 8)}`;
  run(
    `INSERT INTO client_intel
     (id, target_type, target_id, lead_id, call_id,
      company_name, company_website, industry, company_email, location,
      employee_count, annual_turnover, company_type, business_category,
      contact_name, contact_email, contact_designation, contact_department,
      contact_phone, decision_maker, seniority,
      lead_temperature, lead_source, client_requirement, current_vendor,
      main_problem, budget, last_interaction, next_followup,
      raw_transcript, extraction_source, is_verified, synced_to_zoho, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      id,
      targetType,
      targetId,
      leadId,
      callId,
      companyName,
      companyWebsite,
      industry,
      companyEmail,
      location,
      employeeCount,
      annualTurnover,
      companyType,
      businessCategory,
      contactName,
      contactEmail,
      contactDesignation,
      contactDepartment,
      contactPhone,
      decisionMaker,
      seniority,
      leadTemperature,
      leadSource,
      clientRequirement,
      currentVendor,
      mainProblem,
      budget,
      lastInteraction,
      nextFollowup,
      rawTranscript,
      extractionSource,
      isVerified,
      now,
      now,
    ],
  );
  if (!skipPersist) persistDb();
  return get('SELECT * FROM client_intel WHERE id = ?', [id]);
}

export function getClientIntelByTarget(targetType = 'call', targetId) {
  if (!targetId) return null;
  return get('SELECT * FROM client_intel WHERE target_type = ? AND target_id = ?', [targetType, String(targetId)]);
}

export function getClientIntelById(id) {
  if (!id) return null;
  return get('SELECT * FROM client_intel WHERE id = ?', [String(id)]);
}

export function listClientIntel({ limit = 500, offset = 0, search = '', temperature = '' } = {}) {
  const conditions = ['1=1'];
  const params = [];

  if (search) {
    conditions.push('(ci.company_name LIKE ? OR ci.contact_name LIKE ? OR ci.location LIKE ? OR ci.contact_phone LIKE ? OR c.client_phone LIKE ? OR c.executive_name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (temperature) {
    conditions.push('LOWER(ci.lead_temperature) = LOWER(?)');
    params.push(temperature);
  }

  params.push(limit, offset);
  return all(
    `SELECT ci.*,
            c.created_at AS call_time,
            c.executive_name AS call_executive_name,
            c.duration_seconds AS call_duration_seconds,
            l.client_phone AS lead_client_phone
     FROM client_intel ci
     LEFT JOIN calls c ON c.id = COALESCE(NULLIF(ci.call_id, ''), ci.target_id)
     LEFT JOIN leads l ON l.id = ci.lead_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY COALESCE(c.created_at, ci.created_at) DESC
     LIMIT ? OFFSET ?`,
    params,
  );
}

export function countClientIntel({ search = '', temperature = '' } = {}) {
  const conditions = ['1=1'];
  const params = [];

  if (search) {
    conditions.push('(ci.company_name LIKE ? OR ci.contact_name LIKE ? OR ci.location LIKE ? OR ci.contact_phone LIKE ? OR c.client_phone LIKE ? OR c.executive_name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (temperature) {
    conditions.push('LOWER(ci.lead_temperature) = LOWER(?)');
    params.push(temperature);
  }

  const row = get(
    `SELECT COUNT(*) AS count
     FROM client_intel ci
     LEFT JOIN calls c ON c.id = COALESCE(NULLIF(ci.call_id, ''), ci.target_id)
     WHERE ${conditions.join(' AND ')}`,
    params,
  );
  return row?.count ?? 0;
}

/**
 * Ensures every real completed call in `calls` has a clean baseline client_intel row
 * (metadata-only with zero fake/guessed data) so all real call dates appear chronologically.
 */
export function ensureRealCallsHaveClientIntel({ skipPersist = false } = {}) {
  const missingCalls = all(
    `SELECT c.*
     FROM calls c
     LEFT JOIN client_intel ci ON ci.target_type = 'call' AND ci.target_id = c.id
     WHERE ci.id IS NULL
       AND c.id NOT LIKE 'call-0%'
       AND c.id != 'call-10'
       AND c.id NOT LIKE 'sim-call%'
     ORDER BY c.created_at DESC`,
  );

  if (missingCalls.length === 0) return 0;

  // Build fast lookup maps by normalized last-10 phone for zero-fake CRM identity matching
  const zohoByPhone = new Map();
  try {
    for (const z of all('SELECT account_name, phone FROM zoho_accounts WHERE phone IS NOT NULL')) {
      const k = normalizePhoneLast10(z.phone);
      if (k && z.account_name && !isPlaceholderLabel(z.account_name) && !zohoByPhone.has(k)) {
        zohoByPhone.set(k, String(z.account_name).trim());
      }
    }
  } catch {}

  const leadByPhone = new Map();
  for (const l of all('SELECT id, company, client_name, client_phone FROM leads WHERE client_phone IS NOT NULL')) {
    const k = normalizePhoneLast10(l.client_phone);
    if (k && !leadByPhone.has(k)) leadByPhone.set(k, l);
  }

  const intelByPhone = new Map();
  for (const row of all('SELECT company_name, contact_name, contact_phone FROM client_intel WHERE contact_phone IS NOT NULL ORDER BY updated_at DESC')) {
    const k = normalizePhoneLast10(row.contact_phone);
    if (k && !intelByPhone.has(k)) intelByPhone.set(k, row);
  }

  let createdCount = 0;
  for (const call of missingCalls) {
    const rawPhone = String(call.client_phone || '').trim();
    const norm = rawPhone ? normalizePhoneLast10(rawPhone) : null;
    const lead = norm ? leadByPhone.get(norm) : null;
    const prevIntel = norm ? intelByPhone.get(norm) : null;
    const zohoName = norm ? zohoByPhone.get(norm) : null;

    const verifiedCompany =
      zohoName ||
      (lead?.company && !isPlaceholderLabel(lead.company) ? String(lead.company).trim() : null) ||
      (prevIntel?.company_name && !isPlaceholderLabel(prevIntel.company_name) ? String(prevIntel.company_name).trim() : null) ||
      (!isPlaceholderLabel(call.client_name) ? String(call.client_name).trim() : null);

    const verifiedContact =
      (lead?.client_name && !isPlaceholderLabel(lead.client_name) && lead.client_name !== verifiedCompany ? String(lead.client_name).trim() : null) ||
      (prevIntel?.contact_name && !isPlaceholderLabel(prevIntel.contact_name) && prevIntel.contact_name !== verifiedCompany ? String(prevIntel.contact_name).trim() : null);

    const lastInteraction = call.created_at
      ? `Call on ${new Date(call.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`
      : null;

    upsertClientIntel(
      {
        target_type: 'call',
        target_id: call.id,
        lead_id: call.lead_id || lead?.id || null,
        call_id: call.id,
        company_name: verifiedCompany,
        contact_name: verifiedContact,
        contact_phone: rawPhone || (norm ? `+91${norm}` : null),
        lead_source: 'Calling',
        last_interaction: lastInteraction,
        raw_transcript: '',
        extraction_source: 'unverified',
        is_verified: 0,
      },
      { skipPersist: true },
    );
    createdCount += 1;
  }

  if (createdCount > 0 && !skipPersist) {
    persistDb();
  }
  return createdCount;
}

export function syncClientIntelToZoho(id) {
  const intel = getClientIntelById(id);
  if (!intel) throw new Error('Client intel record not found');
  const now = new Date().toISOString();

  // 1. Upsert into zoho_accounts
  upsertZohoAccount({
    id: `acc-${intel.id}`,
    accountName: intel.company_name,
    phone: intel.contact_phone || '',
    website: intel.company_website || '',
    industry: intel.industry || '',
    annualRevenue: intel.annual_turnover || '',
    billingCity: intel.location || '',
  });

  // 2. If lead_id present, update lead
  if (intel.lead_id) {
    run(
      `UPDATE leads
       SET company = COALESCE(?, company),
           hotness = ?,
           next_action = ?
       WHERE id = ?`,
      [
        intel.company_name,
        intel.lead_temperature,
        intel.next_followup,
        intel.lead_id,
      ],
    );
  }

  // 3. Mark client_intel as synced to Zoho
  run(
    'UPDATE client_intel SET synced_to_zoho = 1, zoho_synced_at = ?, updated_at = ? WHERE id = ?',
    [now, now, id],
  );
  persistDb();

  return getClientIntelById(id);
}

// ============================================================
// Role-Based User Auth & Executive Tracking Dashboard
// ============================================================

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email || '',
    role: user.role || 'executive',
    phone: user.phone || '',
    is_active: Number(user.is_active ?? 1) === 1,
    has_password: Boolean(user.password_hash),
    last_login_at: user.last_login_at || null,
  };
}

export function getUserAuthById(id) {
  if (!id) return null;
  return get(
    `SELECT u.id, u.name, u.email, u.role, u.password_hash, u.is_active, u.last_login_at,
            d.employee_phone AS phone
     FROM users u
     LEFT JOIN devices d ON d.user_id = u.id
     WHERE u.id = ?
     LIMIT 1`,
    [id],
  );
}

export function getUserAuthByEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  return get(
    `SELECT u.id, u.name, u.email, u.role, u.password_hash, u.is_active, u.last_login_at,
            d.employee_phone AS phone
     FROM users u
     LEFT JOIN devices d ON d.user_id = u.id
     WHERE LOWER(u.email) = ?
     LIMIT 1`,
    [clean],
  );
}

export function recordUserLogin(id) {
  if (!id) return;
  run('UPDATE users SET last_login_at = ? WHERE id = ?', [new Date().toISOString(), id]);
  persistDb();
}

export function ensureDefaultAdminUser(hashPasswordFn) {
  const adminEmail = String(process.env.ADMIN_EMAIL || 'admin@climeto.com').trim().toLowerCase();
  const adminPassword = String(process.env.ADMIN_PASSWORD || 'Climeto@2026');
  const existingAdmin = get(
    "SELECT id, password_hash FROM users WHERE LOWER(role) IN ('admin', 'manager') AND password_hash IS NOT NULL AND password_hash != '' LIMIT 1",
  );
  if (existingAdmin) return existingAdmin;

  const byEmail = get('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1', [adminEmail]);
  const hash = hashPasswordFn(adminPassword);
  if (byEmail) {
    run("UPDATE users SET role = 'admin', password_hash = ?, is_active = 1 WHERE id = ?", [hash, byEmail.id]);
    persistDb();
    return getUserAuthById(byEmail.id);
  }

  const adminId = 'u-admin';
  run(
    "INSERT OR REPLACE INTO users (id, name, email, role, password_hash, is_active) VALUES (?, ?, ?, 'admin', ?, 1)",
    [adminId, 'Climeto Admin', adminEmail, hash],
  );
  persistDb();
  return getUserAuthById(adminId);
}

export function listAuthUsers() {
  return all(
    `SELECT u.id, u.name, u.email, u.role, u.password_hash, u.is_active, u.last_login_at,
            d.employee_phone AS phone
     FROM users u
     LEFT JOIN devices d ON d.user_id = u.id
     ORDER BY CASE WHEN LOWER(u.role) IN ('admin','manager') THEN 0 ELSE 1 END, u.name ASC`,
  ).map(sanitizeUser);
}

export function upsertAuthUser({ id = '', name, email, phone = '', role = 'executive', passwordHash = null, isActive = true } = {}) {
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(phone || '').trim();
  const cleanRole = ['admin', 'manager', 'executive'].includes(String(role || '').toLowerCase())
    ? String(role).toLowerCase()
    : 'executive';

  if (!cleanName && !id) throw new Error('Name is required');
  if (!cleanEmail && !id) throw new Error('Company email is required');

  const existing =
    (id ? get('SELECT * FROM users WHERE id = ?', [id]) : null) ||
    (cleanEmail ? get('SELECT * FROM users WHERE LOWER(email) = ?', [cleanEmail]) : null) ||
    (cleanName
      ? get(
          "SELECT * FROM users WHERE LOWER(name) = ? AND (password_hash IS NULL OR password_hash = '') LIMIT 1",
          [cleanName.toLowerCase()],
        )
      : null);

  let targetId = existing?.id || id;
  if (existing) {
    const nextName = cleanName || existing.name;
    const nextEmail = cleanEmail || existing.email;
    run(
      `UPDATE users
       SET name = ?, email = ?, role = ?, is_active = ?,
           password_hash = COALESCE(?, password_hash)
       WHERE id = ?`,
      [nextName, nextEmail, cleanRole, isActive ? 1 : 0, passwordHash || null, existing.id],
    );
  } else {
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'user';
    targetId = `u-${slug}-${randomUUID().slice(0, 4)}`;
    run(
      `INSERT INTO users (id, name, email, role, password_hash, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [targetId, cleanName, cleanEmail, cleanRole, passwordHash || null, isActive ? 1 : 0],
    );
  }

  if (cleanPhone) {
    const dev = get('SELECT id FROM devices WHERE user_id = ?', [targetId]);
    if (dev) {
      run('UPDATE devices SET employee_name = ?, employee_phone = ? WHERE id = ?', [
        cleanName || existing?.name || 'Executive',
        cleanPhone,
        dev.id,
      ]);
    } else {
      run(
        'INSERT INTO devices (id, user_id, employee_name, employee_phone) VALUES (?, ?, ?, ?)',
        [`dev-${targetId}`, targetId, cleanName || existing?.name || 'Executive', cleanPhone],
      );
    }
  }

  persistDb();
  return sanitizeUser(getUserAuthById(targetId));
}

export function updateUserPassword(id, passwordHash) {
  const existing = get('SELECT id FROM users WHERE id = ?', [id]);
  if (!existing) return null;
  run('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
  persistDb();
  return sanitizeUser(getUserAuthById(id));
}

function resolveRangeCutoff(range = 'all') {
  const r = String(range || 'all').toLowerCase();
  const now = new Date();
  if (r === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.toISOString();
  }
  if (r === '7d') {
    return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  }
  if (r === '30d') {
    return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  }
  return '';
}

function matchesExecIdentity(recordVal, scope) {
  if (!scope) return true;
  const raw = String(recordVal || '').trim().toLowerCase();
  if (!raw) return false;
  const name = String(scope.name || '').trim().toLowerCase();
  const email = String(scope.email || '').trim().toLowerCase();
  const digits10 = String(scope.phone || '').replace(/\D/g, '').slice(-10);
  if (name && (raw === name || raw.includes(name))) return true;
  if (email && (raw === email || raw.includes(email))) return true;
  if (digits10 && digits10.length === 10 && raw.replace(/\D/g, '').endsWith(digits10)) return true;
  return false;
}

export function filterRecordsForExecutive(records = [], scope, getters = []) {
  if (!scope) return records;
  return records.filter((rec) =>
    getters.some((fn) => matchesExecIdentity(fn(rec), scope)),
  );
}

export function getScopedDashboardData(execScope = null) {
  if (!execScope) return getDashboardData();

  const allCalls = listCalls({}).filter(
    (c) => matchesExecIdentity(c.executive_name, execScope) || (execScope.userId && c.user_id === execScope.userId),
  );
  const allWa = all(
    `SELECT * FROM whatsapp_messages
     WHERE length(replace(client_phone, '+', '')) <= 15
       AND client_phone NOT LIKE '+120363%'
     ORDER BY timestamp DESC`,
  ).filter((w) => matchesExecIdentity(w.executive_name, execScope));

  const allEmails = all('SELECT * FROM zoho_emails ORDER BY sent_at DESC').filter(
    (e) => matchesExecIdentity(e.executive_email, execScope) || matchesExecIdentity(e.executive_name, execScope),
  );

  const leadIds = new Set();
  for (const r of [...allCalls, ...allWa, ...allEmails]) {
    if (r.lead_id) leadIds.add(r.lead_id);
  }
  const allLeads = listLeads().filter(
    (l) => leadIds.has(l.id) || (execScope.userId && l.owner_id === execScope.userId) || matchesExecIdentity(l.owner_id, execScope),
  );
  const evals = listPitchEvaluations({ limit: 1000 }).filter((ev) => matchesExecIdentity(ev.executive_name, execScope));
  const avgPitch = evals.length
    ? Number((evals.reduce((s, e) => s + Number(e.manager_score ?? e.overall_score ?? 0), 0) / evals.length).toFixed(1))
    : null;

  return {
    stats: {
      total_calls: allCalls.length,
      total_leads: allLeads.length,
      zoho_leads: allLeads.filter((l) => String(l.id).startsWith('zoho-')).length,
      hot_leads: allLeads.filter((l) => l.hotness === 'hot').length,
      promises: allCalls.filter((c) => c.promise && !['No promise', 'No firm promise'].includes(c.promise)).length,
      whatsapp_messages: allWa.length,
      campaign_events: 0,
      zoho_emails: allEmails.length,
      pitch_evaluated: evals.length,
      avg_pitch_score: avgPitch,
    },
    recent: allCalls.slice(0, 5),
    recentWhatsApp: allWa.slice(0, 5),
    recentCampaigns: [],
    teamSnapshot: [
      {
        executive_name: execScope.name,
        call_count: allCalls.length,
        evaluated_count: evals.length,
        avg_score: avgPitch,
      },
    ],
    recentLeads: allLeads.slice(0, 6),
  };
}

export function getExecutivesDashboard({ range = 'all', search = '' } = {}) {
  const cutoff = resolveRangeCutoff(range);
  const authUsers = listAuthUsers();
  const userByKey = new Map();
  for (const u of authUsers) {
    userByKey.set(u.name.toLowerCase(), u);
    if (u.email) userByKey.set(u.email.toLowerCase(), u);
  }

  const buckets = new Map();
  function ensureBucket(rawIdentifier) {
    const resolved = resolveUnifiedExecutive(rawIdentifier || 'Sales Executive');
    const key = resolved.canonicalName;
    if (!key) return null;
    if (!buckets.has(key)) {
      const authMeta = userByKey.get(key.toLowerCase()) || userByKey.get((resolved.email || '').toLowerCase()) || null;
      buckets.set(key, {
        key,
        user_id: resolved.userId || authMeta?.id || null,
        name: key,
        email: resolved.email || authMeta?.email || '',
        phone: resolved.phone || authMeta?.phone || '',
        role: authMeta?.role || 'executive',
        is_active: authMeta ? authMeta.is_active : true,
        has_login: authMeta ? authMeta.has_password : false,
        last_login_at: authMeta?.last_login_at || null,
        calls: 0,
        talk_seconds: 0,
        promises: 0,
        whatsapp_sent: 0,
        whatsapp_received: 0,
        wa_clients: new Set(),
        emails_sent: 0,
        emails_received: 0,
        lead_ids: new Set(),
        pitch_evaluated: 0,
        pitch_score_sum: 0,
        pillar_sums: { opener: 0, discovery: 0, value_pitch: 0, objection_handling: 0, closing: 0, followup: 0 },
        pillar_counts: { opener: 0, discovery: 0, value_pitch: 0, objection_handling: 0, closing: 0, followup: 0 },
        gap_counts: new Map(),
        last_active_at: null,
      });
    }
    return buckets.get(key);
  }

  function touchActive(bucket, ts) {
    if (!ts) return;
    if (!bucket.last_active_at || new Date(ts).getTime() > new Date(bucket.last_active_at).getTime()) {
      bucket.last_active_at = ts;
    }
  }

  // Seed buckets with all registered non-admin executives
  for (const u of authUsers) {
    if (u.role === 'executive') ensureBucket(u.name);
  }

  // 1. Calls
  const callRows = cutoff
    ? all('SELECT id, lead_id, executive_name, duration_seconds, promise, created_at FROM calls WHERE created_at >= ?', [cutoff])
    : all('SELECT id, lead_id, executive_name, duration_seconds, promise, created_at FROM calls');
  for (const c of callRows) {
    const b = ensureBucket(c.executive_name);
    if (!b) continue;
    b.calls += 1;
    b.talk_seconds += Number(c.duration_seconds || 0);
    if (c.promise && !['No promise', 'No firm promise', 'Pending follow-up'].includes(c.promise)) {
      b.promises += 1;
    }
    if (c.lead_id) b.lead_ids.add(c.lead_id);
    touchActive(b, c.created_at);
  }

  // 2. WhatsApp messages
  const waRows = cutoff
    ? all(
        `SELECT id, lead_id, executive_name, client_phone, direction, timestamp
         FROM whatsapp_messages
         WHERE timestamp >= ?
           AND length(replace(client_phone, '+', '')) <= 15
           AND client_phone NOT LIKE '+120363%'`,
        [cutoff],
      )
    : all(
        `SELECT id, lead_id, executive_name, client_phone, direction, timestamp
         FROM whatsapp_messages
         WHERE length(replace(client_phone, '+', '')) <= 15
           AND client_phone NOT LIKE '+120363%'`,
      );
  for (const w of waRows) {
    const b = ensureBucket(w.executive_name);
    if (!b) continue;
    if (w.direction === 'incoming') b.whatsapp_received += 1;
    else b.whatsapp_sent += 1;
    if (w.client_phone) b.wa_clients.add(w.client_phone);
    if (w.lead_id) b.lead_ids.add(w.lead_id);
    touchActive(b, w.timestamp);
  }

  // 3. Zoho Emails
  const emailRows = cutoff
    ? all('SELECT id, lead_id, executive_name, executive_email, direction, sent_at FROM zoho_emails WHERE sent_at >= ?', [cutoff])
    : all('SELECT id, lead_id, executive_name, executive_email, direction, sent_at FROM zoho_emails');
  for (const e of emailRows) {
    const b = ensureBucket(e.executive_email || e.executive_name);
    if (!b) continue;
    if (e.direction === 'outbound') b.emails_sent += 1;
    else b.emails_received += 1;
    if (e.lead_id) b.lead_ids.add(e.lead_id);
    touchActive(b, e.sent_at);
  }

  // 4. Pitch Evaluations
  const evalRows = listPitchEvaluations({ limit: 1500 }).filter((ev) => !cutoff || (ev.created_at && ev.created_at >= cutoff));
  for (const ev of evalRows) {
    const b = ensureBucket(ev.executive_name);
    if (!b) continue;
    b.pitch_evaluated += 1;
    b.pitch_score_sum += Number(ev.manager_score ?? ev.overall_score ?? 0);
    for (const p of Object.keys(b.pillar_sums)) {
      const val = Number(ev.scores?.[p]);
      if (!Number.isNaN(val) && val > 0) {
        b.pillar_sums[p] += val;
        b.pillar_counts[p] += 1;
      }
    }
    for (const gap of ev.gaps || []) {
      const g = String(gap).trim();
      if (g) b.gap_counts.set(g, (b.gap_counts.get(g) || 0) + 1);
    }
  }

  // 5. Leads & Hot Leads map
  const allLeads = all('SELECT id, owner_id, hotness, zoho_url FROM leads');
  const leadById = new Map(allLeads.map((l) => [l.id, l]));

  const executives = Array.from(buckets.values())
    .map((b) => {
      if (b.user_id) {
        for (const l of allLeads) {
          if (l.owner_id === b.user_id || String(l.owner_id || '').toLowerCase() === b.name.toLowerCase()) {
            b.lead_ids.add(l.id);
          }
        }
      }
      let hotLeads = 0;
      let zohoLeads = 0;
      for (const lid of b.lead_ids) {
        const l = leadById.get(lid);
        if (!l) continue;
        if (l.hotness === 'hot') hotLeads += 1;
        if (String(l.id).startsWith('zoho-') || l.zoho_url) zohoLeads += 1;
      }

      const pillars = {};
      let weakestPillar = null;
      let lowestVal = Infinity;
      for (const p of Object.keys(b.pillar_sums)) {
        const avg = b.pillar_counts[p] > 0 ? Number((b.pillar_sums[p] / b.pillar_counts[p]).toFixed(1)) : 0;
        pillars[p] = avg;
        if (b.pillar_counts[p] > 0 && avg < lowestVal) {
          lowestVal = avg;
          weakestPillar = p;
        }
      }

      const topFocus = Array.from(b.gap_counts.entries()).sort((a, c) => c[1] - a[1])[0]?.[0] || '';
      const avgPitch = b.pitch_evaluated > 0 ? Number((b.pitch_score_sum / b.pitch_evaluated).toFixed(1)) : null;

      return {
        key: b.key,
        user_id: b.user_id,
        name: b.name,
        email: b.email,
        phone: b.phone,
        role: b.role,
        is_active: b.is_active,
        has_login: b.has_login,
        last_login_at: b.last_login_at,
        calls: b.calls,
        talk_minutes: Math.round(b.talk_seconds / 60),
        avg_call_sec: b.calls > 0 ? Math.round(b.talk_seconds / b.calls) : 0,
        promises: b.promises,
        whatsapp_sent: b.whatsapp_sent,
        whatsapp_received: b.whatsapp_received,
        whatsapp_total: b.whatsapp_sent + b.whatsapp_received,
        whatsapp_clients: b.wa_clients.size,
        emails_sent: b.emails_sent,
        emails_received: b.emails_received,
        emails_total: b.emails_sent + b.emails_received,
        leads_total: b.lead_ids.size,
        hot_leads: hotLeads,
        zoho_leads: zohoLeads,
        pitch_evaluated: b.pitch_evaluated,
        avg_pitch_score: avgPitch,
        weakest_pillar: weakestPillar,
        pillars,
        top_focus: topFocus,
        last_active_at: b.last_active_at,
      };
    })
    .filter((ex) => {
      const q = String(search || '').trim().toLowerCase();
      if (!q) return true;
      return `${ex.name} ${ex.email} ${ex.phone}`.toLowerCase().includes(q);
    })
    .sort((a, b) => (b.calls + b.whatsapp_total + b.emails_total) - (a.calls + a.whatsapp_total + a.emails_total));

  const scoredExecs = executives.filter((e) => e.avg_pitch_score != null);
  const teamAvgPitch = scoredExecs.length
    ? Number((scoredExecs.reduce((s, e) => s + e.avg_pitch_score, 0) / scoredExecs.length).toFixed(1))
    : null;

  return {
    range,
    team_summary: {
      total_executives: executives.length,
      total_calls: executives.reduce((s, e) => s + e.calls, 0),
      total_talk_minutes: executives.reduce((s, e) => s + e.talk_minutes, 0),
      total_whatsapp: executives.reduce((s, e) => s + e.whatsapp_total, 0),
      total_emails: executives.reduce((s, e) => s + e.emails_total, 0),
      total_hot_leads: executives.reduce((s, e) => s + e.hot_leads, 0),
      team_avg_pitch: teamAvgPitch,
    },
    executives,
  };
}

export function getExecutiveDetail(executiveKey, { range = 'all' } = {}) {
  const cutoff = resolveRangeCutoff(range);
  const dash = getExecutivesDashboard({ range });
  const targetLower = String(executiveKey || '').trim().toLowerCase();
  const profile = dash.executives.find(
    (e) =>
      e.key.toLowerCase() === targetLower ||
      String(e.user_id || '').toLowerCase() === targetLower ||
      String(e.email || '').toLowerCase() === targetLower,
  );
  if (!profile) return null;

  const scope = { userId: profile.user_id, name: profile.name, email: profile.email, phone: profile.phone };
  const calls = listCalls({})
    .filter((c) => (!cutoff || c.created_at >= cutoff) && (matchesExecIdentity(c.executive_name, scope) || (scope.userId && c.user_id === scope.userId)))
    .slice(0, 50);

  const whatsapp = all(
    `SELECT * FROM whatsapp_messages
     WHERE length(replace(client_phone, '+', '')) <= 15
       AND client_phone NOT LIKE '+120363%'
     ORDER BY timestamp DESC LIMIT 300`,
  )
    .filter((w) => (!cutoff || w.timestamp >= cutoff) && matchesExecIdentity(w.executive_name, scope))
    .slice(0, 50);

  const emails = all('SELECT * FROM zoho_emails ORDER BY sent_at DESC LIMIT 200')
    .filter((e) => (!cutoff || e.sent_at >= cutoff) && (matchesExecIdentity(e.executive_email, scope) || matchesExecIdentity(e.executive_name, scope)))
    .slice(0, 50);

  const leadIds = new Set([...calls.map((c) => c.lead_id), ...whatsapp.map((w) => w.lead_id), ...emails.map((e) => e.lead_id)].filter(Boolean));
  const hotLeads = listLeads()
    .filter((l) => (leadIds.has(l.id) || (scope.userId && l.owner_id === scope.userId)) && l.hotness === 'hot')
    .slice(0, 50);

  const evaluations = listPitchEvaluations({ limit: 500 })
    .filter((ev) => (!cutoff || ev.created_at >= cutoff) && matchesExecIdentity(ev.executive_name, scope))
    .slice(0, 30);

  const roleplays = listRoleplaySessions({ executive: profile.name, limit: 15 });

  return {
    profile,
    calls,
    whatsapp,
    emails,
    hot_leads: hotLeads,
    evaluations,
    roleplays,
  };
}

export function exportExecutivesDashboardCsv({ range = 'all' } = {}) {
  const { executives } = getExecutivesDashboard({ range });
  const headers = [
    'Executive Name',
    'Email',
    'Phone',
    'Calls',
    'Talk Time (Min)',
    'WhatsApp Sent',
    'WhatsApp Received',
    'Emails Sent',
    'Emails Received',
    'Total Leads',
    'Hot Leads',
    'Pitch Evals',
    'Avg Pitch Score',
    'Weakest Pillar',
    'Last Active',
  ];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    headers.map(esc).join(','),
    ...executives.map((e) =>
      [
        e.name,
        e.email,
        e.phone,
        e.calls,
        e.talk_minutes,
        e.whatsapp_sent,
        e.whatsapp_received,
        e.emails_sent,
        e.emails_received,
        e.leads_total,
        e.hot_leads,
        e.pitch_evaluated,
        e.avg_pitch_score ?? '',
        e.weakest_pillar ?? '',
        e.last_active_at ?? '',
      ]
        .map(esc)
        .join(','),
    ),
  ];
  return lines.join('\n');
}

// ============================================================
// Auto-Synced Tasks (Calls + WhatsApp + Zoho Emails + Manual)
// ============================================================

const GENERIC_NON_ACTIONS = new Set([
  '',
  '-',
  'none',
  'n/a',
  'na',
  'no promise',
  'no firm promise',
  'no action',
  'no action needed',
  'none identified',
  'not specified',
]);

function isMeaningfulActionText(val = '') {
  const clean = String(val || '').trim();
  if (clean.length < 4) return false;
  return !GENERIC_NON_ACTIONS.has(clean.toLowerCase());
}

function addHoursIso(baseIso, hours = 24) {
  const ms = baseIso ? new Date(baseIso).getTime() : Date.now();
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return new Date(safeMs + hours * 60 * 60 * 1000).toISOString();
}

export function syncAutoTasksFromWorkspace() {
  const nowIso = new Date().toISOString();
  let inserted = 0;

  function insertAutoTask({
    sourceKey,
    sourceType,
    sourceId,
    leadId = '',
    rawExec = '',
    rawExecEmail = '',
    clientName = '',
    clientPhone = '',
    title,
    description = '',
    priority = 'medium',
    dueAt = null,
    createdAt = nowIso,
  }) {
    if (!sourceKey || !title) return;
    const existing = get('SELECT id FROM tasks WHERE source_key = ?', [sourceKey]);
    if (existing) return;

    const resolved = resolveUnifiedExecutive(rawExecEmail || rawExec || 'Sales Executive');
    const execName = resolved.canonicalName || rawExec || 'Sales Executive';
    const execEmail = resolved.email || rawExecEmail || '';
    const taskId = `task-${randomUUID().slice(0, 12)}`;

    run(
      `INSERT OR IGNORE INTO tasks
       (id, source_key, source_type, source_id, lead_id, executive_name, executive_email,
        client_name, client_phone, title, description, priority, status, due_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      [
        taskId,
        sourceKey,
        sourceType,
        String(sourceId || ''),
        String(leadId || ''),
        execName,
        execEmail,
        String(clientName || '').trim(),
        String(clientPhone || '').trim(),
        String(title).trim().slice(0, 180),
        String(description || '').trim().slice(0, 500),
        priority,
        dueAt || addHoursIso(createdAt, 24),
        createdAt || nowIso,
        nowIso,
      ],
    );
    inserted += 1;
  }

  // 1. Sync from Calls (promises, next actions, or missed/short follow-ups)
  const recentCalls = all(
    `SELECT id, lead_id, executive_name, client_name, client_phone, promise, next_action,
            summary, sentiment, duration_seconds, created_at
     FROM calls
     ORDER BY created_at DESC
     LIMIT 200`,
  );

  for (const c of recentCalls) {
    const hasPromise = isMeaningfulActionText(c.promise);
    const hasNext = isMeaningfulActionText(c.next_action);
    if (!hasPromise && !hasNext) continue;

    const clientLabel = c.client_name || c.client_phone || 'Client';
    const title = hasPromise
      ? `Call Promise (${clientLabel}): ${String(c.promise).trim()}`
      : `Call Follow-up (${clientLabel}): ${String(c.next_action).trim()}`;
    const descParts = [];
    if (hasPromise) descParts.push(`Promise: ${c.promise}`);
    if (hasNext) descParts.push(`Next Action: ${c.next_action}`);
    if (c.summary) descParts.push(`Summary: ${c.summary}`);

    insertAutoTask({
      sourceKey: `call:${c.id}`,
      sourceType: 'call',
      sourceId: c.id,
      leadId: c.lead_id || '',
      rawExec: c.executive_name,
      clientName: clientLabel,
      clientPhone: c.client_phone || '',
      title,
      description: descParts.join(' | '),
      priority: hasPromise ? 'high' : 'medium',
      dueAt: addHoursIso(c.created_at, hasPromise ? 12 : 24),
      createdAt: c.created_at || nowIso,
    });
  }

  // 2. Sync from WhatsApp (unanswered latest client messages + action-keyword client queries)
  const recentWa = all(
    `SELECT id, lead_id, executive_name, client_name, client_phone, direction, message, timestamp
     FROM whatsapp_messages
     WHERE length(replace(client_phone, '+', '')) <= 15
       AND client_phone NOT LIKE '+120363%'
     ORDER BY timestamp DESC
     LIMIT 250`,
  );

  const actionKeywordRe =
    /\b(quote|quotation|price|pricing|rate|certificate|proposal|epr|target|order|update|urgent|call|share|send|mail|invoice|payment|bhej|bata|kab|chahiye|required)\b/i;
  const seenClientThread = new Set();

  for (const w of recentWa) {
    const threadKey = `${String(w.executive_name || '').toLowerCase()}::${String(w.client_phone || '').replace(/\D/g, '').slice(-10)}`;
    const isLatestInThread = !seenClientThread.has(threadKey);
    seenClientThread.add(threadKey);

    if (w.direction !== 'incoming') continue;
    const msgText = String(w.message || '').trim();
    if (!msgText) continue;

    const isUnansweredLatest = isLatestInThread;
    const hasActionCue = actionKeywordRe.test(msgText);
    if (!isUnansweredLatest && !hasActionCue) continue;

    const clientLabel = w.client_name || w.client_phone || 'WhatsApp Client';
    const title = isUnansweredLatest
      ? `Reply on WhatsApp to ${clientLabel}`
      : `WhatsApp Action (${clientLabel})`;

    insertAutoTask({
      sourceKey: `wa:${w.id}`,
      sourceType: 'whatsapp',
      sourceId: w.id,
      leadId: w.lead_id || '',
      rawExec: w.executive_name,
      clientName: clientLabel,
      clientPhone: w.client_phone || '',
      title,
      description: msgText,
      priority: isUnansweredLatest ? 'high' : 'medium',
      dueAt: addHoursIso(w.timestamp, 6),
      createdAt: w.timestamp || nowIso,
    });
  }

  // 3. Sync from Zoho Emails (inbound client emails needing reply)
  const recentEmails = all(
    `SELECT id, lead_id, executive_name, executive_email, client_name, client_email,
            direction, subject, summary, body_snippet, sent_at
     FROM zoho_emails
     WHERE direction = 'inbound'
     ORDER BY sent_at DESC
     LIMIT 100`,
  );

  for (const e of recentEmails) {
    const subject = String(e.subject || 'Client Email').trim();
    const clientLabel = e.client_name || e.client_email || 'Client';
    insertAutoTask({
      sourceKey: `email:${e.id}`,
      sourceType: 'email',
      sourceId: e.id,
      leadId: e.lead_id || '',
      rawExec: e.executive_name,
      rawExecEmail: e.executive_email,
      clientName: clientLabel,
      clientPhone: '',
      title: `Reply to Email (${clientLabel}): ${subject}`,
      description: e.summary || e.body_snippet || subject,
      priority: 'medium',
      dueAt: addHoursIso(e.sent_at, 24),
      createdAt: e.sent_at || nowIso,
    });
  }

  if (inserted > 0) {
    persistDb();
  }
  return { inserted };
}

export function getTasksPayload({
  scope = null,
  status = '',
  sourceType = '',
  executive = '',
  search = '',
  range = 'all',
  dateFrom = '',
  dateTo = '',
  autoSync = true,
} = {}) {
  if (autoSync) {
    syncAutoTasksFromWorkspace();
  }

  let rows = all(
    `SELECT * FROM tasks
     ORDER BY
       CASE status WHEN 'pending' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'done' THEN 2 ELSE 3 END ASC,
       CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC,
       created_at DESC`,
  );

  if (scope) {
    rows = filterRecordsForExecutive(rows, scope, [
      (t) => t.executive_name,
      (t) => t.executive_email,
    ]);
  }

  // Apply date filter (quick range OR custom From/To dates)
  let startMs = null;
  let endMs = null;
  if (dateFrom || dateTo) {
    if (dateFrom) {
      const d = new Date(`${dateFrom}T00:00:00`);
      if (Number.isFinite(d.getTime())) startMs = d.getTime();
    }
    if (dateTo) {
      const d = new Date(`${dateTo}T23:59:59.999`);
      if (Number.isFinite(d.getTime())) endMs = d.getTime();
    }
  } else {
    const r = String(range || 'all').toLowerCase();
    const now = new Date();
    if (r === 'today') {
      startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
      endMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
    } else if (r === 'yesterday') {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      startMs = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 0, 0, 0, 0).getTime();
      endMs = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 23, 59, 59, 999).getTime();
    } else if (r === '7d') {
      startMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    } else if (r === '30d') {
      startMs = now.getTime() - 30 * 24 * 60 * 60 * 1000;
    }
  }

  if (startMs !== null || endMs !== null) {
    rows = rows.filter((t) => {
      const ms = t.created_at ? new Date(t.created_at).getTime() : NaN;
      if (!Number.isFinite(ms)) return false;
      if (startMs !== null && ms < startMs) return false;
      if (endMs !== null && ms > endMs) return false;
      return true;
    });
  }

  // Compute scoped stats BEFORE UI tab/search filters
  const execCountMap = new Map();
  for (const t of rows) {
    const key = t.executive_name || 'Sales Executive';
    execCountMap.set(key, (execCountMap.get(key) || 0) + 1);
  }

  const stats = {
    total: rows.length,
    pending: rows.filter((t) => t.status === 'pending').length,
    in_progress: rows.filter((t) => t.status === 'in_progress').length,
    done: rows.filter((t) => t.status === 'done').length,
    high_priority: rows.filter((t) => t.priority === 'high' && t.status !== 'done' && t.status !== 'dismissed').length,
    from_calls: rows.filter((t) => t.source_type === 'call').length,
    from_whatsapp: rows.filter((t) => t.source_type === 'whatsapp').length,
    from_emails: rows.filter((t) => t.source_type === 'email').length,
    manual: rows.filter((t) => t.source_type === 'manual').length,
    executives: Array.from(execCountMap.entries())
      .map(([name, count]) => ({ executive_name: name, task_count: count }))
      .sort((a, b) => b.task_count - a.task_count),
  };

  let filtered = rows;
  if (status && status !== 'all') {
    if (status === 'open') {
      filtered = filtered.filter((t) => t.status === 'pending' || t.status === 'in_progress');
    } else {
      filtered = filtered.filter((t) => t.status === status);
    }
  }
  if (sourceType && sourceType !== 'all') {
    filtered = filtered.filter((t) => t.source_type === sourceType);
  }
  if (!scope && executive) {
    const exLower = executive.toLowerCase();
    filtered = filtered.filter(
      (t) =>
        String(t.executive_name || '').toLowerCase().includes(exLower) ||
        String(t.executive_email || '').toLowerCase().includes(exLower),
    );
  }
  if (search) {
    const q = search.toLowerCase();
    filtered = filtered.filter((t) =>
      `${t.title || ''} ${t.description || ''} ${t.client_name || ''} ${t.client_phone || ''} ${t.executive_name || ''}`
        .toLowerCase()
        .includes(q),
    );
  }

  return { tasks: filtered, stats };
}

export function createManualTask({
  title,
  description = '',
  priority = 'medium',
  dueAt = null,
  executiveName = 'Sales Executive',
  executiveEmail = '',
  clientName = '',
  clientPhone = '',
  leadId = '',
} = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    throw new Error('Task title is required');
  }
  const cleanPriority = ['high', 'medium', 'low'].includes(String(priority).toLowerCase())
    ? String(priority).toLowerCase()
    : 'medium';
  const nowIso = new Date().toISOString();
  const id = `task-${randomUUID().slice(0, 12)}`;
  const sourceKey = `manual:${id}`;

  run(
    `INSERT INTO tasks
     (id, source_key, source_type, source_id, lead_id, executive_name, executive_email,
      client_name, client_phone, title, description, priority, status, due_at, created_at, updated_at)
     VALUES (?, ?, 'manual', '', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      id,
      sourceKey,
      String(leadId || ''),
      String(executiveName || 'Sales Executive').trim(),
      String(executiveEmail || '').trim().toLowerCase(),
      String(clientName || '').trim(),
      String(clientPhone || '').trim(),
      cleanTitle.slice(0, 180),
      String(description || '').trim().slice(0, 500),
      cleanPriority,
      dueAt || addHoursIso(nowIso, 24),
      nowIso,
      nowIso,
    ],
  );
  persistDb();
  return get('SELECT * FROM tasks WHERE id = ?', [id]);
}

export function updateTaskById(id, updates = {}, scope = null) {
  const existing = get('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!existing) return { notFound: true };

  if (scope) {
    const owns =
      matchesExecIdentity(existing.executive_name, scope) ||
      matchesExecIdentity(existing.executive_email, scope);
    if (!owns) return { forbidden: true };
  }

  const nextStatus = ['pending', 'in_progress', 'done', 'dismissed'].includes(updates.status)
    ? updates.status
    : existing.status;
  const nextPriority = ['high', 'medium', 'low'].includes(updates.priority)
    ? updates.priority
    : existing.priority;
  const nextTitle = updates.title !== undefined ? String(updates.title).trim() || existing.title : existing.title;
  const nextDesc = updates.description !== undefined ? String(updates.description).trim() : existing.description;
  const nextFeedback =
    updates.feedback !== undefined ? String(updates.feedback || '').trim().slice(0, 1000) : (existing.feedback || '');
  const nextDue = updates.dueAt !== undefined ? updates.dueAt : existing.due_at;
  const nowIso = new Date().toISOString();
  const completedAt =
    nextStatus === 'done'
      ? existing.completed_at || nowIso
      : nextStatus === 'pending' || nextStatus === 'in_progress'
        ? null
        : existing.completed_at;

  run(
    `UPDATE tasks
     SET title = ?, description = ?, feedback = ?, priority = ?, status = ?, due_at = ?, completed_at = ?, updated_at = ?
     WHERE id = ?`,
    [nextTitle, nextDesc, nextFeedback, nextPriority, nextStatus, nextDue, completedAt, nowIso, id],
  );
  persistDb();
  return { task: get('SELECT * FROM tasks WHERE id = ?', [id]) };
}

export function deleteTaskById(id, scope = null) {
  const existing = get('SELECT * FROM tasks WHERE id = ?', [id]);
  if (!existing) return { notFound: true };

  if (scope) {
    const owns =
      matchesExecIdentity(existing.executive_name, scope) ||
      matchesExecIdentity(existing.executive_email, scope);
    if (!owns) return { forbidden: true };
  }

  run('DELETE FROM tasks WHERE id = ?', [id]);
  persistDb();
  return { deleted: true, id };
}

export function getConnectedCallingNumbers() {
  const devices = all(`
    SELECT d.id, d.user_id, d.employee_name, d.employee_phone, u.name AS user_name, u.email AS user_email
    FROM devices d
    LEFT JOIN users u ON u.id = d.user_id
    WHERE d.employee_phone IS NOT NULL AND d.employee_phone != ''
    ORDER BY d.rowid ASC
  `);

  const callStats = all(`
    SELECT executive_name, COUNT(*) AS call_count, MAX(created_at) AS last_call_at
    FROM calls
    GROUP BY executive_name
  `);

  const byKey = new Map();
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;

  for (const dev of devices) {
    const rawPhone = String(dev.employee_phone || '').trim();
    const last10 = rawPhone.replace(/\D/g, '').slice(-10);
    const name = String(dev.user_name || dev.employee_name || rawPhone).trim();
    const key = last10.length === 10 ? last10 : name.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, {
        id: dev.id,
        name,
        email: dev.user_email || '',
        phone: rawPhone,
        call_count: 0,
        last_call_at: null,
        active_today: false,
      });
    }
  }

  for (const cs of callStats) {
    const execName = String(cs.executive_name || '').trim();
    if (!execName) continue;
    const resolved = resolveUnifiedExecutive(execName);
    const last10 = String(resolved.phone || execName).replace(/\D/g, '').slice(-10);
    let entry = (last10.length === 10 ? byKey.get(last10) : null) || null;
    if (!entry) {
      for (const val of byKey.values()) {
        if (val.name.toLowerCase() === (resolved.canonicalName || execName).toLowerCase()) {
          entry = val;
          break;
        }
      }
    }
    if (!entry) {
      const key = last10.length === 10 ? last10 : (resolved.canonicalName || execName).toLowerCase();
      entry = {
        id: `calling-${key}`,
        name: resolved.canonicalName || execName,
        email: resolved.email || '',
        phone: resolved.phone || '',
        call_count: 0,
        last_call_at: null,
        active_today: false,
      };
      byKey.set(key, entry);
    }
    entry.call_count += Number(cs.call_count || 0);
    if (
      cs.last_call_at &&
      (!entry.last_call_at || new Date(cs.last_call_at).getTime() > new Date(entry.last_call_at).getTime())
    ) {
      entry.last_call_at = cs.last_call_at;
    }
  }

  const numbers = Array.from(byKey.values())
    .map((item) => ({
      ...item,
      active_today: Boolean(item.last_call_at && new Date(item.last_call_at).getTime() >= cutoff24h),
    }))
    .sort((a, b) => b.call_count - a.call_count);

  return {
    total_connected: numbers.length,
    active_today_count: numbers.filter((n) => n.active_today).length,
    numbers,
  };
}





// ==========================================
// REAL COMPANY INTELLIGENCE & DOSSIER CACHE (PROMPT 1)
// ==========================================

export function saveCompanySearch({ query = '', cin = null, name = null } = {}) {
  const id = `csh-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  run(
    `INSERT INTO company_search_history (id, query, cin_selected, selected_name, searched_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, query.trim(), cin || null, name || null, now],
  );
  persistDb();
  return { id, query, cin_selected: cin, selected_name: name, searched_at: now };
}

export function getRecentCompanySearches(limit = 5) {
  const rows = all(
    `SELECT query, cin_selected, selected_name, MAX(searched_at) AS last_searched_at
     FROM company_search_history
     WHERE selected_name IS NOT NULL AND selected_name != ''
     GROUP BY selected_name
     ORDER BY last_searched_at DESC
     LIMIT ?`,
    [limit],
  );
  return rows.map((r) => ({
    name: r.selected_name,
    cin: r.cin_selected,
    query: r.query,
    searched_at: r.last_searched_at,
  }));
}

export function getCachedDossier(cin = '') {
  if (!cin) return null;
  const row = get('SELECT * FROM company_dossier_cache WHERE cin = ?', [String(cin).trim()]);
  if (!row) return null;

  const now = new Date().toISOString();
  if (row.expires_at && row.expires_at < now) {
    return null;
  }

  try {
    return {
      section_a: JSON.parse(row.section_a_json),
      fetched_at: row.fetched_at,
      expires_at: row.expires_at,
    };
  } catch {
    return null;
  }
}

export function setCachedDossier(cin = '', sectionA = {}, ttlDays = 7) {
  if (!cin) return;
  const now = new Date();
  const fetchedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
  const json = JSON.stringify(sectionA);

  const existing = get('SELECT cin FROM company_dossier_cache WHERE cin = ?', [String(cin).trim()]);
  if (existing) {
    run(
      'UPDATE company_dossier_cache SET section_a_json = ?, fetched_at = ?, expires_at = ? WHERE cin = ?',
      [json, fetchedAt, expiresAt, String(cin).trim()],
    );
  } else {
    run(
      'INSERT INTO company_dossier_cache (cin, section_a_json, fetched_at, expires_at) VALUES (?, ?, ?, ?)',
      [String(cin).trim(), json, fetchedAt, expiresAt],
    );
  }
  persistDb();
}

// ==========================================
// EVIDENCE-BACKED CALL EXTRACTIONS (PROMPT 2)
// ==========================================

export function saveCallExtraction({
  callId = '',
  fieldName = '',
  value = null,
  evidence = null,
  timestamp = null,
  confidence = 0.0,
  needsReview = false,
  source = 'call_ai',
  model = null,
} = {}) {
  if (!callId || !fieldName) return null;
  const now = new Date().toISOString();
  const id = `ce-${randomUUID().slice(0, 8)}`;
  const needsReviewInt = needsReview ? 1 : 0;
  const strVal = value !== null && value !== undefined ? (typeof value === 'object' ? JSON.stringify(value) : String(value)) : null;

  const existing = get(
    'SELECT id, source FROM call_extractions WHERE call_id = ? AND field_name = ?',
    [String(callId).trim(), String(fieldName).trim()],
  );

  if (existing) {
    if (existing.source === 'human_verified' && source !== 'human_verified') {
      return get('SELECT * FROM call_extractions WHERE id = ?', [existing.id]);
    }

    run(
      `UPDATE call_extractions
       SET value = ?, evidence = ?, timestamp = ?, confidence = ?, needs_review = ?, source = ?, model = COALESCE(?, model)
       WHERE id = ?`,
      [strVal, evidence, timestamp, confidence, needsReviewInt, source, model, existing.id],
    );
    persistDb();
    return get('SELECT * FROM call_extractions WHERE id = ?', [existing.id]);
  }

  run(
    `INSERT INTO call_extractions
     (id, call_id, field_name, value, evidence, timestamp, confidence, needs_review, source, model, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      String(callId).trim(),
      String(fieldName).trim(),
      strVal,
      evidence,
      timestamp,
      confidence,
      needsReviewInt,
      source,
      model,
      now,
    ],
  );
  persistDb();
  return get('SELECT * FROM call_extractions WHERE id = ?', [id]);
}

export function saveBatchCallExtractions(callId, validatedAnalysis, model = 'gemini') {
  if (!callId || !validatedAnalysis) return [];
  const results = [];

  const cp = validatedAnalysis.contact_person || {};
  for (const [key, data] of Object.entries(cp)) {
    const saved = saveCallExtraction({
      callId,
      fieldName: `contact_person.${key}`,
      value: data.value,
      evidence: data.evidence,
      timestamp: data.timestamp,
      confidence: data.confidence,
      needsReview: data.needs_review,
      source: 'call_ai',
      model,
    });
    if (saved) results.push(saved);
  }

  const si = validatedAnalysis.sales_intelligence || {};
  for (const [key, data] of Object.entries(si)) {
    if (key === 'temperature_signals') continue;
    const val = key === 'budget' ? (data.amount_inr != null ? `${data.value} (INR ${data.amount_inr})` : data.value) : data.value;
    const saved = saveCallExtraction({
      callId,
      fieldName: `sales_intelligence.${key}`,
      value: val,
      evidence: data.evidence,
      timestamp: data.timestamp,
      confidence: data.confidence,
      needsReview: data.needs_review,
      source: 'call_ai',
      model,
    });
    if (saved) results.push(saved);
  }

  return results;
}

export function getCallExtractionsByCallId(callId = '') {
  if (!callId) return [];
  return all(
    'SELECT * FROM call_extractions WHERE call_id = ? ORDER BY field_name ASC',
    [String(callId).trim()],
  );
}

export function updateCallExtractionField({ callId = '', fieldName = '', value = null } = {}) {
  if (!callId || !fieldName) throw new Error('callId and fieldName are required');

  return saveCallExtraction({
    callId,
    fieldName,
    value,
    evidence: 'Manually verified by BD executive',
    timestamp: 'Manual',
    confidence: 1.0,
    needsReview: false,
    source: 'human_verified',
  });
}

/**
 * Returns true if this call already has AI-extracted client intel saved in DB.
 * Used to skip re-analysis on "Sync Real Calls".
 */
export function hasAnalyzedClientIntel(callId = '') {
  if (!callId) return false;
  const row = get(
    `SELECT id, extraction_source FROM client_intel
     WHERE call_id = ? AND extraction_source IN ('gemini_ai', 'ai_verified', 'ai_mca_hybrid')
     LIMIT 1`,
    [String(callId).trim()],
  );
  return Boolean(row);
}

// ─── Client Timeline, Followups & Change Log ──────────────────────────────────

export function upsertFollowup(
  {
    id = null,
    clientId,
    sourceCallId = null,
    action,
    dueAt = null,
    dateConfidence = 'unclear',
    originalQuote = null,
    status = 'pending',
    assignedTo = null,
    createdBy = 'ai',
    notes = null,
  } = {},
  { skipPersist = false } = {},
) {
  if (!clientId || !action) return null;
  const now = new Date().toISOString();

  // If sourceCallId exists and no explicit id given, check if one already exists for this call & action
  let existing = null;
  if (id) {
    existing = get('SELECT id FROM followups WHERE id = ? LIMIT 1', [id]);
  } else if (sourceCallId) {
    existing = get('SELECT id FROM followups WHERE source_call_id = ? AND action = ? LIMIT 1', [sourceCallId, action]);
  }

  const followupId = id || existing?.id || `fol-${randomUUID().slice(0, 8)}`;

  if (existing) {
    run(
      `UPDATE followups
       SET action = ?, due_at = ?, date_confidence = ?, original_quote = COALESCE(?, original_quote),
           status = ?, assigned_to = COALESCE(?, assigned_to), notes = COALESCE(?, notes), updated_at = ?
       WHERE id = ?`,
      [action, dueAt, dateConfidence, originalQuote, status, assignedTo, notes, now, followupId],
    );
  } else {
    run(
      `INSERT INTO followups
       (id, client_id, source_call_id, action, due_at, date_confidence, original_quote, status, assigned_to, created_by, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [followupId, clientId, sourceCallId, action, dueAt, dateConfidence, originalQuote, status, assignedTo, createdBy, notes, now, now],
    );
  }

  if (!skipPersist) persistDb();
  return get('SELECT * FROM followups WHERE id = ? LIMIT 1', [followupId]);
}

export function updateFollowup(id, updates = {}, { skipPersist = false } = {}) {
  if (!id) return null;
  const existing = get('SELECT * FROM followups WHERE id = ? LIMIT 1', [id]);
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextAction = updates.action !== undefined ? updates.action : existing.action;
  const nextDueAt = updates.due_at !== undefined ? updates.due_at : existing.due_at;
  const nextStatus = updates.status !== undefined ? updates.status : existing.status;
  const nextNotes = updates.notes !== undefined ? updates.notes : existing.notes;
  const nextAssigned = updates.assigned_to !== undefined ? updates.assigned_to : existing.assigned_to;
  const nextConfidence = updates.date_confidence !== undefined ? updates.date_confidence : existing.date_confidence;

  run(
    `UPDATE followups
     SET action = ?, due_at = ?, status = ?, notes = ?, assigned_to = ?, date_confidence = ?, updated_at = ?
     WHERE id = ?`,
    [nextAction, nextDueAt, nextStatus, nextNotes, nextAssigned, nextConfidence, now, id],
  );

  if (!skipPersist) persistDb();
  return get('SELECT * FROM followups WHERE id = ? LIMIT 1', [id]);
}

export function listFollowups({ clientId = null, status = null, assignedTo = null, limit = 5000 } = {}) {
  let query = `
    SELECT f.*,
           ci.company_name, ci.contact_name, ci.contact_phone,
           c.executive_name as call_executive_name, c.created_at as call_time
    FROM followups f
    LEFT JOIN client_intel ci ON ci.id = f.client_id OR ci.target_id = f.client_id
    LEFT JOIN calls c ON c.id = f.source_call_id
    WHERE 1=1
  `;
  const params = [];

  if (clientId) {
    query += ` AND (f.client_id = ? OR ci.id = ? OR ci.target_id = ?)`;
    params.push(clientId, clientId, clientId);
  }
  if (status) {
    query += ` AND f.status = ?`;
    params.push(status);
  }
  if (assignedTo) {
    query += ` AND (f.assigned_to LIKE ? OR c.executive_name LIKE ?)`;
    params.push(`%${assignedTo}%`, `%${assignedTo}%`);
  }

  query += ` ORDER BY CASE WHEN f.due_at IS NULL THEN 1 ELSE 0 END, f.due_at ASC, COALESCE(c.created_at, f.created_at) DESC LIMIT ?`;
  params.push(limit);

  return all(query, params);
}

export function logFieldChange({
  clientId,
  fieldName,
  oldValue = null,
  newValue = null,
  sourceCallId = null,
  changedBy = 'ai',
} = {}) {
  if (!clientId || !fieldName) return null;
  const oldClean = String(oldValue ?? '').trim();
  const newClean = String(newValue ?? '').trim();
  if (!newClean || oldClean === newClean) return null;

  const id = `fc-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  run(
    `INSERT INTO field_change_log
     (id, client_id, field_name, old_value, new_value, source_call_id, changed_at, changed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, clientId, fieldName, oldClean || null, newClean, sourceCallId, now, changedBy],
  );

  persistDb();
  return { id, clientId, fieldName, oldValue: oldClean, newValue: newClean, changedAt: now };
}

export function getFieldChangeLogs(clientId) {
  if (!clientId) return [];
  return all(
    `SELECT fcl.*, c.created_at as call_time, c.executive_name
     FROM field_change_log fcl
     LEFT JOIN calls c ON c.id = fcl.source_call_id
     WHERE fcl.client_id = ?
     ORDER BY fcl.changed_at DESC`,
    [clientId],
  );
}

export function addClientNote({ clientId, note, author = 'BD Executive' } = {}) {
  if (!clientId || !note) return null;
  const id = `cn-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  run(
    `INSERT INTO client_notes (id, client_id, note, author, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, clientId, String(note).trim(), author, now],
  );

  persistDb();
  return { id, clientId, note: String(note).trim(), author, created_at: now };
}

export function getClientNotes(clientId) {
  if (!clientId) return [];
  return all(
    `SELECT * FROM client_notes WHERE client_id = ? ORDER BY created_at DESC`,
    [clientId],
  );
}

/**
 * Returns complete date-wise call history for a client.
 * Matches calls by client_intel id, target_id, lead_id, or normalized last-10 phone number.
 */
export function getClientTimelineData(clientId, { sortOrder = 'DESC' } = {}) {
  if (!clientId) return { calls: [], fieldChanges: [], followups: [], notes: [] };

  const intel = get(
    `SELECT * FROM client_intel WHERE id = ? OR target_id = ? OR call_id = ? LIMIT 1`,
    [clientId, clientId, clientId],
  );

  const phone = intel?.contact_phone;
  const normPhone = phone ? normalizePhoneLast10(phone) : null;
  const leadId = intel?.lead_id;
  const directCallId = intel?.call_id || intel?.target_id;

  // Find all calls matching any of these criteria
  const matchedCalls = all(
    `SELECT c.*,
            (SELECT COUNT(*) FROM call_extractions ce WHERE ce.call_id = c.id) as extraction_count
     FROM calls c
     WHERE c.id = ?
        OR (? IS NOT NULL AND c.lead_id = ?)
        OR (? IS NOT NULL AND c.client_phone LIKE ?)
     ORDER BY c.created_at ${sortOrder === 'ASC' ? 'ASC' : 'DESC'}`,
    [directCallId || '', leadId || null, leadId || '', normPhone || null, `%${normPhone || 'NOMATCH'}`],
  );

  // Deduplicate calls by id
  const seenCallIds = new Set();
  const dedupedCalls = [];
  for (const c of matchedCalls) {
    if (seenCallIds.has(c.id)) continue;
    seenCallIds.add(c.id);

    const transcript = String(c.transcript || '').trim();
    const isPending = !transcript || transcript.length < 40 || /transcript pending/i.test(transcript);

    // Fetch key extractions for this call
    const extractions = all('SELECT field_name, value, evidence, confidence FROM call_extractions WHERE call_id = ?', [c.id]);
    const extMap = {};
    for (const e of extractions) {
      extMap[e.field_name] = e.value;
    }

    // Fetch followups for this call
    const callFollowups = all('SELECT * FROM followups WHERE source_call_id = ?', [c.id]);

    dedupedCalls.push({
      ...c,
      transcript_status: isPending ? 'missing' : 'available',
      extractions: extMap,
      followups: callFollowups,
    });
  }

  const fieldChanges = getFieldChangeLogs(intel?.id || clientId);
  const followups = listFollowups({ clientId: intel?.id || clientId });
  const notes = getClientNotes(intel?.id || clientId);

  return {
    intel,
    calls: dedupedCalls,
    fieldChanges,
    followups,
    notes,
  };
}

export function saveWebEnrichmentForClientIntel(id, enriched = {}) {
  const existing = get('SELECT * FROM client_intel WHERE id = ? LIMIT 1', [id]);
  if (!existing) return null;

  const isPhoneLike = (v) => !v || /^\+?\d[\d\s-]{7,}$/.test(String(v).trim());
  const nextCompanyName =
    isPhoneLike(existing.company_name) && enriched.company_name
      ? enriched.company_name
      : existing.company_name;
  const nextWebsite = existing.company_website || enriched.website || null;
  const nextEmail = existing.company_email || enriched.company_email || null;
  const nextLocation = existing.location || enriched.location || null;
  const nextIndustry = enriched.industry || existing.industry || null;
  const nextBusinessCat =
    existing.business_category ||
    enriched.google_category ||
    enriched.epr_profile?.waste_stream ||
    null;
  const eprJson = enriched.epr_profile ? JSON.stringify(enriched.epr_profile) : existing.epr_profile_json || null;
  const nowIso = enriched.enriched_at || new Date().toISOString();

  run(
    `UPDATE client_intel
     SET company_name = ?, company_website = ?, company_email = ?, location = ?,
         industry = ?, business_category = ?, epr_profile_json = ?, web_enriched_at = ?, updated_at = ?
     WHERE id = ?`,
    [
      nextCompanyName,
      nextWebsite,
      nextEmail,
      nextLocation,
      nextIndustry,
      nextBusinessCat,
      eprJson,
      nowIso,
      nowIso,
      id,
    ],
  );
  persistDb();
  return get('SELECT * FROM client_intel WHERE id = ? LIMIT 1', [id]);
}

const INVALID_COMPANY_NAMES = new Set([
  '',
  'unknown',
  'not available',
  'unnamed company',
  'prospect',
  'prospect client',
  'client',
  'n/a',
  'na',
  '-',
]);

function isValidNamedCompany(raw = '') {
  const clean = String(raw || '').trim();
  if (clean.length < 3) return false;
  if (/^\+?\d[\d\s-]{6,}$/.test(clean)) return false;
  return !INVALID_COMPANY_NAMES.has(clean.toLowerCase());
}

export function getWebEnrichmentStats() {
  const rows = all(
    'SELECT company_name, web_enriched_at FROM client_intel WHERE company_name IS NOT NULL',
  );
  const byName = new Map();
  for (const r of rows) {
    if (!isValidNamedCompany(r.company_name)) continue;
    const key = String(r.company_name).trim().toLowerCase();
    const prev = byName.get(key) || { enriched: false };
    if (r.web_enriched_at) prev.enriched = true;
    byName.set(key, prev);
  }
  let enriched = 0;
  for (const v of byName.values()) {
    if (v.enriched) enriched += 1;
  }
  const total = byName.size;
  return {
    total_unique_named: total,
    enriched_unique_named: enriched,
    remaining_unique_named: Math.max(total - enriched, 0),
  };
}

export function listUnenrichedNamedCompanies(limit = 50) {
  const rows = all(
    `SELECT id, company_name, contact_phone, web_enriched_at, created_at
     FROM client_intel
     WHERE company_name IS NOT NULL
     ORDER BY created_at DESC`,
  );
  const enrichedKeys = new Set();
  for (const r of rows) {
    if (r.web_enriched_at && isValidNamedCompany(r.company_name)) {
      enrichedKeys.add(String(r.company_name).trim().toLowerCase());
    }
  }
  const seen = new Set();
  const targets = [];
  for (const r of rows) {
    if (!isValidNamedCompany(r.company_name)) continue;
    const key = String(r.company_name).trim().toLowerCase();
    if (enrichedKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    targets.push({
      id: r.id,
      company_name: String(r.company_name).trim(),
      phone: r.contact_phone || '',
    });
    if (targets.length >= limit) break;
  }
  return targets;
}

export function applyWebEnrichmentByCompanyName(companyName, enriched = {}) {
  const clean = String(companyName || '').trim();
  if (!clean) return 0;
  const matching = all(
    'SELECT id FROM client_intel WHERE LOWER(TRIM(company_name)) = ?',
    [clean.toLowerCase()],
  );
  if (!matching.length) return 0;

  const nextWebsite = enriched.website || null;
  const nextEmail = enriched.company_email || null;
  const nextLocation = enriched.location || null;
  const nextIndustry = enriched.industry || null;
  const nextBusinessCat =
    enriched.google_category || enriched.epr_profile?.waste_stream || null;
  const eprJson = enriched.epr_profile ? JSON.stringify(enriched.epr_profile) : null;
  const nowIso = enriched.enriched_at || new Date().toISOString();

  for (const row of matching) {
    run(
      `UPDATE client_intel
       SET company_website = COALESCE(NULLIF(company_website, ''), ?),
           company_email = COALESCE(NULLIF(company_email, ''), ?),
           location = COALESCE(NULLIF(location, ''), ?),
           industry = COALESCE(?, industry),
           business_category = COALESCE(NULLIF(business_category, ''), ?),
           epr_profile_json = COALESCE(?, epr_profile_json),
           web_enriched_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        nextWebsite,
        nextEmail,
        nextLocation,
        nextIndustry,
        nextBusinessCat,
        eprJson,
        nowIso,
        nowIso,
        row.id,
      ],
    );
  }
  persistDb();
  return matching.length;
}

