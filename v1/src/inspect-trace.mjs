// Read-only: printing content is opt-in; never resend a message or re-run a tool.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readTraceEvent } from './session-trace.mjs';

const [sessionId, ...args] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/i.test(sessionId ?? '') || args.filter(x => x !== '--full').length > 1) {
  console.error('Usage: pnpm trace <session-uuid> [run-uuid] [--full]'); process.exit(2);
}
const dir = join(homedir(), '.jarvis-v1', 'traces', 'sessions', sessionId);
const full = args.includes('--full'), run = args.find(x => x !== '--full');
try {
  for await (const line of createInterface({ input: createReadStream(join(dir, 'events.jsonl')), crlfDelay: Infinity })) {
    const row = JSON.parse(line);
    if (run && row.runId !== run) continue;
    console.log(JSON.stringify(full ? await readTraceEvent(dir, row) : {
      seq: row.seq, time: row.time, type: row.type, role: row.role, sessionId: row.sessionId, chatId: row.chatId,
      runId: row.runId, attemptId: row.attemptId, toolCallId: row.toolCallId,
      messageId: row.telegramMessageId, deliveredMessageId: row.deliveredMessageId,
    }));
  }
} catch { console.error('Trace unavailable, incomplete, or invalid.'); process.exitCode = 1; }
