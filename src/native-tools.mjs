import { createBashToolDefinition, createReadToolDefinition } from '@earendil-works/pi-coding-agent';
import { guardTool } from './turn-tools.mjs';

export function selectNativeTools({ mode, workspace, record }) {
  if (mode !== 'host' || process.getuid?.() === 0) return [];
  const bash = createBashToolDefinition(workspace, {
    shellPath: '/bin/bash', exposeSessionEnvironment: false,
    // Don't pass bot tokens into child environments. This is not a filesystem sandbox.
    spawnHook: ({ command, cwd }) => ({ command, cwd, env: Object.fromEntries(
      ['HOME', 'PATH', 'USER', 'LANG', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
        .filter(key => process.env[key]).map(key => [key, process.env[key]]),
    ) }),
  });
  return [bash, createReadToolDefinition(workspace)].map(tool => guardTool({ ...tool, name: `jarvis_${tool.name}` }, record));
}
