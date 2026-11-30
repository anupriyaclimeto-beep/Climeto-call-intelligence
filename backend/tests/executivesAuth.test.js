import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDbPath = path.resolve(__dirname, '../data/test-exec-auth.db');

process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = testDbPath;
process.env.ADMIN_EMAIL = 'admin@climeto.com';
process.env.ADMIN_PASSWORD = 'Climeto@2026';

if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);

const { initializeDb, createCompletedCall } = await import('../src/db.js');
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

before(async () => {
  await initializeDb();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
});

describe('Role-Based Auth & Executive Tracking Dashboard APIs', () => {
  let adminToken = '';
  let execToken = '';

  test('Admin can sign in, create an Executive login, and view Executives Dashboard + CSV', async () => {
    // Unauthenticated call with x-enforce-auth rejected with 401
    const unauth = await request('GET', '/api/executives/dashboard', null, { 'x-enforce-auth': 'true' });
    assert.equal(unauth.status, 401);

    // Admin login
    const loginRes = await request('POST', '/api/auth/login', {
      email: 'admin@climeto.com',
      password: 'Climeto@2026',
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.data.user.role, 'admin');
    adminToken = loginRes.body.data.token;
    assert.ok(adminToken);

    // Seed calls for 2 different executives
    createCompletedCall({
      id: 'exec-dash-call-1',
      clientName: 'Client Alpha',
      clientPhone: '+919811110001',
      executiveName: 'Ram Bangad',
      durationSeconds: 180,
      summary: 'Discussed Category II credits',
    });
    createCompletedCall({
      id: 'exec-dash-call-2',
      clientName: 'Client Beta',
      clientPhone: '+919811110002',
      executiveName: 'Ambuj Pathak',
      durationSeconds: 120,
      summary: 'Quoted 50 MT plastic credits',
    });

    // Admin creates Executive login for Ram Bangad
    const createRes = await request(
      'POST',
      '/api/admin/users',
      {
        name: 'Ram Bangad',
        email: 'ram@climeto.com',
        phone: '+917225018979',
        role: 'executive',
        password: 'RamPassword123',
      },
      { Authorization: `Bearer ${adminToken}` },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.data.role, 'executive');
    assert.equal(createRes.body.data.has_password, true);

    // Admin fetches Executives Dashboard
    const dashRes = await request('GET', '/api/executives/dashboard?range=all', null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.body.data.team_summary.total_calls >= 2);
    assert.ok(dashRes.body.data.executives.some((e) => e.name === 'Ram Bangad'));

    // Admin fetches Executive Drill-Down Detail
    const detailRes = await request(
      'GET',
      `/api/executives/${encodeURIComponent('Ram Bangad')}/detail?range=all`,
      null,
      { Authorization: `Bearer ${adminToken}` },
    );
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.profile.name, 'Ram Bangad');
    assert.ok(detailRes.body.data.calls.length >= 1);

    // Admin downloads CSV
    const csvRes = await request('GET', '/api/executives/dashboard/export.csv?range=all', null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.raw.includes('Executive Name'));
    assert.ok(csvRes.raw.includes('Ram Bangad'));
  });

  test('Executive login sees ONLY their own data and is blocked (403) from Manager routes', async () => {
    const loginRes = await request('POST', '/api/auth/login', {
      email: 'ram@climeto.com',
      password: 'RamPassword123',
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.data.user.role, 'executive');
    execToken = loginRes.body.data.token;

    // Blocked from Manager-only routes
    const blockedDash = await request('GET', '/api/executives/dashboard', null, {
      Authorization: `Bearer ${execToken}`,
    });
    assert.equal(blockedDash.status, 403);

    const blockedUsers = await request('GET', '/api/admin/users', null, {
      Authorization: `Bearer ${execToken}`,
    });
    assert.equal(blockedUsers.status, 403);

    // Calls are strictly isolated to Ram Bangad only
    const callsRes = await request('GET', '/api/calls', null, {
      Authorization: `Bearer ${execToken}`,
    });
    assert.equal(callsRes.status, 200);
    assert.ok(callsRes.body.data.length >= 1);
    assert.ok(callsRes.body.data.every((c) => c.executive_name === 'Ram Bangad'));
  });
});

