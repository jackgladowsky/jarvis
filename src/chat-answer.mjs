export async function answer(session, text) {
  const before = session.messages.at(-1);
  await session.prompt(text, { expandPromptTemplates: false });
  // Never deliver a previous turn's answer on a failed or empty response.
  const last = session.messages.at(-1);
  if (last === before || last?.role !== 'assistant' || last.stopReason !== 'stop') {
    throw new Error('Incomplete assistant response');
  }
  const result = last.content.filter(part => part.type === 'text').map(part => part.text).join('').trim();
  if (!result) throw new Error('Empty assistant response');
  return result;
}
