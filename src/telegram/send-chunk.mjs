// Only a definite rejection of the entities is safe to retry as plain text.
// A timeout may mean the first message was already delivered.
export async function sendTelegramChunk(send, options, entities, onFallback) {
  try { return await send({ ...options, entities }); }
  catch (error) {
    if (!entities.length || error?.error_code !== 400 ||
        !/(?:parse entities|message entit(?:y|ies)|entity (?:offset|length|bounds))/i.test(error.description ?? '')) throw error;
    await onFallback();
    return send(options);
  }
}
