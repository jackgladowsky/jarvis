import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TaskDrawer, type TaskRow } from './task-drawer';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Entries, FindMessage, Fold, Icon, RichText } from './conversation';
import type { Message } from './conversation';
import { Dashboard } from './dashboard';
import { Composer } from './composer';
import './dashboard.css';
import mark from './mark.svg?no-inline';
import './style.css';

import { currentPage, navigate, PageLink, type Page } from './routes';

const permissionTitle: Record<string, string> = { create_skill: 'Save this new skill?', create_event: 'Create calendar event?', update_event: 'Move calendar event?', delete_event: 'Delete calendar event?', get_thread: 'Read Gmail thread?', search_threads: 'Search Gmail?', list_events: 'List primary calendar events?', search_events: 'Search primary calendar?' };
const choiceLabels = { ALLOW_ONCE: 'Allow once', DENY_ONCE: 'Deny', ALLOW_TOOL_ALWAYS: 'Always allow this tool' };
type Choice = keyof typeof choiceLabels;
type Approval = { id: string; name: string; target: string; expiresAt: number; write?: boolean; local?: boolean; choices: Choice[] };
type StreamEvent = { type: 'accepted' | 'done'; message: Message } | { type: 'delta'; text: string } | { type: 'error' | 'warning'; error: string };
const request = (name: string, payload?: unknown) => fetch(`/jarvis/api/${name}`, payload === undefined ? undefined : {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
});
async function requireOk(res: Response) {
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Couldn’t reach Jarvis.');
  return res;
}

function displayMessage(message: Message & { runId?: string }): Message {
  const taskId = message.role === 'assistant' && /^task:(\d+):/.exec(message.runId ?? '')?.[1];
  if (!taskId) return message;
  const heading = `Task #${taskId} · done\n\n`;
  return message.text.startsWith(heading) ? { ...message, text: message.text.slice(heading.length) } : message;
}

function WorkspaceHeader({ page }: { page: Page }) {
  return <header className="workspace-mast"><nav className="workspace-nav" aria-label="Workspace">
    <span className="workspace-brand"><img src={mark} alt="" width="22" height="22" /><span>JARVIS</span></span>
    <PageLink to="dashboard" aria-current={page === 'dashboard' ? 'page' : undefined}>Dashboard</PageLink>
    <PageLink to="chat" aria-current={page === 'chat' ? 'page' : undefined}>Chat</PageLink>
  </nav></header>;
}

function App() {
  const [page, setPage] = useState(currentPage);
  useEffect(() => {
    const sync = () => { setPage(currentPage()); setFinding(false); };
    const events = ['hashchange', 'popstate', 'workspace-navigation'];
    events.forEach(event => window.addEventListener(event, sync));
    return () => events.forEach(event => window.removeEventListener(event, sync));
  }, []);
  useEffect(() => { document.title = `${page === 'chat' ? 'Chat' : 'Dashboard'} · JARVIS`; }, [page]);
  const [view, setView] = useState<'loading' | 'locked' | 'chat' | 'unavailable' | 'denied'>('loading');
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [tasksStale, setTasksStale] = useState(false);
  const [tailnet, setTailnet] = useState(false);
  const [rows, setMessages] = useState<Message[]>([]);
  const messages = useMemo(() => rows.map(displayMessage), [rows]);
  const taskPosts = useMemo(() => {
    const posts = new Map<string,number>();
    for (const m of rows) {
      const id = m.role === 'assistant' && /^task:(\d+):/.exec(m.runId ?? '')?.[1];
      const heading = id && /^Task #(\d+) · (blocked|failed|done)\n\n/.exec(m.text);
      if (heading && heading[1] === id) posts.set(`${id}:${heading[2]}`,m.id);
    }
    return posts;
  },[rows]);
  const [target, setTarget] = useState<Message | null>(null);
  const [cards, setCards] = useState<Approval[]>([]);
  const [deciding, setDeciding] = useState('');
  const [draft, setDraft] = useState('');
  const [passcode, setPasscode] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const visibleReply = useDeferredValue(reply);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const selectReply = useCallback((m: Message) => { setTarget(m); composer.current?.focus(); }, []);
  const streaming = useRef(false);
  const pin = useRef(true);
  const remember = (message: Message) => setMessages(previous => previous.some(m => m.id === message.id) ? previous : [...previous, message]);
  async function load() {
    const res = await request('history');
    if (res.status === 401) { setMessages([]); setView('locked'); return; }
    if (res.status === 403) { setMessages([]); setView('denied'); return; }
    const result = await (await requireOk(res)).json();
    setTailnet(result.auth === 'tailscale');
    if (!streaming.current) setMessages(result.messages);
    setView('chat');
  }
  function connect() { void load().catch(() => setView('unavailable')); }
  useEffect(connect, []);
  useEffect(() => {
    if (view !== 'chat') { setTasks(null); setTasksStale(false); setCards([]); setTarget(null); return; }
    let active = true;
    const events = new EventSource('/jarvis/api/events');
    const lock = () => { if (active) { events.close(); setMessages([]); setView('locked'); } };
    events.addEventListener('task-activity', e => {
      if (active) { setTasks(JSON.parse(e.data)); setTasksStale(false); }
    });
    events.addEventListener('approvals', e => {
      if (active) setCards((JSON.parse(e.data) as Approval[]).filter(c => Number.isFinite(c.expiresAt) && c.expiresAt > Date.now()));
    });
    events.addEventListener('snapshot', e => {
      if (!active) return;
      setMessages(JSON.parse(e.data));
    });
    events.addEventListener('row', e => {
      if (!active) return;
      const message: Message = JSON.parse(e.data);
      setMessages(old => old.some(m => m.id === message.id) ? old : [...old, message].slice(-100));
    });
    events.addEventListener('locked', lock);
    events.onerror = () => {
      setTasksStale(true); setCards([]);
      if (active) void request('history').then(r => { if (!active) return; if (r.status === 401) lock(); else if (r.status === 403) { events.close(); setMessages([]); setView('denied'); } }).catch(() => {});
    };
    return () => { active = false; events.close(); };
  }, [view]);
  // Expiry is not an owner decision. Remove stale UI even if the stream stalls
  // or a sleeping tab misses the removal. Only the server can release the turn.
  useEffect(() => {
    if (!cards.length) return;
    const prune = () => setCards(current => {
      const fresh = current.filter(c => c.expiresAt > Date.now());
      return fresh.length === current.length ? current : fresh;
    });
    const timer = window.setTimeout(prune, Math.max(0, Math.min(...cards.map(c => c.expiresAt)) - Date.now()));
    document.addEventListener('visibilitychange', prune);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', prune); };
  }, [cards]);
  async function decide(id: string, choice: Choice, writeShown?: boolean | 'create_skill') {
    if (deciding) return;
    setDeciding(id); setError('');
    try {
      const res = await request('approval', { id, choice, writeShown });
      if (res.ok || res.status === 409) setCards(old => old.filter(c => c.id !== id));
      await requireOk(res);
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t record that decision.'); }
    finally { setDeciding(''); }
  }
  useLayoutEffect(() => { if (page === 'chat' && pin.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [messages, pending, visibleReply, view, page]);
  useEffect(() => {
    if (view !== 'chat' || page !== 'chat') return;
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.isComposing) { e.preventDefault(); setFinding(v => !v); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [view, page]);
  function locate(id: number) {
    setFinding(false); pin.current = false;
    requestAnimationFrame(() => {
      const entry = document.getElementById(`message-${id}`);
      entry?.focus({ preventScroll: true }); entry?.scrollIntoView({ block: 'center' });
    });
  }
  function latest() { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; pin.current = true; setAway(false); composer.current?.focus({ preventScroll: true }); }
  async function login(event: FormEvent) {
    event.preventDefault(); if (authBusy) return;
    setAuthBusy(true); setError('');
    try { await requireOk(await request('login', { passcode })); setPasscode(''); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t sign in.'); }
    finally { setAuthBusy(false); }
  }
  async function logout() {
    try { await requireOk(await request('logout', {})); setMessages([]); setDraft(''); setError(''); setView('locked'); }
    catch { setError('Couldn’t sign out. Try again.'); }
  }
  async function send(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || streaming.current) return;
    if (page === 'dashboard') navigate('chat');
    streaming.current = true; setBusy(true); pin.current = true; setAway(false);
    setDraft(''); setPending(text); setReply(''); setAnswered(false); setError('');
    let accepted = false, completed = false;
    try {
      const res = await request('chat', { text, ...(target && { replyTo: target.id }) });
      if (res.status === 401) { setMessages([]); setView('locked'); throw new Error('Your session expired. Sign in to continue.'); }
      if (res.status === 403) { setMessages([]); setView('denied'); throw new Error('Owner access required.'); }
      const reader = (await requireOk(res)).body?.pipeThrough(new TextDecoderStream()).getReader();
      if (!reader) throw new Error('No response from Jarvis.');
      let buffer = '';
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += chunk.value;
          for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            if (!line) continue;
            const item = JSON.parse(line) as StreamEvent;
            if (item.type === 'accepted') { setPending(null); setTarget(old => old?.id === target?.id ? null : old); remember(item.message); accepted = true; }
            else if (item.type === 'delta') setReply(old => old + item.text);
            else if (item.type === 'done') { remember(item.message); setReply(''); setAnswered(true); completed = true; }
            else if (item.type === 'warning') setError(item.error);
            else if (item.type === 'error') throw new Error(item.error);
          }
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      if (!completed) throw new Error('The connection dropped. Check the conversation before resending.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t send your message.');
      if (!accepted) setDraft(current => current || text);
    } finally { setPending(null); setReply(''); streaming.current = false; setBusy(false); }
  }

  const empty = !messages.length && pending === null && !busy;
  const replyPreview = target && <div className="reply-preview"><span>Reply to {target.role === 'user' ? 'you' : 'Jarvis'} · {target.text.slice(0, 120)}</span><button aria-label="Cancel reply" onClick={() => setTarget(null)}><Icon name="close" /></button></div>;
  const feedPrefix = draft ? `${draft}\n\n` : 'Summarize this article: ';
  function askAbout(url: string) {
    if (feedPrefix.length + url.length > 4000) return;
    setDraft(feedPrefix + url); navigate('chat');
  }
  const composerProps = { draft, busy, onChange: setDraft, onSubmit: send };
  return <div className="workspace">
    <WorkspaceHeader page={page} />
    {view === 'chat' && page === 'chat' && tasks && <TaskDrawer rows={tasks} stale={tasksStale} posts={taskPosts} onLocate={locate} />}
    {view !== 'chat' ? <main className="gate"><section className="gate-inner"><Fold />
      {view === 'loading' ? <p role="status">Connecting…</p> : view === 'locked' ? <form onSubmit={login}><h1>Workspace access</h1><label htmlFor="passcode">Passcode</label><input autoFocus id="passcode" type="password" autoComplete="current-password" required value={passcode} onChange={e => setPasscode(e.target.value)} />
        {error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={authBusy || !passcode}>{authBusy ? 'Opening…' : 'Open workspace'}</button></form>
        : <><h1>{view === 'denied' ? 'Owner access only' : 'Connection lost'}</h1><p>{view === 'denied' ? 'Connect with your owner Tailscale account to open this workspace.' : 'Check your connection and try again.'}</p><button className="primary" onClick={connect}>Try again</button></>}
    </section></main> : <>
      {page === 'dashboard' && <Dashboard busy={busy} approvals={cards.length} onAsk={askAbout} remaining={4000 - feedPrefix.length}>
        {replyPreview}<Composer {...composerProps} />
      </Dashboard>}
      <main hidden={page !== 'chat'} className="chat" aria-label="Chat">
      <div className="scroll" ref={scroll} onScroll={e => { if (page !== 'chat') return; const el = e.currentTarget; pin.current = el.scrollHeight - el.scrollTop - el.clientHeight < 85; setAway(!pin.current); }}>
        {empty ? <section className="empty"><div className="empty-rule" /><h2>Start a conversation.</h2></section>
        : <div className="thread" role="log" aria-label="Conversation messages" aria-live="off"><Entries messages={messages} onReply={selectReply} />
          {pending !== null && <article className="message user" aria-label="You"><div className="message-text">{pending}</div></article>}
          {busy && !answered && <article className="message assistant" aria-label="Jarvis">{visibleReply ? <div className="message-text streaming"><RichText text={visibleReply} /></div> : <div className="waiting" role="status"><i /><i /><i /><span>{pending !== null ? 'Sending' : 'Thinking'}</span></div>}</article>}
        </div>}
      </div>
      <div className="dock-wrap"><div className="dock">{away && <button className="latest" type="button" onClick={latest}><Icon name="down" /> Latest messages</button>}{error && <p className="error" role="alert">{error}</p>}
        {cards.map(card => <section className="permission" aria-label={card.name === 'create_skill' ? 'Skill permission' : 'Google permission'} key={card.id}><strong>{permissionTitle[card.name] ?? card.name}</strong><p><code dir="auto">{card.target}</code></p>
          <small>{card.name === 'create_skill' ? 'Saves this Markdown in your private skill library. Does not run it or replace an existing skill.' : card.write ? `${card.local ? 'JARVIS confirmation' : 'Google approval'} · Changes the calendar; guests may be notified` : 'Read-only'} · {card.choices.includes('ALLOW_TOOL_ALWAYS') ? 'Always allow applies to future uses of this Google tool.' : 'This decision applies to this request.'}</small>
          <small>Closes automatically at {new Date(card.expiresAt).toLocaleTimeString()} if you don’t choose.</small>
          <div>{card.choices.map(c => <button disabled={!!deciding} type="button" key={c} onClick={() => void decide(card.id, c, card.name === 'create_skill' ? 'create_skill' : card.write)}>{card.name === 'create_skill' && c === 'ALLOW_ONCE' ? 'Save skill' : choiceLabels[c]}</button>)}</div></section>)}
        {replyPreview}<Composer {...composerProps} inputRef={composer} />
        <div className="chat-tools">
          <button className="find-button" type="button" aria-label="Find a message" onClick={() => setFinding(true)}><Icon name="search" /><span>Find</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd></button>
          {!tailnet && <button className="quiet" type="button" aria-label="Sign out" title="Sign out" disabled={busy} onClick={() => void logout()}><Icon name="logout" /></button>}
        </div>
      </div></div>
      {finding && page === 'chat' && <FindMessage messages={messages} onClose={() => setFinding(false)} onSelect={locate} />}
    </main></>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
