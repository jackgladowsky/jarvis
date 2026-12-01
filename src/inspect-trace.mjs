// Read-only: printing content is opt-in; never resend a message or re-run a tool.
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readTraceEvent } from './trace/session-trace.mjs';

const root = join(homedir(), '.jarvis', 'traces', 'sessions');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function* rows(dir) {
  const stream = createReadStream(join(dir, 'events.jsonl'));
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) yield JSON.parse(line);
  } finally { stream.destroy(); }
}

async function byReceipt(chat, message) {
  const matches = new Map();
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !uuid.test(entry.name)) continue;
    for await (const row of rows(join(root, entry.name))) {
      if (String(row.chatId) === chat && String(row.deliveredMessageId) === message &&
          row.type === 'telegram.delivery.outcome' && row.sessionId === entry.name && uuid.test(row.runId)) {
        matches.set(`${row.sessionId}/${row.runId}`, [row.sessionId, row.runId]);
      }
    }
  }
  if (matches.size !== 1) throw new Error('Expected exactly one matching delivery');
  return matches.values().next().value;
}

const argv = process.argv.slice(2), full = argv.at(-1) === '--full';
if (full) argv.pop();
const delivered = argv[0] === '--delivered';
if (!(delivered ? argv.length === 3 && argv.slice(1).every(s => /^[1-9]\d*$/.test(s)) :
  argv.length >= 1 && argv.length <= 2 && argv.every(s => uuid.test(s)))) {
  console.error('Usage: pnpm trace (<session-uuid> [run-uuid] | --delivered <chat-id> <message-id>) [--full]'); process.exit(2);
}
try {
  const [sessionId, run] = delivered ? await byReceipt(argv[1], argv[2]) : argv;
  const dir = join(root, sessionId);
  let count = 0;
  for await (const row of rows(dir)) {
    if (run && row.runId !== run) continue;
    count++;
    // Never include payload, payloadRef, arbitrary user-provided fields, or text in the default view.
    console.log(JSON.stringify(full ? await readTraceEvent(dir, row) : {
      seq: row.seq, time: row.time, type: row.type, role: row.role, sessionId, chatId: row.chatId,
      eventId: row.eventId, messageId: row.messageId, runId: row.runId, attemptId: row.attemptId, toolCallId: row.toolCallId, toolName: row.toolName,
      telegramMessageId: row.telegramMessageId, deliveredMessageId: row.deliveredMessageId,
    }));
  }
  if (!count) throw new Error('No matching events');
} catch { console.error('Trace not found, ambiguous, incomplete, or invalid.'); process.exitCode = 1; }
