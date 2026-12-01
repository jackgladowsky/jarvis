import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './style.css';

type Message = { id: number; role: 'user' | 'assistant'; surface: 'web' | 'telegram'; text: string; time: string };
type StreamEvent = { type: 'accepted' | 'done'; message: Message } | { type: 'delta'; text: string } | { type: 'error' | 'warning'; error: string };
type Glyph = 'send' | 'lock' | 'logout' | 'plan' | 'draft' | 'think';
const paths: Record<Glyph, string> = {
  send: 'M12 19V5m-6 6 6-6 6 6', lock: 'M6 11h12v9H6zm2 0V8a4 4 0 1 1 8 0v3',
  logout: 'M10 5H5v14h5m4-11 4 4-4 4m-4-4h8', plan: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  draft: 'm14 6 4 4m-9 9-4 1 1-4L17 5l3 3z', think: 'M12 3v4m0 10v4M3 12h4m10 0h4M5.7 5.7l2.8 2.8m7 7 2.8 2.8m0-12.6-2.8 2.8m-7 7-2.8 2.8',
};
function Icon({ name }: { name: Glyph }) {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
function Mark({ large = false }: { large?: boolean }) {
  return <span className={`mark${large ? ' mark-large' : ''}`} aria-hidden="true"><svg viewBox="0 0 28 28" fill="none"><path d="M14 2.5 24 8.25v11.5L14 25.5 4 19.75V8.25L14 2.5Z" stroke="currentColor" strokeWidth="1.2" /><path d="M14 7.5v13M8.4 11l11.2 6m0-6-11.2 6" stroke="currentColor" strokeWidth="1.25" /><circle cx="14" cy="14" r="2.25" fill="currentColor" /></svg></span>;
}
const suggestions = [
  { icon: 'plan', title: 'Plan my day', body: 'Sort out what matters first', prompt: 'Help me plan my day. Start by asking what’s on my plate.' },
  { icon: 'draft', title: 'Draft something', body: 'Find the right words', prompt: 'Help me draft a message. Ask who it’s for and what I want to say.' },
  { icon: 'think', title: 'Think it through', body: 'Work through a decision', prompt: 'Help me think through a decision. Ask me what I’m weighing.' },
] as const;

function RichText({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img', 'input']} urlTransform={url => /^https?:\/\//i.test(url) ? url : undefined}
    components={{ a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span> }}>{text}</Markdown>;
}
const request = (name: string, payload?: unknown) => fetch(`./api/${name}`, payload === undefined ? undefined : {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
});
async function requireOk(res: Response) {
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Couldn’t reach JARVIS.');
  return res;
}

function App() {
  const [view, setView] = useState<'loading' | 'locked' | 'chat' | 'unavailable' | 'denied'>('loading');
  const [tailnet, setTailnet] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [passcode, setPasscode] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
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
    if (view !== 'chat' || busy) return;
    let active = true;
    const events = new EventSource('./api/events');
    const lock = () => { if (active) { events.close(); setMessages([]); setView('locked'); } };
    events.addEventListener('snapshot', e => {
      if (!active || streaming.current) return;
      setMessages(JSON.parse(e.data)); setLive(true);
    });
    events.addEventListener('row', e => {
      if (!active || streaming.current) return;
      const message: Message = JSON.parse(e.data);
      setMessages(old => old.some(m => m.id === message.id) ? old : [...old, message].slice(-100));
    });
    events.addEventListener('locked', lock);
    events.onerror = () => {
      setLive(false);
      // EventSource doesn't expose status (and stops retrying after a 401).
      if (active) void request('history').then(r => { if (!active) return; if (r.status === 401) lock(); else if (r.status === 403) { events.close(); setMessages([]); setView('denied'); } }).catch(() => {});
    };
    return () => { active = false; events.close(); setLive(false); };
  }, [view, busy]);
  useEffect(() => { if (pin.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [messages, pending, reply, view]);
  useEffect(() => {
    if (!composer.current) return;
    composer.current.style.height = 'auto';
    composer.current.style.height = `${Math.min(156, composer.current.scrollHeight)}px`;
  }, [draft, view]);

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
    streaming.current = true; setBusy(true); pin.current = true;
    setDraft(''); setPending(text); setReply(''); setAnswered(false); setError('');
    let accepted = false, completed = false;
    try {
      const res = await request('chat', { text });
      if (res.status === 401) { setMessages([]); setView('locked'); throw new Error('Your session expired. Sign in to continue.'); }
      if (res.status === 403) { setMessages([]); setView('denied'); throw new Error('Owner access required.'); }
      const reader = (await requireOk(res)).body?.pipeThrough(new TextDecoderStream()).getReader();
      if (!reader) throw new Error('No response from JARVIS.');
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
            if (item.type === 'accepted') { setPending(null); remember(item.message); accepted = true; }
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

  const empty = !messages.length && pending === null;
  return <div className="workspace">
    <header className="top"><div className="brand"><Mark /><div><strong>JARVIS</strong><span>Private workspace</span></div></div>
      <div className="top-right"><span className="private"><Icon name="lock" /> {view === 'chat' && tailnet ? 'Tailscale' : 'Private'}</span>{view === 'chat' && !tailnet && <button type="button" className="icon-button" aria-label="Sign out" title="Sign out" disabled={busy} onClick={() => void logout()}><Icon name="logout" /></button>}</div></header>
    {view === 'loading' && <main className="center"><p role="status">Connecting to JARVIS…</p></main>}
    {view === 'denied' && <main className="center"><p>Connect with your owner Tailscale account and open the private workspace URL.</p><button className="primary" onClick={connect}>Try again</button></main>}
    {view === 'unavailable' && <main className="center"><p>Couldn’t connect to JARVIS.</p><button className="primary" onClick={connect}>Retry connection</button></main>}
    {view === 'locked' && <main className="center"><form className="signin" onSubmit={login}><Mark large /><div className="eyebrow">OWNER ACCESS</div><h1>Welcome back.</h1><p>Enter your private workspace passcode.</p>
      <label htmlFor="passcode">Passcode</label><input autoFocus id="passcode" type="password" value={passcode} onChange={e => setPasscode(e.target.value)} autoComplete="current-password" required />
      {error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={authBusy || !passcode}>{authBusy ? 'Signing in…' : 'Unlock workspace'} <Icon name="send" /></button>
    </form></main>}
    {view === 'chat' && <main className="chat">
      <div className="scroll" ref={scroll} onScroll={e => { const el = e.currentTarget; pin.current = el.scrollHeight - el.scrollTop - el.clientHeight < 85; }}>
        {empty ? <section className="empty"><Mark large /><div className="eyebrow">JARVIS / CONVERSATION</div><h1>What’s on your mind?</h1><p>Pick up where you left off, or start with something new.</p>
          <div className="suggestions">{suggestions.map(s => <button type="button" key={s.title} onClick={() => { setDraft(s.prompt); composer.current?.focus(); }}><Icon name={s.icon} /><strong>{s.title}</strong><span>{s.body}</span></button>)}</div>
        </section> : <div className="thread" role="log" aria-label="Conversation" aria-live="off">
          <div className="thread-label">SHARED CONVERSATION</div>
          {messages.map(m => <article key={m.id} className={`message ${m.role}`}>{m.role === 'assistant' && <Mark />}<div className="message-main"><div className="byline">{m.role === 'assistant' ? 'JARVIS' : 'You'}{m.surface === 'telegram' && <span> · Telegram</span>}</div><div className="message-text">{m.role === 'assistant' ? <RichText text={m.text} /> : m.text}</div></div></article>)}
          {pending !== null && <article className="message user"><div className="message-main"><div className="byline">You</div><div className="message-text">{pending}</div></div></article>}
          {busy && !answered && <article className="message assistant"><Mark /><div className="message-main"><div className="byline">JARVIS</div>{reply ? <div className="message-text streaming">{reply}</div> : <div className="waiting" role="status"><span />{pending !== null ? 'Connecting…' : 'Thinking…'}</div>}</div></article>}
        </div>}
      </div>
      <div className="dock">{error && <p className="error" role="alert">{error}</p>}<form className="composer" onSubmit={send}><textarea ref={composer} aria-label="Message JARVIS" placeholder="Message JARVIS…" rows={1} maxLength={4000} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
      }} /><button className="send" type="submit" aria-label="Send message" disabled={busy || !draft.trim()}><Icon name="send" /></button></form>
        <div className="hint"><span><i /> {busy ? 'Sharing this turn' : live ? 'Live conversation' : 'Connecting to live updates…'}</span><span>Enter to send <b>·</b> Shift + Enter for a new line</span></div>
      </div>
    </main>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
