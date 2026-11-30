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
  listExecutives,
  listKnowledgeDocs,
  listLeads,
  listPlaybookRules,
  listRoleplaySessions,
  listWebhookEvents,
  recordUserLogin,
  sanitizeUser,
  saveZohoEmailSettings,
  syncAutoTasksFromWorkspace,
  toggleKnowledgeDoc,
  updateLeadProfile,
  updatePitchEvaluationFeedback,
  updateTaskById,
  updateUserPassword,
  upsertAuthUser,
  upsertPlaybookRule,
} from './db.js';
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
