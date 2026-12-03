/**
 * Client Intel Extractor
 *
 * STRICT RULES:
 * - Zero mock/fake/guessed data. If a field was not explicitly stated in the call, it stays null.
 * - AI extracts ONLY what was verbatim spoken in the transcript.
 * - Already-analyzed calls are SKIPPED (cache via hasAnalyzedClientIntel).
 * - Phone matching uses last-10-digit normalization.
 * - No heuristic keyword guessing. Heuristic fallback is removed.
 *
 * API Response shape is UNCHANGED — UI needs zero changes.
 */

import {
  upsertClientIntel,
  getCallById,
  getLeadById,
  get,
  hasAnalyzedClientIntel,
  normalizePhoneLast10,
  findLeadByPhone,
  getClientIntelByTarget,
  upsertFollowup,
  logFieldChange,
} from '../db.js';
import { parseFollowupDate, isValidFollowupAction } from './dateParser.js';

// ─── Gemini Config ───────────────────────────────────────────────────────────

function getGeminiConfig() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const model = String(process.env.GEMINI_MODEL || 'gemini-2.0-flash').trim();
  const useLiveAi = Boolean(apiKey) && process.env.NODE_ENV !== 'test';
  return { apiKey, model, useLiveAi };
}

// ─── Phone Normalization Helpers ─────────────────────────────────────────────

export function isInvalidPhoneNumber(phone = '') {
  if (!phone || typeof phone !== 'string') return true;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return true;
  if (/^(0{10}|1{10}|2{10}|3{10}|4{10}|5{10}|6{10}|7{10}|8{10}|9{10})$/.test(digits)) return true;
  if (/not disclosed|not stated|not available|null|undefined/i.test(phone)) return true;
  return false;
}

export function isInvalidPersonName(name = '', execName = '') {
  if (!name || typeof name !== 'string') return true;
  const clean = name.trim().toLowerCase().replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, '');
  if (!clean || clean.length < 2) return true;
  // Placeholder / dummy patterns from Zoho or test data
  if (/\b(fn\s*ln|na\s*na|prospect.*|\+?\d+)\b/i.test(name.trim())) return true;
  if (/^(fn\s*ln|na\s*na|na|null|undefined|not disclosed|not stated|none)$/i.test(clean)) return true;
  if (/\b(na)$/i.test(clean) && clean.length <= 4) return true;

  // Digits indicate phone numbers or auto-generated prospect IDs (e.g. 'Prospect 8826893333')
  if (/\d/.test(name)) return true;
  if (/\b(prospect|client|lead|caller|unknown|new prospect|customer|user|call)\b/i.test(name)) return true;
  if (
    /\b(ltd|limited|pvt|private|industries|polymers|plastics|packaging|corp|inc|llp|technologies|solutions|group|products)\b/i.test(
      name,
    )
  ) return true;
  if (execName) {
    const execParts = execName.toLowerCase().split(/\s+/);
    if (execParts.some((p) => p.length > 2 && clean.includes(p))) return true;
  }
  return false;
}

export function isInvalidCompanyName(name = '', execName = '') {
  if (!name || typeof name !== 'string') return true;
  const lower = name.trim().toLowerCase();
  if (
    lower.includes('bol raha') ||
    lower.includes('namaste') ||
    lower.includes('hello') ||
    lower.includes('good morning') ||
    lower.includes('hoon')
  ) {
    return true;
  }
  if (lower.includes('climeto') || lower.includes('employee')) return true;
  if (/^(fn\s*ln|na\s*na|na|not disclosed|not stated|null|undefined|none|prospect.*|prospective.*|client.*|target enterprise)$/i.test(lower)) return true;
  if (/^(\+?\d[\d\s-]{6,16})$/.test(lower)) return true;
  if (execName) {
    const firstWord = execName.split(/\s+/)[0]?.toLowerCase();
    if (firstWord && lower.includes(firstWord)) return true;
  }
  return false;
}

export function isPhoneInTranscript(candidatePhone = '', transcript = '') {
  if (!candidatePhone || !transcript) return false;
  const digits = String(candidatePhone).replace(/\D/g, '');
  if (digits.length < 7) return false;
  const cleanTranscript = String(transcript).replace(/\D/g, '');
  return cleanTranscript.includes(digits.slice(-7));
}

// ─── Transcript Usability Check ──────────────────────────────────────────────

const PLACEHOLDER_TRANSCRIPTS = new Set([
  'transcript pending.',
  'transcript pending',
  'no transcript available.',
  'no transcript available',
]);

function isUsableTranscript(transcript = '') {
  const t = String(transcript || '').trim();
  if (!t || t.length < 40) return false;
  if (PLACEHOLDER_TRANSCRIPTS.has(t.toLowerCase())) return false;
  return true;
}

// ─── Gemini Strict AI Extraction ─────────────────────────────────────────────

const SYSTEM_PROMPT = `You are a sales call analyst for an Indian B2B company (Climeto) that sells EPR compliance and plastic waste management services.

The call transcript may be in Hindi, English, or Hinglish (Hindi+English mix).

STRICT RULES:
1. Extract ONLY information explicitly stated in the transcript. Never infer, guess, or assume.
2. If a field is not mentioned, return null for that field.
3. The sales executive calling IS a Climeto employee - do NOT output Climeto or the executive as the client company or contact.
4. The CLIENT is the person/company being called (the prospect). Focus on extracting their details.
5. Do not hallucinate company names, designations, or requirements.
6. Return strictly valid JSON only. No markdown, no code blocks, no extra text.`;

const USER_PROMPT_TEMPLATE = (executiveName, companyHint, transcript) =>
  `CALL METADATA:
BD Executive (Climeto employee, NOT the client): ${executiveName || 'Climeto BD Executive'}
Known client company (from CRM, may be incomplete): ${companyHint || 'Unknown'}

CALL TRANSCRIPT:
${transcript}

Extract the following fields about the PROSPECT CLIENT only. Return strict JSON:
{
  "company_name": "Exact prospect client company name as spoken, or null",
  "contact_person_name": "Full name of the client contact person as spoken, or null",
  "designation": "Their job title/role as spoken (e.g. Procurement Manager, Owner, Director), or null",
  "department": "Their department as spoken (e.g. Procurement, EHS, Operations), or null",
  "decision_authority": "decision_maker or influencer or gatekeeper or null — only if explicitly indicated",
  "client_requirement": "Exact EPR/waste/compliance requirement discussed, verbatim or close paraphrase, or null",
  "main_problem": "Their primary pain point or challenge as stated in the call, or null",
  "budget": "Budget figure or range if mentioned, or null",
  "current_vendor": "Name of current vendor/PRO they work with if mentioned, or null",
  "next_followup": "Specific callback date/time agreed upon if mentioned, or null",
  "lead_temperature": "hot or warm or cold — based only on explicit intent signals in the call, or null",
  "call_summary": "1-2 sentence factual summary of what was discussed, or null",
  "followup": {
    "action": "Specific agreed next action or callback (e.g. 'Quotation bhejna on WhatsApp', 'Proposal review call'), or null",
    "timing_phrase": "Exact verbatim words spoken for date or time (e.g. 'kal shaam 5 baje', 'next Monday', '15 tarikh', 'baad me'), or null",
    "evidence_quote": "Exact transcript sentence where this next step or callback was agreed, or null"
  }
}`;

async function runGeminiExtraction({ executiveName, companyHint, transcript, model, apiKey }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let attempts = 0;
  let lastError = null;

  while (attempts < 2) {
    attempts++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);

    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [
            {
              role: 'user',
              parts: [{ text: USER_PROMPT_TEMPLATE(executiveName, companyHint, transcript) }],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
          },
        }),
      });

      clearTimeout(timer);

      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`Gemini HTTP ${res.status}: ${errText}`);
      }

      const payload = await res.json();
      const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();

      return JSON.parse(cleaned);
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempts < 2) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }

  throw new Error(`Gemini extraction failed after 2 attempts: ${lastError?.message || 'unknown'}`);
}

// ─── Normalize AI JSON → DB-safe fields ──────────────────────────────────────

function cleanStr(val, ...rejectValues) {
  if (val == null) return null;
  const s = String(val).trim();
  if (!s || s === 'null' || s === 'undefined') return null;
  const lower = s.toLowerCase();
  for (const r of rejectValues) {
    if (lower === r.toLowerCase()) return null;
  }
  return s;
}

function normalizeAiResult(ai = {}, { executiveName = '', companyHint = '', phone = '' } = {}) {
  const companyName =
    cleanStr(ai.company_name, 'unknown', 'not mentioned', 'not stated', 'not available', 'null') ||
    (companyHint && !isInvalidCompanyName(companyHint, executiveName) ? companyHint : null);

  const contactName = (() => {
    const raw = cleanStr(
      ai.contact_person_name,
      'unknown',
      'not mentioned',
      'not stated',
      'not available',
      'null',
    );
    if (!raw) return null;
    if (isInvalidPersonName(raw, executiveName)) return null;
    if (companyName && raw.toLowerCase() === companyName.toLowerCase()) return null;
    return raw;
  })();

  const designation = cleanStr(ai.designation, 'unknown', 'not mentioned', 'not stated', 'not available', 'null');
  const department = cleanStr(ai.department, 'unknown', 'not mentioned', 'not stated', 'not available', 'null');

  let decisionAuthority = cleanStr(ai.decision_authority, 'unknown', 'null');
  if (decisionAuthority) {
    const lower = decisionAuthority.toLowerCase();
    if (lower.includes('decision')) decisionAuthority = 'decision_maker';
    else if (lower.includes('influencer')) decisionAuthority = 'influencer';
    else if (lower.includes('gatekeeper')) decisionAuthority = 'gatekeeper';
    else decisionAuthority = null;
  }

  const clientRequirement = cleanStr(
    ai.client_requirement,
    'not mentioned',
    'not stated',
    'not available',
    'null',
    'not disclosed',
  );
  const mainProblem = cleanStr(
    ai.main_problem,
    'not mentioned',
    'not stated',
    'not available',
    'null',
    'not disclosed',
  );
  const budget = cleanStr(ai.budget, 'not mentioned', 'not stated', 'not available', 'null', 'not disclosed');
  const currentVendor = cleanStr(
    ai.current_vendor,
    'not mentioned',
    'not stated',
    'not available',
    'null',
    'not disclosed',
  );
  const nextFollowup = cleanStr(
    ai.next_followup,
    'not mentioned',
    'not stated',
    'not available',
    'null',
    'not scheduled',
  );

  let leadTemperature = cleanStr(ai.lead_temperature, 'null');
  if (leadTemperature) {
    const lower = leadTemperature.toLowerCase();
    if (lower === 'hot') leadTemperature = 'Hot';
    else if (lower === 'warm') leadTemperature = 'Warm';
    else if (lower === 'cold') leadTemperature = 'Cold';
    else leadTemperature = null;
  }

  const callSummary = cleanStr(ai.call_summary, 'null');

  const followupAction = cleanStr(ai.followup?.action, 'null', 'not mentioned', 'none');
  const followupTiming = cleanStr(ai.followup?.timing_phrase, 'null', 'not mentioned', 'none') || nextFollowup;
  const followupQuote = cleanStr(ai.followup?.evidence_quote, 'null', 'none');

  return {
    companyName,
    contactName,
    designation,
    department,
    decisionAuthority,
    clientRequirement,
    mainProblem,
    budget,
    currentVendor,
    nextFollowup,
    leadTemperature,
    callSummary,
    followupAction,
    followupTiming,
    followupQuote,
  };
}

// ─── Main Extraction + Save ───────────────────────────────────────────────────

/**
 * Extract client intel from a call and save to DB.
 * Returns the saved DB row (same shape as before — UI unchanged).
 *
 * @param {object} opts
 * @param {boolean} [opts.force=false] - Re-analyze even if already cached
 */
export async function extractAndSaveClientIntel({
  targetType = 'call',
  targetId,
  leadId = null,
  callId = null,
  transcript = '',
  clientName = '',
  companyName = '',
  phone = '',
  executiveName = '',
  callDate = '',
  promise = '',
  nextAction = '',
  leadEmail = '',
  force = false,
} = {}) {
  if (!targetId) throw new Error('targetId is required for client intel extraction');

  const { apiKey, model, useLiveAi } = getGeminiConfig();
  const resolvedCallId = callId || (targetType === 'call' ? targetId : null);

  // ── Skip if already analyzed (cache) ───────────────────────────────────────
  const existingRecord = getClientIntelByTarget(targetType, targetId);
  if (!force && resolvedCallId && hasAnalyzedClientIntel(resolvedCallId)) {
    return existingRecord;
  }

  // ── Phone normalization ─────────────────────────────────────────────────────
  // Normalize to last-10-digits for matching; keep raw for display
  const rawPhone = String(phone || '').trim();
  const displayPhone = rawPhone || null;

  // Try to find the correct company from lead matched by phone
  let resolvedCompany = companyName && !isInvalidCompanyName(companyName, executiveName) ? companyName : '';
  if (!resolvedCompany && rawPhone) {
    const matchedLead = findLeadByPhone(rawPhone);
    if (matchedLead?.company && !isInvalidCompanyName(matchedLead.company, executiveName)) {
      resolvedCompany = matchedLead.company;
    } else if (matchedLead?.client_name && !isInvalidCompanyName(matchedLead.client_name, executiveName)) {
      resolvedCompany = matchedLead.client_name;
    }
  }
  if (!resolvedCompany && clientName && !isInvalidCompanyName(clientName, executiveName)) {
    resolvedCompany = clientName;
  }

  // ── Transcript usability check ──────────────────────────────────────────────
  const hasTranscript = isUsableTranscript(transcript);

  // ── AI Extraction ───────────────────────────────────────────────────────────
  const resolvedContactFallback =
    clientName &&
    !isInvalidPersonName(clientName, executiveName) &&
    (!resolvedCompany || clientName.toLowerCase() !== resolvedCompany.toLowerCase())
      ? clientName.trim()
      : null;

  let normalized = {
    companyName: resolvedCompany || null,
    contactName: resolvedContactFallback,
    designation: null,
    department: null,
    decisionAuthority: null,
    clientRequirement: null,
    mainProblem: null,
    budget: null,
    currentVendor: null,
    nextFollowup: null,
    leadTemperature: null,
    callSummary: null,
  };

  if (useLiveAi && hasTranscript) {
    try {
      const aiRaw = await runGeminiExtraction({
        executiveName,
        companyHint: resolvedCompany,
        transcript,
        model,
        apiKey,
      });

      const aiNorm = normalizeAiResult(aiRaw, {
        executiveName,
        companyHint: resolvedCompany,
        phone: rawPhone,
      });

      // Merge: AI overrides only where it found real values
      normalized = {
        companyName: aiNorm.companyName || resolvedCompany || null,
        contactName: aiNorm.contactName || resolvedContactFallback,
        designation: aiNorm.designation,
        department: aiNorm.department,
        decisionAuthority: aiNorm.decisionAuthority,
        clientRequirement: aiNorm.clientRequirement,
        mainProblem: aiNorm.mainProblem,
        budget: aiNorm.budget,
        currentVendor: aiNorm.currentVendor,
        nextFollowup: aiNorm.nextFollowup,
        leadTemperature: aiNorm.leadTemperature,
        callSummary: aiNorm.callSummary,
      };

      console.log(
        `[ClientIntel] AI extracted for call ${resolvedCallId}: company="${normalized.companyName}" contact="${normalized.contactName}" temp="${normalized.leadTemperature}"`,
      );
    } catch (err) {
      console.warn(`[ClientIntel] Gemini extraction failed for call ${resolvedCallId}:`, err.message);
      // Keep normalized as nulls — no fake data fallback
    }
  } else if (!hasTranscript) {
    console.log(
      `[ClientIntel] Skipping AI for call ${resolvedCallId} — transcript empty or placeholder.`,
    );
  } else if (!useLiveAi) {
    console.log(`[ClientIntel] GEMINI_API_KEY not configured — no AI extraction for call ${resolvedCallId}.`);
  }

  // ── Compile last_interaction ────────────────────────────────────────────────
  const lastInteraction = callDate
    ? `Call on ${new Date(callDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`
    : null;

  // ── Use next_followup from promise/nextAction if AI didn't find one ─────────
  const resolvedNextFollowup =
    normalized.nextFollowup ||
    (promise && promise !== 'No firm promise' && promise !== 'Pending follow-up' ? promise : null) ||
    null;

  // ── Build fullIntel row (same keys as before — UI unchanged) ─────────────────
  const fullIntel = {
    target_type: targetType,
    target_id: targetId,
    lead_id: leadId,
    call_id: resolvedCallId,

    // Category A: Company Profile
    company_name: normalized.companyName,
    company_website: null,
    industry: null,
    company_email: null,
    company_phone: displayPhone,
    location: null,
    employee_count: null,
    annual_turnover: null,
    company_type: null,
    business_category: null,

    // Category B: Contact Person Profile
    contact_name: normalized.contactName,
    contact_email: null,
    contact_designation: normalized.designation,
    contact_department: normalized.department,
    contact_phone: displayPhone,
    decision_maker: normalized.decisionAuthority,
    seniority: null,

    // Category C: Sales Intelligence
    lead_temperature: normalized.leadTemperature,
    lead_source: 'Calling',
    client_requirement: normalized.clientRequirement,
    current_vendor: normalized.currentVendor,
    main_problem: normalized.mainProblem,
    budget: normalized.budget,
    last_interaction: lastInteraction,
    next_followup: resolvedNextFollowup,

    // Metadata
    raw_transcript: hasTranscript ? transcript.slice(0, 1200) : '',
    extraction_source: useLiveAi && hasTranscript ? 'gemini_ai' : 'unverified',
    is_verified: 0,
  };

  const saved = upsertClientIntel(fullIntel);

  // ── Deterministic Follow-up Extraction & Scheduling ────────────────────────
  const cleanPromise =
    promise && !/^(no firm promise|pending follow-up)$/i.test(String(promise).trim())
      ? String(promise).trim()
      : null;
  const actionToSet =
    normalized.followupAction ||
    cleanPromise ||
    (isValidFollowupAction(nextAction) ? nextAction : null) ||
    (hasTranscript && resolvedNextFollowup ? 'Follow-up callback' : null);
  const timingToParse = normalized.followupTiming || resolvedNextFollowup || actionToSet || '';

  if (saved?.id && actionToSet && isValidFollowupAction(actionToSet)) {
    const parsedDate = parseFollowupDate(timingToParse, callDate);
    upsertFollowup({
      clientId: saved.id,
      sourceCallId: resolvedCallId,
      action: actionToSet,
      dueAt: parsedDate.dueAt,
      dateConfidence: parsedDate.dateConfidence,
      originalQuote:
        normalized.followupQuote ||
        (parsedDate.originalPhrase && !/^(pending follow-up|no firm promise)$/i.test(parsedDate.originalPhrase)
          ? parsedDate.originalPhrase
          : null) ||
        cleanPromise ||
        actionToSet,
      assignedTo: executiveName || null,
      createdBy: 'ai',
    });
  }

  // ── Field Change Audit Logging ──────────────────────────────────────────────
  if (existingRecord && saved?.id) {
    const trackFields = [
      ['budget', existingRecord.budget, normalized.budget],
      ['client_requirement', existingRecord.client_requirement, normalized.clientRequirement],
      ['current_vendor', existingRecord.current_vendor, normalized.currentVendor],
      ['main_problem', existingRecord.main_problem, normalized.mainProblem],
      ['lead_temperature', existingRecord.lead_temperature, normalized.leadTemperature],
      ['contact_name', existingRecord.contact_name, normalized.contactName],
      ['contact_designation', existingRecord.contact_designation, normalized.designation],
    ];

    for (const [fName, oldVal, newVal] of trackFields) {
      if (newVal && oldVal && oldVal !== newVal) {
        logFieldChange({
          clientId: saved.id,
          fieldName: fName,
          oldValue: oldVal,
          newValue: newVal,
          sourceCallId: resolvedCallId,
          changedBy: 'ai',
        });
      }
    }
  }

  return saved;
}

// ─── Helper: Extract from a Call ID ──────────────────────────────────────────

/**
 * Extract and save client intel for a call by ID.
 * @param {string} callId
 * @param {object} [opts]
 * @param {boolean} [opts.force=false] - Re-analyze even if already cached
 */
export async function extractClientIntelForCall(callId, { force = false } = {}) {
  const call = getCallById(callId);
  if (!call) throw new Error(`Call not found: ${callId}`);

  // Phone normalization — use last-10 digits to find correct lead
  const rawPhone = call.client_phone || call.phone || '';

  let companyName = call.company || '';
  let clientName = call.client_name || '';
  let phone = rawPhone;
  let leadEmail = '';
  const executiveName = call.executive_name || '';

  const phoneDigits = String(phone).replace(/\D/g, '').slice(-10);

  // 1. Check Zoho Accounts by phone (last 10 digits)
  if (phoneDigits && phoneDigits.length === 10) {
    try {
      const acc = get(
        'SELECT * FROM zoho_accounts WHERE replace(replace(replace(phone, " ", ""), "-", ""), "+", "") LIKE ?',
        [`%${phoneDigits}%`],
      );
      if (acc && acc.account_name && !isInvalidCompanyName(acc.account_name, executiveName)) {
        companyName = acc.account_name;
      }
    } catch {}
  }

  // 2. Check Leads by lead_id or phone
  let lead = null;
  if (call.lead_id) {
    const leadDetail = getLeadById(call.lead_id);
    lead = leadDetail?.lead || leadDetail;
  }
  if (!lead && phoneDigits && phoneDigits.length === 10) {
    try {
      lead = get(
        'SELECT * FROM leads WHERE replace(replace(replace(client_phone, " ", ""), "-", ""), "+", "") LIKE ? LIMIT 1',
        [`%${phoneDigits}%`],
      );
    } catch {}
  }

  if (lead) {
    if (!companyName && lead.company && !isInvalidCompanyName(lead.company, executiveName)) {
      companyName = lead.company;
    }
    if (!clientName || isInvalidPersonName(clientName, executiveName)) {
      if (lead.client_name && !isInvalidPersonName(lead.client_name, executiveName)) {
        clientName = lead.client_name;
      }
    }
    if (lead.client_phone) phone = lead.client_phone;
    if (lead.email) leadEmail = lead.email;
  }

  // If no lead match by lead_id, try phone-based lookup
  if (!companyName && rawPhone) {
    const phoneLead = findLeadByPhone(rawPhone);
    if (phoneLead) {
      if (phoneLead.company && !isInvalidCompanyName(phoneLead.company, executiveName)) {
        companyName = phoneLead.company;
      }
      if (!leadEmail && phoneLead.email) leadEmail = phoneLead.email;
    }
  }

  // 3. Clean up clientName if invalid
  if (isInvalidPersonName(clientName, executiveName)) {
    clientName = '';
  }

  // 4. Resolve companyName
  if (isInvalidCompanyName(companyName, executiveName)) {
    companyName = '';
  }

  if (!companyName && clientName) {
    if (/\b(ltd|limited|pvt|private|industries|polymers|plastics|packaging|corp|inc|llp|technologies|solutions|group|products|feeds|enterprises|pack|agro|foods|infra)\b/i.test(clientName)) {
      companyName = clientName;
      clientName = '';
    } else if (!isInvalidCompanyName(clientName, executiveName)) {
      companyName = clientName;
    }
  }

  if (isInvalidCompanyName(companyName, executiveName)) {
    companyName = '';
  }

  return extractAndSaveClientIntel({
    targetType: 'call',
    targetId: call.id,
    leadId: call.lead_id,
    callId: call.id,
    transcript: call.transcript || call.summary || '',
    clientName,
    companyName,
    phone,
    executiveName,
    callDate: call.created_at || call.call_time,
    promise: call.promise || '',
    nextAction: call.next_action || call.nextAction || '',
    leadEmail,
    force,
  });
}
