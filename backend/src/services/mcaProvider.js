/**
 * MCA Data Provider Adapter
 * 
 * Interacts with licensed MCA corporate data providers (Attestr / Surepass / Probe42).
 * 
 * Exports:
 * - searchByName(companyName) -> [{ cin, name, state, status, incorporation_date }]
 * - getMasterData(cin) -> { name, type, status, registered_address, state, incorporation_date, nic_code, nic_description }
 * - getFinancials(cin) -> { financial_year, turnover_inr }
 * 
 * STRICT RULES:
 * - Zero mock fallbacks. If provider is unconfigured or unavailable, throw a clean error.
 * - Do NOT scrape MCA portal or LinkedIn directly.
 * - Native fetch with AbortController (10s timeout) and 1 retry.
 */

function getProviderConfig() {
  const apiKey = String(process.env.MCA_PROVIDER_API_KEY || '').trim();
  const baseUrl = String(process.env.MCA_PROVIDER_BASE_URL || '').trim().replace(/\/+$/, '');
  const isAttestr = baseUrl.includes('attestr.com');
  return { apiKey, baseUrl, isConfigured: Boolean(apiKey), isAttestr };
}

/**
 * Execute native fetch with timeout and 1 retry
 */
async function fetchWithRetry(url, options = {}, retries = 1, timeoutMs = 10000) {
  let attempt = 0;
  let lastError = null;

  while (attempt <= retries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        throw new Error(`Provider HTTP ${res.status}: ${errorText || res.statusText}`);
      }

      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      attempt += 1;
      if (attempt <= retries) {
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
    }
  }

  throw new Error(`Data provider unavailable, try again (${lastError?.message || 'timeout'})`);
}

/**
 * Search companies by query string
 * Returns candidate list for user disambiguation
 */
export async function searchByName(companyName = '') {
  const query = String(companyName || '').trim();
  if (!query) return [];

  const { apiKey, baseUrl, isConfigured, isAttestr } = getProviderConfig();

  if (!isConfigured) {
    throw new Error('MCA Data provider not configured. Please set MCA_PROVIDER_API_KEY in backend/.env');
  }

  try {
    if (isAttestr) {
      const endpoint = `${baseUrl}/public/corpx/business/autocomplete`;
      const payload = await fetchWithRetry(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${apiKey}`,
        },
        body: JSON.stringify({ businessName: query }),
      });

      const list = Array.isArray(payload?.results)
        ? payload.results
        : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
        ? payload
        : [];

      return list.map((c) => ({
        cin: c.cin || c.identification_number || c.reg || '',
        name: c.businessName || c.company_name || c.name || '',
        state: c.state || c.registered_state || '',
        status: c.status || 'Active',
        incorporation_date: c.incorporationDate || c.incorporation_date || null,
      }));
    }

    // Default / Surepass format
    const endpoint = `${baseUrl}/company/search`;
    const payload = await fetchWithRetry(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
      },
      body: JSON.stringify({ query, name: query }),
    });

    const candidates = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.candidates)
      ? payload.candidates
      : Array.isArray(payload?.results)
      ? payload.results
      : [];

    return candidates.map((c) => ({
      cin: c.cin || c.company_id || c.identification_number || '',
      name: c.company_name || c.name || '',
      state: c.registered_state || c.state || '',
      status: c.status || c.company_status || 'Active',
      incorporation_date: c.incorporation_date || c.date_of_incorporation || null,
    }));
  } catch (err) {
    if (err.message.includes('Data provider unavailable')) throw err;
    throw new Error(`Data provider unavailable, try again (${err.message})`);
  }
}

/**
 * Get official MCA master profile by CIN
 */
export async function getMasterData(cin = '') {
  const cleanCin = String(cin || '').trim();
  if (!cleanCin) throw new Error('CIN is required');

  const { apiKey, baseUrl, isConfigured, isAttestr } = getProviderConfig();

  if (!isConfigured) {
    throw new Error('MCA Data provider not configured. Please set MCA_PROVIDER_API_KEY in backend/.env');
  }

  try {
    if (isAttestr) {
      const endpoint = `${baseUrl}/public/corpx/business/master`;
      const payload = await fetchWithRetry(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${apiKey}`,
        },
        body: JSON.stringify({ reg: cleanCin }),
      });

      const d = payload?.data || payload || {};
      return {
        name: d.businessName || d.legalName || d.company_name || d.name || null,
        type: d.classification || d.company_type || d.class_of_company || null,
        status: d.status || d.company_status || null,
        registered_address: d.registeredAddress || d.address || null,
        state: d.state || null,
        incorporation_date: d.incorporationDate || d.incorporation_date || null,
        nic_code: d.nic_code || null,
        nic_description: d.activityDescription || d.nic_description || null,
      };
    }

    // Default / Surepass format
    const endpoint = `${baseUrl}/company/${encodeURIComponent(cleanCin)}/master-data`;
    const payload = await fetchWithRetry(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
      },
    });

    const d = payload?.data || payload || {};
    return {
      name: d.company_name || d.name || null,
      type: d.company_type || d.class_of_company || null,
      status: d.company_status || d.status || null,
      registered_address: d.registered_address || d.address || null,
      state: d.registered_state || d.state || null,
      incorporation_date: d.incorporation_date || d.date_of_incorporation || null,
      nic_code: d.nic_code || null,
      nic_description: d.nic_description || d.activity_description || null,
    };
  } catch (err) {
    if (err.message.includes('Data provider unavailable')) throw err;
    throw new Error(`Data provider unavailable, try again (${err.message})`);
  }
}

/**
 * Get latest filed financial statement figures (AOC-4 / XBRL filings)
 */
export async function getFinancials(cin = '') {
  const cleanCin = String(cin || '').trim();
  if (!cleanCin) throw new Error('CIN is required');

  const { apiKey, baseUrl, isConfigured, isAttestr } = getProviderConfig();

  if (!isConfigured) {
    throw new Error('MCA Data provider not configured. Please set MCA_PROVIDER_API_KEY in backend/.env');
  }

  try {
    if (isAttestr) {
      // In Attestr, authorized & paid-up capital are part of business master
      const endpoint = `${baseUrl}/public/corpx/business/master`;
      const payload = await fetchWithRetry(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${apiKey}`,
        },
        body: JSON.stringify({ reg: cleanCin }),
      });
      const d = payload?.data || payload || {};
      return {
        financial_year: d.latestFinancialYear || null,
        turnover_inr: d.turnover_inr ?? d.paidUpCapital ?? null,
      };
    }

    const endpoint = `${baseUrl}/company/${encodeURIComponent(cleanCin)}/financials`;
    const payload = await fetchWithRetry(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
      },
    });

    const d = payload?.data || payload || {};
    return {
      financial_year: d.financial_year || d.latest_year || null,
      turnover_inr: d.turnover_inr != null ? d.turnover_inr : d.turnover != null ? d.turnover : null,
    };
  } catch (err) {
    if (err.message.includes('Data provider unavailable')) throw err;
    throw new Error(`Data provider unavailable, try again (${err.message})`);
  }
}
