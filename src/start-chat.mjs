import { proactiveReviewRunner } from './tasks/proactive-review.mjs';
import { mailDigestRunner } from './tasks/mail-digest.mjs';
import { createBackgroundTasks, subagentRunner } from './tasks/background.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bot } from 'grammy';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { createRecentChatRestore, restoreLimit } from './memory/recent-chat.mjs';
import { createOwnerNotes } from './memory/owner-notes.mjs';
import { createSearchMemory } from './memory/search-memory.mjs';
import { catalog } from './skills/catalog.mjs';
import { createOwnerSkills } from './skills/owner-skills.mjs';
import { openRunSession } from './pi-session.mjs';
import { attachOwnerChat } from './telegram/telegram-chat.mjs';
import { attachStartupNotice, greeting } from './telegram/startup-notice.mjs';
import { selectNativeTools } from './native-tools.mjs';
import { loadMcpConfig } from './mcp/mcp-config.mjs';
import { createConfiguredMcpTools } from './mcp/configured-mcp.mjs';
import { createGoogleTools } from './mcp/google-mcp.mjs';
import { profileForEndpoint, selectedGoogleEntries } from './mcp/google-profiles.mjs';
import { createGoogleButtons } from './telegram/google-buttons.mjs';
import { createApprovalLane } from './telegram/approval-lane.mjs';
import { archiveSession } from './trace/archive-session.mjs';
import { createSessionTrace } from './trace/session-trace.mjs';
import { instrumentModelRuntime, subscribeSessionTrace, withStartupTrace } from './trace/model-trace.mjs';
import { createWebApprovals } from './web/approvals.mjs';
import { webSettings } from './web/chat-server.mjs';

async function main() {
  const transport = process.env.JARVIS_TRANSPORT ?? 'telegram';
  if (!['web','telegram'].includes(transport)) throw new Error('Unknown transport');
  const standalone = transport === 'web';
  const primarySettings = standalone ? webSettings(process.env) : undefined;
  if (standalone && !primarySettings?.tailscaleLogin) throw new Error('Web owner mode requires Tailscale identity');
  const historyId = process.env.JARVIS_HISTORY_BOT_ID === undefined ? 'local' : Number(process.env.JARVIS_HISTORY_BOT_ID);
  if (standalone && historyId !== 'local' && !(Number.isSafeInteger(historyId) && historyId > 0)) throw new Error('Invalid history namespace');
  const token = standalone ? undefined : process.env.TELEGRAM_BOT_TOKEN;
  const owner = Number(process.env.JARVIS_OWNER_ID);
  const provider = process.env.JARVIS_PROVIDER || 'openai';
  const modelId = process.env.JARVIS_MODEL;
  if ((!standalone && !token) || !Number.isSafeInteger(owner) || owner < 1 || !modelId) {
    console.error('Set TELEGRAM_BOT_TOKEN, JARVIS_OWNER_ID and JARVIS_MODEL (see README.md).');
    return 1;
  }
  let limit;
  try { limit = restoreLimit(process.env.JARVIS_RESTORE_MESSAGES); }
  catch { console.error('Set JARVIS_RESTORE_MESSAGES to an integer from 0 to 100.'); return 1; }
  process.umask(0o077);
  const dir = join(homedir(), '.jarvis');
  const agentDir = join(dir, 'pi');
  const cwd = join(dir, 'workspace');
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const modelRuntime = await ModelRuntime.create({ authPath: process.env.JARVIS_PI_AUTH_PATH || join(agentDir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(agentDir, 'catalog.json'), refreshOnCreate: false, allowModelNetwork: false });
  const model = modelRuntime.getModel(provider, modelId);
  if (!model) { console.error('Unknown model. Check the exact provider and model ID with Pi.'); return 1; }
  if (!(await modelRuntime.listCredentials()).some(c => c.providerId === provider && c.type === 'oauth')) {
    console.error('No OAuth login for this provider in the configured Pi credential store. See README.md.'); return 1;
  }
  const sessionManager = SessionManager.inMemory(cwd);
  const sessionId = sessionManager.getSessionId();
  const traceDir = join(dir, 'traces', 'sessions');
  const trace = createSessionTrace({ dir: traceDir, sessionId, chatId: standalone ? `web-${owner}-${historyId}` : owner });
  let memory, background;
  const record = async event => {
    try {
      await trace.record(event);
      background?.activity.observe(event);
      if (standalone && event.type === 'web.reply.stored') memory?.changed();
      if (event.type === 'telegram.delivery.outcome' && event.status === 'delivered' && event.kind === 'answer') memory?.changed();
    }
    catch (error) { console.error(`Trace write failed: session ${sessionId}, event ${event.type}`); throw error; }
  };
  let web;
  instrumentModelRuntime(modelRuntime, event => !standalone && event.surface === 'web' ? web?.record(event) : record(event));
  const tools = selectNativeTools({ mode: process.env.JARVIS_NATIVE_TOOLS, workspace: cwd, record });
  if (tools.length) {
    // Pi's 0600 long-output artifacts stay inside the readable workspace, not global /tmp.
    process.env.TMPDIR = cwd;
    console.log('Host Bash and file read selected for verified owner turns.');
  }
  let servers = [];
  try { servers = await loadMcpConfig(join(dir, 'mcp.json')); }
  catch { console.error('Invalid private mcp.json; configured MCP tools are disabled.'); }
  const bot = standalone ? undefined : new Bot(token);
  const googleEntries = selectedGoogleEntries(servers, process.env.JARVIS_GMAIL);
  const lane = googleEntries.length || process.env.JARVIS_WEB_ORIGIN ? createApprovalLane({ report: () => console.error('Telegram turn failed after approval; payload omitted.') }) : undefined;
  const approvals = standalone ? createWebApprovals({ owner, record }) : undefined;
  const buttons = !standalone && googleEntries.length ? createGoogleButtons({ bot, ownerId: owner, record }) : undefined;
  async function connectorTools(entries, unavailable) {
    const result = await createConfiguredMcpTools({ servers: entries.filter(s => s.adapter === 'standard' && s.enabled),
      env: process.env, record, onUnavailable: name => { unavailable.push(name); console.error(`Configured MCP unavailable: ${name}`); } });
    for (const entry of selectedGoogleEntries(entries, process.env.JARVIS_GMAIL)) {
      const p = profileForEndpoint(entry.url, entry.adapter);
      result.push(...createGoogleTools(entry, { dir: join(dir, p.store ?? p.id), clientDir: join(dir, p.clientStore ?? p.id), record,
        ask: req => standalone ? approvals.ask(req) : lane.waitForTap(() => buttons.ask(req)) }));
    }
    return result;
  }
  const skills = process.env.JARVIS_SKILLS === 'off' ? undefined : createOwnerSkills({ dir, ownerId: owner, record, ...(standalone && { ask: req => approvals.ask(req) }) });
  if (skills) tools.push(...skills.tools);
  if (process.env.JARVIS_SEARCH_MEMORY !== 'off') {
    memory = createSearchMemory({ dir, ownerId: owner, sessionId, record,
      ...(standalone && { webRecall: after => web.history.webRecall(after) }) });
    tools.push(memory.tool);
  }
  const ownerNotes = createOwnerNotes({ dir, ownerId: owner, record });
  tools.push(ownerNotes.tool);
  let searchForWorkers,mailForDigest,taskStore;
  const digestSearch = connectors => connectors.find(t=>t.jarvisCapability==='gmail' && t.name.endsWith('__search_threads'));
  const workerConfig={cwd,agentDir,modelRuntime,model,thinkingLevel:process.env.JARVIS_THINKING_LEVEL};
  const subagent=subagentRunner({config:workerConfig,getSearch:()=>searchForWorkers,record,
    repo:fileURLToPath(new URL('..',import.meta.url)),projectRoot:join(dir,`preview-projects-${owner}-${historyId}`),previewOrigin:primarySettings?.origin});
  const digest=mailDigestRunner({config:workerConfig,getMail:()=>mailForDigest,record});
  const review=proactiveReviewRunner({config:workerConfig,getMail:()=>mailForDigest,notes:ownerNotes,record,
    window:(from,to)=>web.history.reviewWindow(from,to),previous:id=>taskStore.lastReceipt(id)});
  const publicSearch = connectors => connectors.find(t => t.name === 'exa__web_search_exa' && t.jarvisCapability === 'public-web-search');
  background = standalone && process.env.JARVIS_BACKGROUND_TASKS !== 'off' ? createBackgroundTasks({ owner, record,
    run: (task,...rest) => (task.kind==='gmail_digest' ? digest : task.kind==='proactive_review' ? review : subagent)(task,...rest),
    deliver: publish => lane.run(publish, () => false),
  }) : undefined;
  if (background) tools.push(...background.tools);
  const open = (connectors, skillNames = []) => openRunSession({ cwd, agentDir, modelRuntime, model, tools: [...tools, ...connectors], sessionManager,
    skillNames, ownerNotes, thinkingLevel: process.env.JARVIS_THINKING_LEVEL });
  const initialConnectors = await connectorTools(servers, []);
  searchForWorkers = publicSearch(initialConnectors); mailForDigest=digestSearch(initialConnectors);
  let session = await open(initialConnectors);
  let unsubscribe = subscribeSessionTrace(session, record);
  await record({ type: 'session.start', role: 'system', provider: session.model.provider, model: session.model.id,
    thinkingLevel: session.thinkingLevel, activeTools: session.getActiveToolNames(),
    deferredCatalog: [...tools, ...initialConnectors].filter(t => t.exposure === 'deferred').map(t => t.name), systemPrompt: session.systemPrompt });
  console.log(`Session trace: ${sessionId}`);
  console.log(`Chat model: ${session.model.provider}/${session.model.id}, thinking=${session.thinkingLevel}`);
  if (standalone) {
    const { startWebChat } = await import('./web/web-chat.mjs');
    const stopped = Promise.withResolvers(), stopping = new AbortController();
    const stop = () => { stopping.abort(); stopped.resolve(); };
    try {
      web = await startWebChat({ dir, owner, botId: historyId, traceDir, lane, limit, settings: primarySettings,
        primary: { taskActivity:background?.activity, preview:id=>taskStore?.preview(id), get session() { return session; }, trace, record, approvals, async reload() {
          // Called only from the idle owner lane. Build a replacement against the same
          // authoritative conversation tree; never mutate the working registry in place.
          const library = skills ? await catalog(dir) : { skills: [], skipped: 0 };
          const names = library.skills.filter(s => !s.manual).map(s => s.name).sort();
          const unavailable = [];
          const connectors = await connectorTools(await loadMcpConfig(join(dir, 'mcp.json')), unavailable);
          const next = await open(connectors, names.slice(0, 64));
          try { await record({ type: 'workspace.reload', role: 'system', activeTools: next.getActiveToolNames(),
            deferredCatalog: connectors.filter(t => t.exposure === 'deferred').map(t => t.name), systemPrompt: next.systemPrompt }); }
          catch (e) { next.dispose(); throw e; }
          unsubscribe(); session.dispose(); session = next; searchForWorkers = publicSearch(connectors); mailForDigest=digestSearch(connectors); unsubscribe = subscribeSessionTrace(next, record);
          return `Reloaded SOUL.md and ${connectors.length} connector tools. ` + (skills ? `Found ${library.skills.length} valid skills` +
            (names.length ? ` (${names.slice(0, 12).join(', ')}${names.length > 12 ? ', …' : ''})` : '') + `; ${library.skipped} skipped.` : 'Skills are disabled.') +
            (unavailable.length ? ` Unavailable connectors: ${unavailable.join(', ')}.` : '');
        } } });
      memory?.start(historyId);
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      const runId = randomUUID();
      const notice = await withStartupTrace(runId, () => greeting(session, stopping.signal,
        'Service event, not an owner request. In one short line, tell Jack that JARVIS restarted and the private web workspace is online. No tools or invented diagnostics.'))
        .catch(() => ({ text: 'JARVIS restarted. The web workspace is online.' }));
      if (!stopping.signal.aborted) {
        const row = web.history.append({ role: 'assistant', surface: 'web', text: notice.text, runId });
        await record({ type: 'web.startup.stored', surface: 'web', role: 'system', runId, historyId: row.id });
        if (background) { taskStore=web.history.openTasks(); background.start(taskStore); }
        web.markReady();
      }
      console.log('Owner web workspace ready; Telegram is disabled.');
      await stopped.promise;
    } finally {
      process.off('SIGINT', stop); process.off('SIGTERM', stop);
      approvals.close(); web?.stop(); await background?.close(); await lane.drain(); await memory?.close(); await skills?.close(); await web?.close();
      unsubscribe(); session.dispose(); await modelRuntime.settleCredentialWrites();
      await record({ type: 'session.end', role: 'system', surface: 'web' }); await trace.flush();
      await archiveSession(join(traceDir, sessionId)).catch(() => console.error('Web trace archival incomplete.'));
    }
    return 0;
  }
  try {
    const settings = webSettings(process.env);
    if (settings) {
      await bot.init();
      const { startWebChat } = await import('./web/web-chat.mjs');
      web = await startWebChat({ dir, owner, botId: bot.botInfo.id, api: bot.api, cwd, agentDir, modelRuntime, model,
        thinkingLevel: process.env.JARVIS_THINKING_LEVEL, traceDir, lane, limit, settings });
      console.log(settings.tailscaleLogin ? 'Private web chat listening on owner-only socket for Tailscale Serve.' : 'Private web chat listening on loopback port 18765.');
    }
  } catch { console.error('Private web chat unavailable. Check web settings, the frontend build and listener. Continuing with Telegram.'); }
  const restore = createRecentChatRestore({ root: traceDir, ownerId: owner, session, limit, record });
  attachOwnerChat(bot, owner, session, { record, lane, append: web?.history.append,
    restore: web ? web.history.sync('telegram', session, limit, record, restore) : restore });
  attachStartupNotice(bot, owner, session, record, { onSettled: () => web?.markReady(), append: web?.history.append });
  bot.catch(() => console.error('Telegram update failed; message and credentials omitted.'));
  const stop = () => { web?.stop(); buttons?.close(); if (bot.isRunning()) void bot.stop().catch(() => {}); void session.abort().catch(() => {}); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    await bot.start({ allowed_updates: googleEntries.length ? ['message', 'callback_query'] : ['message'], onStart: info => { memory?.start(info.id); console.log('JARVIS v1 is polling for owner DMs.'); } });
  } finally {
    buttons?.close();
    web?.stop();
    if (lane) { await session.abort().catch(() => {}); await lane.drain(); }
    await web?.close().catch(() => console.error('Private web chat shutdown was incomplete.'));
    await memory?.close(); await skills?.close();
    unsubscribe(); session.dispose(); await modelRuntime.settleCredentialWrites();
    await record({ type: 'session.end', role: 'system' });
    await trace.flush();
    await archiveSession(join(traceDir, sessionId)).catch(() => console.error('Telegram trace archival incomplete.'));
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
  }
  return 0;
}

try { process.exitCode = await main(); }
catch { console.error('Chat startup failed. Check private transport settings, listener, model login and connector availability.'); process.exitCode = 1; }
