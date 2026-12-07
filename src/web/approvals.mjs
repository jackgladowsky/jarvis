import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { googleProfiles } from '../mcp/google-profiles.mjs';
import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';

const supported = new Set(['ALLOW_ONCE', 'DENY_ONCE', 'ALLOW_TOOL_ALWAYS']);
// Only server-created permission requests enter this registry. Browser
// decisions carry a single-use nonce + enum, never arguments or an operation.
export function createWebApprovals({ owner, record, ttl = 180_000 }) {
  const pending = new Map(), listeners = new Set();
  let closed = false;
  const list = () => [...pending.values()].filter(x => !x.claimed).map(x => x.card);
  function publish() { for (const fn of listeners) { try { fn(list()); } catch { /* disconnected client */ } } }
  function finish(p, choice) {
    if (!pending.delete(p.card.id)) return;
    clearTimeout(p.timer); p.signal?.removeEventListener('abort', p.abort);
    if (choice) p.resolve(choice); else p.reject(new Error('Permission request ended'));
    publish();
  }
  return { list, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async ask({ name, target, choices, toolCallId, signal, local = false }) {
      const turn = currentOwnerTurn();
      const skill = local && name === 'create_skill';
      const profile = googleProfiles.find(p => Object.hasOwn(p.operations, name));
      if (closed || turn?.surface !== 'web' || currentOwnerId() !== owner || signal?.aborted ||
          (!profile && !skill) || typeof target !== 'string' || !target || target.length > (skill ? 32768 : 4096) ||
          !Array.isArray(choices) || !choices.includes('DENY_ONCE') || !choices.every(c => supported.has(c)) || (skill && (choices.length !== 2 || !choices.includes('ALLOW_ONCE')))) throw new Error('Invalid permission request');
      const card = { id: randomUUID(), runId: turn.runId, name, target, choices: [...choices], ...((skill || profile.operations[name].write) && { write: true, local }), expiresAt: Date.now() + ttl };
      const inTurn = AsyncLocalStorage.snapshot();
      const p = { ...Promise.withResolvers(), kind: skill ? 'skills' : profile.id, card, signal, toolCallId, active: () => inTurn(currentOwnerTurn) === turn && !signal?.aborted && Date.now() < card.expiresAt };
      p.abort = () => finish(p); p.timer = setTimeout(p.abort, ttl);
      pending.set(card.id, p); signal?.addEventListener('abort', p.abort, { once: true }); publish();
      return p.promise;
    },
    async decide(id, choice, writeShown) {
      const p = pending.get(id);
      if (!p || p.claimed || !p.card.choices.includes(choice) || !p.active()) return false;
      // Older clients label every card read-only. Never accept their allow click on a mutation.
      if (p.card.write && choice !== 'DENY_ONCE' && writeShown !== (p.kind === 'skills' ? 'create_skill' : true)) return false;
      p.claimed = true;
      try { await record({ type: `${p.kind}.permission.decision`, role: 'user', surface: 'web', runId: p.card.runId,
        toolCallId: p.toolCallId, toolName: p.card.name, promptId: id, choice }); }
      catch { finish(p); return false; }
      if (!pending.has(id) || !p.active()) { finish(p); return false; }
      finish(p, choice); return true;
    }, close() { closed = true; for (const p of pending.values()) finish(p); },
  };
}
