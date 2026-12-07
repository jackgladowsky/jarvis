import { randomUUID } from 'node:crypto';
import { GrammyError } from 'grammy';
import { traceMessageLink, withStartupTrace } from '../trace/model-trace.mjs';

const event = 'One-time service event, not an owner request: JARVIS has started a fresh session and connected to Telegram. Open the conversation with Jack. In one short line of your own, let him know you restarted and are back online. No tools, invented diagnostics, or claims about lost or restored conversations. Output just the message.';
const fallback = 'JARVIS restarted successfully, but I couldn’t generate my opening message. Send me a message when you’re ready.';

// Run in the actual chat session, before any inbound update can race this turn.
export async function greeting(session, signal, prompt = event) {
  const tools = session.getActiveToolNames();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const abort = () => { void session.abort().catch(() => {}); };
  const before = session.messages.at(-1);
  try {
    session.setActiveToolsByName([]);
    deadline.throwIfAborted();
    deadline.addEventListener('abort', abort, { once: true });
    await session.sendCustomMessage({ customType: 'service-start', content: prompt, display: false }, { triggerTurn: true });
    deadline.throwIfAborted();
    const msg = session.messages.at(-1);
    const text = msg?.role === 'assistant' && msg !== before && msg.stopReason === 'stop' &&
      msg.content.filter(p => p.type === 'text').map(p => p.text).join('').trim();
    if (!text || text.length > 4096) throw new Error('No usable opening message');
    return { text, ...traceMessageLink(msg) };
  } finally {
    deadline.removeEventListener('abort', abort);
    session.setActiveToolsByName(tools);
  }
}

// Observe the first successful poll rather than announcing readiness on a failed
// handshake. Use the real poller (no second getUpdates, no dropped updates).
export function attachStartupNotice(bot, ownerId, session, record, { onSettled, append } = {}) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new Error('Expected a private Telegram owner ID');
  let attempted = false;
  bot.api.config.use(async (prev, method, payload, signal) => {
    // stop() also issues getUpdates, without a timeout, to confirm its offset.
    if (attempted || method !== 'getUpdates' || payload.timeout === undefined) return prev(method, payload, signal);
    const response = await prev(method, { ...payload, timeout: 0 }, signal);
    if (!response.ok || attempted || !bot.isRunning()) return response;
    attempted = true;
    const runId = randomUUID();
    // grammY on Node can supply an abort-controller polyfill. Bridge it before
    // combining the polling lifetime with native AbortSignal deadlines.
    const stop = new AbortController();
    const abort = () => stop.abort();
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) abort();
    try { await withStartupTrace(runId, () => notify(runId, stop.signal)); }
    catch { console.error('Startup notice incomplete; not retrying.'); }
    finally { signal?.removeEventListener('abort', abort); onSettled?.(); }
    return response;
  });

  async function notify(runId, signal) {
    const link = { kind: 'startup', runId, chatId: ownerId };
    await record({ type: 'startup.trigger', role: 'system', ...link, text: event });
    let message, source = 'model';
    try { message = await greeting(session, signal); }
    catch { message = { text: fallback }; source = 'fallback'; }
    if (!bot.isRunning() || signal.aborted) {
      await record({ type: 'startup.cancelled', role: 'system', ...link });
      return;
    }
    const { text, ...ids } = message;
    const delivery = { ...link, ...ids, source };
    await record({ type: 'telegram.delivery.start', role: 'assistant', ...delivery, text });
    let outcome;
    try {
      const receipt = await bot.api.sendMessage(ownerId, text, {}, AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
      const id = receipt?.message_id;
      outcome = Number.isSafeInteger(id) && id > 0 && receipt.chat?.type === 'private' && receipt.chat.id === ownerId
        ? { status: 'delivered', deliveredMessageId: id, receipt }
        : { status: 'uncertain', reason: 'invalid_receipt' };
    } catch (error) {
      outcome = error instanceof GrammyError && error.error_code >= 400 && error.error_code < 500
        ? { status: 'rejected', errorCode: error.error_code } : { status: 'uncertain', reason: 'send_failed' };
    }
    await record({ type: 'telegram.delivery.outcome', role: 'transport', ...delivery, ...outcome });
    // Delivery failure is not a reason to send a second (fallback) message.
    const confirmed = outcome.status === 'delivered';
    if (confirmed && typeof outcome.receipt.text === 'string' && outcome.receipt.text.trim()) {
      try { append?.({ surface: 'telegram', role: 'assistant', runId, text: outcome.receipt.text }); }
      catch { console.error('Shared chat could not store the confirmed restart greeting.'); }
    }
    await session.sendCustomMessage({ customType: 'startup-delivery', display: false,
      content: confirmed ? `Startup message delivered to the owner: ${text}` : 'Delivery of the startup message was not confirmed.',
      details: { ...delivery, status: outcome.status, deliveredMessageId: outcome.deliveredMessageId } }, { triggerTurn: false });
  }
}
