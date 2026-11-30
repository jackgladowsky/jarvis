// No bot API calls or model credentials needed to exercise this boundary in tests.
export function ownerText(message, ownerId) {
  if (!message || message.chat?.type !== 'private' || message.from?.is_bot !== false ||
      message.from.id !== ownerId || message.chat.id !== ownerId || message.forward_origin ||
      message.via_bot || message.sender_chat || typeof message.text !== 'string') return undefined;
  return message.text.trim() || undefined;
}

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

export function attachOwnerChat(bot, ownerId, session) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new Error('Expected a single positive Telegram owner ID');
  // grammY bot.start() consumes updates serially; one Pi conversation for this owner.
  bot.on('message:text', async ctx => {
    const text = ownerText(ctx.message, ownerId);
    if (!text) return;
    await ctx.replyWithChatAction('typing').catch(() => {});
    let result;
    try { result = await answer(session, text); }
    catch { await ctx.reply('I couldn’t complete that turn. Check the model login or try again.'); return; }
    for (const chunk of replyChunks(result)) await ctx.reply(chunk);
  });
}
