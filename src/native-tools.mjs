import { createBashToolDefinition, createReadToolDefinition } from '@earendil-works/pi-coding-agent';
import { guardTool } from './turn-tools.mjs';
import { serverHealth } from './tasks/server-health.mjs';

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
  const tools = [bash, createReadToolDefinition(workspace)].map(tool => guardTool({ ...tool, name: `jarvis_${tool.name}` }, record));
  tools.push(guardTool({name:'jarvis_server_health', label:'Check server health',
    description:'Read load, RAM, disk space and mount status for /, /srv and /mnt/storage, and JARVIS and gateway service states. No arguments; compatible with private history search.',
    parameters:{type:'object',properties:{},additionalProperties:false},
    async execute(_id,args,signal) {
      if(!args || Object.keys(args).length) throw Error('Server health takes no arguments');
      const data=await serverHealth(signal ?? new AbortController().signal);
      return {content:[{type:'text',text:JSON.stringify(data)}],details:{}};
    }},record,{capability:'server-health'}));
  return tools;
}
