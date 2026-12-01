// Keep remote spellings verbatim. Mapping '-' to '_' would allow a different
// server operation to satisfy the owner's exact allowlist.
const reserved = new Set(['prototype', ...Object.getOwnPropertyNames(Object.prototype).map(n => n.toLowerCase())]);
export const isRemoteToolName = name => typeof name === 'string' && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(name) && !reserved.has(name);

export function isLocalMcpToolName(name) {
  const parts = name.split('__');
  return name.length <= 64 && parts.length === 3 && parts[0] === 'jarvis_mcp' &&
    /^[a-z0-9]+$/.test(parts[1]) && !reserved.has(parts[1]) && isRemoteToolName(parts[2]);
}
