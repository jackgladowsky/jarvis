import { currentOwnerTurn } from './owner-turn.mjs';

const PREVIEW_LIMIT = 1024; // UTF-16 units; don't split a surrogate pair.

function preview(strings) {
  let text = '';
  for (const string of strings) {
    for (const char of string) {
      if (text.length + char.length > PREVIEW_LIMIT) return { text, truncated: true };
      text += char;
    }
  }
  return { text, truncated: false };
}

function* resultText(result) {
  if (!Array.isArray(result?.content)) return;
  let separated = false;
  for (const part of result.content) {
    if (part?.type !== 'text' || typeof part.text !== 'string' || !part.text) continue;
    if (separated) yield '\n';
    yield part.text;
    separated = true;
  }
}

async function recordOutcome(record, event) {
  try { await record(event()); }
  catch { /* Execution already happened; never turn a trace failure into a tool failure. */ }
}

export function guardTool(definition, record) {
  return {
    ...definition,
    async execute(toolCallId, params, ...rest) {
      const turn = currentOwnerTurn();
      if (!turn) throw new Error('Tool execution requires an active owner turn');

      const ids = { ...turn, toolCallId, toolName: definition.name };
      const args = {};
      let argumentsTruncated = false;
      for (const key of ['command', 'path']) {
        const value = params?.[key];
        if (typeof value !== 'string') continue;
        const { text, truncated } = preview([value]);
        args[key] = text;
        argumentsTruncated ||= truncated;
      }
      // Require recorded intent before invoking a tool that may have side effects.
      await record({ type: 'tool.start', ...ids, ...args, argumentsTruncated });

      let result;
      try {
        // A detached call can lose authority while waiting for the recorder.
        if (currentOwnerTurn() !== turn) throw new Error('Owner turn expired before tool execution');
        result = await definition.execute(toolCallId, params, ...rest);
      } catch (error) {
        await recordOutcome(record, () => {
          const message = error instanceof Error ? error.message : error;
          const { text, truncated } = preview([typeof message === 'string' ? message : 'Tool failed']);
          return { type: 'tool.outcome', ...ids, status: 'error', error: text, previewTruncated: truncated };
        });
        throw error;
      }

      await recordOutcome(record, () => {
        const { text, truncated } = preview(resultText(result));
        return {
          type: 'tool.outcome', ...ids, status: result?.isError === true ? 'error' : 'ok',
          ...(Number.isInteger(result?.structuredContent?.exit_code) ? { exitCode: result.structuredContent.exit_code } : {}),
          textPreview: text, previewTruncated: truncated,
          toolTruncated: result?.details?.truncation?.truncated === true || result?.structuredContent?.truncated === true,
        };
      });
      return result;
    },
  };
}
