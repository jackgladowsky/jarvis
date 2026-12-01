import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answer } from '../chat-answer.mjs';
import { openSharedChat } from '../memory/shared-chat.mjs';
import { readRecentTelegram } from '../memory/recent-chat.mjs';
import { openRunSession } from '../pi-session.mjs';
import { traceMessageLink, subscribeSessionTrace, withWebTrace } from '../trace/model-trace.mjs';
import { archiveSession } from '../trace/archive-session.mjs';
import { createSessionTrace } from '../trace/session-trace.mjs';
import { createWebServer } from './chat-server.mjs';
import { createWebMirror } from '../telegram/web-mirror.mjs';

export function webTurn({ lane, session, append, sync, record, mirror }) {
  return (text, emit) => lane.run(async () => {
    const runId = randomUUID();
    const link = { runId, surface: 'web' };
    const audit = e => record({ ...link, ...e }).catch(() => {});
    // Send alongside inference; preserve transcript order and settle before the
    // next turn. A transport failure must not discard a completed web reply.
    let deliveries = Promise.resolve(), unconfirmed = false, promptMessageId;
    const copy = message => {
      deliveries = deliveries.then(async () => {
        if (message.role === 'user') promptMessageId = await mirror?.(message);
        else await mirror?.(message, promptMessageId);
      }).catch(() => { unconfirmed = true; });
    };
    try {
      await sync();
      const message = append({ ...link, role: 'user', text });
      await audit({ type: 'web.inbound', role: 'user', text });
      emit('accepted', { message });
      copy(message);
      const unsubscribe = session.subscribe(event => {
        const delta = event.type === 'message_update' && event.assistantMessageEvent;
        if (delta?.type === 'text_delta' && delta.delta) emit('delta', { text: delta.delta });
      });
      const timer = setTimeout(() => void session.abort().catch(() => {}), 120_000).unref();
      let result, activity;
      try { result = await withWebTrace(runId, () => answer(session, text, snapshot => { activity = snapshot; })); }
      finally { clearTimeout(timer); unsubscribe(); }
      const modelLink = traceMessageLink(session.messages.at(-1));
      await audit({ type: 'model.answer', role: 'assistant', ...modelLink, status: 'ok', text: result });
      const reply = append({ ...link, role: 'assistant', text: result, activity });
      // The browser may disconnect while Pi runs. A stored result is not a
      // delivery receipt; it is visible the next time history is opened.
      await audit({ type: 'web.reply.stored', role: 'assistant', ...modelLink, historyId: reply.id });
      emit('done', { message: reply });
      copy(reply);
    } catch {
      await audit({ type: 'web.turn.error', status: 'error' });
      emit('error', { error: 'JARVIS couldn’t complete that reply. Try again.' });
    }
    await deliveries;
    if (unconfirmed) emit('warning', { error: 'Saved on the web. Telegram delivery wasn’t confirmed; don’t resend just to sync.' });
    return true;
  }, () => false);
}

export async function startWebChat({ dir, owner, botId, api, cwd, agentDir, modelRuntime, model, thinkingLevel, traceDir, lane, limit, settings }) {
  const storage = join(dir, 'conversation');
  await mkdir(storage, { recursive: true, mode: 0o700 });
  const history = openSharedChat(join(storage, `${owner}-${botId}.sqlite`));
  let session, unsubscribe, trace, server;
  let ready = false;
  try {
    // A separate Pi context prevents web from receiving Telegram's raw tool
    // outputs. Only the text transcript crosses interfaces; no owner scope is granted.
    session = await openRunSession({ cwd, agentDir, modelRuntime, model, thinkingLevel, tools: [] });
    trace = createSessionTrace({ dir: traceDir, sessionId: session.sessionId, chatId: `web-${owner}-${botId}` });
    const { record } = trace;
    unsubscribe = subscribeSessionTrace(session, record);
    await record({ type: 'session.start', role: 'system', surface: 'web', provider: model.provider, model: model.id,
      thinkingLevel: session.thinkingLevel, activeTools: [], systemPrompt: session.systemPrompt });
    const dist = await realpath(fileURLToPath(new URL('../../dist/web/', import.meta.url)));
    await history.seed(async () => {
      const { messages, incomplete } = await readRecentTelegram({ root: traceDir, ownerId: owner, botId,
        limit: 100, include: kind => kind === 'message' || kind === 'answer' });
      if (incomplete) console.error('Some previous Telegram history could not be imported.');
      return messages;
    }).catch(() => console.error('Previous Telegram history could not be imported.'));
    server = await createWebServer({ ...settings, dist, history: history.recent, subscribe: history.subscribe, ready: () => ready,
      run: webTurn({ lane, session, append: history.append, sync: history.sync('web', session, limit, record), record,
        mirror: createWebMirror({ api, owner, botId, record }) }) });
    let listen = { host: '127.0.0.1', port: 18765 };
    if (settings.tailscaleLogin) {
      // Only tailscaled (root) and the service owner may reach this listener.
      const parent = await lstat(dir);
      if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o077)) throw new Error('Private socket directory required');
      listen = { path: join(dir, 'web.sock') };
    }
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listen, () => { server.off('error', reject); resolve(); });
    });
    server.on('error', () => console.error('JARVIS web listener reported an error.'));
    return { record, history,
      markReady() { ready = true; },
      stop() { ready = false; server.close(); server.closeAllConnections(); void session.abort().catch(() => {}); },
      async close() {
        this.stop();
        await lane.drain();
        unsubscribe(); session.dispose(); history.close();
        await record({ type: 'session.end', role: 'system', surface: 'web' });
        await trace.flush();
        await archiveSession(join(traceDir, session.sessionId)).catch(() => console.error('Web trace archival incomplete.'));
      },
    };
  } catch (error) {
    if (server?.listening) server.close();
    unsubscribe?.(); session?.dispose(); history.close();
    throw error;
  }
}
