import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDbPath = path.resolve(__dirname, '../data/test-tasks.db');

process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = testDbPath;
process.env.ADMIN_EMAIL = 'admin@climeto.com';
process.env.ADMIN_PASSWORD = 'Climeto@2026';

if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);

const {
  initializeDb,
  createCompletedCall,
  upsertWhatsAppMessage,
  upsertZohoEmail,
} = await import('../src/db.js');
const { createApp } = await import('../src/createApp.js');

let server;
let baseUrl;

function request(method, urlPath, body = null, extraHeaders = {}) {
  const payload = body ? JSON.stringify(body) : null;
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${baseUrl}${urlPath}`,
      {
        method,
        headers: {
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
          ...extraHeaders,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data), raw: data });
          } catch {
            resolve({ status: res.statusCode, body: data, raw: data });
          }
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Auto-Synced Tasks API (Calls + WhatsApp + Emails + Executive Isolation)', () => {
  let adminToken;
  let ambujToken;

  before(async () => {
    await initializeDb();
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    // Sign in as Admin
    const adminRes = await request('POST', '/api/auth/login', {
      email: 'admin@climeto.com',
      password: 'Climeto@2026',
    });
    adminToken = adminRes.body.data.token;

    // Create Ambuj executive login
    await request(
      'POST',
      '/api/admin/users',
      {
        name: 'Ambuj Pathak',
        email: 'ambuj@climeto.com',
        phone: '+918085755958',
        role: 'executive',
        password: 'Ambuj@2026',
      },
      { Authorization: `Bearer ${adminToken}` },
    );

    const ambujRes = await request('POST', '/api/auth/login', {
      email: 'ambuj@climeto.com',
      password: 'Ambuj@2026',
    });
    ambujToken = ambujRes.body.data.token;

    // Seed 1 Call with Promise for Ambuj, 1 Call for Ram
    createCompletedCall({
      executive_name: 'Ambuj Pathak',
      client_name: 'Alpha Polymers',
      client_phone: '+919800011122',
      duration_seconds: 180,
      promise: 'Send revised EPR quotation by 5 PM',
      next_action: 'Share CPCB certificate draft',
      summary: 'Client asked for quotation',
    });
    createCompletedCall({
      executive_name: 'Ram Bangad',
      client_name: 'Beta Plastics',
      client_phone: '+919800033344',
      duration_seconds: 120,
      promise: 'Call back tomorrow morning',
      next_action: 'Follow up on Cat-II targets',
      summary: 'Follow up needed',
    });

    // Seed unanswered incoming WhatsApp for Ambuj
    upsertWhatsAppMessage({
      externalId: 'wa-task-test-1',
      executiveName: 'Ambuj Pathak',
      clientName: 'Alpha Polymers',
      clientPhone: '+919800011122',
      direction: 'incoming',
      message: 'Sir please share updated EPR quotation today',
      timestamp: new Date().toISOString(),
    });

    // Seed inbound Zoho email for Ambuj
    upsertZohoEmail({
      externalId: 'email-task-test-1',
      executiveName: 'Ambuj Pathak',
      executiveEmail: 'ambuj@climeto.com',
      clientName: 'Alpha Polymers',
      clientEmail: 'buyer@alphapolymers.in',
      direction: 'inbound',
      subject: 'Need EPR credit pricing',
      summary: 'Please share pricing for 50 MT',
      sentAt: new Date().toISOString(),
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  });

  test('Auto-syncs tasks from Calls, WhatsApp, and Emails and isolates Executive tasks', async () => {
    // Executive sees ONLY their own auto-synced tasks (Call + WhatsApp + Email = 3)
    const execTasksRes = await request('GET', '/api/tasks?status=all', null, {
      Authorization: `Bearer ${ambujToken}`,
    });
    assert.equal(execTasksRes.status, 200);
    const execTasks = execTasksRes.body.data.tasks;
    assert.ok(execTasks.length >= 3, 'Should auto-sync Call, WhatsApp, and Email tasks for Ambuj');
    assert.ok(
      execTasks.every((t) => t.executive_name.toLowerCase().includes('ambuj')),
      'Executive should NEVER see Ram Bangad tasks',
    );
    const sources = new Set(execTasks.map((t) => t.source_type));
    assert.ok(sources.has('call'));
    assert.ok(sources.has('whatsapp'));
    assert.ok(sources.has('email'));

    // Admin sees tasks across BOTH Ambuj and Ram
    const adminTasksRes = await request('GET', '/api/tasks?status=all', null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(adminTasksRes.status, 200);
    const ramTask = adminTasksRes.body.data.tasks.find((t) =>
      t.executive_name.toLowerCase().includes('ram'),
    );
    assert.ok(ramTask, 'Admin should see Ram Bangad auto-synced call task');

    // Ambuj cannot update Ram's task (403 Forbidden)
    const forbiddenRes = await request(
      'PATCH',
      `/api/tasks/${ramTask.id}`,
      { status: 'done' },
      { Authorization: `Bearer ${ambujToken}` },
    );
    assert.equal(forbiddenRes.status, 403);

    // Ambuj can mark their own task Done and create a manual task
    const ownTask = execTasks[0];
    const doneRes = await request(
      'PATCH',
      `/api/tasks/${ownTask.id}`,
      { status: 'done' },
      { Authorization: `Bearer ${ambujToken}` },
    );
    assert.equal(doneRes.status, 200);
    assert.equal(doneRes.body.data.status, 'done');

    const manualRes = await request(
      'POST',
      '/api/tasks',
      { title: 'Prepare weekly client deck', priority: 'high' },
      { Authorization: `Bearer ${ambujToken}` },
    );
    assert.equal(manualRes.status, 201);
    assert.equal(manualRes.body.data.source_type, 'manual');
    assert.equal(manualRes.body.data.executive_name, 'Ambuj Pathak');
  });
});

