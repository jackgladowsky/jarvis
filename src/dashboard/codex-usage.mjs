import { spawn } from 'node:child_process';
import { readdir, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readSessionRows, readTraceEvent } from '../trace/session-trace.mjs';

const count = n => Number.isSafeInteger(n) && n >= 0;
const ttl = 5 * 60_000;

// A short-lived Codex app-server session, as in jackgladowsky/codex-usage.
// Fixed read methods only. The CLI owns login; never open or forward auth files.
export function accountUsage({ start = spawn, timeout = 8000 } = {}) {
  return new Promise(resolve => {
    const env = { HOME: homedir(), PATH: process.env.PATH };
    if (process.env.CODEX_HOME) env.CODEX_HOME = process.env.CODEX_HOME;
    const child = start(process.env.JARVIS_CODEX_BIN || 'codex', ['app-server', '--listen', 'stdio://'],
      { cwd: homedir(), env, stdio: ['pipe', 'pipe', 'ignore'] });
    const result = { windows: [], accountTokens: null };
    let stage = 1, total = 0, buffer = '', done = false;
    const remaining = new Set([3, 4]);
    function finish() {
      if (done) return;
      done = true; clearTimeout(timer); child.stdin.destroy(); child.kill('SIGKILL'); resolve(result);
    }
    const timer = setTimeout(finish, timeout);
    const send = payload => child.stdin.write(JSON.stringify(payload) + '\n');
    child.once('error', finish); child.once('close', finish); child.stdin.on('error', finish);
    child.stdout.setEncoding('utf8').on('error', finish).on('data', chunk => {
      if (done) return;
      total += Buffer.byteLength(chunk);
      if (total > 1024 * 1024) return finish();
      buffer += chunk;
      for (let at; !done && (at = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        let msg; try { msg = JSON.parse(line); } catch { return finish(); }
        if (!msg || typeof msg !== 'object') return finish();
        const r = msg.result;
        if (stage === 1 && msg.id === 1) {
          if (!r) return finish();
          stage = 2; send({ method: 'initialized' }); send({ id: 2, method: 'account/read', params: { refreshToken: false } });
        } else if (stage === 2 && msg.id === 2) {
          if (r?.account?.type !== 'chatgpt') return finish();
          stage = 3; send({ id: 3, method: 'account/rateLimits/read' }); send({ id: 4, method: 'account/usage/read' });
        } else if (stage === 3 && remaining.delete(msg.id)) {
          if (msg.id === 3) {
            const bucket = r?.rateLimitsByLimitId?.codex ?? r?.rateLimits;
            for (const w of [bucket?.primary, bucket?.secondary]) {
              if (Number.isFinite(w?.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100) {
                result.windows.push({ minutes: count(w.windowDurationMins) ? w.windowDurationMins : null,
                  left: 100 - w.usedPercent, resetsAt: count(w.resetsAt) && w.resetsAt < 8640000000000 ? w.resetsAt * 1000 : null });
              }
            }
          } else if (count(r?.summary?.lifetimeTokens)) result.accountTokens = r.summary.lifetimeTokens;
          if (!remaining.size) finish();
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'jarvis_dashboard', version: '1' } } });
  });
}

// Only project Codex token counts, never transcript text or model/tool payloads to the UI.
export async function recentTokens(root, now) {
  const since = now - 7 * 86400_000, seen = new Set();
  let tokens = 0, partial = false;
  for (const e of await readdir(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = join(root, e.name);
    try {
      const file = await lstat(join(dir, 'events.jsonl')).catch(err => {
        if (err.code !== 'ENOENT') throw err;
        return lstat(join(dir, 'events.jsonl.gz'));
      });
      if (file.mtimeMs < since) continue;
      for await (const row of readSessionRows(dir)) {
        const at = Date.parse(row.time);
        if (row.type !== 'model.attempt.end' || !(at >= since && at <= now)) continue;
        const { message } = await readTraceEvent(dir, row);
        if (message?.provider !== 'openai-codex') continue;
        const id = message.responseId || row.eventId, n = message.usage?.totalTokens;
        if (!id || !count(n)) { partial = true; continue; }
        if (!seen.has(id)) { tokens += n; seen.add(id); }
      }
    } catch { partial = true; }
  }
  return { tokens, partial };
}

export function createCodexUsage({ account = accountUsage,
  local = now => recentTokens(join(homedir(), '.jarvis/traces/sessions'), now), now = Date.now } = {}) {
  let cached, until = 0, pending;
  return () => {
    if (cached && now() < until) return cached;
    return pending ??= (async () => {
      const [a, b] = await Promise.allSettled([account(), local(now())]);
      cached = { ...(a.status === 'fulfilled' ? a.value : { windows: [], accountTokens: null }),
        recent: b.status === 'fulfilled' ? b.value : null, checkedAt: now() };
      until = now() + ttl; return cached;
    })().finally(() => { pending = undefined; });
  };
}
