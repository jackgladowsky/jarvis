import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const REDACTED = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';
const MAX_STRING = 4096;
const MAX_DEPTH = 8;
const MAX_NODES = 128;
const MAX_TEXT = 32 * 1024;

// Covers common headers and labeled credentials, not arbitrary unlabeled secrets.
const tokenName = '(?:(?:[a-z0-9]+[-_.])*' +
  '(?:authorization|cookie|api[-_]?(?:key|secret)|(?:secret[-_]?)?access[-_]?key(?:[-_]?id)?|' +
  '(?:private|auth|subscription)[-_]?key|client[-_]?secret|' +
  '(?:api|access|auth|refresh|session|bot)?token|password|passwd))';
const sensitiveKey = new RegExp(`^${tokenName}$`, 'i');
const quoted = String.raw`(?:"(?:\\[\s\S]|[^"\\])*(?:"|\\?(?![\s\S]))|'[^']*(?:'|(?![\s\S])))`;
const label = String.raw`(?<![\w.-])(?:--)?${tokenName}(?:\\?["'])?[ \t]*`;
const shellWord = String.raw`(?:${quoted}|\\[\s\S]|[^ \t\r\n;,&"'<>|\\])+`;
// A colon label may introduce a multiword header value; '=' usually starts a shell word.
const labeledValue = new RegExp(
  String.raw`(${label}:[ \t]*)(${quoted}|[^\r\n]+(?:\r?\n[ \t]+[^\r\n]*)*)|` +
  String.raw`(${label}=[ \t]*)(${shellWord})`, 'gi',
);
const bearer = new RegExp(String.raw`\b(Bearer[ \t]+)(?:${quoted}|[a-z0-9._~+/=-]+)`, 'gi');
const telegramBotToken = /(?<!\d)\d{5,}:[a-z0-9_-]{25,}/gi;

function scrub(text) {
  return text
    .replace(bearer, `$1${REDACTED}`)
    .replace(telegramBotToken, REDACTED)
    .replace(labeledValue, (_, header, headerValue, assignment, assignmentValue) => {
      const value = headerValue ?? assignmentValue;
      const quote = value[0];
      const wrapped = value.length > 1 && (quote === '"' || quote === "'") && value.endsWith(quote);
      return `${header ?? assignment}${wrapped ? quote + REDACTED + quote : REDACTED}`;
    });
}

function safeText(text, budget) {
  if (budget.text === 0) return TRUNCATED;
  const clean = scrub(text); // Scrub before slicing so a cut cannot expose a credential prefix.
  const limit = Math.min(MAX_STRING, budget.text);
  const result = clean.length <= limit ? clean :
    clean.slice(0, Math.max(0, limit - TRUNCATED.length)).replace(/[\uD800-\uDBFF]$/, '') + TRUNCATED;
  budget.text = Math.max(0, budget.text - result.length);
  return result;
}

function sanitize(value, budget, depth = 0) {
  budget.nodes--;
  if (typeof value === 'string') return safeText(value, budget);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === null || typeof value !== 'object') return null;
  if (depth === MAX_DEPTH) return TRUNCATED;

  if (Array.isArray(value)) {
    const result = [];
    const name = Object.getOwnPropertyDescriptor(value, '0')?.value;
    const headerPair = value.length === 2 && typeof name === 'string' && sensitiveKey.test(name);
    for (let i = 0; i < value.length; i++) {
      if (budget.nodes === 0) { result.push(TRUNCATED); break; }
      const item = headerPair && i === 1 ? REDACTED : Object.getOwnPropertyDescriptor(value, i)?.value;
      result.push(sanitize(item, budget, depth + 1));
    }
    return result;
  }

  // A fresh plain data tree does not invoke event getters or toJSON hooks.
  const result = Object.create(null);
  for (const key of Object.keys(value)) {
    if (budget.nodes === 0 || budget.text === 0) { result[TRUNCATED] = true; break; }
    const field = sensitiveKey.test(key) ? REDACTED : Object.getOwnPropertyDescriptor(value, key)?.value;
    result[safeText(key, budget)] = sanitize(field, budget, depth + 1);
  }
  return result;
}

// dir is trusted caller configuration; the event controls only the record contents.
export async function appendShellTrace(dir, event) {
  if (typeof dir !== 'string' || dir.length === 0) throw new TypeError('Shell trace directory is required');
  const directory = resolve(dir);
  const line = JSON.stringify(sanitize(event, { nodes: MAX_NODES, text: MAX_TEXT })) + '\n';
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dirHandle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (((await dirHandle.stat()).mode & 0o7777) !== 0o700) await dirHandle.chmod(0o700);
    const file = await open(join(directory, 'shell-trace.jsonl'),
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('Shell trace must be a regular, unshared file');
      if ((stat.mode & 0o7777) !== 0o600) await file.chmod(0o600);
      await file.appendFile(line, 'utf8');
    } finally {
      await file.close();
    }
  } finally {
    await dirHandle.close();
  }
}
