import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { googleProfiles } from '../mcp/google-profiles.mjs';
import { currentOwnerTurn } from '../owner-turn.mjs';

// Keep acknowledging old pre-restart callback keys, which cannot authorize new calls.
const prefix = 'gmail:';
const labels = new Map([
  ['ALLOW_ONCE', 'Allow once'],
  ['ALLOW_TOOL_ALWAYS', 'Always allow this tool'],
  ['DENY_ONCE', 'Deny'],
]);
const introductions = new Map([
  ['list_events', 'Google wants JARVIS to list events on your primary calendar.'],
  ['search_events', 'Google wants JARVIS to search your primary calendar.'],
  ['get_thread', 'Google wants JARVIS to read a Gmail thread.'],
  ['search_threads', 'Google wants JARVIS to search your Gmail.'],
]);
const maxTtl = 3 * 60_000;
const positiveId = id => Number.isSafeInteger(id) && id > 0;

async function bestEffort(fn) {
  try { await fn(); }
  catch { /* Transport and trace failures may contain private request data. */ }
}

export function createGoogleButtons({ bot, ownerId, record, ttlMs = maxTtl }) {
  if (!positiveId(ownerId)) throw new Error('Expected a single positive Telegram owner ID');
  if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > maxTtl) throw new Error('Invalid Gmail approval TTL');

  const pending = new Map();
  let closed = false;
  const ownerChat = chat => chat?.id === ownerId && chat.type === 'private';

  function linkedEvent(challenge, event) {
    const { messageId, links } = challenge;
    return { ...links, ...(messageId && { deliveredMessageId: messageId }), ...event };
  }

  function trace(challenge, event) {
    void bestEffort(() => record?.(linkedEvent(challenge, event)));
  }

  function removeKeyboard(messageId) {
    if (messageId) void bestEffort(() => bot.api.editMessageReplyMarkup(ownerId, messageId, {
      reply_markup: { inline_keyboard: [] },
    }));
  }

  function finish(challenge, reason, choice) {
    if (pending.get(challenge.nonce) !== challenge) return;
    pending.delete(challenge.nonce);
    clearTimeout(challenge.timer);
    challenge.signal?.removeEventListener('abort', challenge.abort);
    if (choice) challenge.resolve(choice);
    else {
      challenge.reject(new Error(`Gmail approval ${reason}`));
      trace(challenge, { type: `${challenge.links.kind}.failure`, reason });
    }
    removeKeyboard(challenge.messageId);
  }

  function usable(challenge) {
    if (pending.get(challenge.nonce) !== challenge) return false;
    const reason = closed ? 'closed' : challenge.signal?.aborted ? 'aborted'
      : performance.now() >= challenge.deadline ? 'expired'
      : !challenge.turnActive() ? 'owner turn ended' : undefined;
    if (!reason) return true;
    finish(challenge, reason);
    return false;
  }

  async function decide(challenge, choice, updateId) {
    // Claim before any I/O. Keep the expiry and abort hooks live during the write.
    challenge.claimed = true;
    const event = {
      type: `${challenge.links.kind}.decision`, role: 'user', choice,
      callbackMessageId: challenge.messageId,
      ...(positiveId(updateId) && { updateId }),
    };
    if (choice === 'DENY_ONCE') {
      finish(challenge, undefined, choice);
      trace(challenge, event);
      return;
    }
    try { await record(linkedEvent(challenge, event)); }
    catch {
      finish(challenge, 'decision could not be recorded');
      return;
    }
    if (usable(challenge)) finish(challenge, undefined, choice);
  }

  async function sendCard(challenge, text, inline_keyboard) {
    // Don't send a prompt from a fire-and-forget call after its scope has already ended.
    await Promise.resolve();
    if (!usable(challenge)) return;
    // Only journal the displayed operation/target and enum choices, never the SDK payload/markup.
    trace(challenge, { type: 'telegram.delivery.start', role: 'assistant', text, choices: [...challenge.offered] });
    if (!usable(challenge)) return;

    let receipt;
    try {
      // Don't wait for Telegram to settle on abort/expiry. If it did deliver, a
      // late receipt still lets us remove the keyboard from the now-dead card.
      receipt = await bot.api.sendMessage(ownerId, text, {
        reply_parameters: { message_id: challenge.links.telegramMessageId, allow_sending_without_reply: false },
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard },
      });
    } catch { /* No retries or raw SDK exceptions on uncertain delivery. */ }
    const messageId = receipt?.message_id;
    if (!positiveId(messageId) || messageId === challenge.links.telegramMessageId ||
        (receipt.chat && !ownerChat(receipt.chat))) {
      trace(challenge, { type: 'telegram.delivery.outcome', role: 'transport', status: 'uncertain' });
      finish(challenge, 'prompt failed');
      return;
    }
    const waiting = pending.get(challenge.nonce) === challenge;
    challenge.messageId = messageId;
    trace(challenge, { type: 'telegram.delivery.outcome', role: 'transport', status: 'delivered' });
    if (waiting) usable(challenge);
    else removeKeyboard(messageId);
  }

  async function ask({ toolCallId, name, target, choices, signal, local = false }) {
    if (closed) throw new Error('Gmail approval closed');
    // Like tool execution, this relies on the service entering turns only for its configured owner.
    const turn = currentOwnerTurn();
    if (!turn) throw new Error('Gmail approval requires an active owner turn');
    if (signal?.aborted) throw new Error('Gmail approval aborted');
    if (typeof toolCallId !== 'string' || !toolCallId || typeof name !== 'string' || !name || typeof target !== 'string') {
      throw new Error('Invalid Gmail approval request');
    }
    const offered = new Set(Array.isArray(choices) ? [...labels.keys()].filter(choice => choices.includes(choice)) : []);
    if (!offered.size) throw new Error('No supported Gmail approval choices');
    const profile = googleProfiles.find(p => Object.hasOwn(p.operations, name));
    if (!profile) throw new Error('Unknown Google approval operation');
    const write = profile.operations[name].write === true;
    const always = offered.has('ALLOW_TOOL_ALWAYS') ? `\n“Always allow this tool” covers future use of this same Google tool by JARVIS (${write ? 'can change events' : 'read-only'}).` : '';
    const intro = local ? 'Confirm this change in JARVIS before it is sent to Google.' : introductions.get(name) ?? `Google requests approval: ${profile.operations[name].label}.`;
    const expiry = ttlMs === maxTtl ? ' This card expires after 3 minutes or when the request ends, whichever comes first.' : '';
    const text = `${intro}\n${write ? 'Calendar change; guests may be notified.' : 'Read-only request.'}${expiry}${always}\n\nOperation: ${name}\nTarget: ${target}`;
    if (text.length > 4096) throw new Error('Gmail approval prompt is too long');

    const inTurn = AsyncLocalStorage.snapshot();
    const { promise, resolve, reject } = Promise.withResolvers();
    let nonce;
    do { nonce = randomBytes(16).toString('base64url'); } while (pending.has(nonce));
    const challenge = {
      nonce, offered, signal, resolve, reject,
      turnActive: () => inTurn(currentOwnerTurn) === turn,
      links: { ...turn, chatId: ownerId, toolCallId, toolName: name, promptId: randomUUID(), kind: `${profile.id}.permission` },
      deadline: performance.now() + ttlMs,
    };
    pending.set(nonce, challenge);
    challenge.abort = () => finish(challenge, 'aborted');
    signal?.addEventListener('abort', challenge.abort, { once: true });
    challenge.timer = setTimeout(() => finish(challenge, 'expired'), ttlMs);
    const keyboard = [...offered].map(choice => [{ text: labels.get(choice), callback_data: `${prefix}${nonce}:${choice}` }]);
    void sendCard(challenge, text, keyboard);
    return promise;
  }

  bot.on('callback_query:data', async (ctx, next) => {
    const query = ctx.callbackQuery;
    if (typeof query?.data !== 'string' || !query.data.startsWith(prefix)) return next?.();
    const match = /^gmail:([\w-]{22}):([A-Z_]+)$/.exec(query.data);
    const challenge = match && pending.get(match[1]);
    const message = query.message;
    if (challenge && !challenge.claimed && challenge.messageId !== undefined &&
        query.from?.id === ownerId && query.from.is_bot === false && !query.inline_message_id &&
        ownerChat(message?.chat) && message.date !== 0 && challenge.messageId === message.message_id &&
        challenge.offered.has(match[2]) && usable(challenge)) {
      void decide(challenge, match[2], ctx.update?.update_id);
    }
    // Also clear Telegram's spinner for forged, in-flight, expired and pre-restart keys.
    await bestEffort(() => ctx.answerCallbackQuery());
  });

  function close() {
    closed = true;
    for (const challenge of pending.values()) finish(challenge, 'closed');
    // grammY cannot unregister middleware. Keep acknowledging our stale keys.
  }

  return { ask, close };
}
