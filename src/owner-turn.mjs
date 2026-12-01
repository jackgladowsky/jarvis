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

  const scope = { active: true, ownerId, turn: Object.freeze({ runId: randomUUID(), telegramMessageId }) };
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
