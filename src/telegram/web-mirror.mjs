// The bot cannot post as the owner. Mirror committed web text as explicitly
// labeled, silent bot messages in the configured private DM, never as commands.
export function createWebMirror({ api, owner, botId, record }) {
  if (![owner, botId].every(id => Number.isSafeInteger(id) && id > 0)) throw new Error('Expected private Telegram identities');
  return async ({ id, surface, role, runId, text }) => {
    if (surface !== 'web' || !['user', 'assistant'].includes(role)) throw new Error('Expected a web message');
    const prefix = role === 'user' ? 'You · Web\n' : 'JARVIS · Web\n';
    const signal = AbortSignal.timeout(8_000);
    const link = { runId, historyId: id, surface, speaker: role };
    for (let start = 0, chunkIndex = 0; start < text.length; chunkIndex++) {
      let end = Math.min(text.length, start + 4096 - prefix.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const chunk = prefix + text.slice(start, end);
      const attempt = { ...link, chunkIndex };
      signal.throwIfAborted();
      await record({ type: 'web.mirror.start', ...attempt, text: chunk });
      let receipt;
      try {
        receipt = await api.sendMessage(owner, chunk, { disable_notification: true, link_preview_options: { is_disabled: true } }, signal);
      } catch { /* No automatic retry: a timeout can follow delivery. */ }
      const confirmed = receipt?.chat?.type === 'private' && receipt.chat.id === owner && receipt.from?.id === botId &&
        Number.isSafeInteger(receipt.message_id) && receipt.message_id > 0;
      await record({ type: 'web.mirror.outcome', ...attempt, status: confirmed ? 'delivered' : 'uncertain',
        ...(confirmed && { deliveredMessageId: receipt.message_id }) });
      if (!confirmed) throw new Error('Telegram mirror not confirmed');
      start = end;
    }
  };
}
