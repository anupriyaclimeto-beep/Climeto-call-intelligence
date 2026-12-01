/**
 * Deterministic Hinglish & English Date Parser for Sales Follow-ups
 * 
 * STRICT RULES:
 * 1. Base time is ALWAYS the call timestamp (call_time), interpreted in Asia/Kolkata (+05:30).
 * 2. Relative dates ("kal", "tomorrow", "agle somvar", "parso") convert deterministically.
 * 3. Specific dates ("15 tarikh", "20 December") convert explicitly.
 * 4. Vague/unclear phrases ("baad me dekhte hain", "soch ke batate hain") return { dueAt: null, dateConfidence: 'unclear' }.
 * 5. Returns ISO 8601 string + confidence category + original quote.
 */

const UNCLEAR_PATTERNS = [
  /\bbaad\s+m[eai]n?\b/i,
  /\bdekht[eai]\s+hain?\b/i,
  /\bsoch\s+k[eai]r?\b/i,
  /\bkabhi\s+fursat\b/i,
  /\bfuture\s+m[eai]n?\b/i,
  /\baag[eai]\s+dekhenge\b/i,
  /\blater\b/i,
  /\bsometime\b/i,
  /\bnot\s+confirmed\b/i,
  /\bunclear\b/i,
  /\bno\s+firm\b/i,
  /\bpending\b/i,
  /\bbatata\s+hu[n]?\b/i,
  /\bbatate\s+hain\b/i,
  /\bno\s+specific\b/i,
];

const WEEKDAYS = {
  somvar: 1, somwar: 1, monday: 1, mon: 1,
  mangalvar: 2, mangalwar: 2, tuesday: 2, tue: 2,
  budhvar: 3, budhwar: 3, wednesday: 3, wed: 3,
  guruvar: 4, guruwar: 4, thursday: 4, thu: 4, birhaspat: 4,
  shukravar: 5, shukrawar: 5, friday: 5, fri: 5,
  shanivar: 6, shaniwar: 6, saturday: 6, sat: 6,
  ravivar: 7, raviwar: 7, sunday: 7, sun: 7, itvar: 7, itwar: 7,
};

const MONTHS = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sept: 8, sep: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};

/**
 * Extracts explicit or relative hours/minutes from phrase, defaults to 11:00 AM IST.
 */
function parseTimeOfDay(phrase = '') {
  const p = phrase.toLowerCase();
  
  // Explicit matches like 5 baje, 5:30 baje, 4 pm, 11 am
  const match12 = p.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (match12) {
    let hour = parseInt(match12[1], 10);
    const minute = match12[2] ? parseInt(match12[2], 10) : 0;
    const meridian = match12[3].toLowerCase();
    if (meridian === 'pm' && hour < 12) hour += 12;
    if (meridian === 'am' && hour === 12) hour = 0;
    return { hour, minute };
  }

  const matchBaje = p.match(/(\d{1,2})(?::(\d{2}))?\s*baje/i);
  if (matchBaje) {
    let hour = parseInt(matchBaje[1], 10);
    const minute = matchBaje[2] ? parseInt(matchBaje[2], 10) : 0;
    // Context clues: shaam, dopahar, raat, subah
    if (/(shaam|dopahar|raat|evening|afternoon|night)/i.test(p) && hour < 12) {
      hour += 12;
    }
    return { hour, minute };
  }

  // Broad contextual periods
  if (/(shaam|evening)/i.test(p)) return { hour: 17, minute: 0 };
  if (/(dopahar|afternoon)/i.test(p)) return { hour: 14, minute: 30 };
  if (/(subah|morning)/i.test(p)) return { hour: 10, minute: 30 };

  // Default business callback time: 11:00 AM IST
  return { hour: 11, minute: 0 };
}

/**
 * Parse a follow-up timing phrase relative to a base call timestamp.
 * 
 * @param {string} timingPhrase - e.g. "kal shaam 5 baje", "next Monday", "15 tarikh", "baad me"
 * @param {string|Date} baseCallTime - Call creation timestamp
 * @returns {{ dueAt: string|null, dateConfidence: 'explicit'|'relative_converted'|'unclear', originalPhrase: string }}
 */
export function parseFollowupDate(timingPhrase = '', baseCallTime = null) {
  const raw = String(timingPhrase || '').trim();
  if (!raw) {
    return { dueAt: null, dateConfidence: 'unclear', originalPhrase: '' };
  }

  // Check if completely unclear/vague
  for (const pattern of UNCLEAR_PATTERNS) {
    if (pattern.test(raw)) {
      return { dueAt: null, dateConfidence: 'unclear', originalPhrase: raw };
    }
  }

  // Base date calculation in IST
  const baseDate = baseCallTime ? new Date(baseCallTime) : new Date();
  const base = isNaN(baseDate.getTime()) ? new Date() : new Date(baseDate.getTime());

  const p = raw.toLowerCase();
  const time = parseTimeOfDay(p);

  // Helper to create date with specific year/month/day/hour/min in local IST
  function createIstDate(d, h, m) {
    const res = new Date(d);
    res.setHours(h, m, 0, 0);
    return res.toISOString();
  }

  // 0. Relative minutes/hours: "in 30 minutes", "half an hour", "30 min baad", "in 2 hours", "2 ghante baad"
  if (/\b(half\s+(?:an\s+)?hour|aadh[ae]\s+ghant[ae])\b/i.test(p)) {
    const target = new Date(base.getTime() + 30 * 60 * 1000);
    return {
      dueAt: target.toISOString(),
      dateConfidence: 'relative_converted',
      originalPhrase: raw,
    };
  }

  const minsMatch = p.match(/(?:in\s+)?(\d{1,3})\s*(?:minutes?|mins?)\b/i);
  if (minsMatch) {
    const mins = parseInt(minsMatch[1], 10);
    if (mins > 0 && mins <= 720) {
      const target = new Date(base.getTime() + mins * 60 * 1000);
      return {
        dueAt: target.toISOString(),
        dateConfidence: 'relative_converted',
        originalPhrase: raw,
      };
    }
  }

  const hoursMatch = p.match(/(?:in\s+)?(\d{1,2})\s*(?:hours?|hrs?|ghante?)\b/i);
  if (hoursMatch) {
    const hrs = parseInt(hoursMatch[1], 10);
    if (hrs > 0 && hrs <= 48) {
      const target = new Date(base.getTime() + hrs * 60 * 60 * 1000);
      return {
        dueAt: target.toISOString(),
        dateConfidence: 'relative_converted',
        originalPhrase: raw,
      };
    }
  }

  // 1. "kal" / "tomorrow"
  if (/\b(kal|tomorrow)\b/i.test(p) && !/\bparso\b/i.test(p)) {
    const target = new Date(base.getTime() + 1 * 24 * 60 * 60 * 1000);
    return {
      dueAt: createIstDate(target, time.hour, time.minute),
      dateConfidence: 'relative_converted',
      originalPhrase: raw,
    };
  }

  // 2. "parso" / "day after tomorrow"
  if (/\b(parso|parson|day\s+after\s+tomorrow)\b/i.test(p)) {
    const target = new Date(base.getTime() + 2 * 24 * 60 * 60 * 1000);
    return {
      dueAt: createIstDate(target, time.hour, time.minute),
      dateConfidence: 'relative_converted',
      originalPhrase: raw,
    };
  }

  // 3. "N din baad" / "in N days" (exclude "N days ago", "N-M days" ranges)
  const daysMatch =
    p.match(/(?:in|within)\s+(\d+)\s*(?:days?|din)\b(?!\s*(?:ago|pehle|back|before))/i) ||
    p.match(/(?<![\d\-–])(\d+)\s*(?:days?|din)\s+baad\b/i) ||
    p.match(/\b(ek|do|teen|chaar|panch)\s+din\s+baad\b/i);
  if (daysMatch) {
    const wordNums = { ek: 1, do: 2, teen: 3, chaar: 4, panch: 5 };
    const num = parseInt(daysMatch[1], 10) || wordNums[daysMatch[1].toLowerCase()] || 2;
    if (num > 0 && num <= 90) {
      const target = new Date(base.getTime() + num * 24 * 60 * 60 * 1000);
      return {
        dueAt: createIstDate(target, time.hour, time.minute),
        dateConfidence: 'relative_converted',
        originalPhrase: raw,
      };
    }
  }

  // 4. "agle hafte" / "next week" / "1 week"
  if (/\b(agle\s+hafte|next\s+week|one\s+week|ek\s+hafte)\b/i.test(p)) {
    const target = new Date(base.getTime() + 7 * 24 * 60 * 60 * 1000);
    return {
      dueAt: createIstDate(target, time.hour, time.minute),
      dateConfidence: 'relative_converted',
      originalPhrase: raw,
    };
  }

  // 5. Weekdays (e.g., "agle somvar", "next monday", "friday ko")
  for (const [name, dayNum] of Object.entries(WEEKDAYS)) {
    const re = new RegExp(`\\b(?:agle\\s+|next\\s+)?${name}\\b`, 'i');
    if (re.test(p)) {
      const currentDay = base.getDay() === 0 ? 7 : base.getDay(); // Sunday is 7 in 1-7 scheme
      let diff = dayNum - currentDay;
      if (diff <= 0) diff += 7; // Next occurrence
      const target = new Date(base.getTime() + diff * 24 * 60 * 60 * 1000);
      return {
        dueAt: createIstDate(target, time.hour, time.minute),
        dateConfidence: 'relative_converted',
        originalPhrase: raw,
      };
    }
  }

  // 6. "mahine ke end tak" / "month end" / "end of month"
  if (/\b(mahine\s+ke\s+end|end\s+of\s+(?:the\s+)?month|month\s+end)\b/i.test(p)) {
    const year = base.getFullYear();
    const month = base.getMonth();
    // Day 0 of next month is the last day of this month
    const lastDay = new Date(year, month + 1, 0);
    return {
      dueAt: createIstDate(lastDay, 17, 0),
      dateConfidence: 'relative_converted',
      originalPhrase: raw,
    };
  }

  // 7. Explicit dates: check "15 December" / "Dec 15" BEFORE numeric slash dates
  for (const [mName, mIdx] of Object.entries(MONTHS)) {
    const monthRegex = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${mName}\\b|\\b${mName}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i');
    const mMatch = p.match(monthRegex);
    if (mMatch) {
      const day = parseInt(mMatch[1] || mMatch[2], 10);
      if (day >= 1 && day <= 31) {
        let year = base.getFullYear();
        if (mIdx < base.getMonth() || (mIdx === base.getMonth() && day < base.getDate())) {
          year += 1;
        }
        const d = new Date(year, mIdx, day);
        return {
          dueAt: createIstDate(d, time.hour, time.minute),
          dateConfidence: 'explicit',
          originalPhrase: raw,
        };
      }
    }
  }

  // ISO date: "2026-12-05"
  const isoMatch = p.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const d = new Date(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10) - 1, parseInt(isoMatch[3], 10));
    return {
      dueAt: createIstDate(d, time.hour, time.minute),
      dateConfidence: 'explicit',
      originalPhrase: raw,
    };
  }

  // Numeric slash or 3-part dash dates ONLY ("15/12", "15/12/2026", "15-12-2026")
  // Never treat 2-number ranges like "6-12 months" or "10-15 days" as day-month!
  const slashMatch =
    p.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/) ||
    p.match(/\b(\d{1,2})-(\d{1,2})-(\d{2,4})\b/);
  if (slashMatch) {
    const day = parseInt(slashMatch[1], 10);
    const month = parseInt(slashMatch[2], 10) - 1;
    const year = slashMatch[3] ? (slashMatch[3].length === 2 ? 2000 + parseInt(slashMatch[3], 10) : parseInt(slashMatch[3], 10)) : base.getFullYear();
    if (day >= 1 && day <= 31 && month >= 0 && month <= 11) {
      const d = new Date(year, month, day);
      return {
        dueAt: createIstDate(d, time.hour, time.minute),
        dateConfidence: 'explicit',
        originalPhrase: raw,
      };
    }
  }

  // "15 tarikh", "15 tarikh ko", "on 15th", "15th ko", "date 15"
  // Strict: never match bare numbers like "CAD 2", "3:00 PM", or "30 minutes"
  const tarikhMatch =
    p.match(/\b(\d{1,2})\s*(?:th|st|nd|rd)?\s+(?:tarikh|tareekh|tarik)\b/i) ||
    p.match(/\bdate\s*(\d{1,2})\b/i) ||
    p.match(/\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i) ||
    p.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+ko\b/i);
  if (tarikhMatch) {
    const day = parseInt(tarikhMatch[1], 10);
    if (day >= 1 && day <= 31) {
      let year = base.getFullYear();
      let month = base.getMonth();
      // If day is before today in the current month, roll over to next month
      if (day < base.getDate()) {
        month += 1;
        if (month > 11) {
          month = 0;
          year += 1;
        }
      }
      const d = new Date(year, month, day);
      return {
        dueAt: createIstDate(d, time.hour, time.minute),
        dateConfidence: 'explicit',
        originalPhrase: raw,
      };
    }
  }

  // "aaj" / "today" or standalone explicit clock time ("at 3:00 PM", "shaam 5 baje")
  const hasExplicitTime = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|baje)\b/i.test(p);
  if (/\b(aaj|today)\b/i.test(p) || hasExplicitTime) {
    const sameDayIso = createIstDate(base, time.hour, time.minute);
    const sameDayTime = new Date(sameDayIso).getTime();
    const target = !/\b(aaj|today)\b/i.test(p) && sameDayTime < base.getTime()
      ? new Date(base.getTime() + 24 * 60 * 60 * 1000)
      : base;
    return {
      dueAt: createIstDate(target, time.hour, time.minute),
      dateConfidence: 'relative_converted',
      originalPhrase: raw,
    };
  }

  // If nothing matched deterministically, categorize as unclear
  return {
    dueAt: null,
    dateConfidence: 'unclear',
    originalPhrase: raw,
  };
}

/**
 * Returns true if the text represents a real actionable sales follow-up
 * rather than generic CRM status boilerplate ("Log call outcome...", "No immediate follow-up required").
 */
export function isValidFollowupAction(actionText = '') {
  const s = String(actionText || '').trim();
  if (!s || s.length < 6) return false;
  if (/^(pending follow-up|no firm promise|follow up on completed call|review completed call and plan follow-up\.?)$/i.test(s)) {
    return false;
  }
  if (/\b(do not pursue|do not call|no immediate follow-up|no follow-?up required|not interested|no requirement for epr|no current need|do not pursue further)\b/i.test(s)) {
    return false;
  }
  if (/^(update crm|mark client|note (?:that|client)|record (?:in crm|client)|log (?:that|call outcome|the call outcome|in crm)|respect client)/i.test(s) && !/\b(call back|callback|send|share|quotation|schedule a follow|follow up with)\b/i.test(s)) {
    return false;
  }
  return true;
}
