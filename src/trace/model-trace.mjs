import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { currentOwnerTurn } from '../owner-turn.mjs';

// These runs need model trace IDs, not Telegram owner authority. No tool consults this scope.
const tracedRuns = new AsyncLocalStorage();
export const withStartupTrace = (runId, fn) => tracedRuns.run({ runId, kind: 'startup' }, fn);
export const withWebTrace = (runId, fn) => tracedRuns.run({ runId, surface: 'web' }, fn);
const traceRun = () => currentOwnerTurn() ?? tracedRuns.getStore();
const turns = new WeakMap();
// Application IDs for observable message objects, not provider IDs. Don't guess when Pi replaces an object.
const messageLinks = new WeakMap();
export const traceMessageLink = msg => messageLinks.get(msg);
function linkMessage(msg, attemptId) {
  const prior = traceMessageLink(msg);
  const link = { messageId: prior?.messageId ?? randomUUID(), ...prior, ...(attemptId && { attemptId }) };
  messageLinks.set(msg, link);
  return link;
}
const instrumented = new WeakSet();
const OMITTED = '[OMITTED]';

function stateFor(turn) {
  if (!turns.has(turn)) turns.set(turn, { seq: 0, results: new WeakMap(), tools: new Map() });
  return turns.get(turn);
}

/** Join external records on runId + attemptId, or runId + toolCallId via Pi's
 * tool/message records. While an owner turn is active this returns {attemptId}
 * for the latest inference, or the issuing inference for a tool call in the
 * current Pi turn. It returns undefined outside an active owner turn.
 * Treat this as tracing metadata, not authority; pass the toolCallId for tools.
 */
export function currentModelAttempt(toolCallId) {
  const state = turns.get(currentOwnerTurn());
  const attemptId = toolCallId === undefined ? state?.current : state?.tools.get(toolCallId);
  return attemptId === undefined ? undefined : { attemptId };
}

function emit(record, turn, state, type, fields) {
  try {
    if (record) void Promise.resolve(record({ type, ...turn, seq: ++state.seq, ...fields() })).catch(() => {});
  } catch { /* Observation (including projection/serialization) must not affect Pi. */ }
}

const label = String.raw`(?:[\w.-]*[-_.])?(?:authorization|cookie|api[ _-]?key(?: provided)?|(?:access|refresh|session|auth|bot|security)?[ _-]?token|client[ _-]?secret|credential|password|auth|(?:thinking|thought|text)?[_-]?signature|encrypted[_-]?(?:content|reasoning)|reasoning[_-]?(?:content|text|opaque|details))`;
const labeled = new RegExp(String.raw`(\b${label}["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&}\]]+)`, 'gi');

function text(value) {
  return typeof value === 'string' ? value
    .replace(/\b(?:authorization|cookie)\s*:\s*(?!["'])[^\r\n]+/gi, OMITTED)
    .replace(/\b(?:Bearer|Basic)\s+[\w.~+/=-]+/gi, OMITTED)
    .replace(labeled, `$1${OMITTED}`)
    .replace(/\bhttps?:\/\/[^\s/@]+@/gi, 'https://[OMITTED]@')
    .replace(/\b(?:sk-[\w-]{8,}|\d{5,}:[\w-]{25,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, OMITTED) : undefined;
}

function errorText(value) {
  // Pi errors may include an appended SDK response body. Keep the human-readable
  // prefix, not a JSON/HTML dump, cause, stack, request, or response object.
  return text(typeof value === 'string' ? value.replace(/\{[\s\S]*|<!doctype[\s\S]*|<html[\s\S]*/i, OMITTED) : undefined);
}

const keyName = key => key.replace(/[^a-z0-9]/gi, '').toLowerCase();
const privateKey = /(?:authorization|cookie|apikey|password|passwd|credential|clientsecret|privatekey|(?:access|refresh|session|auth|bot|bearer|security|oauth)token|accesskey|signature|^encrypted|^redacted|opaque|^provider(?:data|metadata|options|state|payload|event|response|request|extra)|^reasoning(?:content|text|opaque|details|signature|data|summary|trace)|^thinking(?:content|text|data)|^chainofthought|^analysis$)/;
const transportKeys = new Set(['headers', 'requestheaders', 'responseheaders', 'httpoptions', 'env', 'auth', 'authheader',
  'token', 'secret', 'metadata', 'baseurl', 'endpoint', 'proxy', 'proxyurl', 'sessionid', 'threadid', 'promptcachekey',
  'previousresponseid', 'previousmessageid']);
const isPrivateKey = name => privateKey.test(name) || transportKeys.has(name);
const responseApis = new Set(['openai-responses', 'openai-codex-responses', 'azure-openai-responses']);

function summaries(item) {
  return Array.isArray(item?.summary) ? item.summary.flatMap(part =>
    part?.type === 'summary_text' && typeof part.text === 'string'
      ? [{ type: 'summary_text', text: text(part.text) }] : []) : [];
}

// Copy plain data only. No toJSON or opaque class instances. These structural
// exclusions and common string patterns are not DLP for arbitrary prompt text.
function data(value, api, seen = new WeakSet(), depth = 0) {
  if (typeof value === 'string') return text(value);
  if (typeof value === 'boolean' || Number.isFinite(value) || value === null) return value;
  if (!value || typeof value !== 'object') return undefined;
  if (depth >= 64 || seen.has(value)) return OMITTED;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!array && proto !== Object.prototype && proto !== null) return OMITTED;
  const own = key => Object.getOwnPropertyDescriptor(value, key)?.value;
  const type = typeof own('type') === 'string' ? keyName(own('type')) : '';
  if (type === 'reasoning' && responseApis.has(api)) return { type: 'reasoning', summary: summaries(value) };
  if (own('thought') === true || /^(?:thinking|thought|reasoning|redactedthinking|encryptedreasoning)/.test(type)) return OMITTED;
  seen.add(value);
  const copy = item => data(item, api, seen, depth + 1);
  const result = array ? Array.from({ length: value.length }, (_, index) => copy(own(index)) ?? null) : Object.fromEntries(
    Object.keys(value).flatMap(key => {
      const name = keyName(key);
      if (isPrivateKey(name)) return [[text(key), OMITTED]];
      const raw = own(key);
      // These names can be either SDK configuration or private replay content.
      const clean = name === 'thinking' || name === 'reasoning' ? reasoningConfig(raw) : copy(raw);
      return clean === undefined ? [] : [[text(key), clean]];
    }),
  );
  seen.delete(value);
  return result;
}

// Only primitive values from an explicit set of fields. Never spread an SDK
// model, message, options bag, or event into a record.
function fields(value, keys) {
  const out = {};
  for (const key of keys.split(' ')) {
    const item = value?.[key];
    if (typeof item === 'string') out[key] = text(item);
    else if (Number.isFinite(item) || typeof item === 'boolean' || item === null) out[key] = item;
  }
  return out;
}

const levels = /^(?:none|off|minimal|low|medium|high|xhigh|max)$/i;
function reasoningConfig(value) {
  if (value == null || typeof value !== 'object') return OMITTED;
  const config = fields(value, 'type effort summary enabled budget_tokens budgetTokens level thinkingBudget thinkingLevel');
  for (const key of ['type', 'effort', 'summary', 'level', 'thinkingLevel']) {
    if (typeof config[key] === 'string' && !/^(?:enabled|disabled|adaptive|none|off|minimal|low|medium|high|xhigh|max|auto|concise|detailed)$/i.test(config[key])) {
      config[key] = OMITTED;
    }
  }
  return config;
}

function payload(value, api) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch { return OMITTED; }
  }
  if (!value || typeof value !== 'object') return OMITTED;
  const clean = data(value, api);
  if (clean && typeof clean === 'object' && Object.hasOwn(clean, 'options')) {
    // Pi Messages embeds request options inside its provider body. Do not
    // retain an arbitrary bag even when passed as part of the wire payload.
    const options = fields(clean.options, 'temperature maxTokens cacheRetention toolChoice');
    const reasoning = Object.getOwnPropertyDescriptor(value.options ?? {}, 'reasoning')?.value;
    if (typeof reasoning === 'string' && levels.test(reasoning)) options.reasoning = reasoning;
    clean.options = api === 'pi-messages' ? options : OMITTED;
  }
  return clean;
}

function usage(value) {
  if (value == null) return undefined;
  return { ...fields(value, 'input output cacheRead cacheWrite cacheWrite1h reasoning imageOutput totalTokens'),
    ...(value.cost && { cost: fields(value.cost, 'input output cacheRead cacheWrite total totalFromProvider') }) };
}

function content(value, api) {
  if (typeof value === 'string') return text(value);
  if (!Array.isArray(value)) return undefined;
  return value.map(part => {
    switch (part?.type) {
      case 'text': return { type: 'text', text: text(part.text) };
      case 'image': return { type: 'image', ...fields(part, 'data mimeType') };
      case 'toolCall': return { type: 'toolCall', ...fields(part, 'id name namespace'),
        arguments: data(part.arguments), argumentsError: errorText(part.argumentsError) };
      case 'thinking': {
        // Responses combines raw deltas and summaries in `thinking`. Only its
        // typed replay item identifies a summary; never copy the signature itself.
        if (!part.redacted && responseApis.has(api) && typeof part.thinkingSignature === 'string') {
          try {
            const item = JSON.parse(part.thinkingSignature);
            if (item?.type === 'reasoning') {
              const summary = summaries(item);
              if (summary.length) return { type: 'reasoningSummary', text: summary.map(s => s.text).join('\n\n') };
            }
          } catch { /* Opaque/non-JSON signature. */ }
        }
        return { type: 'thinking', omitted: true };
      }
      default: return { omitted: true };
    }
  });
}

function tools(value) {
  return value?.map(tool => ({ ...fields(tool, 'name description'),
    parameters: data(tool.parameters), constrainedSampling: data(tool.constrainedSampling) }));
}

function message(value) {
  const base = { ...traceMessageLink(value), ...fields(value, 'role timestamp'), content: content(value.content, value.api) };
  switch (value.role) {
    case 'assistant': return { ...base,
      ...fields(value, 'provider model api responseModel responseId thinkingLevel providerThinkingLevel stopReason rawStopReason endTurn durationMs'),
      usage: usage(value.usage), errorMessage: errorText(value.errorMessage),
      ...(value.deferred && { deferred: { ...fields(value.deferred, 'provider modelId api expiresAt pollAfterMs'), omitted: true } }),
      diagnostics: value.diagnostics?.map(d => ({ ...fields(d, 'type timestamp'),
        ...(d.error && { error: { ...fields(d.error, 'name code'), message: errorText(d.error.message) } }),
        details: fields(d.details, 'configuredTransport fallbackTransport eventsEmitted phase requestBytes'),
      })),
    };
    case 'system': return { ...base, sections: data(value.sections), toolsAdded: tools(value.toolsAdded),
      toolsRemoved: value.toolsRemoved?.map(tool => fields(tool, 'name')) };
    case 'toolResult': return { ...base, ...fields(value, 'toolCallId toolName isError durationMs'),
      details: data(value.details), usage: usage(value.usage), nestedCalls: data(value.nestedCalls) };
    case 'custom': return { ...base, ...fields(value, 'customType display'), details: data(value.details) };
    case 'bashExecution': return { ...base,
      ...fields(value, 'command output exitCode cancelled truncated fullOutputPath fullOutputError excludeFromContext') };
    case 'branchSummary':
    case 'compactionSummary': return { ...base, ...fields(value, 'summary fromId tokensBefore') };
    default: return base;
  }
}

function snapshot(context) {
  const messages = (context.messages ?? []).map(message);
  if (context.systemPrompt || context.tools?.length) {
    messages.unshift({ role: 'system', content: text(context.systemPrompt) ?? '', toolsAdded: tools(context.tools), timestamp: 0 });
  }
  const sections = new Map();
  const declared = new Map();
  const prompt = [];
  // Pi 1.7.0 carries prompt and tool changes in system-role messages. Keep
  // their original positions and also report the currently effective values.
  for (const msg of messages) {
    if (msg.role !== 'system') continue;
    prompt.push(typeof msg.content === 'string' ? msg.content : msg.content?.map(part => part.text).filter(Boolean).join('\n'));
    for (const [name, part] of Object.entries(msg.sections ?? {})) {
      if (part === null) sections.delete(name);
      else sections.set(name, part);
    }
    for (const tool of msg.toolsRemoved ?? []) declared.delete(tool.name);
    for (const tool of msg.toolsAdded ?? []) declared.set(tool.name, tool);
  }
  return { systemPrompt: [...prompt, ...sections.values()].filter(Boolean).join('\n\n'), messages, tools: [...declared.values()] };
}

const modelFields = model => ({ ...fields(model, 'provider api'), model: text(model?.id) });
function settings(model, options) {
  return { ...fields(options, 'temperature maxTokens transport cacheRetention toolChoice timeoutMs websocketConnectTimeoutMs maxRetries maxRetryDelayMs disableContinuation'),
    thinkingLevel: text(options?.reasoning) ?? 'off', modelMaxTokens: Number.isFinite(model?.maxTokens) ? model.maxTokens : undefined,
    thinkingBudgets: fields(options?.thinkingBudgets, 'minimal low medium high'),
    sampling: fields({ ...model?.samplingParams, ...model?.samplingParamsByThinkingLevel?.[options?.reasoning ?? 'off'], ...options?.samplingParams },
      'temperature top_p top_k min_p typical_p frequency_penalty presence_penalty repetition_penalty seed'),
  };
}

// Pi's lazyStream returns before it pushes events. Tapping that instance's
// producer sees timings even for result()-only calls (e.g. compaction), without
// draining its single queue. Iterator-only stream implementations still work.
function observeStream(source, finish) {
  const timing = {};
  function observe(event) {
    const now = performance.now();
    timing.firstEventAt ??= now;
    if (['text_delta', 'toolcall_delta', 'thinking_delta'].includes(event.type)) timing.firstDeltaAt ??= now;
    if (event.type === 'text_delta') timing.firstTextAt ??= now;
    if (event.type === 'done' || event.type === 'error') finish(timing, event.message ?? event.error);
  }
  let tapped = false;
  if (typeof source.push === 'function') {
    const push = source.push;
    try {
      source.push = function (event) {
        const result = push.call(this, event);
        try { observe(event); } catch { /* Don't change delivery. */ }
        return result;
      };
      tapped = true;
    } catch { /* Read-only stream: observe its iterator instead. */ }
  }
  let iterators = 0;
  let settled;
  let result;
  function observeResult() {
    if (!result) {
      try { result = Promise.resolve(source.result()); }
      catch (error) { result = Promise.reject(error); }
      void result.then(value => { settled = [value]; }, error => { settled = [undefined, error, 'result']; })
        .then(() => { if (!iterators) finish(timing, ...settled); }).catch(() => {});
    }
    return result;
  }
  if (typeof source.result === 'function') observeResult();
  return {
    result: observeResult,
    async *[Symbol.asyncIterator]() {
      iterators++;
      try {
        for await (const event of source) {
          if (!tapped) observe(event);
          yield event;
        }
      } catch (error) {
        finish(timing, undefined, error, 'iteration');
        throw error;
      } finally {
        if (!--iterators && settled) finish(timing, ...settled);
      }
    },
  };
}

/** Decorates only this dedicated Pi runtime, in place; install once before
 * use. One UUID per logical streamSimple call, not per provider transport retry.
 * `model.attempt.payload` is the body at Pi's onPayload boundary, after any
 * existing transform, before transport-specific encoding or continuation.
 */
export function instrumentModelRuntime(modelRuntime, record) {
  if (instrumented.has(modelRuntime)) return;
  const original = modelRuntime.streamSimple;
  const wrappedHooks = new WeakSet();
  modelRuntime.streamSimple = function (model, context, options) {
    const turn = traceRun();
    // Pi re-enters streamSimple with the same hook after direct virtual routing.
    if (!turn || wrappedHooks.has(options?.onPayload)) return original.apply(this, arguments);
    const state = stateFor(turn);
    const attemptId = randomUUID();
    const { turnIndex } = state;
    state.current = attemptId;
    state.compaction?.attemptIds.push(attemptId);
    const started = performance.now();
    const ids = { attemptId, turnIndex, sessionId: state.sessionId, compactionId: state.compaction?.compactionId,
      retryOfAttemptId: state.compaction ? undefined : state.retryOf };
    if (!state.compaction) state.retryOf = undefined;
    const write = (event, fields) => emit(record, turn, state, `model.attempt.${event}`, () => ({ ...ids, ...fields() }));
    write('start', () => ({ ...modelFields(model), settings: settings(model, options), context: snapshot(context) }));
    let payloadIndex = 0;
    const existingHook = options?.onPayload;
    const onPayload = function (body, providerModel, ...rest) {
      const capture = replacement => {
        const effective = providerModel ?? model;
        write('payload', () => ({ ...modelFields(effective), payloadIndex: ++payloadIndex,
          payload: payload(replacement === undefined ? body : replacement, effective?.api) }));
        return replacement;
      };
      const replacement = existingHook?.call(this, body, providerModel, ...rest);
      if (typeof replacement?.then !== 'function') return capture(replacement);
      const pending = Promise.resolve(replacement).then(capture);
      void pending.catch(() => {}); // Preserve a caller hook's rejection for Pi.
      return pending;
    };
    wrappedHooks.add(onPayload);
    let finished = false;
    function finish(timing, value, error, phase) {
      // Pi forwards the very same final message to message_end; link by identity
      // instead of guessing from timestamps, duplicate text, or the last request.
      if (value && typeof value === 'object') { state.results.set(value, attemptId); linkMessage(value, attemptId); }
      if (finished) return;
      finished = true;
      // Agent-core synthesizes a new assistant error object when stream setup
      // or iteration throws. Match only the current request for this session.
      if (phase && state.sessionId && options?.sessionId === state.sessionId && state.current === attemptId) {
        state.streamFailure = attemptId;
      }
      const elapsed = at => at === undefined ? undefined : Math.max(0, Math.round(at - started));
      write('end', () => ({ durationMs: elapsed(performance.now()), firstEventMs: elapsed(timing.firstEventAt),
        firstDeltaMs: elapsed(timing.firstDeltaAt), firstTextMs: elapsed(timing.firstTextAt),
        stopReason: text(value?.stopReason) ?? (options?.signal?.aborted ? 'aborted' : 'error'),
        ...(value && { message: message(value) }),
        ...(phase && { phase, errorMessage: errorText(error instanceof Error ? error.message : error) ?? 'Stream failed' }),
      }));
    }
    try {
      const source = original.call(this, model, context, { ...options, onPayload });
      if (typeof source?.then === 'function') {
        const result = Promise.resolve(source).then(stream => observeStream(stream, finish)).catch(error => {
          finish({}, undefined, error, 'setup');
          throw error;
        });
        void result.catch(() => {});
        return result;
      }
      return observeStream(source, finish);
    } catch (error) {
      finish({}, undefined, error, 'setup');
      throw error;
    }
  };
  instrumented.add(modelRuntime);
}

function compaction(value) {
  return value && { ...fields(value, 'summary firstKeptEntryId tokensBefore estimatedTokensAfter fromId fromHook'), usage: usage(value.usage) };
}

/** Record public Pi events within the active owner or startup run. message_end is the
 * finalized session view (possibly changed by extensions); attempt.end is the
 * model boundary, including summaries that never emit message_end. No partials
 * or history arrays from message_update, turn_end, or agent_end are copied.
 * `seq` is observation order within runId; the sink owns durable write order.
 */
export function subscribeSessionTrace(session, record) {
  return session.subscribe(event => {
    const turn = traceRun();
    if (!turn) return;
    try {
      const state = stateFor(turn);
      state.sessionId = text(session.sessionId);
      const write = (fields, attemptId) => emit(record, turn, state, `pi.${event.type}`, () => ({
        sessionId: state.sessionId, turnIndex: state.turnIndex, attemptId, ...fields(),
      }));
      const basic = keys => () => fields(event, keys);
      const completed = state.lastAssistant;
      switch (event.type) {
        case 'turn_start':
          state.turnIndex = (state.turnIndex ?? 0) + 1;
          state.tools.clear();
          state.current = state.streamFailure = undefined;
          write(() => ({}));
          break;
        case 'message_end': {
          const msg = event.message;
          let attemptId = msg.role === 'toolResult' ? state.tools.get(msg.toolCallId) : state.results.get(msg);
          if (msg.role === 'assistant') {
            if (msg.stopReason === 'error' || msg.stopReason === 'aborted') attemptId ??= state.streamFailure;
            state.streamFailure = undefined;
            state.lastAssistant = attemptId;
            for (const part of msg.content ?? []) {
              if (part.type === 'toolCall' && attemptId) state.tools.set(part.id, attemptId);
            }
          }
          write(() => ({ ...linkMessage(msg, attemptId), ...fields(msg, 'toolCallId'), message: message(msg) }), attemptId);
          break;
        }
        case 'tool_execution_start':
        case 'tool_execution_end': {
          const attemptId = state.tools.get(event.toolCallId) ?? state.tools.get(event.parentToolCallId);
          if (attemptId) state.tools.set(event.toolCallId, attemptId);
          write(() => ({ ...fields(event, 'toolCallId toolName parentToolCallId isError durationMs'),
            ...(event.type === 'tool_execution_start' && { arguments: data(event.args) }),
            ...(event.result && { result: { content: content(event.result.content), details: data(event.result.details),
              structuredContent: data(event.result.structuredContent), usage: usage(event.result.usage),
              ...fields(event.result, 'terminate') } }),
          }), attemptId);
          break;
        }
        case 'agent_start': write(() => ({})); break;
        case 'turn_end': write(() => ({ stopReason: text(event.message?.stopReason) }), completed); break;
        case 'agent_end': write(basic('willRetry'), completed); break;
        case 'agent_settled':
          write(basic('aborted'), completed);
          state.current = state.lastAssistant = state.retryOf = state.streamFailure = undefined;
          state.tools.clear();
          break;
        case 'auto_retry_start':
          state.retryOf = completed;
          write(() => ({ ...fields(event, 'attempt maxAttempts delayMs'), errorMessage: errorText(event.errorMessage) }), completed);
          break;
        case 'auto_retry_end':
        case 'summarization_retry_scheduled':
        case 'summarization_retry_attempt_start':
        case 'summarization_retry_finished':
          write(() => ({ ...fields(event, 'attempt maxAttempts delayMs success source reason'),
            compactionId: state.compaction?.compactionId,
            errorMessage: errorText(event.errorMessage ?? event.finalError),
          }), event.type.startsWith('summarization_') ? state.compaction?.attemptIds.at(-1) : completed);
          break;
        case 'compaction_start':
          state.compaction = { compactionId: randomUUID(), attemptIds: [] };
          write(() => ({ reason: text(event.reason), compactionId: state.compaction.compactionId }), completed);
          break;
        case 'compaction_end':
          write(() => ({ ...fields(event, 'reason aborted willRetry'), errorMessage: errorText(event.errorMessage),
            compactionId: state.compaction?.compactionId, attemptIds: state.compaction?.attemptIds.slice(),
            result: compaction(event.result),
          }), completed);
          if (event.willRetry) state.retryOf = completed;
          state.compaction = undefined;
          state.current = completed;
          break;
        case 'entry_appended': {
          const entry = event.entry;
          const common = () => fields(entry, 'type id parentId timestamp');
          if (entry.type === 'usage') write(() => ({ entry: { ...common(), ...fields(entry, 'kind provider model note'), usage: usage(entry.usage) } }));
          if (entry.type === 'context_edit') write(() => ({ entry: { ...common(), targetId: text(entry.targetId),
            replacement: entry.replacement === null ? null : { content: content(entry.replacement?.content) },
          } }), completed);
          if (entry.type === 'branch_summary' || entry.type === 'compaction') write(() => ({ entry: { ...common(), ...compaction(entry) } }));
          if (entry.type === 'custom_message') write(() => ({ entry: { ...common(), ...message({ ...entry, role: 'custom' }) } }));
          break;
        }
      }
    } catch { /* Session listeners are synchronous in Pi. Never throw into it. */ }
  });
}
