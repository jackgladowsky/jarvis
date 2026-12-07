import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import type { Components } from 'react-markdown';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Activity = { durationMs: number; count: number; tools: { name: string; status: 'done' | 'error' | 'unconfirmed' }[] };
export type Message = { runId?: string; replyTo?: number; activity?: Activity; id: number; role: 'user' | 'assistant'; surface: 'web' | 'telegram'; text: string; time: string };
type Glyph = 'send' | 'search' | 'logout' | 'down' | 'close' | 'copy' | 'check' | 'pulse' | 'pause' | 'barrier' | 'clock' | 'missed' | 'failed' | 'stop' | 'chat' | 'chevron' | 'calendar';
const paths: Record<Glyph, string> = {
  send: 'M12 19V5m-6 6 6-6 6 6', down: 'M12 5v14m-6-6 6 6 6-6', search: 'M16 16l4 4M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  calendar:'M3 6h18v15H3zM3 10h18M8 3v5m8-5v5', pulse: 'M2 12h5l3-8 4 16 3-8h5', pause:'M8 5v14M16 5v14', barrier:'m8 3-5 5v8l5 5h8l5-5V8l-5-5zM7 12h10',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 6v6l4 2', missed:'M4 4l16 16M4 11a8 8 0 0 0 10 9M9 4a8 8 0 0 1 11 11',
  failed:'m12 3 10 17H2zM12 9v4m0 3v.5', stop:'M5 5h14v14H5z', chat:'M3 4h18v12H9l-6 4z', chevron:'m9 6 6 6-6 6',
  logout: 'M10 5H5v14h5m4-11 4 4-4 4m-4-4h8', close: 'm6 6 12 12M6 18 18 6', copy: 'M9 8h11v13H9zM5 16H3V3h11v2', check: 'm4 12 5 5L20 6',
};
export function Icon({ name }: { name: Glyph }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

// A folded ribbon drawn in strokes, not a downloaded illustration. The edge
// and pitch vary together so the lines appear to turn over as a single sheet.
const ribbon = Array.from({ length: 36 }, (_, n) => {
  const t = n / 35;
  return `M-8 ${32 + t * 40} C60 ${38 + t * 34}, 76 ${4 + t * 87}, 123 ${14 + t * 44} S182 ${92 - t * 94}, 218 ${66 - t * 59} S275 ${20 + t * 29}, 328 ${34 + t * 27}`;
});
export const Fold = memo(function Fold() {
  return <svg className="fold" viewBox="0 0 320 100" fill="none" aria-hidden="true" focusable="false"><g>{ribbon.map(d => <path key={d} d={d} />)}</g></svg>;
});

const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayLabel = (m: Message) => day.format(new Date(m.time));
function Clock({ time }: { time: string }) { return <time dateTime={time}>{clock.format(new Date(time))}</time>; }

const CodeTokens = lazy<ComponentType<{ language: string; text: string }>>(() => import('./code-tokens').catch(() => ({ default: ({ text }: { text: string }) => <>{text}</> })));
const elements: Components = {
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>,
  input: ({ checked }) => <input type="checkbox" disabled checked={Boolean(checked)} aria-label={checked ? 'Completed' : 'Not completed'} />,
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
    const classes = code.properties.className;
    const language = Array.isArray(classes) ? classes.find(c => typeof c === 'string' && c.startsWith('language-'))?.toString().slice(9) : '';
    // mdast adds one terminal newline to its <code> representation.
    const text = code.children.map(c => c.type === 'text' ? c.value : '').join('').replace(/\n$/, '');
    return <figure className="code-block"><figcaption><span>{language || 'Code'}</span><CopyButton text={text} kind="code" /></figcaption>
      <pre tabIndex={0} aria-label={language ? `${language} code` : 'Code block'}><code>{language && text.length <= 16000
        ? <Suspense fallback={text}><CodeTokens text={text} language={language.toLowerCase()} /></Suspense> : text}</code></pre></figure>;
  },
  table: ({ children }) => <div className="table-scroll" tabIndex={0} role="region" aria-label="Markdown table"><table>{children}</table></div>,
};
export const RichText = memo(function RichText({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']} urlTransform={url => /^https?:\/\//i.test(url) ? url : undefined} components={elements}>{text}</Markdown>;
});
function CopyButton({ text, kind = 'reply' }: { text: string; kind?: 'reply' | 'message' | 'code' }) {
  const [state, set] = useState<'idle' | 'copied' | 'error'>('idle');
  useEffect(() => { if (state !== 'idle') { const timer = setTimeout(() => set('idle'), 1800); return () => clearTimeout(timer); } }, [state]);
  const label = state === 'copied' ? 'Copied' : state === 'error' ? 'Couldn’t copy' : `Copy ${kind}`;
  return <button type="button" className="copy" title={label} aria-label={label} onClick={async () => {
    try { await navigator.clipboard.writeText(text); set('copied'); } catch { set('error'); }
  }}><Icon name={state === 'copied' ? 'check' : 'copy'} /><span role="status">{state !== 'idle' ? label : kind === 'code' ? 'Copy' : ''}</span></button>;
}
const toolLabels = new Map(Object.entries({ search_memory: 'Search conversation history', jarvis_bash: 'Run host command',
  jarvis_read: 'Read file', tool_search: 'Find tools', exa__web_search_exa: 'Search the web',
  gmail__search_threads: 'Search Gmail', gmail__get_thread: 'Read Gmail thread' }));
function ReplyActivity({ activity: a }: { activity: Activity }) {
  const elapsed = a.durationMs < 1000 ? `${a.durationMs} ms` : `${(a.durationMs / 1000).toFixed(1)} s`;
  const count = `${a.count} tool ${a.count === 1 ? 'call' : 'calls'}`;
  return <details className="activity"><summary>Activity <small>{count}</small></summary>
    <div className="activity-body"><p>{count} during this reply · {elapsed}</p>
      {a.tools.length > 0 && <ol>{a.tools.map((tool, i) => <li key={i}><span title={tool.name}>{toolLabels.get(tool.name) ?? tool.name}</span>
        <small data-status={tool.status}>{tool.status === 'done' ? 'Completed' : tool.status === 'error' ? 'Failed' : 'Not confirmed'}</small></li>)}</ol>}
      {a.count > a.tools.length && <p>+{a.count - a.tools.length} more calls</p>}
    </div>
  </details>;
}
const Entry = memo(function Entry({ m, onReply }: { m: Message; onReply: (m: Message) => void }) {
  const author = m.role === 'assistant' ? 'Jarvis' : 'You';
  return <article id={`message-${m.id}`} tabIndex={-1} aria-label={author} className={`message ${m.role}`}>
    <div className="message-text">{m.role === 'assistant' ? <RichText text={m.text} /> : m.text}</div>
    <footer className="message-footer">
      {m.role === 'assistant' && m.activity && m.activity.count > 0 && <ReplyActivity activity={m.activity} />}
      <CopyButton text={m.text} kind={m.role === 'assistant' ? 'reply' : 'message'} />
      <details className="message-meta"><summary title={`${dayLabel(m)} · Message actions`} aria-label={`${author}, ${dayLabel(m)}, ${clock.format(new Date(m.time))}. Message actions`}><Clock time={m.time} /></summary>
        {m.replyTo && <small className="reply-reference">Reply to message #{m.replyTo}</small>}
        <button className="reply-link" onClick={e => { e.currentTarget.closest('details')!.open = false; onReply(m); }}>Reply</button>
      </details>
    </footer>
  </article>;
});
export const Entries = memo(function Entries({ messages, onReply }: { messages: Message[]; onReply: (m: Message) => void }) {
  return <>{messages.map(m => <Entry key={m.id} m={m} onReply={onReply} />)}</>;
});

export function FindMessage({ messages, onClose, onSelect }: { messages: Message[]; onClose: () => void; onSelect: (id: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  useEffect(() => { const el = dialog.current!; el.showModal(); search.current?.focus(); return () => el.close(); }, []);
  const term = query.trim().toLowerCase();
  const found = messages.toReversed().filter(m => m.text.toLowerCase().includes(term));
  return <dialog ref={dialog} className="finder" aria-labelledby="find-label" onCancel={onClose} onClick={e => { if (e.target === dialog.current) {
    const r = dialog.current.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose();
  } }}>
    <div className="finder-top"><h2 id="find-label">Find a message</h2><button type="button" className="quiet" aria-label="Close search" onClick={onClose}><Icon name="close" /></button></div>
    <div className="finder-input"><Icon name="search" /><input ref={search} type="search" value={query} aria-label="Search recent messages" placeholder="Search recent messages…" onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && found[0]) onSelect(found[0].id); }} /></div>
    <div className="results">{found.map(m => {
      const at = term ? m.text.toLowerCase().indexOf(term) : 0;
      return <button key={m.id} type="button" onClick={() => onSelect(m.id)}><span className="result-meta">{m.role === 'assistant' ? 'Jarvis' : 'You'} · {dayLabel(m)} · <Clock time={m.time} /></span><span className="excerpt">{at > 28 ? '…' : ''}{m.text.slice(Math.max(0, at - 28), at)}<mark>{m.text.slice(at, at + term.length)}</mark>{m.text.slice(at + term.length, at + term.length + 110)}</span></button>;
    })}{!found.length && <p className="no-results">{term ? 'No matching messages.' : 'No messages yet.'}</p>}</div>
  </dialog>;
}
