import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readTraceEvent } from './trace/session-trace.mjs';

const root = join(homedir(), '.jarvis', 'traces', 'sessions');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const amount = n => Number.isFinite(n) && n >= 0;
const label = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_./:-]{0,95}$/i.test(value) ? value : 'unknown';
const known = (value, choices) => choices.includes(value) ? value : 'unknown';
const counts = (...keys) => Object.assign(Object.create(null), Object.fromEntries(keys.map(key => [key, 0])));
const bump = (obj, key) => { obj[key] = (obj[key] ?? 0) + 1; };
const get = (map, key, make = () => ({})) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};
const sample = (list, value) => { if (amount(value)) list.push(value); };
const elapsed = (start, end) => start === undefined || end === undefined ? undefined : end - start;
const confirmed = e => e.status === 'delivered' && Number.isSafeInteger(e.deliveredMessageId) && e.deliveredMessageId > 0;
const tokenFields = ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'];

function latency(values) {
  values.sort((a, b) => a - b);
  const n = values.length;
  const percentile = p => n ? Math.round(values[Math.ceil(p * n) - 1]) : null;
  return { samples: n, p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: n ? Math.round(values[n - 1]) : null };
}

function groupSummary(groups) {
  return [...groups].map(([name, { times, ...fields }]) => ({ name, ...fields, duration: latency(times) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export async function reportTraces(dir = root) {
  const integrity = counts('rows', 'invalidRows', 'sequenceBreaks', 'unreadableSessions', 'partialTails', 'payloadRefs', 'badPayloads');
  const sessions = counts('scanned', 'withoutStart', 'withoutEnd');
  const turns = counts('ownerDMs', 'busy', 'modelAnswers', 'modelAnswerErrors', 'startupTriggers', 'withoutConfirmedFullReply');
  const model = counts('started', 'ended', 'unpairedStarts', 'unpairedEnds', 'endsWithoutPayload', 'retryEvents', 'usageSamples');
  const stopReasons = counts();
  const tokens = Object.fromEntries(tokenFields.map(key => [key, { sum: 0, samples: 0 }]));
  const delivery = counts('started', 'outcomes', 'unpairedStarts', 'unpairedOutcomes', 'formatFallbacks', 'approvalDecisions');
  const deliveriesByKind = counts();
  const toolCoverage = counts('guardedStartsWithoutOutcome', 'piStartsWithoutEnd');
  const models = new Map(), tools = new Map();
  const modelTimes = [], firstTextTimes = [], firstReplyTimes = [], fullReplyTimes = [];
  const withTools = [], withoutTools = [];
  let first, last;
  const dirs = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of dirs) {
    if (!entry.isDirectory() || !uuid.test(entry.name)) continue;
    const directory = join(dir, entry.name);
    let data;
    try {
      const file = await open(join(directory, 'events.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!(await file.stat()).isFile()) throw new Error('Expected a trace file');
        data = await file.readFile('utf8');
      } finally { await file.close(); }
    } catch { integrity.unreadableSessions++; continue; }
    sessions.scanned++;
    const runs = new Map(), attempts = new Map(), calls = new Map(), sends = new Map();
    let prev = 0, hasStart = false, hasEnd = false;
    const lines = data.split('\n');
    if (lines.pop()) integrity.partialTails++; // May be the live writer mid-append.
    for (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { integrity.invalidRows++; continue; }
      const time = Date.parse(row?.time);
      if (!row || row.sessionId !== entry.name || !Number.isSafeInteger(row.seq) || row.seq < 1 ||
          !Number.isFinite(time) || typeof row.type !== 'string' || row.eventId !== `${entry.name}:${row.seq}`) {
        integrity.invalidRows++; continue;
      }
      integrity.rows++;
      if (row.seq !== prev + 1) integrity.sequenceBreaks++;
      prev = row.seq;
      first = Math.min(first ?? time, time);
      last = Math.max(last ?? time, time);
      if (Object.hasOwn(row, 'payloadRef')) integrity.payloadRefs++;
      let e;
      try { e = await readTraceEvent(directory, row); }
      catch { integrity.badPayloads++; e = row; } // Keep the indexed boundary even if details are lost.
      const pair = (map, id) => get(map, JSON.stringify([row.runId, id ?? row.seq]));
      switch (row.type) {
        case 'session.start': hasStart = true; break;
        case 'session.end': hasEnd = true; break;
        case 'startup.trigger': turns.startupTriggers++; break;
        case 'telegram.inbound': {
          turns.ownerDMs++;
          if (e.status === 'busy') turns.busy++;
          if (row.runId) get(runs, row.runId).inbound = time;
          break;
        }
        case 'model.answer':
          if (e.status === 'ok') turns.modelAnswers++;
          if (e.status === 'error') turns.modelAnswerErrors++;
          break;
        case 'model.attempt.start': {
          model.started++;
          pair(attempts, row.attemptId).start = `${label(e.provider)}/${label(e.model)}`;
          break;
        }
        case 'model.attempt.payload': pair(attempts, row.attemptId).payload = true; break;
        case 'model.attempt.end': {
          model.ended++;
          const reason = known(e.stopReason, ['stop', 'toolUse', 'length', 'error', 'aborted', 'contentFilter', 'deferred']);
          bump(stopReasons, reason);
          const usage = e.message?.usage;
          const reported = tokenFields.filter(key => amount(usage?.[key]));
          if (reported.length) model.usageSamples++;
          for (const key of reported) { tokens[key].sum += usage[key]; tokens[key].samples++; }
          sample(modelTimes, e.durationMs);
          sample(firstTextTimes, e.firstTextMs);
          pair(attempts, row.attemptId).end = { model: `${label(e.message?.provider)}/${label(e.message?.model)}`,
            durationMs: e.durationMs, reason };
          break;
        }
        case 'pi.auto_retry_start': model.retryEvents++; break;
        case 'tool.start':
        case 'tool.outcome':
        case 'pi.tool_execution_start':
        case 'pi.tool_execution_end': {
          const call = pair(calls, row.toolCallId);
          call.name ??= label(row.toolName);
          if (row.runId) get(runs, row.runId).hasTools = true;
          if (row.type === 'tool.start') call.guardStart = time;
          if (row.type === 'tool.outcome') call.guardEnd = { time, status: known(e.status, ['ok', 'error']), truncated: e.toolTruncated === true };
          if (row.type === 'pi.tool_execution_start') call.piStart = time;
          if (row.type === 'pi.tool_execution_end') call.piEnd = { time, isError: typeof e.isError === 'boolean' ? e.isError : undefined, durationMs: e.durationMs };
          break;
        }
        case 'telegram.delivery.start':
        case 'telegram.delivery.outcome': {
          const kind = known(e.kind, ['answer', 'fallback', 'busy', 'gmail.permission', 'startup']);
          const key = [kind, e.promptId ?? e.chunkIndex ?? 0];
          const send = pair(sends, key);
          if (row.type === 'telegram.delivery.start') { delivery.started++; send.start = true; break; }
          delivery.outcomes++;
          send.end = true;
          const status = confirmed(e) ? 'delivered' : known(e.status, ['uncertain', 'rejected', 'failed']);
          (deliveriesByKind[kind] ??= counts('delivered', 'uncertain', 'rejected', 'failed', 'unknown'))[status]++;
          if (status === 'delivered' && row.runId && ['answer', 'fallback', 'busy'].includes(kind)) {
            const run = get(runs, row.runId);
            run.firstReply = Math.min(run.firstReply ?? time, time);
            run.chunks ??= new Map();
            if (Number.isSafeInteger(e.chunkCount) && e.chunkCount > 0 && Number.isSafeInteger(e.chunkIndex) &&
                e.chunkIndex >= 0 && e.chunkIndex < e.chunkCount) {
              const reply = get(run.chunks, JSON.stringify([kind, e.chunkCount]),
                () => ({ kind, expected: e.chunkCount, seen: new Set(), last: time }));
              reply.seen.add(e.chunkIndex);
              reply.last = Math.max(reply.last, time);
            }
          }
          break;
        }
        case 'telegram.format.fallback': delivery.formatFallbacks++; break;
        case 'gmail.permission.decision': delivery.approvalDecisions++; break;
      }
    }
    if (!hasStart) sessions.withoutStart++;
    if (!hasEnd) sessions.withoutEnd++;
    for (const { start, end, payload } of attempts.values()) {
      if (start && !end) model.unpairedStarts++;
      if (end && !start) model.unpairedEnds++;
      if (end && !payload) model.endsWithoutPayload++;
      if (!start && !end) continue;
      const name = end && end.model !== 'unknown/unknown' ? end.model : start ?? 'unknown/unknown';
      const group = get(models, name,
        () => ({ count: 0, errors: 0, aborted: 0, times: [] }));
      group.count++;
      group.errors += Number(end?.reason === 'error');
      group.aborted += Number(end?.reason === 'aborted');
      sample(group.times, end?.durationMs);
    }
    for (const { name, guardStart, guardEnd, piStart, piEnd } of calls.values()) {
      if (guardStart !== undefined && !guardEnd) toolCoverage.guardedStartsWithoutOutcome++;
      if (piStart !== undefined && !piEnd) toolCoverage.piStartsWithoutEnd++;
      const group = get(tools, name, () => ({ count: 0, errors: 0, unknown: 0, truncated: 0, times: [] }));
      group.count++;
      if (guardEnd?.status === 'error' || piEnd?.isError === true) group.errors++;
      else if (guardEnd?.status !== 'ok' && piEnd?.isError !== false) group.unknown++;
      if (guardEnd?.truncated) group.truncated++;
      sample(group.times, piEnd?.durationMs ?? elapsed(guardStart, guardEnd?.time) ?? elapsed(piStart, piEnd?.time));
    }
    for (const { start, end } of sends.values()) {
      if (start && !end) delivery.unpairedStarts++;
      if (end && !start) delivery.unpairedOutcomes++;
    }
    for (const { inbound, firstReply, chunks, hasTools } of runs.values()) {
      if (inbound === undefined) continue;
      sample(firstReplyTimes, elapsed(inbound, firstReply));
      const fullReplies = [...(chunks?.values() ?? [])].filter(reply => reply.seen.size === reply.expected);
      if (fullReplies.length) sample(fullReplyTimes, elapsed(inbound, Math.min(...fullReplies.map(reply => reply.last))));
      else turns.withoutConfirmedFullReply++;
      const answers = fullReplies.filter(reply => reply.kind === 'answer');
      if (answers.length) sample(hasTools ? withTools : withoutTools, elapsed(inbound, Math.min(...answers.map(reply => reply.last))));
    }
  }
  return { window: { first: first === undefined ? null : new Date(first).toISOString(), last: last === undefined ? null : new Date(last).toISOString() },
    sessions, integrity, turns, model: { ...model, stopReasons, tokens, duration: latency(modelTimes), firstText: latency(firstTextTimes), byModel: groupSummary(models) },
    tools: { ...toolCoverage, byName: groupSummary(tools) },
    delivery: { ...delivery, byKind: deliveriesByKind, firstReply: latency(firstReplyTimes), fullReply: latency(fullReplyTimes),
      fullAnswerWithTools: latency(withTools), fullAnswerWithoutTools: latency(withoutTools) } };
}

function format(r) {
  const number = n => n.toLocaleString('en-US');
  const timings = d => d.samples ? `p50 ${number(d.p50Ms)} ms, p95 ${number(d.p95Ms)} ms (n=${d.samples})` : 'no samples';
  const i = r.integrity, m = r.model, d = r.delivery, t = r.turns;
  return [
    `Trace report — ${r.window.first ? `${r.window.first} to ${r.window.last}` : 'no recorded events'}`,
    `${r.sessions.scanned} sessions (${r.sessions.withoutStart} without start, ${r.sessions.withoutEnd} without end), ${number(i.rows)} events`,
    `Integrity: ${i.payloadRefs} payload refs (${i.badPayloads} unreadable/invalid payloads), ${i.invalidRows} invalid rows, ${i.sequenceBreaks} sequence breaks, ${i.partialTails} partial tails, ${i.unreadableSessions} unreadable session files`,
    `\nTurns: ${t.ownerDMs} owner DMs (${t.busy} busy), ${t.modelAnswers} answers generated, ${t.modelAnswerErrors} generation failures, ${t.startupTriggers} startup triggers`,
    `DM → first confirmed reply: ${timings(d.firstReply)}; full reply: ${timings(d.fullReply)}; ${t.withoutConfirmedFullReply} without a confirmed full reply`,
    `  Full model answers: with tools: ${timings(d.fullAnswerWithTools)}; without tools: ${timings(d.fullAnswerWithoutTools)}`,
    `\nModel: ${m.started} starts, ${m.ended} ends (${Object.entries(m.stopReasons).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}); ${m.retryEvents} Pi retries`,
    `  Duration: ${timings(m.duration)}; first text: ${timings(m.firstText)}`,
    `  Boundary gaps: ${m.unpairedStarts} starts without end, ${m.unpairedEnds} ends without start; ${m.endsWithoutPayload} ends without provider payload`,
    `  SDK token fields (sum / samples): ${Object.entries(m.tokens).map(([k, v]) => `${k}=${number(v.sum)}/${v.samples}`).join(', ')}`,
    ...m.byModel.map(g => `  ${g.name}: ${g.count} attempts, ${g.errors} errors, ${g.aborted} aborted; ${timings(g.duration)}`),
    `\nTools: ${r.tools.byName.reduce((sum, g) => sum + g.count, 0)} calls; ${r.tools.guardedStartsWithoutOutcome} guarded starts without outcome, ${r.tools.piStartsWithoutEnd} Pi starts without end`,
    ...r.tools.byName.map(g => `  ${g.name}: ${g.count} calls, ${g.errors} errors, ${g.unknown} unknown, ${g.truncated} truncated; ${timings(g.duration)}`),
    `\nTelegram: ${d.started} starts, ${d.outcomes} outcomes (${d.unpairedStarts} starts without outcome, ${d.unpairedOutcomes} outcomes without start); ${d.formatFallbacks} format fallbacks, ${d.approvalDecisions} Gmail decisions`,
    ...Object.entries(d.byKind).map(([kind, statuses]) => `  ${kind}: ${Object.entries(statuses).filter(([, n]) => n).map(([status, n]) => `${n} ${status}`).join(', ')}`),
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--json')) {
    console.error('Usage: pnpm trace:report [--json]');
    process.exitCode = 2;
  } else {
    try {
      const report = await reportTraces();
      console.log(args[0] === '--json' ? JSON.stringify(report, null, 2) : format(report));
      const i = report.integrity;
      if (i.invalidRows || i.sequenceBreaks || i.badPayloads || i.unreadableSessions) process.exitCode = 1;
    } catch {
      console.error('Could not read the session trace directory.');
      process.exitCode = 1;
    }
  }
}
