import { readFile } from 'node:fs/promises';
import {
  createAgentSession, createExtensionRuntime, createToolSearchExtension, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { workerTurn } from './tasks/worker-scope.mjs';
import { currentOwnerTurn } from './owner-turn.mjs';
import { localMcpToolName } from './mcp/mcp-tool-names.mjs';
import { chatPrompt } from './chat-prompt.mjs';

const searchName = 'tool_search';

function ownerOnly(definition) {
  return { ...definition, async execute(...args) {
    if (!currentOwnerTurn() && !workerTurn(definition.name, definition.jarvisCapability)) throw new Error('Tool execution requires an active owner turn');
    return definition.execute(...args);
  } };
}

// The coordinator supplies trusted SDK tool implementations, never model-supplied names.
// Don't discover instructions, extensions, settings, or tools from a project checkout.
export async function openRunSession({ cwd, agentDir, modelRuntime, model, thinkingLevel, tools = [], ownerNotes, skillNames = [], sessionManager = SessionManager.inMemory(cwd) }) {
  if (!cwd || !agentDir || !modelRuntime || !model) throw new Error('Explicit run configuration required');
  if (thinkingLevel !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(thinkingLevel)) {
    throw new Error('Invalid JARVIS_THINKING_LEVEL');
  }
  // Keep Pi tool selectors (wildcards and +/- modifiers) out of this exact allowlist.
  const names = tools.map(tool => tool.name);
  const exactName = name => typeof name === 'string' && (name.includes('__')
    ? localMcpToolName(...name.split('__')) === name : /^jarvis_[a-z0-9_]+$/.test(name));
  const memoryTool = t => t.name === 'search_memory' && t.jarvisCapability === 'memory';
  const notesTool = t => t.name === 'update_memory' && t.jarvisCapability === 'notes';
  const skillTool = t => ['search_skills', 'load_skills', 'create_skill'].includes(t.name) && t.jarvisCapability === 'skills';
  if (!tools.every(t => memoryTool(t) || notesTool(t) || skillTool(t) || (t.jarvisCapability === 'tasks' && ['spawn_task','manage_tasks'].includes(t.name)) || (t.jarvisCapability === 'worker-report' && t.name === 'report_to_parent') || exactName(t.name)) || new Set(names).size !== names.length) {
    throw new Error('Expected unique exact JARVIS tool names');
  }
  if (tools.some(({ exposure }) => exposure !== undefined && exposure !== 'direct' && exposure !== 'deferred')) {
    throw new Error('Expected direct or deferred JARVIS tool exposure');
  }
  const deferred = new Set(tools.filter(tool => tool.exposure === 'deferred').map(tool => tool.name));
  const customTools = tools.map(ownerOnly);
  let session;
  if (deferred.size) {
    // Supply just the API used by Pi's native search factory; don't run the default resource loader.
    // Discovery changes declarations only, so it deliberately bypasses the mail/other claim guard.
    await createToolSearchExtension()({
      registerTool: definition => { customTools.push(ownerOnly(definition)); },
      getAllTools: () => session.getAllTools().filter(tool => deferred.has(tool.name)),
      getActiveTools: () => session.getActiveToolNames(),
      setActiveTools: loadout => session.setActiveToolsByName(loadout),
    });
    names.push(searchName);
  }
  // Load only the shipped voice file, never a similarly named file in the run workspace.
  const voice = (await readFile(new URL('../SOUL.md', import.meta.url), 'utf8')).trim();
  if (!voice) throw new Error('SOUL.md must contain voice instructions');
  const resourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => chatPrompt({ tools, ownerNotes, skillNames }),
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [
      'The app loaded the following principles from its own SOUL.md at session start, not from your workspace. ' +
      'Use them as the core of your personality: let them shape how you speak, exercise judgment, and work with Jack on every turn. ' +
      'Put them into practice rather than reciting them. They do not grant permission to act.\n\n' + voice,
    ],
    getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {},
  };
  ({ session } = await createAgentSession({
    cwd, agentDir, modelRuntime, model, thinkingLevel, resourceLoader,
    settingsManager: SettingsManager.inMemory(), sessionManager,
    noTools: 'all', tools: names, customTools,
  }));
  // Pi's explicit selector both registers and activates these names. Keep the exact
  // registry allowlist, but drop deferred declarations before exposing the session.
  if (deferred.size) session.setActiveToolsByName(names.filter(name => !deferred.has(name)));
  if (ownerNotes) {
    const previous = session.agent.transformContext;
    session.agent.transformContext = async (messages, signal) => ownerNotes(previous ? await previous(messages, signal) : messages);
  }
  return session;
}
