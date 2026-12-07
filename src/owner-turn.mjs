import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const ownerTurns = new AsyncLocalStorage();

export function ownerText(message, ownerId) {
  if (!message || message.chat?.type !== 'private' || message.from?.is_bot !== false ||
      message.from.id !== ownerId || message.chat.id !== ownerId || message.forward_origin ||
      message.via_bot || message.sender_chat || typeof message.text !== 'string') return undefined;
  return message.text.trim() || undefined;
}

export function currentOwnerTurn() {
  const scope = ownerTurns.getStore();
  return scope?.active ? scope.turn : undefined;
}

export function currentOwnerId() {
  const scope = ownerTurns.getStore();
  return scope?.active ? scope.ownerId : undefined;
}

export function withOwnerTurn(message, ownerId, fn) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1 || !ownerText(message, ownerId)) return undefined;
  const telegramMessageId = message.message_id;
  if (!Number.isSafeInteger(telegramMessageId) || telegramMessageId < 1) return undefined;

  return scoped(ownerId, { runId: randomUUID(), telegramMessageId }, fn);
}

// Transport entry point, not a model tool. Only the exact-owner Unix listener
// may wire this into its authenticated POST /chat route.
export function withWebOwnerTurn(ownerId, runId, fn) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1 || !runId) throw new Error('Invalid web owner turn');
  return scoped(ownerId, { runId, surface: 'web' }, fn);
}

function scoped(ownerId, turn, fn) {
  const scope = { active: true, ownerId, turn: Object.freeze(turn) };
  // Detached async descendants retain the store, so revoke the turn in the store itself.
  const expire = () => { scope.active = false; };
  return ownerTurns.run(scope, () => {
    try {
      const result = fn();
      if (typeof result?.then === 'function') return Promise.resolve(result).finally(expire);
      expire();
      return result;
    } catch (error) {
      expire();
      throw error;
    }
  });
}
