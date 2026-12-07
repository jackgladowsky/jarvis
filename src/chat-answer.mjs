import { observeReply } from './reply-activity.mjs';

export async function answer(session, text, onActivity) {
  const before = session.messages.at(-1);
  const finish = onActivity && observeReply(session);
  try { await session.prompt(text, { expandPromptTemplates: false }); }
  finally { if (finish) onActivity(finish()); }
  // Never deliver a previous turn's answer on a failed or empty response.
  const last = session.messages.at(-1);
  if (last === before || last?.role !== 'assistant' || last.stopReason !== 'stop') {
    throw new Error('Incomplete assistant response');
  }
  const result = last.content.filter(part => part.type === 'text').map(part => part.text).join('').trim();
  if (!result) throw new Error('Empty assistant response');
  return result;
}
