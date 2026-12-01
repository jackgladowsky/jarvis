import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localMcpToolName } from './mcp-tool-names.mjs';
import { adapterFor, googleProfiles, profileForEndpoint, protectedGoogleHost } from './google-profiles.mjs';

const limit = 64 * 1024;
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const exaHost = 'mcp.exa.ai';
const exaEndpoint = `https://${exaHost}/mcp?tools=web_search_exa`;
const serverFields = new Set(['url', 'enabled', 'exposure', 'headers', 'toolExposure', 'adapter', 'oauth', 'serverUrl']);
const reservedNames = new Set(['prototype', ...Object.getOwnPropertyNames(Object.prototype).map(name => name.toLowerCase())]);
const transportHeaders = new Set(['host', 'connection', 'transfer-encoding', 'content-length', 'upgrade', 'te',
  'trailer', 'keep-alive', 'forwarded', 'mcp-session-id', 'mcp-protocol-version', 'mcp-method', 'mcp-name']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const withinHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const invalid = reason => new Error(`Invalid MCP configuration: ${reason}`);

async function ifPresent(lookup) {
  try { return await lookup(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function privateFile(stat, uid) {
  return stat.isFile() && stat.uid === uid && stat.nlink === 1n && (stat.mode & 0o7777n) === 0o600n && stat.size <= limit;
}

async function readPrivateConfig(path) {
  // Like the trace spill reader, anchor every lookup to a directory descriptor
  // on Linux. Never follow a symlink or reopen a checked absolute path.
  if (process.platform !== 'linux' || !process.geteuid || typeof path !== 'string' ||
      !path || path.endsWith('/') || path.includes('\0') || path.split('/').includes('..')) throw new Error();
  const uid = BigInt(process.geteuid());
  const parts = resolve(path).split('/').slice(1);
  const name = parts.pop();
  if (!name || path.split('/').at(-1) === '.') throw new Error();
  // A missing procfs is not a missing config.
  await (await open('/proc/self/fd', directoryFlags)).close();

  let parent = await open('/', directoryFlags);
  let file;
  try {
    for (const part of parts) {
      const next = await ifPresent(() => open(`/proc/self/fd/${parent.fd}/${part}`, directoryFlags));
      if (!next) return;
      const previous = parent;
      parent = next;
      await previous.close();
    }
    const entry = `/proc/self/fd/${parent.fd}/${name}`;
    const listed = await ifPresent(() => lstat(entry, { bigint: true }));
    if (!listed) return;
    const privateParent = async () => {
      const stat = await parent.stat({ bigint: true });
      return stat.uid === uid && (stat.mode & 0o077n) === 0n;
    };
    if (!await privateParent() || !privateFile(listed, uid)) throw new Error();
    file = await open(entry, fileFlags);
    const before = await file.stat({ bigint: true });
    if (!privateFile(before, uid) || before.dev !== listed.dev || before.ino !== listed.ino) throw new Error();

    // Bound the actual read, not just the size reported before opening.
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (BigInt(size) !== before.size || !privateFile(after, uid) || after.size !== before.size ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || !await privateParent()) throw new Error();
    return bytes.subarray(0, size);
  } finally {
    try { await file?.close(); }
    finally { await parent.close(); }
  }
}

function parseConfig(bytes) {
  let json, config;
  try {
    json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    config = JSON.parse(json);
  } catch { throw invalid('expected valid UTF-8 JSON'); }

  // Scan only valid JSON. JSON.parse alone silently accepts shadowed keys;
  // compare decoded property names so escapes cannot hide duplicates.
  const keys = [];
  for (const [token, key] of json.matchAll(/("(?:[^"\\]|\\.)*")[ \t\r\n]*:|"(?:[^"\\]|\\.)*"|[{}]/gs)) {
    if (key !== undefined) {
      const name = JSON.parse(key);
      const current = keys.at(-1);
      if (current.has(name)) throw invalid('duplicate JSON property');
      current.add(name);
    } else if (token === '{') keys.push(new Set());
    else if (token === '}') keys.pop();
  }
  return config;
}

function endpoint(raw, server, tools, enabled) {
  // Do not accept URL credentials, interpolation, escaping, fragments, or
  // arbitrary query data. The one public query option is an exact tools selector.
  const match = typeof raw === 'string' && raw.length <= 2048 &&
    /^https:\/\/([A-Za-z0-9.:[\]-]+)(\/[A-Za-z0-9._~/-]*)?(?:\?tools=([a-z0-9_,-]+))?$/.exec(raw);
  if (!match) throw invalid('expected a credential-free HTTPS endpoint');
  const [, , path = '', selector] = match;
  // An arbitrary opaque endpoint path cannot be classified offline; reject
  // explicit credential path components and recognizable inline tokens.
  const segments = path.split('/');
  const lastSegment = segments.findLastIndex(Boolean);
  if (segments.some((part, i) => part === '.' || part === '..' ||
      (i < lastSegment && /^(?:api[-_]?key|(?:(?:access|refresh|session|id)[-_]?)?token|password|bearer|secret)$/i.test(part)) ||
      /^(?:sk[-_]|gh[pousr]_|github_pat_|eyJ[A-Za-z0-9_-]+\.)/.test(part))) {
    throw invalid('expected a credential-free HTTPS endpoint');
  }
  if (selector !== undefined) {
    const selected = selector.split(',');
    if (new Set(selected).size !== selected.length || selected.some(tool => !localMcpToolName(server, tool) ||
        (enabled && !Object.hasOwn(tools, tool)))) throw invalid('expected an exact tools query selector');
  }
  try { return new URL(raw); }
  catch { throw invalid('expected a credential-free HTTPS endpoint'); }
}

function headersFor(headers, name, rawUrl) {
  if (headers === undefined) return {};
  if (!object(headers)) throw invalid('expected a headers object');
  const seen = new Set();
  const prefix = `JARVIS_MCP_${name.toUpperCase()}_`;
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(key) || seen.has(lower) || reservedNames.has(lower) ||
        transportHeaders.has(lower) || /^(?:proxy-|x-forwarded-)/.test(lower)) throw invalid('unsafe or duplicate header name');
    seen.add(lower);
    const ref = typeof value === 'string' && /^(?:Bearer )?\$\{([A-Z0-9_]{1,128})\}$/.exec(value)?.[1];
    if (ref && ref.startsWith(prefix) && /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(ref.slice(prefix.length))) continue;
    if (ref === 'EXA_API_KEY' && name === 'exa' && rawUrl === exaEndpoint) continue;
    throw invalid('headers must use a credential reference scoped to the server');
  }
  return headers;
}

function normalize(config) {
  if (!object(config) || Object.keys(config).length !== 1 || !Object.hasOwn(config, 'mcpServers') || !object(config.mcpServers)) {
    throw invalid('expected only an mcpServers object');
  }
  const enabledProfiles = new Set();
  return Object.entries(config.mcpServers).map(([name, server]) => {
    // Underscores in remote names are single separators. Server IDs use no
    // underscores so JARVIS_MCP_<SERVER>_ namespaces cannot overlap.
    if (!localMcpToolName(name, 'x') || !object(server) ||
        Object.keys(server).some(key => !serverFields.has(key))) throw invalid('unsafe server name or unsupported server field');
    if ('url' in server && 'serverUrl' in server) throw invalid('specify only one endpoint');
    const rawUrl = server.url ?? server.serverUrl;
    const profile = profileForEndpoint(rawUrl);
    if ('oauth' in server && (server.oauth !== 'google' || !profile || 'adapter' in server)) throw invalid('unsupported OAuth configuration');
    const { enabled = true, exposure, headers: rawHeaders, toolExposure,
      adapter = profile ? `${profile.id}-readonly` : 'standard' } = server;
    if (typeof enabled !== 'boolean' || exposure !== 'hidden' || (adapter !== 'standard' && !googleProfiles.some(p => adapter === adapterFor(p)))) {
      throw invalid('expected hidden exposure, a boolean enabled flag and a supported adapter');
    }
    if (!object(toolExposure)) throw invalid('expected an exact toolExposure allowlist');
    const tools = Object.entries(toolExposure);
    if ((enabled && tools.length === 0) || tools.some(([tool, mode]) => !localMcpToolName(name, tool) || !['direct', 'deferred'].includes(mode))) throw invalid('expected an exact toolExposure allowlist');

    const url = endpoint(rawUrl, name, toolExposure, enabled);
    const host = url.hostname.replace(/\.+$/, '');
    if ((name === 'exa' || withinHost(host, exaHost)) && rawUrl !== exaEndpoint) {
      throw invalid('Exa requires its exact search endpoint');
    }
    const headers = headersFor(rawHeaders, name, rawUrl);
    const reserved = googleProfiles.find(p => p.id === name);
    if (reserved && reserved !== profile) throw invalid(`${reserved.label} requires its read-only adapter`);
    if (adapter !== 'standard') {
      const policy = googleProfiles.find(p => adapter === adapterFor(p));
      if (rawUrl !== policy.endpoint || Object.keys(headers).length || tools.some(([tool]) => !Object.hasOwn(policy.operations, tool))) {
        throw invalid(`${policy.label} requires its exact endpoint, no headers, and its allowlisted tools`);
      }
      if (enabled && enabledProfiles.has(policy.id)) throw invalid(`only one enabled ${policy.label} entry is supported`);
      if (enabled) enabledProfiles.add(policy.id);
    } else if (protectedGoogleHost(host)) throw invalid('Google endpoint requires its read-only adapter');
    return { name, url: url.href, headers, toolExposure, enabled, adapter };
  });
}

export async function loadMcpConfig(path) {
  let bytes;
  try { bytes = await readPrivateConfig(path); }
  catch { throw invalid('expected a trusted owner-only 0600 regular file in a private directory within the size limit'); }
  return bytes === undefined ? [] : normalize(parseConfig(bytes));
}
