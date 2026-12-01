// Keep remote spellings verbatim. Mapping '-' to '_' would allow a different
// server operation to satisfy the owner's exact allowlist.
const reserved = new Set(['prototype', ...Object.getOwnPropertyNames(Object.prototype).map(n => n.toLowerCase())]);

export function localMcpToolName(server, tool) {
  if (typeof server !== 'string' || !/^[a-z0-9]+$/.test(server) || reserved.has(server) ||
      typeof tool !== 'string' || !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(tool) || reserved.has(tool)) return undefined;
  const name = `${server}__${tool}`;
  return name.length <= 64 ? name : undefined;
}
