import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { types } from 'node:util';

const REDACTED = '[REDACTED]';
const PRIVATE = '[OMITTED: provider-private reasoning]';
const INLINE_BYTES = 32 * 1024;
const LINK_FIELDS = ['runId', 'parentRunId', 'toolCallId', 'toolName', 'attemptId', 'messageId',
  'telegramMessageId', 'deliveredMessageId', 'triggerEventId'];
const PRIVATE_METADATA = new Set(['type', 'role', ...LINK_FIELDS, 'id', 'index', 'content_index', 'status', 'timestamp',
  'summary', 'reasoningSummary', 'reasoning_summary', 'thinkingSummary', 'thinking_summary']);
const own = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;
const normalize = name => name.toLowerCase().replace(/[-_. ]/g, '');

function secretKey(key) {
  const name = normalize(key);
  return /^(?:callbackdata|requeststate|requestbinding|elicitationid)$/.test(name) ||
    /(?:authorization|proxyauthenticate|cookie|apikey|apisecret|authkey|subscriptionkey|accesskey(?:id)?|privatekey|clientsecret|password|passwd|credentials?)$/.test(name) ||
    /^(?:x?auth|secret|token|key)$|(?:access|refresh|auth|session|bot|api|id|csrf|xsrf|security|bearer)token$/.test(name) ||
    /(?:^|[-_.])(?:token|secret)$/i.test(key);
}

function privateKey(key) {
  return /^(?:thinking(?:text|content|signature|delta|details|blocks)?|redactedthinking|thought(?:signature|text)?|signature(?:delta)?|encrypted(?:reasoning(?:content)?|content|thinking)|reasoning(?:text|content|signature|delta|details|encryptedcontent)?|chainofthought)$/.test(normalize(key));
}

function privateBlock(value) {
  if (own(value, 'thought') === true || (own(value, 'channel') === 'analysis' && own(value, 'role') === 'assistant')) return true;
  const tag = own(value, 'type');
  if (typeof tag !== 'string') return false;
  const type = tag.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  return /^(?:(?:model|response|assistant|message|content_block)[._-])*(?:redacted[._-]?)?(?:signature|thinking|thought|reasoning|encrypted[._-]?reasoning|chain[._-]?of[._-]?thought)(?:$|[._-])/.test(type) &&
    !/(?:^|[._-])summary(?:$|[._-])/.test(type);
}

function quotedEnd(text, start) {
  let end = start + 1;
  while (end < text.length && text[end] !== text[start]) end += text[end] === '\\' && end + 1 < text.length ? 2 : 1;
  return end < text.length ? end + 1 : end;
}

// The label scanner consumes whole words, then scans each selected value once.
// Keep prose and paths literal; this is heuristic scrub, not a shell parser.
function scrubLabels(text) {
  const labels = /(?<![\w.-])(?:--([a-z_][\w.-]*)[ \t]*(?:[=:][ \t]*|(?<=[ \t]))|([a-z_][\w.-]*)(\\?["'])?[ \t]*[=:][ \t]*|(Bearer)[ \t]+)/gi;
  const pieces = [];
  let last = 0;
  for (let match; (match = labels.exec(text));) {
    const key = match[1] ?? match[2];
    const bearer = match[4];
    if (!bearer && !secretKey(key)) continue;
    const start = labels.lastIndex;
    let end = start;
    const quote = text[start];
    const outerQuote = !match[3] && /["']/.test(text[match.index - 1] ?? '') ? text[match.index - 1] : undefined;
    const header = !bearer && /authorization|cookie|authenticate/.test(normalize(key)) && match[0].includes(':');
    let replacement = REDACTED;
    if (quote === '\\' && (text[start + 1] === '"' || text[start + 1] === "'")) {
      // A quoted value in JSON embedded inside a string. A single backslash
      // marks its closing quote; escaped quotes in the value use three.
      const close = '\\' + text[start + 1];
      let index = start;
      do { index = text.indexOf(close, index + 2); }
      while (index !== -1 && text[index - 1] === '\\');
      end = index === -1 ? text.length : index + close.length;
      replacement = close + REDACTED + (index === -1 ? '' : close);
    } else if (quote === '"' || quote === "'") {
      end = quotedEnd(text, start);
      replacement = quote + REDACTED + (text[end - 1] === quote && end > start + 1 ? quote : '');
    } else if (match[3] && (quote === '[' || quote === '{')) {
      // A serialized JSON credential can itself be an array or object.
      let depth = 1;
      for (end++; end < text.length && depth; ) {
        const char = text[end];
        if (char === '"' || char === "'") end = quotedEnd(text, end);
        else {
          if (char === '[' || char === '{') depth++;
          if (char === ']' || char === '}') depth--;
          end++;
        }
      }
      replacement = JSON.stringify(REDACTED);
    } else if (header) {
      // Multiword header values (including folded lines) are sensitive as a unit.
      while (end < text.length && text[end] !== outerQuote) {
        if (text[end] === '\r' || text[end] === '\n') {
          const next = end + (text[end] === '\r' && text[end + 1] === '\n' ? 2 : 1);
          if (text[next] !== ' ' && text[next] !== '\t') break;
          end = next;
        } else end++;
      }
    } else if (bearer) {
      while (end < text.length && /[a-z0-9._~+/=-]/i.test(text[end])) end++;
    }
    // A shell word can concatenate quoted and unquoted spans.
    if (!bearer && !header && !match[3]) {
      while (end < text.length && text[end] !== outerQuote && !/[\s;,&#|<>()[\]{}]/.test(text[end])) {
        if (text[end] === '"' || text[end] === "'") {
          end = quotedEnd(text, end);
        } else end += text[end] === '\\' && end + 1 < text.length ? 2 : 1;
      }
    } else if (end === start && match[3] && !header) {
      while (end < text.length && !/[\s,}\]]/.test(text[end])) end++;
    }
    if (end === start) continue;
    pieces.push(text.slice(last, start), replacement);
    labels.lastIndex = last = end;
  }
  return pieces.length ? [...pieces, text.slice(last)].join('') : text;
}

function scrubPem(text) {
  const begin = /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----/g;
  const pieces = [];
  let last = 0;
  for (let match; (match = begin.exec(text));) {
    const end = `-----END ${match[1]}-----`;
    const index = text.indexOf(end, begin.lastIndex);
    pieces.push(text.slice(last, match.index), REDACTED);
    begin.lastIndex = last = index === -1 ? text.length : index + end.length;
  }
  return pieces.length ? [...pieces, text.slice(last)].join('') : text;
}

export function redactTraceText(text) {
  return scrubLabels(scrubPem(text))
    .replace(/(?<!\d)\d{5,}:[a-z0-9_-]{25,}/gi, REDACTED)
    .replace(/(?<![\w-])(?:sk-[\w-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[\w]{20,}|xox[baprs]-[\w-]{10,}|AIza[\w-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})/g, REDACTED)
    .replace(/(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+/g, REDACTED);
}

function sanitize(value, ancestors = new WeakSet()) {
  if (typeof value === 'string') return redactTraceText(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value !== 'object') return null;
  if (ancestors.has(value)) return '[OMITTED: circular reference]';
  if (types.isDate(value)) return Date.prototype.toJSON.call(new Date(Date.prototype.getTime.call(value)));
  if (ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value)) return '[OMITTED: binary data]';
  if (value instanceof Headers) {
    const headers = Object.create(null);
    Headers.prototype.forEach.call(value, (field, key) => { headers[redactTraceText(key)] = secretKey(key) ? REDACTED : redactTraceText(field); });
    return headers;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const length = own(value, 'length');
      const name = own(value, '0');
      const pair = length === 2 && typeof name === 'string' && secretKey(name);
      const array = [];
      for (let i = 0; i < length; i++) array[i] = pair && i === 1 ? REDACTED : sanitize(own(value, i), ancestors);
      return array;
    }
    // Only copy own data: no SDK getters, toJSON, inherited fields or path dereferencing.
    const result = Object.create(null);
    const keys = new Set(Object.keys(value));
    if (types.isNativeError(value)) for (const key of ['message', 'stack', 'cause']) if (Object.hasOwn(value, key)) keys.add(key);
    const hidden = privateBlock(value);
    const header = own(value, 'name') ?? own(value, 'key');
    let collision = 0;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      const field = descriptor?.value;
      let cleanKey = redactTraceText(key);
      while (Object.hasOwn(result, cleanKey)) cleanKey = `[REDACTED KEY ${++collision}]`;
      if (secretKey(key) || (key === 'value' && typeof header === 'string' && secretKey(header))) result[cleanKey] = REDACTED;
      else if ((hidden && !PRIVATE_METADATA.has(key) && !(key === 'thought' && field === true)) ||
               (privateKey(key) && !(key === 'thought' && field === true))) result[cleanKey] = PRIVATE;
      else result[cleanKey] = descriptor && 'value' in descriptor ? sanitize(field, ancestors) : '[OMITTED: accessor]';
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function inferRole(tag, event) {
  const type = tag.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  if (/^(?:user|owner|human|inbound|telegram[._-]inbound)(?:$|[._-])/.test(type)) return 'user';
  if (/^(?:tool|function)(?:$|[._-])/.test(type)) return 'tool';
  if (/^(?:assistant|model|outbound|telegram[._-](?:delivery|format|reply))(?:$|[._-])/.test(type)) return 'assistant';
  const nested = event.message?.role;
  return typeof nested === 'string' && nested ? nested : 'system';
}

const noFollow = constants.O_NOFOLLOW | constants.O_NONBLOCK;
async function checkDirectory(path, privacy) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | noFollow);
  try {
    if (privacy && ((await handle.stat()).mode & 0o7777) !== 0o700) {
      if (privacy === 'check') throw new Error('Trace directory is not private');
      await handle.chmod(0o700);
    }
  } finally {
    await handle.close();
  }
}

async function ensureDirectory(path, { root = false } = {}) {
  await mkdir(path, { recursive: root, mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  // The caller may share its configured base; the session and its artifacts are private.
  await checkDirectory(path, root ? null : 'repair');
}

async function privateFile(path, flags, repair = true) {
  const handle = await open(path, flags | noFollow, 0o600);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Trace storage must be a regular, unshared file');
    if ((stat.mode & 0o7777) !== 0o600) {
      if (!repair) throw new Error('Trace file is not private');
      await handle.chmod(0o600);
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

// Stream envelopes without opening referenced model/tool payloads. Use the same
// private, no-follow file checks as payload reconstruction; never repair on read.
export async function* readSessionRows(sessionDir) {
  await checkDirectory(sessionDir, 'check');
  const file = await privateFile(join(sessionDir, 'events.jsonl'), constants.O_RDONLY, false);
  try {
    for await (const line of file.readLines()) yield JSON.parse(line);
  } finally { await file.close(); }
}

// Read only the last complete row when reopening a session. A torn tail is an
// error, not a reason to silently splice a new row onto corrupt data.
async function lastRow(file) {
  let position = (await file.stat()).size;
  if (position === 0) return undefined;
  const chunks = [];
  const buffer = Buffer.allocUnsafe(8192);
  let first = true;
  while (position > 0) {
    const length = Math.min(position, buffer.length);
    position -= length;
    if ((await file.read(buffer, 0, length, position)).bytesRead !== length) throw new Error('Could not read trace tail');
    if (first && buffer[length - 1] !== 10) throw new Error('Incomplete session trace row');
    const part = buffer.subarray(0, length - Number(first));
    first = false;
    const newline = part.lastIndexOf(10);
    chunks.push(Buffer.from(part.subarray(newline + 1)));
    if (newline !== -1) break;
  }
  return JSON.parse(Buffer.concat(chunks.reverse()).toString('utf8'));
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function writePayload(directory, json) {
  const sha256 = hash(json);
  const name = `${sha256}.json`;
  const dest = join(directory, name);
  const existing = await privateFile(dest, constants.O_RDONLY).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) {
    try {
      if (!json.equals(await existing.readFile())) throw new Error('Session trace payload does not match its hash');
    } finally {
      await existing.close();
    }
  } else {
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    const file = await privateFile(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    let published = false;
    try {
      try { await file.writeFile(json); }
      finally { await file.close(); }
      await rename(temporary, dest);
      published = true;
    } finally {
      if (!published) await unlink(temporary);
    }
  }
  return { path: `payloads/${name}`, sha256, bytes: json.length };
}

/**
 * Reconstruct a flat event from a parsed JSONL row. Inline rows carry `payload`;
 * large rows carry `payloadRef: { path, sha256, bytes }`. `path` must be exactly
 * `payloads/<sha256>.json` relative to sessionDir. The hash and size are of the
 * stored UTF-8 JSON bytes. No other paths from the row or payload are followed.
 */
export async function readTraceEvent(sessionDir, row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Expected a trace row');
  const { payload, payloadRef, ...metadata } = row;
  let value = payload;
  if (Object.hasOwn(row, 'payloadRef')) {
    const { path, sha256, bytes } = payloadRef ?? {};
    if (Object.hasOwn(row, 'payload') || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        path !== `payloads/${sha256}.json` || !Number.isSafeInteger(bytes) || bytes < 1) {
      throw new Error('Invalid session trace payload reference');
    }
    const root = resolve(sessionDir);
    const directory = join(root, 'payloads');
    await checkDirectory(root, 'check');
    await checkDirectory(directory, 'check');
    const file = await privateFile(join(directory, `${sha256}.json`), constants.O_RDONLY, false);
    try {
      if ((await file.stat()).size !== bytes) throw new Error('Session trace payload size mismatch');
      const data = await file.readFile();
      if (data.length !== bytes || hash(data) !== sha256) throw new Error('Session trace payload integrity check failed');
      value = JSON.parse(data.toString('utf8'));
    } finally {
      await file.close();
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session trace payload');
  return { ...value, ...metadata };
}

/**
 * Synchronous factory; storage is lazy. One writer per session, with sequential
 * reopen supported. dir is trusted state storage. Flush waits for queued writes.
 * Rows in <dir>/<sessionId>/events.jsonl have seq (1-based), time (UTC ISO 8601),
 * eventId (sessionId:seq), sessionId, chatId, type, role, and scalar link fields.
 * Remaining sanitized fields live in payload or payloadRef (see readTraceEvent).
 */
export function createSessionTrace({ dir, sessionId, chatId }) {
  if (typeof dir !== 'string' || !dir || dir.includes('\0')) throw new TypeError('Trace directory is required');
  if (typeof sessionId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sessionId)) {
    throw new TypeError('Invalid trace session ID');
  }
  if (!(typeof chatId === 'string' && chatId.length > 0) && !Number.isSafeInteger(chatId)) throw new TypeError('Invalid trace chat ID');
  const traceChatId = typeof chatId === 'string' ? redactTraceText(chatId) : chatId;
  const root = resolve(dir);
  const directory = join(root, sessionId);
  const log = join(directory, 'events.jsonl');
  const payloads = join(directory, 'payloads');
  let tail = Promise.resolve();
  let seq = 0;
  let lastTime = 0;
  let initialized = false;
  let hasPayloadDirectory = false;

  async function append(index, payload, calledAt) {
    if (!initialized) {
      await ensureDirectory(root, { root: true });
      await ensureDirectory(directory);
    }
    const file = await privateFile(log, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND);
    try {
      if (!initialized) {
        const row = await lastRow(file);
        if (row !== undefined) {
          if (!row || row.sessionId !== sessionId || row.chatId !== traceChatId || !Number.isSafeInteger(row.seq) || row.seq < 1 ||
              row.eventId !== `${sessionId}:${row.seq}` || !Number.isFinite(Date.parse(row.time))) throw new Error('Invalid session trace tail');
          seq = row.seq;
          lastTime = Date.parse(row.time);
        }
        initialized = true;
      }
      if (seq === Number.MAX_SAFE_INTEGER) throw new Error('Trace sequence exhausted');
      const time = Math.max(lastTime, calledAt);
      const row = { seq: seq + 1, time: new Date(time).toISOString(), eventId: `${sessionId}:${seq + 1}`,
        ...index, sessionId, chatId: traceChatId };
      const bytes = Buffer.from(JSON.stringify(payload));
      if (bytes.length > INLINE_BYTES) {
        if (!hasPayloadDirectory) {
          await ensureDirectory(payloads);
          hasPayloadDirectory = true;
        }
        row.payloadRef = await writePayload(payloads, bytes);
      } else row.payload = payload;
      await file.appendFile(`${JSON.stringify(row)}\n`, 'utf8');
      seq++;
      lastTime = time;
    } finally {
      await file.close();
    }
  }

  return {
    record(event) {
      const calledAt = Date.now();
      let write;
      try {
        if (!event || typeof event !== 'object' || Array.isArray(event)) throw new TypeError('Expected a trace event object');
        const type = own(event, 'type');
        if (typeof type !== 'string' || !type) throw new TypeError('Trace event requires a type');
        const payload = sanitize(event);
        if (typeof payload?.type !== 'string') throw new TypeError('Trace event requires an enumerable type');
        const index = { type: payload.type, role: typeof payload.role === 'string' && payload.role
          ? payload.role : inferRole(payload.type, payload) };
        delete payload.type;
        delete payload.role;
        for (const key of LINK_FIELDS) {
          if (typeof payload[key] !== 'string' && !Number.isFinite(payload[key])) continue;
          index[key] = payload[key];
          delete payload[key];
        }
        write = () => append(index, payload, calledAt);
      } catch (error) {
        write = () => { throw error; };
      }
      // Fail closed after a failed record: a write might have left a partial row.
      // Observe fire-and-forget calls without hiding the rejection from record/flush.
      tail = tail.then(write);
      void tail.catch(() => {});
      return tail;
    },
    flush() { return tail; },
  };
}
