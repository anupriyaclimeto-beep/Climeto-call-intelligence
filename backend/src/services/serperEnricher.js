/**
 * Serper.dev + Website Auto-Read + Gemini EPR Category Enricher
 *
 * Enriches any company (including brand-new companies not in Zoho CRM or MCA)
 * using:
 *   1. Serper.dev Google Search & Places API (official website, address, category, snippets)
 *   2. Public Website Auto-Read (Home, About/Products, Contact pages)
 *   3. Gemini AI (with deterministic fallback) to estimate Climeto EPR Category
 */

const DIRECTORY_DOMAINS = [
  'justdial.com',
  'indiamart.com',
  'tradeindia.com',
  'exportersindia.com',
  'zaubacorp.com',
  'tofler.in',
  'thecompanycheck.com',
  'falconebiz.com',
  'instafinancials.com',
  'allindiaitr.com',
  'cleartax.in',
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'wikipedia.org',
  'ambitionbox.com',
  'glassdoor.co.in',
  'glassdoor.com',
  'dnb.com',
  'crunchbase.com',
  'bloomberg.com',
  'moneycontrol.com',
  'economictimes.indiatimes.com',
  'screener.in',
  'sulekha.com',
  'yellowpages.in',
  'tracxn.com',
  'zoominfo.com',
  'rocketreach.co',
  'signalhire.com',
  'zauba.com',
];

function isDirectoryUrl(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return DIRECTORY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

function stripHtml(html = '') {
  return String(html || '')
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEmailFromText(text = '') {
  const mailto = text.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
  if (mailto?.[1]) return mailto[1].toLowerCase();
  const matches = text.match(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g) || [];
  for (const m of matches) {
    const lower = m.toLowerCase();
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/.test(lower)) continue;
    if (lower.includes('example.com') || lower.includes('sentry.io') || lower.includes('wixpress.com')) continue;
    return lower;
  }
  return null;
}

function extractPhoneFromText(text = '') {
  const m = text.match(/(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/);
  if (!m) return null;
  const digits = m[0].replace(/\D/g, '').slice(-10);
  return digits.length === 10 ? `+91${digits}` : null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6000, fetchFn = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readCompanyWebsite(websiteUrl = '', fetchFn = fetch) {
  if (!websiteUrl) return { text: '', email: null, phone: null, pagesRead: 0 };
  let origin;
  try {
    origin = new URL(websiteUrl).origin;
  } catch {
    return { text: '', email: null, phone: null, pagesRead: 0 };
  }

  const candidateUrls = [
    websiteUrl,
    `${origin}/about`,
    `${origin}/products`,
    `${origin}/contact`,
  ];

  const seen = new Set();
  const texts = [];
  let foundEmail = null;
  let foundPhone = null;
  let pagesRead = 0;

  for (const target of candidateUrls) {
    const normalized = target.replace(/\/+$/, '');
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (pagesRead >= 3) break;

    try {
      const res = await fetchWithTimeout(
        target,
        {
          headers: {
            'User-Agent': 'ClimetoIntelligence/1.0 (+https://climeto.com)',
            Accept: 'text/html,application/xhtml+xml',
          },
        },
        4500,
        fetchFn,
      );
      if (!res.ok) continue;
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.includes('text/html') && !contentType.includes('text/plain')) continue;

      const html = await res.text();
      if (!html || html.length < 100) continue;

      if (!foundEmail) foundEmail = extractEmailFromText(html);
      const clean = stripHtml(html);
      if (!foundPhone) foundPhone = extractPhoneFromText(clean);
      if (clean.length > 40) {
        texts.push(clean.slice(0, 1200));
        pagesRead += 1;
      }
    } catch {
      // ignore individual page failures
    }
  }

  return {
    text: texts.join(' | ').slice(0, 3200),
    email: foundEmail,
    phone: foundPhone,
    pagesRead,
  };
}

function deterministicEprFallback(combinedText = '') {
  const lower = String(combinedText || '').toLowerCase();
  let wasteStream = 'Plastic Waste (PWM)';
  let plasticCategory = 'Unknown';
  let entityType = 'PIBO - Brand Owner';
  const products = [];

  if (/\b(battery|batteries|lithium|lead acid|inverter|ev cell|solar battery)\b/.test(lower)) {
    wasteStream = 'Battery Waste';
    plasticCategory = 'Not Applicable';
    products.push('batteries');
  } else if (/\b(tyre|tyres|tire|tires|rubber tube|automotive tyre)\b/.test(lower)) {
    wasteStream = 'Tyre Waste';
    plasticCategory = 'Not Applicable';
    products.push('tyres');
  } else if (/\b(electronic|electronics|appliance|laptop|mobile|pcb|led|cctv|inverter|transformer|electrical)\b/.test(lower)) {
    wasteStream = 'E-Waste';
    plasticCategory = 'Not Applicable';
    products.push('electronics');
  } else if (/\b(lubricant|engine oil|motor oil|base oil|industrial oil|grease)\b/.test(lower)) {
    wasteStream = 'Used Oil';
    plasticCategory = 'Not Applicable';
    products.push('lubricants / oil');
  } else {
    if (/\b(pouch|pouches|sachet|sachets|laminated|multilayer|mlp|chips|namkeen|tobacco|gutkha|pan masala|snacks|fmcg|spices|masala)\b/.test(lower)) {
      plasticCategory = 'Category III (MLP)';
      products.push('laminated pouches / sachets');
    } else if (/\b(bottle|bottles|jar|jars|drum|drums|container|containers|hdpe|pet bottle|rigid|injection mould|jerrycan|bucket)\b/.test(lower)) {
      plasticCategory = 'Category I (Rigid)';
      products.push('rigid plastic containers / bottles');
    } else if (/\b(carry bag|polybag|shrink wrap|ldpe|film|flexible packaging|stretch film|liner|bopp)\b/.test(lower)) {
      plasticCategory = 'Category II (Flexible)';
      products.push('flexible plastic film / bags');
    } else if (/\b(compostable|biodegradable|pla bag)\b/.test(lower)) {
      plasticCategory = 'Category IV (Compostable)';
      products.push('compostable plastic');
    }
  }

  if (/\b(recycler|recycling|scrap|granules|reprocessing|waste management)\b/.test(lower)) {
    entityType = 'PWP - Recycler';
  } else if (/\b(importer|import|importing)\b/.test(lower)) {
    entityType = 'PIBO - Importer';
  } else if (/\b(packaging manufacturer|polymer|extrusion|moulding|molding|film manufacturer|blow mould)\b/.test(lower)) {
    entityType = 'PIBO - Producer';
  }

  return {
    industry: products.length ? `${wasteStream} (${products[0]})` : null,
    products_detected: products,
    waste_stream: wasteStream,
    epr_entity_type: entityType,
    plastic_category: plasticCategory,
    confidence: products.length ? 'medium' : 'low',
    reasoning: products.length
      ? `Keyword match from public web/website content: ${products.join(', ')}.`
      : 'Limited product details found on public web; confirm EPR category on call.',
    is_estimated: true,
  };
}

async function classifyEprWithGemini({ companyName = '', googleCategory = '', snippets = '', websiteText = '' }, fetchFn = fetch) {
  const combined = `${googleCategory} ${snippets} ${websiteText}`.trim();
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const model = String(process.env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim();

  if (!apiKey || combined.length < 20) {
    return deterministicEprFallback(combined);
  }

  const systemPrompt = `You are a senior Indian EPR (Extended Producer Responsibility) compliance analyst for Climeto.
Given public web search snippets and official website text for an Indian company, extract:
1. resolved_company_name: The clean business/company name if identifiable from the text, else null.
2. industry: Concise industry sector (e.g. "FMCG & Packaged Foods", "Pharmaceuticals", "Rigid Plastic Packaging", "Tobacco & Pan Masala").
3. products_detected: Array of 1-5 concrete products/packaging mentioned in the text.
4. waste_stream: One of ["Plastic Waste (PWM)", "E-Waste", "Battery Waste", "Tyre Waste", "Used Oil", "Not Applicable"].
5. epr_entity_type: One of ["PIBO - Brand Owner", "PIBO - Producer", "PIBO - Importer", "PWP - Recycler", "Unknown"].
6. plastic_category: If Plastic Waste applies, one of ["Category I (Rigid)", "Category II (Flexible)", "Category III (MLP)", "Category IV (Compostable)", "Unknown"]; otherwise "Not Applicable".
7. confidence: "high", "medium", or "low".
8. reasoning: 1 concise sentence citing the exact products or packaging found in the provided text.

STRICT RULES:
- Base everything ONLY on the provided web/website text. Never fabricate financial figures or registration numbers.
- Return ONLY valid JSON.`;

  const userPrompt = `COMPANY QUERY: ${companyName}
GOOGLE BUSINESS CATEGORY: ${googleCategory || 'Not available'}
WEB SEARCH SNIPPETS:
${snippets.slice(0, 1800)}

COMPANY WEBSITE TEXT:
${websiteText.slice(0, 2600)}`;

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
      },
      12000,
      fetchFn,
    );

    if (!res.ok) {
      return deterministicEprFallback(combined);
    }

    const json = await res.json();
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(rawText);
    return {
      resolved_company_name: parsed.resolved_company_name || null,
      industry: parsed.industry || null,
      products_detected: Array.isArray(parsed.products_detected) ? parsed.products_detected.slice(0, 6) : [],
      waste_stream: parsed.waste_stream || 'Plastic Waste (PWM)',
      epr_entity_type: parsed.epr_entity_type || 'Unknown',
      plastic_category: parsed.plastic_category || 'Unknown',
      confidence: ['high', 'medium', 'low'].includes(parsed.confidence) ? parsed.confidence : 'medium',
      reasoning: String(parsed.reasoning || '').trim() || 'Estimated from company website and search snippets.',
      is_estimated: true,
    };
  } catch {
    return deterministicEprFallback(combined);
  }
}

export async function enrichCompanyFromWeb(
  { companyName = '', phone = '' } = {},
  { fetchFn = fetch, apiKeyOverride = null } = {},
) {
  const apiKey = String(apiKeyOverride || process.env.SERPER_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('SERPER_API_KEY is not configured in backend/.env');
  }

  const cleanName = String(companyName || '').trim();
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  const isPhoneOnly = !cleanName || /^\+?\d[\d\s-]{7,}$/.test(cleanName);
  const query = !isPhoneOnly ? `${cleanName} India` : `"${cleanPhone}" India company`;

  if (!query || query.trim().length < 5) {
    throw new Error('Company name or phone number is required for web enrichment');
  }

  // 1. Call Serper Web Search + Places in parallel
  const headers = {
    'X-API-KEY': apiKey,
    'Content-Type': 'application/json',
  };

  const [webRes, placesRes] = await Promise.all([
    fetchWithTimeout(
      'https://google.serper.dev/search',
      { method: 'POST', headers, body: JSON.stringify({ q: query, gl: 'in', hl: 'en', num: 8 }) },
      8000,
      fetchFn,
    ).catch(() => null),
    !isPhoneOnly
      ? fetchWithTimeout(
          'https://google.serper.dev/places',
          { method: 'POST', headers, body: JSON.stringify({ q: query, gl: 'in', hl: 'en' }) },
          8000,
          fetchFn,
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (!webRes || !webRes.ok) {
    const status = webRes?.status || 'network error';
    throw new Error(`Serper search failed (${status})`);
  }

  const webJson = await webRes.json();
  const placesJson = placesRes && placesRes.ok ? await placesRes.json().catch(() => ({})) : {};

  const organic = Array.isArray(webJson?.organic) ? webJson.organic : [];
  const kg = webJson?.knowledgeGraph || null;
  const topPlace = Array.isArray(placesJson?.places) ? placesJson.places[0] : null;

  // Pick best official website URL
  let website =
    (kg?.website && !isDirectoryUrl(kg.website) ? kg.website : null) ||
    (topPlace?.website && !isDirectoryUrl(topPlace.website) ? topPlace.website : null) ||
    organic.find((item) => item?.link && !isDirectoryUrl(item.link))?.link ||
    null;

  const address =
    topPlace?.address ||
    kg?.attributes?.Headquarters ||
    kg?.attributes?.Address ||
    null;

  const googleCategory = topPlace?.category || kg?.type || null;
  const placePhone = topPlace?.phoneNumber || kg?.attributes?.['Customer service'] || null;

  const snippetLines = [
    kg?.description ? `KnowledgeGraph: ${kg.description}` : '',
    ...organic.slice(0, 6).map((o) => `${o.title || ''}: ${o.snippet || ''}`),
  ]
    .filter(Boolean)
    .join('\n');

  // 2. Auto-read official company website (Home / About / Products / Contact)
  const siteData = website ? await readCompanyWebsite(website, fetchFn) : { text: '', email: null, phone: null, pagesRead: 0 };

  const publicEmail = siteData.email || extractEmailFromText(snippetLines) || null;
  const publicPhone = siteData.phone || placePhone || extractPhoneFromText(snippetLines) || null;

  // 3. Classify Industry & Climeto EPR Category using Gemini AI
  const eprProfile = await classifyEprWithGemini(
    {
      companyName: isPhoneOnly ? cleanPhone : cleanName,
      googleCategory,
      snippets: snippetLines,
      websiteText: siteData.text,
    },
    fetchFn,
  );

  const resolvedCompanyName =
    (!isPhoneOnly ? cleanName : null) ||
    eprProfile.resolved_company_name ||
    topPlace?.title ||
    kg?.title ||
    null;

  return {
    company_name: resolvedCompanyName,
    website,
    company_email: publicEmail,
    company_phone: publicPhone,
    location: address,
    industry: eprProfile.industry || googleCategory || null,
    google_category: googleCategory,
    website_pages_read: siteData.pagesRead,
    epr_profile: {
      waste_stream: eprProfile.waste_stream,
      epr_entity_type: eprProfile.epr_entity_type,
      plastic_category: eprProfile.plastic_category,
      products_detected: eprProfile.products_detected || [],
      confidence: eprProfile.confidence || 'medium',
      reasoning: eprProfile.reasoning || '',
      is_estimated: true,
    },
    enriched_at: new Date().toISOString(),
    source: 'serper_web_ai',
  };
}

// ============================================================
// Throttled Bulk Web & EPR Enrichment Job Manager
// ============================================================

const bulkState = {
  running: false,
  stopRequested: false,
  targetCount: 0,
  processed: 0,
  succeeded: 0,
  failed: 0,
  rowsUpdated: 0,
  currentCompany: '',
  lastError: '',
  startedAt: null,
  finishedAt: null,
};

export function getBulkWebEnrichmentStatus(stats = null) {
  return {
    ...bulkState,
    ...(stats ? { stats } : {}),
  };
}

export function stopBulkWebEnrichment() {
  if (bulkState.running) {
    bulkState.stopRequested = true;
  }
  return { ...bulkState };
}

export function startBulkWebEnrichment({
  limit = 50,
  delayMs = 2200,
  getTargetsFn,
  applyResultFn,
  onProgress = null,
} = {}) {
  if (bulkState.running) {
    return { ...bulkState, alreadyRunning: true };
  }

  const safeLimit = Math.min(Math.max(Number(limit || 50), 1), 600);
  const targets = typeof getTargetsFn === 'function' ? getTargetsFn(safeLimit) : [];

  bulkState.running = targets.length > 0;
  bulkState.stopRequested = false;
  bulkState.targetCount = targets.length;
  bulkState.processed = 0;
  bulkState.succeeded = 0;
  bulkState.failed = 0;
  bulkState.rowsUpdated = 0;
  bulkState.currentCompany = targets[0]?.company_name || '';
  bulkState.lastError = '';
  bulkState.startedAt = new Date().toISOString();
  bulkState.finishedAt = targets.length === 0 ? bulkState.startedAt : null;

  if (targets.length === 0) {
    return { ...bulkState };
  }

  (async () => {
    for (const target of targets) {
      if (bulkState.stopRequested) break;
      bulkState.currentCompany = target.company_name;
      try {
        const enriched = await enrichCompanyFromWeb({
          companyName: target.company_name,
          phone: target.phone || '',
        });
        const updatedCount =
          typeof applyResultFn === 'function'
            ? applyResultFn(target.company_name, enriched)
            : 1;
        bulkState.succeeded += 1;
        bulkState.rowsUpdated += Number(updatedCount || 1);
      } catch (err) {
        bulkState.failed += 1;
        bulkState.lastError = `${target.company_name}: ${err.message}`;
      } finally {
        bulkState.processed += 1;
        if (typeof onProgress === 'function') {
          try {
            onProgress({ ...bulkState });
          } catch {}
        }
      }

      if (!bulkState.stopRequested && bulkState.processed < targets.length && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    bulkState.running = false;
    bulkState.currentCompany = '';
    bulkState.finishedAt = new Date().toISOString();
    if (typeof onProgress === 'function') {
      try {
        onProgress({ ...bulkState });
      } catch {}
    }
  })();

  return { ...bulkState };
}

