import {
  createAgentSession, createExtensionRuntime, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';

// The coordinator supplies trusted SDK tool implementations, never model-supplied names.
// Don't discover instructions, extensions, settings, or tools from a project checkout.
export async function openRunSession({ cwd, agentDir, modelRuntime, model, tools = [] }) {
  if (!cwd || !agentDir || !modelRuntime || !model) throw new Error('Explicit run configuration required');
  // Keep Pi tool selectors (wildcards and +/- modifiers) out of this exact allowlist.
  const names = tools.map(tool => tool.name);
  if (names.some(name => !/^jarvis_[a-z0-9_]+$/.test(name)) || new Set(names).size !== names.length) {
    throw new Error('Expected unique exact JARVIS tool names');
  }
  const resourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => 'You are JARVIS. Use only the capabilities provided for this assignment.',
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {},
  };
  const { session } = await createAgentSession({
    cwd, agentDir, modelRuntime, model, resourceLoader,
    settingsManager: SettingsManager.inMemory(), sessionManager: SessionManager.inMemory(cwd),
    noTools: 'all', tools: names, customTools: tools,
  });
  return session;
}
