// Observe only this prompt's public execution events. Never retain arguments,
// results, message content, model reasoning, or even the provider's call IDs.
export function observeReply(session) {
  const start = performance.now(), calls = new Map();
  const known = new Set(session.getAllTools?.().map(t => t.name) ?? []);
  let count = 0;
  const off = session.subscribe(event => {
    if (event.type === 'tool_execution_start') {
      count++;
      if (count <= 24) calls.set(event.toolCallId, {
        name: known.has(event.toolName) && /^[a-zA-Z0-9_-]{1,100}$/.test(event.toolName) ? event.toolName : 'Tool',
        status: 'unconfirmed',
      });
    } else if (event.type === 'tool_execution_end') {
      const call = calls.get(event.toolCallId);
      if (call && typeof event.isError === 'boolean') call.status = event.isError ? 'error' : 'done';
    }
  });
  return () => {
    off();
    return { durationMs: Math.round(performance.now() - start), count, tools: [...calls.values()] };
  };
}
