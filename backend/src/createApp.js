import cors from 'cors';
import express from 'express';
import multer from 'multer';
import {
  createExecutive,
  createManualTask,
  deleteExecutive,
  deleteKnowledgeDoc,
  deletePlaybookRule,
  deleteTaskById,
  ensureDefaultAdminUser,
  exportExecutivesDashboardCsv,
  exportTrainingJsonl,
  filterRecordsForExecutive,
  getCallById,
  getClientIntelById,
  getClientIntelByTarget,
  getConnectedCallingNumbers,
  getDashboardData,
  getExecutiveCoachingSummary,
  getExecutiveDetail,
  getExecutivesDashboard,
  getLatestWebhookEvent,
  getLeadById,
  getScopedDashboardData,
  getTasksPayload,
  getUserAuthByEmail,
  getUserAuthById,
  getZohoEmailSettings,
  listActivities,
  listAuthUsers,
  listCalls,
  listCampaignFeed,
  listClientIntel,
  countClientIntel,
  ensureRealCallsHaveClientIntel,
  listExecutives,
  listKnowledgeDocs,
  listLeads,
  listPlaybookRules,
  listRoleplaySessions,
  listWebhookEvents,
  syncClientIntelToZoho,
  recordUserLogin,
  sanitizeUser,
  saveZohoEmailSettings,
  syncAutoTasksFromWorkspace,
  toggleKnowledgeDoc,
  updateLeadProfile,
  updatePitchEvaluationFeedback,
  upsertClientIntel,
  updateTaskById,
  updateUserPassword,
  upsertAuthUser,
  upsertPlaybookRule,
  saveCompanySearch,
  getRecentCompanySearches,
  getCachedDossier,
  setCachedDossier,
  saveCallExtraction,
  saveBatchCallExtractions,
  getCallExtractionsByCallId,
  updateCallExtractionField,
  get,
  hasAnalyzedClientIntel,
  getClientTimelineData,
  listFollowups,
  updateFollowup,
  addClientNote,
  getClientNotes,
  upsertFollowup,
  saveWebEnrichmentForClientIntel,
  getWebEnrichmentStats,
  listUnenrichedNamedCompanies,
  applyWebEnrichmentByCompanyName,
} from './db.js';
import {
  enrichCompanyFromWeb,
  startBulkWebEnrichment,
  stopBulkWebEnrichment,
  getBulkWebEnrichmentStatus,
} from './services/serperEnricher.js';
import {
  attachAuthUser,
  getExecutiveScope,
  hashPassword,
  requireAuth,
  requireManager,
  signAuthToken,
  verifyPassword,
} from './services/auth.js';
import { receiveManyreachWebhook } from './services/manyreachWebhook.js';
import { syncManyreachEvents } from './jobs/manyreachSyncSkeleton.js';
import { getZohoSettings } from './services/zohoBridge.js';
import {
  getZohoAccountsPayload,
  linkUnnamedLeadsWithZoho,
  syncZohoAccounts,
  syncZohoCalls,
  syncZohoCrm,
} from './services/zohoSync.js';
import {
  getZohoEmailsPayload,
  syncZohoEmails,
  receiveZohoEmailWebhook,
} from './services/zohoEmailSync.js';
import {
  getWhatsAppFeedPayload,
  receiveWhatsAppSync,
  simulateWhatsAppMessage,
} from './services/whatsappSync.js';
import {
  getWhatsAppSessionsStatus,
  startExecutiveWhatsAppSession,
  disconnectExecutiveWhatsAppSession,
} from './services/whatsappBridge.js';
import {
  ROLEPLAY_SCENARIOS,
  evaluateCallPitch,
  evaluateLeadPitch,
  evaluateRecentBatch,
  finishAndScoreRoleplay,
  getTrainingJobStatus,
  replyToRoleplay,
  setAutoTrainEnabled,
  startHistoricalCallBackfill,
  startRoleplay,
  stopHistoricalCallBackfill,
  suggestBestReply,
  transcribeRoleplayAudio,
} from './services/pitchAnalyzer.js';
import {
  generatePlaybookRulesFromKnowledge,
  ingestUploadedFiles,
} from './services/knowledgeBase.js';
import { extractClientIntelForCall, isInvalidCompanyName, isInvalidPersonName } from './services/clientIntelExtractor.js';
import { enrichCompanyProfile, lookupVerifiedCompany } from './services/companyIntelEnricher.js';
import { searchByName, getMasterData, getFinancials } from './services/mcaProvider.js';
import { scrapeOfficialWebsite } from './services/websiteScraper.js';
import { classifyIndustry } from './services/industryClassifier.js';
import { mergeSectionA, createUnifiedDossier } from './services/dossierMerge.js';
import { extractCallIntelligence, extractAndSaveCallAnalysis } from './services/callExtractor.js';

const knowledgeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
});

function requireManyreachToken(req, res) {
  const expected = process.env.MANYREACH_WEBHOOK_SECRET || '';
  const provided = String(req.query.token || '');

  if (!expected) {
    res.status(503).json({
      success: false,
      message: 'MANYREACH_WEBHOOK_SECRET is not configured',
    });
    return false;
  }

  if (!provided || provided !== expected) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return false;
  }

  return true;
}

function parseWebhookBody(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return { raw: String(raw), malformed: true };
  }
}

export function createApp({ sendEvent = () => {}, supabaseBridge = null } = {}) {
  const app = express();
  const allowedOrigins = (
    process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(',').map((item) => item.trim()).filter(Boolean)
      : ['http://localhost:5173', 'http://127.0.0.1:5173']
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('CORS not allowed'));
      },
    }),
  );

  app.post(
    '/api/webhooks/manyreach',
    express.text({ type: '*/*', limit: '2mb' }),
    (req, res) => {
      if (!requireManyreachToken(req, res)) return;

      const parsed = parseWebhookBody(req.body);
      const result = receiveManyreachWebhook(parsed);

      return res.status(200).json({
        success: true,
        data: {
          received: true,
          webhookId: result.webhookId,
          inserted: Boolean(result.inserted),
          duplicate: Boolean(result.duplicate),
        },
      });
    },
  );

  app.use(express.json());
  app.use(attachAuthUser);

  // Ensure default Admin login exists (admin@climeto.com / Climeto@2026 unless overridden in .env)
  try {
    ensureDefaultAdminUser(hashPassword);
  } catch (err) {
    console.warn('[Auth] Default admin bootstrap notice:', err.message);
  }

  app.get('/api/health', (_req, res) => {
    return res.json({
      ok: true,
      service: 'climeto-intelligence-workspace',
      database: 'sqlite',
    });
  });

  // ============================================================
  // Role-Based Authentication & Admin User Management
  // ============================================================

  app.post('/api/auth/login', (req, res) => {
    try {
      ensureDefaultAdminUser(hashPassword);
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        return res.status(400).json({ success: false, message: 'Email and password are required' });
      }

      const user = getUserAuthByEmail(email);
      if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
        return res.status(401).json({ success: false, message: 'Invalid email or password' });
      }
      if (Number(user.is_active ?? 1) !== 1) {
        return res.status(403).json({ success: false, message: 'This account has been disabled by an administrator' });
      }

      recordUserLogin(user.id);
      const safeUser = sanitizeUser(getUserAuthById(user.id));
      const token = signAuthToken(safeUser);
      return res.json({ success: true, data: { token, user: safeUser } });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/auth/me', (req, res) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Not authenticated' });
    }
    return res.json({ success: true, data: { user: sanitizeUser(req.user) } });
  });

  app.post('/api/auth/change-password', requireAuth, (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Not authenticated' });
      }
      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      if (!verifyPassword(currentPassword, req.user.password_hash)) {
        return res.status(400).json({ success: false, message: 'Current password is incorrect' });
      }
      const updated = updateUserPassword(req.user.id, hashPassword(newPassword));
      return res.json({ success: true, data: { user: updated } });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.get('/api/admin/users', requireManager, (_req, res) => {
    return res.json({ success: true, data: listAuthUsers() });
  });

  app.post('/api/admin/users', requireManager, (req, res) => {
    try {
      const { name, email, phone, role, password, isActive } = req.body || {};
      const passwordHash = password ? hashPassword(password) : null;
      const saved = upsertAuthUser({
        name,
        email,
        phone,
        role: role || 'executive',
        passwordHash,
        isActive: isActive !== false,
      });
      return res.status(201).json({ success: true, data: saved });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.patch('/api/admin/users/:id', requireManager, (req, res) => {
    try {
      const existing = getUserAuthById(req.params.id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      const { name, email, phone, role, newPassword, isActive } = req.body || {};
      const passwordHash = newPassword ? hashPassword(newPassword) : null;
      const saved = upsertAuthUser({
        id: existing.id,
        name: name ?? existing.name,
        email: email ?? existing.email,
        phone: phone ?? existing.phone,
        role: role ?? existing.role,
        passwordHash,
        isActive: isActive !== undefined ? Boolean(isActive) : Number(existing.is_active ?? 1) === 1,
      });
      return res.json({ success: true, data: saved });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  // ============================================================
  // Manager Executive Tracking Dashboard APIs
  // ============================================================

  app.get('/api/executives/dashboard', requireManager, (req, res) => {
    const range = String(req.query.range || 'all').trim();
    const search = String(req.query.search || '').trim();
    const dash = getExecutivesDashboard({ range, search });
    // Enrich with live WhatsApp connection status
    const waSessions = getWhatsAppSessionsStatus();
    const connectedPhones = new Set(
      waSessions
        .filter((s) => s.status === 'connected' && s.phone)
        .map((s) => String(s.phone).replace(/\D/g, '').slice(-10)),
    );
    const connectedNames = new Set(
      waSessions
        .filter((s) => s.status === 'connected' && s.executiveName)
        .map((s) => String(s.executiveName).toLowerCase()),
    );
    dash.executives = dash.executives.map((ex) => {
      const last10 = String(ex.phone || '').replace(/\D/g, '').slice(-10);
      const waConnected =
        (last10.length === 10 && connectedPhones.has(last10)) ||
        connectedNames.has(String(ex.name || '').toLowerCase());
      return { ...ex, whatsapp_connected: waConnected };
    });
    return res.json({ success: true, data: dash });
  });

  app.get('/api/executives/dashboard/export.csv', requireManager, (req, res) => {
    const range = String(req.query.range || 'all').trim();
    const csv = exportExecutivesDashboardCsv({ range });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="climeto-executives-${range || 'all'}.csv"`);
    return res.send(csv);
  });

  app.get('/api/executives/:key/detail', requireManager, (req, res) => {
    const range = String(req.query.range || 'all').trim();
    const detail = getExecutiveDetail(decodeURIComponent(req.params.key), { range });
    if (!detail) {
      return res.status(404).json({ success: false, message: 'Executive not found' });
    }
    return res.json({ success: true, data: detail });
  });

  app.get('/api/dashboard', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    return res.json({ success: true, data: getScopedDashboardData(scope) });
  });

  app.get('/api/calls', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    let data = listCalls({
      search: String(req.query.search || '').trim(),
      platform: String(req.query.platform || '').trim(),
      stage: String(req.query.stage || '').trim(),
    });
    if (scope) {
      data = filterRecordsForExecutive(data, scope, [(c) => c.executive_name, (c) => c.user_id]);
    }
    return res.json({ success: true, data });
  });

  app.get('/api/calls/connected-numbers', requireManager, (_req, res) => {
    return res.json({ success: true, data: getConnectedCallingNumbers() });
  });

  app.get('/api/calls/:id', requireAuth, (req, res) => {
    const call = getCallById(req.params.id);
    if (!call) {
      return res.status(404).json({ success: false, message: 'Call not found' });
    }
    return res.json({ success: true, data: call });
  });

  app.get('/api/leads', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    let leads = listLeads();
    if (scope) {
      const scopedDash = getScopedDashboardData(scope);
      const scopedCalls = filterRecordsForExecutive(listCalls({}), scope, [(c) => c.executive_name, (c) => c.user_id]);
      const allowedIds = new Set([
        ...scopedCalls.map((c) => c.lead_id),
        ...(scopedDash.recentWhatsApp || []).map((w) => w.lead_id),
      ].filter(Boolean));
      leads = leads.filter(
        (l) =>
          allowedIds.has(l.id) ||
          l.owner_id === scope.userId ||
          String(l.owner_id || '').toLowerCase() === String(scope.name || '').toLowerCase(),
      );
    }
    return res.json({ success: true, data: leads });
  });

  app.get('/api/leads/:id', (req, res) => {
    const data = getLeadById(req.params.id);
    if (!data) {
      return res.status(404).json({ success: false, message: 'Lead not found' });
    }
    return res.json({ success: true, data });
  });

  app.patch('/api/leads/:id', (req, res) => {
    const updated = updateLeadProfile(req.params.id, req.body || {});
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Lead not found' });
    }
    return res.json({ success: true, data: updated });
  });

  app.post('/api/leads/resolve-names', async (req, res) => {
    try {
      const limit = Number(req.body?.limit || 30);
      const result = await linkUnnamedLeadsWithZoho({ limit });
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/activities', (req, res) => {
    const platform = String(req.query.platform || '').trim();
    return res.json({ success: true, data: listActivities(platform) });
  });

  app.get('/api/campaigns/feed', (req, res) => {
    const limit = Number(req.query.limit || 50);
    const since = String(req.query.since || '').trim();
    const feed = listCampaignFeed({ limit, since });
    return res.json({ success: true, data: feed.items, meta: feed.meta });
  });

  app.all('/api/campaigns/sync', async (_req, res) => {
    try {
      const result = await syncManyreachEvents();
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/webhooks/manyreach/debug', (req, res) => {
    if (!requireManyreachToken(req, res)) return;

    const limit = Number(req.query.limit || 10);
    const latest = getLatestWebhookEvent('manyreach');
    const events = listWebhookEvents({ source: 'manyreach', limit });

    return res.json({
      success: true,
      data: {
        latest,
        events,
        tip: 'Use latest.payload keys to refine normalizeManyreachEvent in manyreachMapper.js',
      },
    });
  });

  app.get('/api/settings/zoho', (_req, res) => {
    return res.json({ success: true, data: getZohoSettings() });
  });

  app.all('/api/settings/zoho/sync', async (_req, res) => {
    try {
      const result = await syncZohoCrm();
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/zoho/accounts', (req, res) => {
    const search = String(req.query.search || '').trim();
    return res.json({ success: true, data: getZohoAccountsPayload({ search }) });
  });

  app.all('/api/zoho/accounts/sync', async (_req, res) => {
    try {
      const result = await syncZohoAccounts();
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.all('/api/zoho/calls/sync', async (req, res) => {
    try {
      const maxPages = Number(req.query?.pages || 5);
      const result = await syncZohoCalls({ maxPages });
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/zoho/emails', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    const filters = {
      executive: scope ? '' : String(req.query.executive || '').trim(),
      direction: String(req.query.direction || '').trim(),
      search: String(req.query.search || '').trim(),
      limit: scope ? 500 : Number(req.query.limit || 50),
    };
    const payload = getZohoEmailsPayload(filters);
    if (scope) {
      const scopedEmails = filterRecordsForExecutive(payload.emails || [], scope, [
        (e) => e.executive_email,
        (e) => e.executive_name,
      ]);
      const outbound = scopedEmails.filter((e) => e.direction === 'outbound').length;
      const inbound = scopedEmails.filter((e) => e.direction === 'inbound').length;
      payload.emails = scopedEmails;
      payload.stats = {
        total: scopedEmails.length,
        outbound,
        inbound,
        activeExecutives: scopedEmails.length > 0 ? 1 : 0,
        executives: scopedEmails.length > 0
          ? [{ executive_name: scope.name, executive_email: scope.email, email_count: scopedEmails.length }]
          : [],
      };
    }
    return res.json({ success: true, data: payload });
  });

  app.get('/api/zoho/emails/settings', (_req, res) => {
    return res.json({ success: true, data: getZohoEmailSettings() });
  });

  app.put('/api/zoho/emails/settings', (req, res) => {
    try {
      const updated = saveZohoEmailSettings({
        trackedEmails: req.body?.trackedEmails,
        hideAutomated: req.body?.hideAutomated,
      });
      return res.json({ success: true, data: updated });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.all('/api/zoho/emails/sync', async (_req, res) => {
    try {
      const result = await syncZohoEmails();
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/webhooks/zoho-emails', (req, res) => {
    try {
      const result = receiveZohoEmailWebhook(req.body);
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.get('/api/whatsapp/messages', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    const filters = {
      search: String(req.query.search || '').trim(),
      direction: String(req.query.direction || '').trim(),
      executive: scope ? '' : String(req.query.executive || '').trim(),
      leadId: String(req.query.leadId || '').trim(),
      phone: String(req.query.phone || '').trim(),
      limit: scope ? 500 : Number(req.query.limit || 100),
    };
    const payload = getWhatsAppFeedPayload(filters);
    if (scope) {
      const scopedMsgs = filterRecordsForExecutive(payload.messages || [], scope, [
        (m) => m.executive_name,
      ]);
      const incoming = scopedMsgs.filter((m) => m.direction === 'incoming').length;
      const outgoing = scopedMsgs.filter((m) => m.direction === 'outgoing').length;
      const contacts = new Set(scopedMsgs.map((m) => m.client_phone).filter(Boolean)).size;
      payload.messages = scopedMsgs;
      payload.stats = {
        total_messages: scopedMsgs.length,
        incoming_count: incoming,
        outgoing_count: outgoing,
        active_contacts: contacts,
        active_executives: scopedMsgs.length > 0 ? 1 : 0,
        by_executive: scopedMsgs.length > 0
          ? [{ executive_name: scope.name, message_count: scopedMsgs.length }]
          : [],
      };
    }
    return res.json({ success: true, data: payload });
  });

  app.post('/api/whatsapp/sync', (req, res) => {
    try {
      const result = receiveWhatsAppSync(req.body);
      sendEvent('whatsapp.received', {
        id: result.message.id,
        lead_id: result.message.lead_id,
        client_name: result.message.client_name,
        client_phone: result.message.client_phone,
        executive_name: result.message.executive_name,
        direction: result.message.direction,
        message: result.message.message,
        timestamp: result.message.timestamp,
      });
      return res.status(201).json({ success: true, data: result.message });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/dev/simulate-whatsapp', (req, res) => {
    try {
      const saved = simulateWhatsAppMessage(req.body || {});
      sendEvent('whatsapp.received', {
        id: saved.id,
        lead_id: saved.lead_id,
        client_name: saved.client_name,
        client_phone: saved.client_phone,
        executive_name: saved.executive_name,
        direction: saved.direction,
        message: saved.message,
        timestamp: saved.timestamp,
      });
      return res.status(201).json({ success: true, data: saved });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  function isOwnWhatsAppSession(session, user) {
    if (!session || !user) return false;
    if (session.executiveId && user.id && String(session.executiveId) === String(user.id)) {
      return true;
    }
    const userEmail = String(user.email || '').trim().toLowerCase();
    const sessEmail = String(session.executiveEmail || '').trim().toLowerCase();
    if (userEmail && sessEmail && userEmail === sessEmail) return true;

    const userPhone10 = String(user.phone || '').replace(/\D/g, '').slice(-10);
    const sessPhone10 = String(session.phone || '').replace(/\D/g, '').slice(-10);
    if (userPhone10.length === 10 && sessPhone10.length === 10 && userPhone10 === sessPhone10) {
      return true;
    }

    const userName = String(user.name || '').trim().toLowerCase();
    const sessName = String(session.executiveName || '').trim().toLowerCase();
    if (userName && sessName && userName === sessName) return true;
    return false;
  }

  app.get('/api/whatsapp/sessions', requireAuth, (req, res) => {
    const allSessions = getWhatsAppSessionsStatus();
    const scope = getExecutiveScope(req);
    if (!scope) {
      return res.json({ success: true, data: allSessions });
    }
    const ownSessions = allSessions.filter((sess) => isOwnWhatsAppSession(sess, req.user));
    return res.json({ success: true, data: ownSessions });
  });

  app.post('/api/whatsapp/sessions/:executiveId/start', requireAuth, async (req, res) => {
    try {
      const scope = getExecutiveScope(req);
      if (scope) {
        const allSessions = getWhatsAppSessionsStatus();
        const target = allSessions.find((s) => s.executiveId === req.params.executiveId);
        if (String(req.params.executiveId) !== String(req.user.id) && !isOwnWhatsAppSession(target, req.user)) {
          return res.status(403).json({ success: false, message: 'You can only link your own WhatsApp device' });
        }
      }
      const result = await startExecutiveWhatsAppSession(req.params.executiveId, { sendEvent });
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/whatsapp/sessions/:executiveId/disconnect', requireAuth, async (req, res) => {
    try {
      const scope = getExecutiveScope(req);
      if (scope) {
        const allSessions = getWhatsAppSessionsStatus();
        const target = allSessions.find((s) => s.executiveId === req.params.executiveId);
        if (String(req.params.executiveId) !== String(req.user.id) && !isOwnWhatsAppSession(target, req.user)) {
          return res.status(403).json({ success: false, message: 'You can only disconnect your own WhatsApp device' });
        }
      }
      const result = await disconnectExecutiveWhatsAppSession(req.params.executiveId, { sendEvent });
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/executives', requireAuth, (req, res) => {
    const all = listExecutives();
    const scope = getExecutiveScope(req);
    if (!scope) {
      return res.json({ success: true, data: all });
    }
    const own = all.filter((ex) => String(ex.id) === String(req.user.id));
    return res.json({ success: true, data: own });
  });

  app.post('/api/executives', requireManager, (req, res) => {
    try {
      const created = createExecutive(req.body || {});
      return res.status(201).json({ success: true, data: created });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.delete('/api/executives/:id', requireManager, async (req, res) => {
    try {
      await disconnectExecutiveWhatsAppSession(req.params.id, { sendEvent }).catch(() => {});
      const removed = deleteExecutive(req.params.id);
      if (!removed) {
        return res.status(404).json({ success: false, message: 'Executive not found' });
      }
      return res.json({ success: true, data: { deleted: true, id: req.params.id } });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  // ============================================================
  // Pitch Training: Smart Playbook, AI Evaluation, Roleplay & Export
  // ============================================================

  app.get('/api/training/playbook', (req, res) => {
    const category = String(req.query.category || '').trim();
    return res.json({ success: true, data: listPlaybookRules({ category }) });
  });

  app.post('/api/training/playbook', requireManager, (req, res) => {
    try {
      const rule = upsertPlaybookRule(req.body || {});
      return res.status(201).json({ success: true, data: rule });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.delete('/api/training/playbook/:id', requireManager, (req, res) => {
    const deleted = deletePlaybookRule(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Playbook rule not found' });
    }
    return res.json({ success: true, data: { deleted: true, id: req.params.id } });
  });

  app.get('/api/training/coaching', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    const summary = getExecutiveCoachingSummary();
    if (scope) {
      summary.executives = filterRecordsForExecutive(summary.executives, scope, [
        (e) => e.executive_name,
        (e) => e.email,
        (e) => e.phone,
      ]);
      summary.evaluations = filterRecordsForExecutive(summary.evaluations, scope, [
        (e) => e.executive_name,
      ]);
      summary.stats.total_evaluated = summary.evaluations.length;
    }
    return res.json({
      success: true,
      data: {
        ...summary,
        training_job: getTrainingJobStatus(),
        ai_configured: Boolean(process.env.GEMINI_API_KEY),
        ai_model: process.env.GEMINI_MODEL || 'gemini-flash-lite-latest',
      },
    });
  });

  app.get('/api/training/backfill/status', (_req, res) => {
    return res.json({ success: true, data: getTrainingJobStatus() });
  });

  app.post('/api/training/backfill/start', async (req, res) => {
    try {
      const targetCount = Math.min(Math.max(Number(req.body?.targetCount || 100), 1), 500);
      const syncOlderCalls = req.body?.syncOlderCalls !== false;
      let syncSummary = null;
      if (syncOlderCalls && supabaseBridge?.backfillOlderCalls) {
        syncSummary = await supabaseBridge.backfillOlderCalls(Math.max(targetCount + 50, 150));
      }
      const status = startHistoricalCallBackfill({ targetCount });
      return res.status(202).json({
        success: true,
        data: {
          ...status,
          sync_summary: syncSummary,
        },
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/backfill/stop', (_req, res) => {
    const status = stopHistoricalCallBackfill();
    return res.json({ success: true, data: status });
  });

  app.post('/api/training/auto-train', (req, res) => {
    const enabled = req.body?.enabled !== false;
    const status = setAutoTrainEnabled(enabled);
    return res.json({ success: true, data: status });
  });

  app.post('/api/training/evaluate/call/:callId', async (req, res) => {
    try {
      const evaluation = await evaluateCallPitch(req.params.callId);
      return res.status(201).json({ success: true, data: evaluation });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/evaluate/lead/:leadId', async (req, res) => {
    try {
      const evaluation = await evaluateLeadPitch(req.params.leadId);
      return res.status(201).json({ success: true, data: evaluation });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/evaluate/batch', async (req, res) => {
    try {
      const limit = Math.min(Math.max(Number(req.body?.limit || 4), 1), 10);
      const result = await evaluateRecentBatch({ limit });
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/evaluations/:id/feedback', requireManager, (req, res) => {
    try {
      const updated = updatePitchEvaluationFeedback(req.params.id, {
        managerStatus: req.body?.managerStatus || req.body?.manager_status || 'approved',
        managerScore: req.body?.managerScore ?? req.body?.manager_score ?? null,
        managerNote: req.body?.managerNote ?? req.body?.manager_note ?? '',
        managerTryLine: req.body?.managerTryLine ?? req.body?.manager_try_line ?? '',
      });
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Evaluation not found' });
      }
      if (req.body?.addToPlaybook && (updated.manager_try_line || updated.try_line)) {
        upsertPlaybookRule({
          category: 'objection',
          title: `Winning Line (${updated.client_name || 'Client'})`,
          client_cue: updated.ai_summary || 'Real Climeto conversation',
          ideal_response: updated.manager_try_line || updated.try_line,
          priority: 1,
        });
      }
      return res.json({ success: true, data: updated });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.get('/api/training/export-jsonl', requireManager, (_req, res) => {
    const jsonl = exportTrainingJsonl();
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', 'attachment; filename="climeto-pitch-finetune.jsonl"');
    return res.send(jsonl);
  });

  app.post('/api/training/suggest-reply/:leadId', async (req, res) => {
    try {
      const channel = String(req.body?.channel || 'whatsapp');
      const suggestion = await suggestBestReply(req.params.leadId, { channel });
      return res.json({ success: true, data: suggestion });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.get('/api/training/roleplay', (req, res) => {
    const executive = String(req.query.executive || '').trim();
    return res.json({
      success: true,
      data: {
        scenarios: ROLEPLAY_SCENARIOS,
        sessions: listRoleplaySessions({ executive }),
      },
    });
  });

  app.post('/api/training/roleplay/start', (req, res) => {
    try {
      const session = startRoleplay({
        executiveName: req.body?.executiveName || req.body?.executive_name || 'Sales Executive',
        scenarioId: req.body?.scenarioId || req.body?.scenario_id || 'price-negotiator',
      });
      return res.status(201).json({ success: true, data: session });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/roleplay/:id/message', async (req, res) => {
    try {
      const session = await replyToRoleplay(req.params.id, req.body?.message || '');
      return res.json({ success: true, data: session });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/roleplay/:id/finish', async (req, res) => {
    try {
      const session = await finishAndScoreRoleplay(req.params.id);
      return res.json({ success: true, data: session });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/roleplay/transcribe', knowledgeUpload.single('audio'), async (req, res) => {
    try {
      if (!req.file?.buffer?.length) {
        return res.status(400).json({ success: false, message: 'No audio recording received' });
      }
      const result = await transcribeRoleplayAudio(req.file.buffer, req.file.mimetype || 'audio/webm');
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  // EPR Knowledge Base (PDF, Word .docx, ZIP, TXT uploads)
  app.get('/api/training/knowledge', (_req, res) => {
    return res.json({ success: true, data: listKnowledgeDocs() });
  });

  app.post('/api/training/knowledge/upload', requireManager, knowledgeUpload.array('files', 10), async (req, res) => {
    try {
      const files = req.files || [];
      if (!files.length) {
        return res.status(400).json({ success: false, message: 'No files uploaded' });
      }
      const result = await ingestUploadedFiles(files);
      return res.status(201).json({ success: true, data: result });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.patch('/api/training/knowledge/:id', (req, res) => {
    const isActive = req.body?.is_active ?? req.body?.isActive ?? true;
    const updated = toggleKnowledgeDoc(req.params.id, Boolean(isActive));
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Document not found' });
    }
    return res.json({ success: true, data: updated });
  });

  app.delete('/api/training/knowledge/:id', requireManager, (req, res) => {
    const deleted = deleteKnowledgeDoc(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Document not found' });
    }
    return res.json({ success: true, data: { deleted: true, id: req.params.id } });
  });

  app.post('/api/training/knowledge/generate-playbook', async (_req, res) => {
    try {
      const result = await generatePlaybookRulesFromKnowledge();
      return res.status(201).json({ success: true, data: result });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  // =========================================================================
  // 360° Client Intel & Real Corporate Data Verification Routes
  // =========================================================================

  function formatIntelItem(item) {
    if (!item) return item;
    let verifiedPhone = item.lead_client_phone || item.contact_phone;
    let lastInteraction = item.last_interaction;
    let companyName = item.company_name;
    let contactName = item.contact_name;
    let seniority = item.seniority;
    let decisionMaker = item.decision_maker;
    let contactDesignation = item.contact_designation;
    let contactDepartment = item.contact_department;
    let clientRequirement = item.client_requirement;

    if (item.target_id) {
      const call = getCallById(item.target_id);
      if (call) {
        if (call.client_phone && !verifiedPhone) verifiedPhone = call.client_phone;
        if (call.created_at && !lastInteraction) {
          lastInteraction = `Call on ${new Date(call.created_at).toLocaleDateString('en-IN')}`;
        }
        if (!clientRequirement || clientRequirement === 'Not Disclosed') {
          if (call.summary && !call.summary.includes('Call completed')) {
            clientRequirement = call.summary;
          }
        }
        // If companyName is invalid or placeholder, resolve from zoho_accounts or leads
        if (!companyName || isInvalidCompanyName(companyName) || String(companyName).includes('Enterprise')) {
          const phoneDigits = String(verifiedPhone || call.client_phone || '').replace(/\D/g, '').slice(-10);
          if (phoneDigits && phoneDigits.length === 10) {
            try {
              const acc = get('SELECT * FROM zoho_accounts WHERE replace(replace(replace(phone, " ", ""), "-", ""), "+", "") LIKE ?', [`%${phoneDigits}%`]);
              if (acc && acc.account_name && !isInvalidCompanyName(acc.account_name)) {
                companyName = acc.account_name;
              } else {
                const lead = get('SELECT * FROM leads WHERE replace(replace(replace(client_phone, " ", ""), "-", ""), "+", "") LIKE ? LIMIT 1', [`%${phoneDigits}%`]);
                if (lead && lead.company && !isInvalidCompanyName(lead.company)) {
                  companyName = lead.company;
                }
                if (!contactName && lead && lead.client_name && !isInvalidPersonName(lead.client_name)) {
                  contactName = lead.client_name.replace(/[.,\/]/g, '').trim();
                }
              }
            } catch {}
          }
        }
        if (!contactName && call.client_name && !isInvalidPersonName(call.client_name)) {
          contactName = call.client_name.replace(/[.,\/]/g, '').trim();
        }
      }
    }
    if (item.lead_id && (!item.lead_client_phone || !companyName || isInvalidCompanyName(companyName))) {
      const leadDetail = getLeadById(item.lead_id);
      const lead = leadDetail?.lead || leadDetail;
      if (lead?.client_phone && !verifiedPhone) {
        verifiedPhone = lead.client_phone;
      }
      if ((!companyName || isInvalidCompanyName(companyName)) && lead?.company && !isInvalidCompanyName(lead.company)) {
        companyName = lead.company;
      }
    }
    const isMockPhone = (p) => !p || p === 'Not Disclosed' || p === 'Not stated' || String(p).includes('Prospect') || /^(9928091979|8826893333|9856037000|7206973233|9215512065|9990857590)$/.test(String(p).replace(/\D/g, ''));
    const cleanContactPhone = isMockPhone(item.contact_phone) ? verifiedPhone : item.contact_phone;

    // STRICT ZERO-FAKE RULES:
    // 1. If companyName is invalid, placeholder, starts with +, or contains 'Enterprise', set to NULL
    if (!companyName || isInvalidCompanyName(companyName) || String(companyName).includes('Enterprise') || /^\+?\d[\d\s-]{6,16}$/.test(String(companyName).trim())) {
      companyName = null;
    }

    // 2. If contactName is missing, invalid, or placeholder, set contactName to NULL and NULL out role fields
    if (!contactName || isInvalidPersonName(contactName)) {
      contactName = null;
      seniority = null;
      decisionMaker = null;
      contactDesignation = null;
      contactDepartment = null;
    } else {
      if (seniority && /not disclosed|not stated/i.test(seniority)) seniority = null;
      if (decisionMaker && /not disclosed|not stated/i.test(decisionMaker)) decisionMaker = null;
      if (contactDesignation && /not disclosed|not stated/i.test(contactDesignation)) contactDesignation = null;
      if (contactDepartment && /not disclosed|not stated/i.test(contactDepartment)) contactDepartment = null;
    }

    let parsedEpr = item.epr_profile || null;
    if (!parsedEpr && item.epr_profile_json) {
      try {
        parsedEpr = JSON.parse(item.epr_profile_json);
      } catch {
        parsedEpr = null;
      }
    }
    return {
      ...item,
      company_name: companyName,
      contact_name: contactName,
      seniority,
      decision_maker: decisionMaker,
      contact_designation: contactDesignation,
      contact_department: contactDepartment,
      client_requirement: clientRequirement,
      last_interaction: lastInteraction || item.last_interaction || null,
      website: item.website || item.company_website || null,
      company_email: item.company_email || item.contact_email || null,
      executive_name: item.executive_name || item.call_executive_name || null,
      call_time: item.call_time || item.created_at || null,
      contact_phone: cleanContactPhone || null,
      company_phone: verifiedPhone || cleanContactPhone || null,
      epr_profile: parsedEpr,
    };
  }

  app.get('/api/training/intel', (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit || 500), 1), 5000);
    const offset = Math.max(Number(req.query.offset || 0), 0);
    const search = String(req.query.search || '').trim();
    const temperature = String(req.query.temperature || '').trim();
    const list = listClientIntel({ limit, offset, search, temperature }).map(formatIntelItem);
    const total = countClientIntel({ search, temperature });
    return res.json({ success: true, total, data: list });
  });

  app.get('/api/training/intel/target/:targetType/:targetId', (req, res) => {
    const intel = getClientIntelByTarget(req.params.targetType, req.params.targetId);
    if (!intel) {
      return res.status(404).json({ success: false, message: 'Intel not found for target' });
    }
    return res.json({ success: true, data: formatIntelItem(intel) });
  });

  app.post('/api/training/intel/extract/:callId', async (req, res) => {
    try {
      const force = req.query.force === 'true';
      const intel = await extractClientIntelForCall(req.params.callId, { force });
      return res.status(201).json({ success: true, data: intel });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.get('/api/training/intel/enrich-web/bulk/status', (_req, res) => {
    return res.json({
      success: true,
      data: getBulkWebEnrichmentStatus(getWebEnrichmentStats()),
    });
  });

  app.post('/api/training/intel/enrich-web/bulk/start', (req, res) => {
    try {
      const limit = Number(req.body?.limit || 50);
      const status = startBulkWebEnrichment({
        limit,
        delayMs: 2200,
        getTargetsFn: (n) => listUnenrichedNamedCompanies(n),
        applyResultFn: (name, enriched) => applyWebEnrichmentByCompanyName(name, enriched),
      });
      return res.status(202).json({
        success: true,
        data: {
          ...status,
          stats: getWebEnrichmentStats(),
        },
      });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/intel/enrich-web/bulk/stop', (_req, res) => {
    const status = stopBulkWebEnrichment();
    return res.json({
      success: true,
      data: {
        ...status,
        stats: getWebEnrichmentStats(),
      },
    });
  });

  app.post('/api/training/intel/:id/enrich-web', async (req, res) => {
    try {
      const existing = getClientIntelById(req.params.id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Client intel record not found' });
      }
      const force = req.query.force === 'true' || Boolean(req.body?.force);
      const cacheWindowMs = 30 * 24 * 60 * 60 * 1000;
      if (
        !force &&
        existing.web_enriched_at &&
        existing.epr_profile_json &&
        Date.now() - new Date(existing.web_enriched_at).getTime() < cacheWindowMs
      ) {
        return res.json({ success: true, cached: true, data: formatIntelItem(existing) });
      }

      const enriched = await enrichCompanyFromWeb({
        companyName: existing.company_name || '',
        phone: existing.contact_phone || '',
      });
      const updated = saveWebEnrichmentForClientIntel(existing.id, enriched);
      return res.json({ success: true, cached: false, data: formatIntelItem(updated) });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/intel/lookup-web', async (req, res) => {
    try {
      const query = String(req.body?.query || req.body?.companyName || '').trim();
      const phone = String(req.body?.phone || '').trim();
      if (!query && !phone) {
        return res.status(400).json({ success: false, message: 'Company name or phone number is required' });
      }
      const enriched = await enrichCompanyFromWeb({ companyName: query, phone });
      const dossier = {
        id: `web-${Date.now()}`,
        company_name: enriched.company_name || query || phone,
        website: enriched.website,
        contact_email: enriched.company_email,
        company_phone: enriched.company_phone || phone || null,
        contact_phone: enriched.company_phone || phone || null,
        location: enriched.location,
        industry: enriched.industry,
        lead_source: 'Web Enrichment (Serper + Website)',
        epr_profile: enriched.epr_profile,
        web_enriched_at: enriched.enriched_at,
        website_pages_read: enriched.website_pages_read,
        created_at: enriched.enriched_at,
      };
      return res.json({ success: true, data: dossier });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/intel/sync-calls', async (_req, res) => {
    try {
      // 1. Pull real calls from Supabase first (if bridge is active)
      if (supabaseBridge?.backfillOlderCalls) {
        try {
          const limit = Number(process.env.SUPABASE_SYNC_MAX_LIMIT || 5000);
          await supabaseBridge.backfillOlderCalls(limit);
          console.log(`[SyncCalls] Supabase backfill done (limit=${limit}).`);
        } catch (bfErr) {
          console.warn('[SyncCalls] Supabase backfill notice:', bfErr.message);
        }
      }

      try {
        await syncZohoCalls({ maxPages: 5 });
      } catch (callSyncErr) {
        console.warn('[SyncCalls] Zoho calls sync notice:', callSyncErr.message);
      }

      // Ensure every real call has a baseline chronological entry (zero fake data)
      ensureRealCallsHaveClientIntel();

      // 2. Get all calls now in local DB (already sorted newest-first)
      const allCalls = listCalls();
      const results = [];
      let skippedMock = 0;
      let skippedNoTranscript = 0;
      let skippedAlreadyAnalyzed = 0;
      const MAX_AI_PER_SYNC = 40;

      // Mock seed call IDs to skip
      const MOCK_ID_RE = /^call-(0[0-9]|10)$/;

      for (const call of allCalls) {
        if (results.length >= MAX_AI_PER_SYNC) break;

        // Skip mock seed calls
        if (MOCK_ID_RE.test(call.id)) {
          skippedMock++;
          continue;
        }

        // Skip calls without a usable transcript
        const transcript = String(call.transcript || call.summary || '').trim();
        if (
          !transcript ||
          transcript.length < 40 ||
          transcript.toLowerCase() === 'transcript pending.' ||
          transcript.toLowerCase() === 'no transcript available.'
        ) {
          skippedNoTranscript++;
          continue;
        }

        // Skip calls already analyzed with AI (use cache)
        if (hasAnalyzedClientIntel(call.id)) {
          skippedAlreadyAnalyzed++;
          continue;
        }
        try {
          const intel = await extractClientIntelForCall(call.id);
          try {
            await extractAndSaveCallAnalysis({
              callId: call.id,
              transcript,
              callDate: call.created_at,
              callerNumber: call.client_phone,
            });
          } catch {}
          if (intel) results.push(intel);
        } catch (callErr) {
          console.warn(`[SyncCalls] Notice for call ${call.id}:`, callErr.message);
        }
      }

      console.log(
        `[SyncCalls] Done. analyzed=${results.length}, skipped_mock=${skippedMock}, skipped_no_transcript=${skippedNoTranscript}, skipped_already_analyzed=${skippedAlreadyAnalyzed}`,
      );

      return res.status(200).json({
        success: true,
        count: results.length,
        skipped_mock: skippedMock,
        skipped_no_transcript: skippedNoTranscript,
        skipped_already_analyzed: skippedAlreadyAnalyzed,
        data: results,
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  // Candidate Search Disambiguation
  app.get('/api/training/intel/search-companies', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.status(400).json({ success: false, message: 'Search query q is required' });
    }
    try {
      const candidates = await searchByName(q);
      return res.json({ success: true, data: candidates });
    } catch (err) {
      const status = err.message.includes('not configured') ? 503 : 502;
      return res.status(status).json({ success: false, message: err.message });
    }
  });

  // Unified Dossier: Section A (Official MCA + Financials + Verified Scrape) + null Section B & C
  app.get('/api/training/intel/company/:cin/dossier', async (req, res) => {
    const cin = String(req.params.cin || '').trim();
    if (!cin) {
      return res.status(400).json({ success: false, message: 'CIN is required' });
    }

    try {
      // 1. Check cache (TTL 7 days)
      const cached = getCachedDossier(cin);
      if (cached?.section_a) {
        saveCompanySearch({
          query: req.query.q || cached.section_a.company_name?.value || cin,
          cin,
          name: cached.section_a.company_name?.value || cin,
        });
        return res.json({ success: true, data: createUnifiedDossier(cached.section_a), cached: true });
      }

      // 2. Fetch master data + financials in parallel
      const [masterData, financials] = await Promise.all([
        getMasterData(cin),
        getFinancials(cin).catch(() => ({ financial_year: null, turnover_inr: null })),
      ]);

      // 3. Official website scrape
      const websiteData = await scrapeOfficialWebsite({
        companyName: masterData.name,
        cin,
      }).catch(() => ({ website: null, email: null, phone: null, about_text: null, source_urls: [] }));

      // 4. Industry classification (Gemini)
      const industryData = await classifyIndustry({
        nicDescription: masterData.nic_description,
        aboutText: websiteData.about_text,
      }).catch(() => ({
        industry: masterData.nic_description || null,
        business_category: null,
        source: masterData.nic_description ? 'mca' : null,
        confidence: masterData.nic_description ? 1.0 : 0.0,
      }));

      // 5. Merge Section A
      const sectionA = mergeSectionA({
        mcaMaster: { ...masterData, cin },
        financials,
        websiteData,
        industryData,
      });

      // 6. Cache for 7 days & record search history
      setCachedDossier(cin, sectionA, 7);
      saveCompanySearch({
        query: req.query.q || masterData.name || cin,
        cin,
        name: masterData.name || cin,
      });

      return res.json({ success: true, data: createUnifiedDossier(sectionA), cached: false });
    } catch (err) {
      const status = err.message.includes('not configured') ? 503 : 502;
      return res.status(status).json({ success: false, message: err.message });
    }
  });

  // Recent Real Company Searches for Quick Lookup chips
  app.get('/api/training/intel/recent-searches', (_req, res) => {
    try {
      const recent = getRecentCompanySearches(5);
      return res.json({ success: true, data: recent });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/intel/lookup-company', async (req, res) => {
    const companyName = String(req.body?.company_name || req.body?.companyName || '').trim();
    const domain = String(req.body?.domain || '').trim();
    if (!companyName && !domain) {
      return res.status(400).json({ success: false, message: 'Company name or domain is required' });
    }
    try {
      const enriched = await enrichCompanyProfile({ companyName, domain });
      return res.json({ success: true, data: enriched });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.put('/api/training/intel/:id', (req, res) => {
    try {
      const existing = getClientIntelById(req.params.id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Intel record not found' });
      }
      const updated = upsertClientIntel({
        ...existing,
        ...req.body,
        target_type: existing.target_type,
        target_id: existing.target_id,
      });
      return res.json({ success: true, data: updated });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/intel/:id/sync-zoho', (req, res) => {
    try {
      const synced = syncClientIntelToZoho(req.params.id);
      return res.json({ success: true, data: synced });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  // ==========================================
  // CALL EXTRACTIONS & EVIDENCE VALIDATION (PROMPT 2)
  // ==========================================

  const getCallAnalysisHandler = async (req, res) => {
    const callId = String(req.params.id || '').trim();
    if (!callId) {
      return res.status(400).json({ success: false, message: 'callId is required' });
    }

    const call = getCallById(callId);
    let extractions = getCallExtractionsByCallId(callId);

    if (!call && extractions.length === 0) {
      return res.status(404).json({ success: false, message: 'Call not found' });
    }

    if (extractions.length === 0 && call?.transcript) {
      try {
        const validated = await extractCallIntelligence({
          transcript: call.transcript,
          callDate: call.created_at,
          callerNumber: call.client_phone,
        });
        extractions = saveBatchCallExtractions(callId, validated, 'gemini');
      } catch (err) {
        console.warn(`[CallExtractor] Auto-extraction error for call ${callId}:`, err.message);
      }
    }

    const sectionB = {};
    const sectionC = {};

    for (const row of extractions) {
      const isNeedsReview = Boolean(row.needs_review);
      const item = {
        value: row.value,
        evidence: row.evidence,
        timestamp: row.timestamp,
        confidence: row.confidence,
        needs_review: isNeedsReview,
        source: row.source,
        model: row.model,
      };

      if (row.field_name.startsWith('contact_person.')) {
        const key = row.field_name.replace('contact_person.', '');
        sectionB[key] = item;
      } else if (row.field_name.startsWith('sales_intelligence.')) {
        const key = row.field_name.replace('sales_intelligence.', '');
        sectionC[key] = item;
      }
    }

    return res.json({
      success: true,
      data: {
        call_id: callId,
        section_b: Object.keys(sectionB).length > 0 ? sectionB : null,
        section_c: Object.keys(sectionC).length > 0 ? sectionC : null,
        extractions,
      },
    });
  };

  const patchCallFieldHandler = (req, res) => {
    const callId = String(req.params.id || '').trim();
    const fieldName = String(req.params.fieldName || '').trim();
    const value = req.body?.value !== undefined ? req.body.value : null;

    if (!callId || !fieldName) {
      return res.status(400).json({ success: false, message: 'callId and fieldName are required' });
    }

    try {
      const updated = updateCallExtractionField({ callId, fieldName, value });
      return res.json({ success: true, data: updated });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  };

  app.get('/api/calls/:id/analysis', getCallAnalysisHandler);
  app.get('/api/training/intel/calls/:id/analysis', getCallAnalysisHandler);

  app.patch('/api/calls/:id/fields/:fieldName', patchCallFieldHandler);
  app.patch('/api/training/intel/calls/:id/fields/:fieldName', patchCallFieldHandler);

  // ── Client Timeline, Followups & Change Log Endpoints ───────────────────────

  app.get('/api/training/intel/:id/timeline', (req, res) => {
    try {
      const clientId = String(req.params.id || '').trim();
      const sort = req.query.sort === 'asc' ? 'ASC' : 'DESC';
      const data = getClientTimelineData(clientId, { sortOrder: sort });
      return res.json({ success: true, data });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/training/intel/upcoming-followups', (req, res) => {
    try {
      const assignedTo = req.query.assignedTo ? String(req.query.assignedTo).trim() : null;
      const status = req.query.status ? String(req.query.status).trim() : null;
      const allFollowups = listFollowups({ assignedTo, status });

      const now = new Date();
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const todayEnd = todayStart + 24 * 60 * 60 * 1000 - 1;
      const tomorrowEnd = todayEnd + 24 * 60 * 60 * 1000;
      const weekEnd = todayStart + 7 * 24 * 60 * 60 * 1000;

      const grouped = {
        overdue: [],
        today: [],
        tomorrow: [],
        this_week: [],
        later: [],
        unconfirmed: [],
      };

      for (const item of allFollowups) {
        if (!item.due_at || item.date_confidence === 'unclear') {
          grouped.unconfirmed.push(item);
          continue;
        }

        const dueTime = new Date(item.due_at).getTime();
        if (isNaN(dueTime)) {
          grouped.unconfirmed.push(item);
          continue;
        }

        if (item.status === 'pending' && dueTime < todayStart) {
          grouped.overdue.push(item);
        } else if (dueTime >= todayStart && dueTime <= todayEnd) {
          grouped.today.push(item);
        } else if (dueTime > todayEnd && dueTime <= tomorrowEnd) {
          grouped.tomorrow.push(item);
        } else if (dueTime > tomorrowEnd && dueTime <= weekEnd) {
          grouped.this_week.push(item);
        } else {
          grouped.later.push(item);
        }
      }

      // Sort each bucket deterministically by real dates
      grouped.overdue.sort((a, b) => new Date(b.due_at).getTime() - new Date(a.due_at).getTime());
      grouped.today.sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
      grouped.tomorrow.sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
      grouped.this_week.sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
      grouped.later.sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime());
      grouped.unconfirmed.sort(
        (a, b) =>
          new Date(b.call_time || b.created_at).getTime() -
          new Date(a.call_time || a.created_at).getTime(),
      );

      return res.json({
        success: true,
        data: {
          grouped,
          counts: {
            overdue: grouped.overdue.length,
            today: grouped.today.length,
            tomorrow: grouped.tomorrow.length,
            this_week: grouped.this_week.length,
            later: grouped.later.length,
            unconfirmed: grouped.unconfirmed.length,
            total: allFollowups.length,
          },
          all: allFollowups,
        },
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.patch('/api/training/intel/followups/:id', (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const updated = updateFollowup(id, req.body || {});
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Follow-up not found' });
      }
      return res.json({ success: true, data: updated });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.post('/api/training/intel/:id/notes', (req, res) => {
    try {
      const clientId = String(req.params.id || '').trim();
      const note = String(req.body?.note || '').trim();
      const author = String(req.body?.author || 'BD Executive').trim();
      if (!note) {
        return res.status(400).json({ success: false, message: 'Note text is required' });
      }
      const saved = addClientNote({ clientId, note, author });
      return res.status(201).json({ success: true, data: saved });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.get('/api/training/intel/calendar-summary', (_req, res) => {
    try {
      const allCalls = listCalls();
      const allFollowups = listFollowups();
      
      const daysMap = {};

      for (const c of allCalls) {
        if (!c.created_at) continue;
        const dateKey = c.created_at.slice(0, 10);
        if (!daysMap[dateKey]) daysMap[dateKey] = { calls: 0, followups: 0 };
        daysMap[dateKey].calls += 1;
      }

      for (const f of allFollowups) {
        if (!f.due_at) continue;
        const dateKey = f.due_at.slice(0, 10);
        if (!daysMap[dateKey]) daysMap[dateKey] = { calls: 0, followups: 0 };
        daysMap[dateKey].followups += 1;
      }

      return res.json({ success: true, data: daysMap });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.get('/api/training/intel/export-csv', (req, res) => {
    try {
      const type = req.query.type || 'timeline';
      const allFollowups = listFollowups();
      const allCalls = listCalls();

      let csv = '';
      if (type === 'followups') {
        csv = 'ID,Company,Contact,Phone,Action,Due At,Confidence,Status,Assigned To,Original Quote\n';
        for (const f of allFollowups) {
          const row = [
            f.id,
            `"${(f.company_name || '').replace(/"/g, '""')}"`,
            `"${(f.contact_name || '').replace(/"/g, '""')}"`,
            f.contact_phone || '',
            `"${(f.action || '').replace(/"/g, '""')}"`,
            f.due_at || 'Not confirmed',
            f.date_confidence,
            f.status,
            `"${(f.assigned_to || '').replace(/"/g, '""')}"`,
            `"${(f.original_quote || '').replace(/"/g, '""')}"`,
          ];
          csv += row.join(',') + '\n';
        }
      } else {
        csv = 'Call ID,Date,Executive,Client,Phone,Duration (s),Sentiment,Summary,Next Action\n';
        for (const c of allCalls) {
          const row = [
            c.id,
            c.created_at || '',
            `"${(c.executive_name || '').replace(/"/g, '""')}"`,
            `"${(c.client_name || c.company || '').replace(/"/g, '""')}"`,
            c.client_phone || '',
            c.duration_seconds || 0,
            c.sentiment || '',
            `"${(c.summary || '').replace(/"/g, '""')}"`,
            `"${(c.next_action || c.promise || '').replace(/"/g, '""')}"`,
          ];
          csv += row.join(',') + '\n';
        }
      }

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="client_intel_${type}_export.csv"`);
      return res.send(csv);
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  // ============================================================
  // Auto-Synced Executive Tasks (Calls + WhatsApp + Emails + Manual)
  // ============================================================

  app.get('/api/tasks', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    const payload = getTasksPayload({
      scope,
      status: String(req.query.status || 'open').trim(),
      sourceType: String(req.query.sourceType || 'all').trim(),
      executive: scope ? '' : String(req.query.executive || '').trim(),
      search: String(req.query.search || '').trim(),
      range: String(req.query.range || 'all').trim(),
      dateFrom: String(req.query.dateFrom || '').trim(),
      dateTo: String(req.query.dateTo || '').trim(),
      autoSync: req.query.autoSync !== 'false',
    });
    return res.json({ success: true, data: payload });
  });

  app.post('/api/tasks/sync', requireAuth, (_req, res) => {
    try {
      const result = syncAutoTasksFromWorkspace();
      return res.json({ success: true, data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  });

  app.post('/api/tasks', requireAuth, (req, res) => {
    try {
      const scope = getExecutiveScope(req);
      const body = req.body || {};
      const created = createManualTask({
        title: body.title,
        description: body.description,
        priority: body.priority || 'medium',
        dueAt: body.dueAt || body.due_at || null,
        executiveName: scope ? scope.name : body.executiveName || req.user?.name || 'Sales Executive',
        executiveEmail: scope ? scope.email : body.executiveEmail || req.user?.email || '',
        clientName: body.clientName || body.client_name || '',
        clientPhone: body.clientPhone || body.client_phone || '',
        leadId: body.leadId || body.lead_id || '',
      });
      return res.status(201).json({ success: true, data: created });
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  });

  app.patch('/api/tasks/:id', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    const result = updateTaskById(req.params.id, req.body || {}, scope);
    if (result.notFound) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }
    if (result.forbidden) {
      return res.status(403).json({ success: false, message: 'You can only update your own tasks' });
    }
    return res.json({ success: true, data: result.task });
  });

  app.delete('/api/tasks/:id', requireAuth, (req, res) => {
    const scope = getExecutiveScope(req);
    const result = deleteTaskById(req.params.id, scope);
    if (result.notFound) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }
    if (result.forbidden) {
      return res.status(403).json({ success: false, message: 'You can only delete your own tasks' });
    }
    return res.json({ success: true, data: result });
  });

  return app;
}
