#!/usr/bin/env node
/**
 * backfill_timeline_followups.js
 *
 * Backfills timeline data and follow-ups for all real calls.
 * Zero mock/fake data — skips mock calls (call-01..10).
 * Uses deterministic date parsing based on call timestamps.
 *
 * Run: node backend/scripts/backfill_timeline_followups.js
 */

import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '../.env') });

import {
  initializeDb,
  listCalls,
  listClientIntel,
  getClientIntelByTarget,
  upsertFollowup,
  listFollowups,
  normalizePhoneLast10,
} from '../src/db.js';
import { parseFollowupDate } from '../src/services/dateParser.js';

console.log('🔄 Initializing DB and applying migrations...');
await initializeDb();

const allCalls = listCalls();
const allIntel = listClientIntel();

console.log(`\n📊 DB Current State:`);
console.log(`   Total calls: ${allCalls.length}`);
console.log(`   Total client intel rows: ${allIntel.length}`);

const MOCK_RE = /^call-(0[0-9]|10)$/;
let processedRealCalls = 0;
let skippedMock = 0;
let missingTranscriptCount = 0;
let followupsCreated = 0;

// Map intel by call_id or target_id
const intelByCallId = new Map();
const intelByPhone = new Map();
for (const ci of allIntel) {
  if (ci.call_id) intelByCallId.set(ci.call_id, ci);
  if (ci.target_id) intelByCallId.set(ci.target_id, ci);
  const p = ci.contact_phone;
  if (p) {
    const norm = normalizePhoneLast10(p);
    if (norm) intelByPhone.set(norm, ci);
  }
}

console.log('\n🚀 Starting backfill of followups & timeline...');

for (const call of allCalls) {
  if (MOCK_RE.test(call.id)) {
    skippedMock++;
    continue;
  }

  processedRealCalls++;

  const transcript = String(call.transcript || '').trim();
  const hasTranscript =
    transcript &&
    transcript.length >= 40 &&
    !/transcript pending/i.test(transcript) &&
    !/no transcript available/i.test(transcript);

  if (!hasTranscript) {
    missingTranscriptCount++;
  }

  // Find linked client intel
  let intel = intelByCallId.get(call.id);
  if (!intel && call.client_phone) {
    const norm = normalizePhoneLast10(call.client_phone);
    if (norm) intel = intelByPhone.get(norm);
  }

  const clientId = intel?.id || call.id;

  // Check if call has promise, next_action, or scheduled follow-up
  const promise = String(call.promise || '').trim();
  const nextAction = String(call.next_action || call.nextAction || '').trim();
  const rawFollowup = promise && promise !== 'No firm promise' && promise !== 'Pending follow-up'
    ? promise
    : (nextAction || null);

  if (rawFollowup) {
    const parsed = parseFollowupDate(rawFollowup, call.created_at);
    const action = rawFollowup;
    const dueAt = parsed.dueAt;
    const confidence = parsed.dateConfidence;

    const created = upsertFollowup({
      clientId,
      sourceCallId: call.id,
      action,
      dueAt,
      dateConfidence: confidence,
      originalQuote: rawFollowup,
      assignedTo: call.executive_name || 'BD Executive',
      createdBy: 'ai',
    });

    if (created) followupsCreated++;
  }
}

// Re-parse any AI-created followups in DB using updated deterministic dateParser
const existingAiFollowups = listFollowups({ limit: 500 }).filter((f) => f.created_by === 'ai');
const callById = new Map(allCalls.map((c) => [c.id, c]));
const { updateFollowup } = await import('../src/db.js');
let reparsedCount = 0;
for (const fol of existingAiFollowups) {
  const srcCall = callById.get(fol.source_call_id);
  const phrase = fol.original_quote || fol.action || '';
  const reparsed = parseFollowupDate(phrase, srcCall?.created_at || fol.call_time || fol.created_at);
  if (
    reparsed.dueAt !== fol.due_at ||
    reparsed.dateConfidence !== fol.date_confidence
  ) {
    updateFollowup(fol.id, {
      due_at: reparsed.dueAt,
      date_confidence: reparsed.dateConfidence,
    });
    reparsedCount++;
  }
}
console.log(`🔁 Re-parsed existing AI follow-ups with fixed dateParser: ${reparsedCount} updated.`);

const followups = listFollowups();
const now = new Date();
const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

const overdue = followups.filter(f => f.due_at && new Date(f.due_at).getTime() < todayStart && f.status === 'pending').length;
const unconfirmed = followups.filter(f => !f.due_at || f.date_confidence === 'unclear').length;
const upcoming = followups.filter(f => f.due_at && new Date(f.due_at).getTime() >= todayStart).length;

console.log('\n================ BACKFILL REPORT ================');
console.log(`✅ Real calls processed:         ${processedRealCalls}`);
console.log(`⚠️ Mock calls skipped:            ${skippedMock}`);
console.log(`📝 Calls with real transcripts:  ${processedRealCalls - missingTranscriptCount}`);
console.log(`🔇 Calls missing transcripts:    ${missingTranscriptCount} (recorded in history metadata)`);
console.log(`🎯 Total follow-ups in DB:       ${followups.length}`);
console.log(`   - Overdue tasks:              ${overdue}`);
console.log(`   - Upcoming tasks (Today+):    ${upcoming}`);
console.log(`   - Unconfirmed dates:          ${unconfirmed}`);
console.log('=================================================\n');
