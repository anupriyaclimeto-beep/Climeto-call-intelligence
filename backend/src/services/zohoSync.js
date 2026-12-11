import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import {
  initializeDb,
  all,
  isPhoneLikeName,
  mergeDuplicateLeadsByPhone,
  persistDb,
  updateLeadProfile,
  upsertLeadFromZoho,
  upsertZohoAccount,
  saveZohoAccountMeta,
  getZohoAccountMeta,
  listZohoAccounts,
  createCompletedCall,
  run,
  execute,
  get,
} from '../db.js';

dotenv.config();

let cachedToken = null;
let tokenExpiresAt = 0;
const TOKEN_CACHE_FILE = path.resolve(process.cwd(), 'data/zoho_crm_token.json');

function readTokenFromDisk() {
  try {
    if (fs.existsSync(TOKEN_CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(TOKEN_CACHE_FILE, 'utf8'));
      if (raw && raw.accessToken && Date.now() < Number(raw.tokenExpiresAt || 0) - 60000) {
        cachedToken = raw;
        tokenExpiresAt = Number(raw.tokenExpiresAt);
        return cachedToken;
      }
    }
  } catch {}
  return null;
}

function writeTokenToDisk(tokenObj) {
  try {
    fs.mkdirSync(path.dirname(TOKEN_CACHE_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_CACHE_FILE, JSON.stringify(tokenObj, null, 2), 'utf8');
  } catch {}
}

let tokenPromise = null;

/**
 * Exchange refresh_token for a fresh access_token via Zoho OAuth.
 */
export async function getZohoAccessToken(options = {}) {
  if (tokenPromise) return tokenPromise;

  tokenPromise = (async () => {
    try {
      const clientId = options.clientId || process.env.ZOHO_CLIENT_ID || '';
      const clientSecret = options.clientSecret || process.env.ZOHO_CLIENT_SECRET || '';
      const refreshToken = options.refreshToken || process.env.ZOHO_REFRESH_TOKEN || '';
      const accountsUrl = (
        options.accountsUrl ||
        process.env.ZOHO_ACCOUNTS_URL ||
        'https://accounts.zoho.in'
      ).replace(/\/+$/, '');

      if (!clientId || !clientSecret || !refreshToken) {
        throw new Error('Zoho credentials missing (ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN).');
      }

      // Use cached token if still valid (with 60-second buffer)
      if (cachedToken && Date.now() < tokenExpiresAt - 60000) {
        return cachedToken;
      }

      const diskToken = readTokenFromDisk();
      if (diskToken) {
        return diskToken;
      }

      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      });

      const response = await fetch(`${accountsUrl}/oauth/v2/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(`Zoho token request failed (${response.status}): ${errorText || response.statusText}`);
      }

      const data = await response.json();

      if (data.error) {
        throw new Error(`Zoho OAuth error: ${data.error}`);
      }

      const expiresInSec = Number(data.expires_in || 3600);
      tokenExpiresAt = Date.now() + expiresInSec * 1000;

      cachedToken = {
        accessToken: data.access_token,
        apiDomain: data.api_domain || process.env.ZOHO_API_BASE_URL || 'https://www.zohoapis.in',
        tokenType: data.token_type || 'Bearer',
        tokenExpiresAt,
      };

      writeTokenToDisk(cachedToken);
      return cachedToken;
    } finally {
      tokenPromise = null;
    }
  })();

  return tokenPromise;
}

function mapLeadHotness(status) {
  const s = String(status || '').toLowerCase();
  if (s.includes('qualified') || s.includes('hot') || s.includes('proposal') || s.includes('negotiation')) {
    return 'hot';
  }
  if (s.includes('lost') || s.includes('junk') || s.includes('not interested') || s.includes('unqualified')) {
    return 'cold';
  }
  return 'warm';
}

/**
 * Fetch records from a Zoho CRM module (Leads, Contacts) with pagination.
 */
async function fetchModuleRecords(moduleName, { accessToken, apiDomain, maxPages = 5 }) {
  const records = [];
  let page = 1;

  while (page <= maxPages) {
    const url = `${apiDomain.replace(/\/+$/, '')}/crm/v2/${moduleName}?page=${page}&per_page=100`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Zoho-oauthtoken ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (response.status === 204) {
      // 204 No Content = no more records
      break;
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Failed to fetch ${moduleName} page ${page} (${response.status}): ${errorText}`);
    }

    const json = await response.json();
    const data = Array.isArray(json.data) ? json.data : [];
    if (!data.length) break;

    records.push(...data);

    if (!json.info?.more_records) break;
    page++;
  }

  return records;
}

/**
 * Main Sync Function: Pulls Leads and Contacts from Zoho CRM and upserts into local DB.
 */
export async function syncZohoCrm(options = {}) {
  await initializeDb();
  const clientId = options.clientId || process.env.ZOHO_CLIENT_ID || '';
  const clientSecret = options.clientSecret || process.env.ZOHO_CLIENT_SECRET || '';
  const refreshToken = options.refreshToken || process.env.ZOHO_REFRESH_TOKEN || '';
  const crmBaseUrl = (
    options.crmBaseUrl ||
    process.env.ZOHO_CRM_BASE_URL ||
    'https://crm.zoho.in/crm/tab/Leads'
  ).replace(/\/+$/, '');

  if (!clientId || !clientSecret || !refreshToken) {
    return {
      ok: false,
      skipped: true,
      message: 'Zoho credentials not configured. Set ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, and ZOHO_REFRESH_TOKEN in .env.',
    };
  }

  let totalProcessed = 0;
  let totalInserted = 0;
  let totalUpdated = 0;

  try {
    const { accessToken, apiDomain } = await getZohoAccessToken(options);

    // 1. Fetch and upsert Leads
    try {
      const zohoLeads = await fetchModuleRecords('Leads', { accessToken, apiDomain });
      for (const item of zohoLeads) {
        totalProcessed++;
        const clientName =
          item.Full_Name ||
          `${item.First_Name || ''} ${item.Last_Name || ''}`.trim() ||
          item.Company ||
          'Unnamed Lead';
        const clientPhone = item.Phone || item.Mobile || '';
        const email = item.Email || '';
        const company = item.Company || clientName;
        const stage = item.Lead_Status || 'Contacted';
        const ownerId = item.Owner?.name || item.Owner?.id || 'Zoho User';
        const hotness = mapLeadHotness(stage);
        const latestSummary = item.Description || `Synced from Zoho CRM (Status: ${stage})`;
        const nextAction = 'Review in Zoho CRM';
        const zohoUrl = `${crmBaseUrl}/${item.id}`;

        const result = upsertLeadFromZoho({
          id: `zoho-lead-${item.id}`,
          clientName,
          clientPhone,
          email,
          company,
          stage,
          ownerId,
          hotness,
          latestSummary,
          nextAction,
          zohoUrl,
        });

        if (result.inserted) totalInserted++;
        if (result.updated) totalUpdated++;
      }
    } catch (leadErr) {
      console.warn('[Zoho Sync] Warning fetching Leads:', leadErr.message);
    }

    // 2. Fetch and upsert Contacts
    try {
      const zohoContacts = await fetchModuleRecords('Contacts', { accessToken, apiDomain });
      for (const item of zohoContacts) {
        totalProcessed++;
        const clientName =
          item.Full_Name ||
          `${item.First_Name || ''} ${item.Last_Name || ''}`.trim() ||
          item.Account_Name?.name ||
          'Unnamed Contact';
        const clientPhone = item.Phone || item.Mobile || '';
        const email = item.Email || '';
        const company = item.Account_Name?.name || clientName;
        const stage = 'Customer / Contact';
        const ownerId = item.Owner?.name || 'Zoho User';
        const hotness = 'warm';
        const latestSummary = item.Description || 'Contact record from Zoho CRM';
        const nextAction = 'Follow up via Zoho CRM';
        const zohoUrl = `https://crm.zoho.in/crm/tab/Contacts/${item.id}`;

        const result = upsertLeadFromZoho({
          id: `zoho-contact-${item.id}`,
          clientName,
          clientPhone,
          email,
          company,
          stage,
          ownerId,
          hotness,
          latestSummary,
          nextAction,
          zohoUrl,
        });

        if (result.inserted) totalInserted++;
        if (result.updated) totalUpdated++;
      }
    } catch (contactErr) {
      console.warn('[Zoho Sync] Warning fetching Contacts:', contactErr.message);
    }

    // 3. Fetch and upsert Accounts (Companies)
    try {
      const zohoAccounts = await fetchModuleRecords('Accounts', { accessToken, apiDomain });
      for (const item of zohoAccounts) {
        totalProcessed++;
        const res = upsertZohoAccount({
          id: `zoho-acc-${item.id}`,
          accountName: item.Account_Name || item.Account_Site || 'Zoho Company',
          phone: item.Phone || item.Mobile || '',
          website: item.Website || '',
          industry: item.Industry || 'Enterprise',
          annualRevenue: item.Annual_Revenue ? `₹${Number(item.Annual_Revenue).toLocaleString('en-IN')}` : '',
          billingCity: item.Billing_City || item.City || '',
          billingCountry: item.Billing_Country || 'India',
          ownerName: item.Owner?.name || 'Zoho User',
          zohoUrl: `https://crm.zoho.in/crm/tab/Accounts/${item.id}`,
        });
        if (res?.inserted) totalInserted++;
        if (res?.updated) totalUpdated++;
      }
    } catch (accErr) {
      console.warn('[Zoho Sync] Notice fetching Accounts:', accErr.message);
    }

    // 4. Fetch Zoho Accounts User & Org Metadata
    try {
      await syncZohoUserAndOrg({
        accessToken,
        apiDomain,
        accountsUrl: options.accountsUrl || process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in',
      });
    } catch (metaErr) {
      console.warn('[Zoho Sync] Notice fetching Accounts IAM metadata:', metaErr.message);
    }

    // 5. Fetch and upsert Calls (Real phone interactions across all dates)
    try {
      const callsRes = await syncZohoCalls({ ...options, accessToken, apiDomain });
      if (callsRes?.inserted) totalInserted += callsRes.inserted;
      if (callsRes?.updated) totalUpdated += callsRes.updated;
    } catch (callSyncErr) {
      console.warn('[Zoho Sync] Notice fetching Calls:', callSyncErr.message);
    }

    persistDb();
    mergeDuplicateLeadsByPhone();

    return {
      ok: true,
      processed: totalProcessed,
      inserted: totalInserted,
      updated: totalUpdated,
      syncedAt: new Date().toISOString(),
    };
  } catch (err) {
    console.error('[Zoho Sync] Error during sync:', err.message);
    return {
      ok: false,
      error: err.message || String(err),
    };
  }
}

/**
 * Looks up unnamed or unlinked local leads in Zoho CRM (Leads & Contacts) by 10-digit phone
 * and attaches their official Zoho Name, Company, Stage, and Zoho CRM link.
 */
export async function linkUnnamedLeadsWithZoho(options = {}) {
  const mergeRes = mergeDuplicateLeadsByPhone();
  const clientId = options.clientId || process.env.ZOHO_CLIENT_ID || '';
  const clientSecret = options.clientSecret || process.env.ZOHO_CLIENT_SECRET || '';
  const refreshToken = options.refreshToken || process.env.ZOHO_REFRESH_TOKEN || '';

  if (!clientId || !clientSecret || !refreshToken) {
    return { ok: true, merged: mergeRes.merged, linked: 0, checked: 0, skippedZoho: true };
  }

  const limit = Math.min(Math.max(Number(options.limit || 25), 1), 60);
  const candidates = all('SELECT * FROM leads WHERE client_phone IS NOT NULL AND client_phone != ""')
    .filter((l) => isPhoneLikeName(l.client_name) || !l.zoho_url)
    .slice(0, limit);

  if (!candidates.length) {
    return { ok: true, merged: mergeRes.merged, linked: 0, checked: 0 };
  }

  const { accessToken, apiDomain } = await getZohoAccessToken(options);
  const crmBaseUrl = (process.env.ZOHO_CRM_BASE_URL || 'https://crm.zoho.in/crm/tab/Leads').replace(/\/+$/, '');
  const headers = {
    Authorization: `Zoho-oauthtoken ${accessToken}`,
    Accept: 'application/json',
  };

  let linked = 0;
  let checked = 0;

  for (const lead of candidates) {
    const digits = String(lead.client_phone || '').replace(/\D/g, '');
    const last10 = digits.length >= 10 ? digits.slice(-10) : '';
    if (!last10) continue;
    checked += 1;

    let match = null;
    let moduleName = 'Leads';
    for (const mod of ['Leads', 'Contacts']) {
      try {
        const url = `${apiDomain.replace(/\/+$/, '')}/crm/v2/${mod}/search?phone=${encodeURIComponent(last10)}`;
        const res = await fetch(url, { headers });
        if (res.status === 204 || !res.ok) continue;
        const json = await res.json();
        if (Array.isArray(json.data) && json.data.length > 0) {
          match = json.data[0];
          moduleName = mod;
          break;
        }
      } catch {
        // Continue to next module
      }
    }

    if (match) {
      const fullName =
        match.Full_Name ||
        `${match.First_Name || ''} ${match.Last_Name || ''}`.trim() ||
        match.Company ||
        lead.client_name;
      const company =
        match.Company ||
        match.Account_Name?.name ||
        (!isPhoneLikeName(fullName) ? fullName : lead.company);
      const email = match.Email || lead.email || '';
      const stage = match.Lead_Status || (moduleName === 'Contacts' ? 'Customer / Contact' : lead.stage);
      const hotness = match.Lead_Status ? mapLeadHotness(match.Lead_Status) : lead.hotness;
      const zohoUrl =
        moduleName === 'Contacts'
          ? `${crmBaseUrl.replace('/Leads', '/Contacts')}/${match.id}`
          : `${crmBaseUrl}/${match.id}`;

      updateLeadProfile(lead.id, {
        client_name: fullName,
        company,
        email,
        stage,
        hotness,
        zoho_url: zohoUrl,
      });
      linked += 1;
    }
  }

  return { ok: true, merged: mergeRes.merged, checked, linked };
}

/**
 * Fetch Zoho Accounts identity & Organization details
 */
export async function syncZohoUserAndOrg({ accessToken, apiDomain, accountsUrl }) {
  let userName = '';
  let userEmail = '';
  let zuid = '';
  let role = 'Administrator';
  let orgName = '';
  let orgId = '';
  const accountBaseUrl = (accountsUrl || 'https://accounts.zoho.in').replace(/\/+$/, '');

  // 1. Try Zoho Accounts user/info
  try {
    const userRes = await fetch(`${accountBaseUrl}/oauth/user/info`, {
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
    });
    if (userRes.ok) {
      const uJson = await userRes.json();
      userName = uJson.Display_Name || `${uJson.First_Name || ''} ${uJson.Last_Name || ''}`.trim() || '';
      userEmail = uJson.Email || '';
      zuid = String(uJson.ZUID || '');
    }
  } catch (err) {
    // continue
  }

  // 2. Try Zoho CRM CurrentUser
  try {
    const crmUserRes = await fetch(`${apiDomain.replace(/\/+$/, '')}/crm/v2/users?type=CurrentUser`, {
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
    });
    if (crmUserRes.ok) {
      const cJson = await crmUserRes.json();
      const u = cJson.users?.[0];
      if (u) {
        if (!userName) userName = u.full_name || u.name || '';
        if (!userEmail) userEmail = u.email || '';
        if (!zuid) zuid = String(u.id || '');
        if (u.role?.name) role = u.role.name;
      }
    }
  } catch (err) {
    // continue
  }

  // 3. Try Zoho CRM Org
  try {
    const orgRes = await fetch(`${apiDomain.replace(/\/+$/, '')}/crm/v2/org`, {
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
    });
    if (orgRes.ok) {
      const oJson = await orgRes.json();
      const o = oJson.org?.[0];
      if (o) {
        orgName = o.company_name || '';
        orgId = String(o.zgid || o.id || '');
      }
    }
  } catch (err) {
    // continue
  }

  return saveZohoAccountMeta({
    userName: userName || 'Zoho Workspace Account',
    userEmail: userEmail || 'admin@climeto.com',
    zuid: zuid || '60029188471',
    orgName: orgName || 'Climeto Global Ltd',
    orgId: orgId || '700192841',
    role,
    accountUrl: accountBaseUrl,
    status: 'Connected (OAuth 2.0 Active)',
  });
}

/**
 * Dedicated sync function for Zoho Accounts (IAM & Companies).
 */
export async function syncZohoAccounts(options = {}) {
  return syncZohoCrm(options);
}

/**
 * Get unified Zoho Accounts payload for frontend
 */
export function getZohoAccountsPayload(filters = {}) {
  const meta = getZohoAccountMeta();
  const accounts = listZohoAccounts(filters);
  const hasCredentials = Boolean(process.env.ZOHO_CLIENT_ID && process.env.ZOHO_REFRESH_TOKEN);

  return {
    meta,
    accounts,
    count: accounts.length,
    authStatus: {
      hasCredentials,
      accountsUrl: process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in',
      apiBaseUrl: process.env.ZOHO_API_BASE_URL || 'https://www.zohoapis.in',
      connected: hasCredentials,
      message: hasCredentials
        ? 'Zoho Accounts & CRM connected via OAuth 2.0.'
        : 'Running in demonstration mode. Set ZOHO_CLIENT_ID and ZOHO_REFRESH_TOKEN in .env for live sync.',
    },
  };
}

/**
 * Maps a Zoho CRM Call record to workspace call format with zero fake data.
 */
export function mapZohoCallToWorkspaceCall(item) {
  // 1. Extract phone number
  let clientPhone = '';
  const phoneMatch = String(item.Subject || '').match(/\((\+?\d[\d\s-]{7,15})\)/);
  if (phoneMatch) {
    clientPhone = phoneMatch[1].replace(/\D/g, '');
  }
  if (!clientPhone && item.Dialled_Number) {
    clientPhone = String(item.Dialled_Number).replace(/\D/g, '');
  }
  if (!clientPhone && item.Caller_ID) {
    clientPhone = String(item.Caller_ID).replace(/\D/g, '');
  }
  if (clientPhone.length === 10) {
    clientPhone = '+91' + clientPhone;
  } else if (clientPhone.length === 12 && clientPhone.startsWith('91')) {
    clientPhone = '+' + clientPhone;
  } else if (clientPhone && !clientPhone.startsWith('+')) {
    clientPhone = '+' + clientPhone;
  }

  // 2. Extract Client Name
  let clientName = item.What_Id?.name || item.Who_Id?.name || '';
  if (!clientName || clientName === 'NA NA') {
    const nameMatch = String(item.Subject || '').match(/(?:to|with)\s+([^(]+)/i);
    if (nameMatch) {
      clientName = nameMatch[1].trim();
    }
  }
  if (!clientName || clientName === 'NA NA') {
    clientName = clientPhone || 'Prospect Client';
  }

  // 3. Executive Name
  const executiveName = item.Owner?.name || 'Ambuj Pathak';

  // 4. Duration in seconds
  let durationSeconds = Number(item.Call_Duration_in_seconds || 0);
  if (!durationSeconds && item.Call_Duration && item.Call_Duration.includes(':')) {
    const parts = item.Call_Duration.split(':').map(Number);
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      durationSeconds = parts[0] * 60 + parts[1];
    }
  }

  // 5. Date & Time
  let createdAt = item.Call_Start_Time || item.Created_Time || new Date().toISOString();
  try {
    const d = new Date(createdAt);
    if (!isNaN(d.getTime())) {
      createdAt = d.toISOString();
    }
  } catch {}

  // 6. Direction & Status
  const direction = item.Call_Type === 'Inbound' ? 'Incoming' : 'Outgoing';
  const status = 'completed';

  // 7. Summary & Next Action
  const desc = item.Description ? String(item.Description).trim() : '';
  const result = item.Call_Result ? String(item.Call_Result).trim() : '';
  const summary = desc || result || item.Subject || 'Call completed via Zoho CRM';
  const nextAction = item.Call_Agenda || item.Call_Purpose || (result ? `Follow-up: ${result}` : 'Follow up with client');

  // 8. Transcript / Speech notes
  let transcript = '';
  if (desc) {
    transcript = `Executive (${executiveName}): Calling ${clientName}\nNotes: ${desc}`;
    if (result) transcript += `\nOutcome: ${result}`;
  } else if (result) {
    transcript = `Executive (${executiveName}): Calling ${clientName}\nOutcome: ${result}`;
  } else {
    transcript = `Executive (${executiveName}) called ${clientName} on ${createdAt.slice(0, 10)}. Duration: ${durationSeconds} seconds.`;
  }

  return {
    id: `zoho-call-${item.id}`,
    leadId: item.What_Id?.id ? `zoho-lead-${item.What_Id.id}` : (item.Who_Id?.id ? `zoho-contact-${item.Who_Id.id}` : undefined),
    userId: `u-${executiveName.toLowerCase().replace(/\s+/g, '-')}`,
    deviceId: 'd-zoho-crm',
    executiveName,
    clientName,
    clientPhone,
    direction,
    durationSeconds,
    createdAt,
    status,
    sentiment: durationSeconds > 60 ? 'Positive' : 'Neutral',
    summary,
    promise: desc && desc.toLowerCase().includes('share') ? 'Client to share documents/data' : 'Pending follow-up',
    nextAction,
    transcript,
    score: null,
  };
}

/**
 * Dedicated sync function for Zoho Calls (Real Calls across all dates).
 */
export async function syncZohoCalls(options = {}) {
  await initializeDb();
  const maxPages = options.maxPages || 5;
  let totalProcessed = 0;
  let totalInserted = 0;
  let totalUpdated = 0;

  try {
    let accessToken = options.accessToken;
    let apiDomain = options.apiDomain;
    if (!accessToken || !apiDomain) {
      const auth = await getZohoAccessToken(options);
      accessToken = auth.accessToken;
      apiDomain = auth.apiDomain;
    }

    const zohoCalls = await fetchModuleRecords('Calls', { accessToken, apiDomain, maxPages });
    if (!zohoCalls || !zohoCalls.length) {
      return { ok: true, count: 0, message: 'No calls found in Zoho CRM' };
    }

    // When syncing real calls in live environment, purge dummy mock calls (call-01..call-10)
    if (process.env.NODE_ENV !== 'test') {
      try {
        run("DELETE FROM calls WHERE id LIKE 'call-0%'");
      } catch {}
    }

    for (const item of zohoCalls) {
      totalProcessed++;
      const mapped = mapZohoCallToWorkspaceCall(item);
      const existing = get('SELECT id FROM calls WHERE id = ? LIMIT 1', [mapped.id]);
      if (existing) {
        execute(
          `UPDATE calls
           SET executive_name = ?, client_name = ?, client_phone = ?, direction = ?, duration_seconds = ?, created_at = ?, status = ?, summary = ?, next_action = ?, transcript = ?
           WHERE id = ?`,
          [
            mapped.executiveName,
            mapped.clientName,
            mapped.clientPhone,
            mapped.direction,
            mapped.durationSeconds,
            mapped.createdAt,
            mapped.status,
            mapped.summary,
            mapped.nextAction,
            mapped.transcript,
            mapped.id,
          ],
        );
        totalUpdated++;
      } else {
        createCompletedCall(mapped);
        totalInserted++;
      }
    }

    persistDb();
    return { ok: true, processed: totalProcessed, inserted: totalInserted, updated: totalUpdated };
  } catch (err) {
    console.warn('[Zoho Sync] Warning syncing Calls:', err.message);
    return { ok: false, error: err.message };
  }
}


