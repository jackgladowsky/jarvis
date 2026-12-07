import { renderTelegram } from './telegram-format.mjs';
import { sendTelegramChunk } from './send-chunk.mjs';

// The bot cannot post as the owner. Label owner text and keep it literal.
function ownerChunks(text) {
  const prefix = 'You · via web\n\n';
  const header = [{ type: 'bold', offset: 0, length: 3 }, { type: 'italic', offset: 6, length: 7 }];
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + 4096 - prefix.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    chunks.push({ text: prefix + text.slice(start, end), entities: header });
    start = end;
  }
  return chunks;
}
export function createWebMirror({ api, owner, botId, record }) {
  if (![owner, botId].every(id => Number.isSafeInteger(id) && id > 0)) throw new Error('Expected private Telegram identities');
  return async ({ id, surface, role, runId, text }, replyTo) => {
    if (surface !== 'web' || !['user', 'assistant'].includes(role)) throw new Error('Expected a web message');
    const chunks = role === 'user' ? ownerChunks(text) : renderTelegram(text);
    const signal = AbortSignal.timeout(8_000);
    const link = { runId, historyId: id, surface, speaker: role };
    let firstMessageId;
    for (const [chunkIndex, { text: chunk, entities }] of chunks.entries()) {
      const thread = role === 'assistant' && chunkIndex === 0 && Number.isSafeInteger(replyTo) && replyTo > 0;
      const attempt = { ...link, chunkIndex, ...(thread && { replyToMessageId: replyTo }) };
      signal.throwIfAborted();
      await record({ type: 'web.mirror.start', ...attempt, text: chunk, entities });
      let receipt;
      try {
        receipt = await sendTelegramChunk(opts => api.sendMessage(owner, chunk, opts, signal),
          { disable_notification: true, link_preview_options: { is_disabled: true },
            ...(thread && { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }) }, entities,
          () => record({ type: 'web.mirror.format.fallback', ...attempt }));
      } catch { /* No automatic retry: a timeout can follow delivery. */ }
      const confirmed = receipt?.chat?.type === 'private' && receipt.chat.id === owner && receipt.from?.id === botId &&
        Number.isSafeInteger(receipt.message_id) && receipt.message_id > 0;
      await record({ type: 'web.mirror.outcome', ...attempt, status: confirmed ? 'delivered' : 'uncertain',
        ...(confirmed && { deliveredMessageId: receipt.message_id }) });
      if (!confirmed) throw new Error('Telegram mirror not confirmed');
      if (!chunkIndex) firstMessageId = receipt.message_id;
    }
    return firstMessageId;
  };
}
