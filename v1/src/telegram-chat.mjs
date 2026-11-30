import { currentOwnerTurn, ownerText, withOwnerTurn } from './owner-turn.mjs';

export { ownerText };

export async function answer(session, text) {
  const before = session.messages.at(-1);
  await session.prompt(text, { expandPromptTemplates: false });
  // Never deliver a previous turn's answer on a failed or empty model response.
  const last = session.messages.at(-1);
  if (last === before || last?.role !== 'assistant' || last.stopReason !== 'stop') {
    throw new Error('Incomplete assistant response');
  }
  const result = last.content.filter(part => part.type === 'text').map(part => part.text).join('').trim();
  if (!result) throw new Error('Empty assistant response');
  return result;
}

// Telegram plain text: no markup parsing and no splitting a surrogate pair.
export function* replyChunks(text) {
  let chunk = '';
  for (const char of text) {
    if (chunk.length + char.length > 4096) { yield chunk; chunk = ''; }
    chunk += char;
  }
  if (chunk) yield chunk;
}

async function trace(record, event) {
  try { await record?.(event); }
  catch { /* Chat tracing is best effort and must not change what gets sent. */ }
}

async function deliver(ctx, record, turn, text, kind) {
  const chunks = [...replyChunks(text)];
  for (const [chunkIndex, chunk] of chunks.entries()) {
    const attempt = { ...turn, kind, chunkIndex, chunkCount: chunks.length };
    await trace(record, { type: 'telegram.delivery.start', ...attempt, text: chunk });
    let receipt;
    try {
      receipt = await ctx.reply(chunk);
    } catch (error) {
      // A failed request may have reached Telegram. Don't log SDK errors (which may
      // contain request data), retry the chunk, or send a model-error fallback.
      await trace(record, { type: 'telegram.delivery.outcome', ...attempt, status: 'uncertain', reason: 'reply_failed' });
      throw error;
    }
    const deliveredMessageId = receipt?.message_id;
    const outcome = Number.isSafeInteger(deliveredMessageId) && deliveredMessageId > 0
      ? { status: 'delivered', deliveredMessageId }
      : { status: 'uncertain', reason: 'missing_message_id' };
    // If this write fails, an unmatched start is not a reason to resend.
    await trace(record, { type: 'telegram.delivery.outcome', ...attempt, ...outcome });
  }
}

export function attachOwnerChat(bot, ownerId, session, { record } = {}) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new Error('Expected a single positive Telegram owner ID');
  // grammY bot.start() consumes updates serially; one Pi conversation for this owner.
  bot.on('message:text', async ctx => {
    const text = ownerText(ctx.message, ownerId);
    if (!text) return;
    await ctx.replyWithChatAction('typing').catch(() => {});
    let turn;
    let result;
    let kind = 'answer';
    try {
      result = await withOwnerTurn(ctx.message, ownerId, async () => {
        turn = currentOwnerTurn();
        await trace(record, { type: 'telegram.inbound', ...turn, chatId: ownerId, text: ctx.message.text });
        return answer(session, text);
      });
    } catch {
      kind = 'fallback';
      result = 'I couldn’t complete that turn. Check the model login or try again.';
    }
    if (!turn) return;
    // The turn has expired before tracing the answer or attempting Telegram delivery.
    await trace(record, kind === 'answer'
      ? { type: 'model.answer', ...turn, status: 'ok', text: result }
      : { type: 'model.answer', ...turn, status: 'error' });
    await deliver(ctx, record, turn, result, kind);
  });
}
