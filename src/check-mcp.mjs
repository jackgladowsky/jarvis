// Operator check: no model calls, no tools/call and no mailbox access. Do not print config/credentials.
import { join } from 'node:path';
import { homedir } from 'node:os';
import { loadMcpConfig } from './mcp/mcp-config.mjs';
import { createConfiguredMcpTools } from './mcp/configured-mcp.mjs';
import { selectedGoogleEntries } from './mcp/google-profiles.mjs';
import { createGoogleTools } from './mcp/google-mcp.mjs';

try {
  const servers = await loadMcpConfig(join(homedir(), '.jarvis', 'mcp.json'));
  const standard = servers.filter(s => s.enabled && s.adapter === 'standard');
  const unavailable = new Set();
  const tools = await createConfiguredMcpTools({ servers: standard, env: process.env,
    onUnavailable: name => unavailable.add(name), record: () => { throw new Error('Read-only configuration check'); } });
  for (const tool of tools) console.log(`${tool.name}: ${tool.exposure ?? 'direct'}`);
  for (const name of unavailable) console.error(`${name}: tool discovery incomplete or unavailable`);
  const expected = standard.reduce((count, server) => count + Object.keys(server.toolExposure).length, 0);
  if (unavailable.size || tools.length !== expected) process.exitCode = 1;
  for (const tool of selectedGoogleEntries(servers, process.env.JARVIS_GMAIL).flatMap(entry => createGoogleTools(entry, {}))) {
    console.log(`${tool.name}: ${tool.exposure} (protected adapter; not invoked)`);
  }
  if (!servers.some(s => s.enabled)) console.log('No enabled MCP servers.');
} catch { console.error('MCP configuration check failed (details omitted).'); process.exitCode = 1; }
