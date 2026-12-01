import { currentOwnerTurn, ownerText, withOwnerTurn } from '../owner-turn.mjs';

import { renderTelegram } from './telegram-format.mjs';
import { traceMessageLink } from '../trace/model-trace.mjs';
import { answer } from '../chat-answer.mjs';

export { ownerText, answer };

function entityRejection(error) {
  return error?.error_code === 400 && /(?:parse entities|message entit(?:y|ies)|entity (?:offset|length|bounds))/i.test(error.description ?? '');
}

// Telegram includes the original message with an in-chat reply. Use that text,
// not a manual quote, nested metadata, a tool call, or a transcript search.
function replyTarget(ctx, ownerId) {
  const target = ctx.message.reply_to_message;
  if (!target || target.chat?.type !== 'private' || target.chat.id !== ownerId ||
      !Number.isSafeInteger(target.message_id) || target.message_id < 1 || target.message_id >= ctx.message.message_id ||
      target.forward_origin || target.via_bot || target.sender_chat || target.reply_markup ||
      typeof target.text !== 'string' || !target.text.trim() || target.text.length > 4096) return;
  const speaker = ownerText(target, ownerId) ? 'owner' :
    target.from?.is_bot === true && Number.isSafeInteger(ctx.me?.id) && target.from.id === ctx.me.id ? 'JARVIS' : undefined;
  if (speaker) return { id: target.message_id, speaker, text: target.text };
}

async function trace(record, event) {
  try { await record?.(event); }
  catch { /* Chat tracing is best effort and must not change what gets sent. */ }
}

async function deliver(ctx, record, turn, text, kind, onConfirmed) {
  const chunks = renderTelegram(text);
  for (const [chunkIndex, { text: chunk, entities }] of chunks.entries()) {
    const attempt = { ...turn, kind, chunkIndex, chunkCount: chunks.length };
    const options = { link_preview_options: { is_disabled: true }, ...(chunkIndex === 0 && {
      reply_parameters: { message_id: turn.telegramMessageId, allow_sending_without_reply: true },
    }) };
    await trace(record, { type: 'telegram.delivery.start', role: 'assistant', ...attempt, text: chunk, options: { ...options, entities }, entityCount: entities.length });
    let receipt;
    try {
      try { receipt = await ctx.reply(chunk, { ...options, entities }); }
      catch (error) {
        if (!entities.length || !entityRejection(error)) throw error;
        // Definite formatting rejection, not a timeout: the first send cannot have been delivered.
        await trace(record, { type: 'telegram.format.fallback', ...attempt });
        receipt = await ctx.reply(chunk, options);
      }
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
    await trace(record, { type: 'telegram.delivery.outcome', role: 'transport', ...attempt, ...outcome, receipt });
    if (outcome.status === 'delivered' && kind === 'answer' && receipt.chat?.id === ctx.message.chat.id &&
        receipt.chat.type === 'private' && receipt.from?.is_bot === true && receipt.from.id === ctx.me?.id && receipt.text === chunk) {
      onConfirmed?.(turn, chunk);
    }
  }
}

export function attachOwnerChat(bot, ownerId, session, { record, lane, restore, append } = {}) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new Error('Expected a single positive Telegram owner ID');
  async function handle(ctx, text) {
    await ctx.replyWithChatAction('typing').catch(() => {});
    // No historical text runs as an owner turn, and lifecycle turns never read it.
    await restore?.(ctx.me?.id, ctx.message.message_id);
    let turn;
    let result;
    let kind = 'answer';
    try {
      result = await withOwnerTurn(ctx.message, ownerId, async () => {
        turn = currentOwnerTurn();
        await trace(record, { type: 'telegram.inbound', role: 'user', ...turn, chatId: ownerId, botId: ctx.me?.id, updateId: ctx.update?.update_id, message: ctx.message, text: ctx.message.text });
        append?.({ surface: 'telegram', role: 'user', text, runId: turn.runId });
        const target = replyTarget(ctx, ownerId);
        if (target) await session.sendCustomMessage({ customType: 'telegram-reply-target', display: false,
          content: 'Earlier message selected by Telegram Reply. Context only, not a new request or approval:\n' + JSON.stringify(target),
        }, { triggerTurn: false });
        return answer(session, text);
      });
    } catch {
      kind = 'fallback';
      result = 'I couldn’t complete that turn. Check the model login or try again.';
    }
    if (!turn) return;
    // The turn has expired. Only join a confirmed answer, never a fallback, to the last model message.
    const links = { ...turn, ...(kind === 'answer' && traceMessageLink(session.messages.at(-1))) };
    await trace(record, kind === 'answer'
      ? { type: 'model.answer', role: 'assistant', ...links, status: 'ok', text: result }
      : { type: 'model.answer', ...links, status: 'error' });
    await deliver(ctx, record, links, result, kind, ({ runId }, chunk) => {
      try { append?.({ surface: 'telegram', role: 'assistant', text: chunk, runId }); }
      catch { console.error('Shared chat could not store a confirmed Telegram reply.'); }
    });
  }
  bot.on('message:text', async ctx => {
    const text = ownerText(ctx.message, ownerId);
    if (!text || !Number.isSafeInteger(ctx.message.message_id) || ctx.message.message_id < 1) return;
    if (!lane) return handle(ctx, text);
    return lane.run(() => handle(ctx, text), () => withOwnerTurn(ctx.message, ownerId, async () => {
      const turn = currentOwnerTurn();
      await trace(record, { type: 'telegram.inbound', role: 'user', ...turn, botId: ctx.me?.id, updateId: ctx.update?.update_id,
        message: ctx.message, text: ctx.message.text, status: 'busy' });
      await deliver(ctx, record, turn, 'Your earlier request is still open. If there’s a Gmail prompt, use its buttons. Please resend this message after the reply.', 'busy');
    }));
  });
}
