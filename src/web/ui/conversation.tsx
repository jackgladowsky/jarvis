import { Fragment, memo, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export type Message = { id: number; role: 'user' | 'assistant'; surface: 'web' | 'telegram'; text: string; time: string };
type Glyph = 'send' | 'search' | 'logout' | 'down' | 'close' | 'copy' | 'check';
const paths: Record<Glyph, string> = {
  send: 'M12 19V5m-6 6 6-6 6 6', down: 'M12 5v14m-6-6 6 6 6-6', search: 'M16 16l4 4M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  logout: 'M10 5H5v14h5m4-11 4 4-4 4m-4-4h8', close: 'm6 6 12 12M6 18 18 6', copy: 'M9 8h11v13H9zM5 16H3V3h11v2', check: 'm4 12 5 5L20 6',
};
export function Icon({ name }: { name: Glyph }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
export function Mark() {
  return <svg className="mark" aria-hidden="true" viewBox="0 0 28 28" fill="currentColor"><path d="M4 19 13 4h5L9 19zm7 3L22 4h5L16 22zM2 24h12l-2 3H0z" /></svg>;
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

const RichText = memo(function RichText({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img', 'input']} urlTransform={url => /^https?:\/\//i.test(url) ? url : undefined}
    components={{ a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span> }}>{text}</Markdown>;
});
function CopyButton({ text }: { text: string }) {
  const [state, set] = useState<'idle' | 'copied' | 'error'>('idle');
  useEffect(() => { if (state !== 'idle') { const timer = setTimeout(() => set('idle'), 1800); return () => clearTimeout(timer); } }, [state]);
  const label = state === 'copied' ? 'Copied' : state === 'error' ? 'Couldn’t copy' : 'Copy reply';
  return <button type="button" className="copy" title={label} aria-label={label} onClick={async () => {
    try { await navigator.clipboard.writeText(text); set('copied'); } catch { set('error'); }
  }}><Icon name={state === 'copied' ? 'check' : 'copy'} /><span role="status">{state !== 'idle' && label}</span></button>;
}
const Entry = memo(function Entry({ m }: { m: Message }) {
  return <article id={`message-${m.id}`} tabIndex={-1} className={`message ${m.role}`}>
    <div className="byline">{m.role === 'assistant' && <Mark />}<b>{m.role === 'assistant' ? 'Jarvis' : 'You'}</b><Clock time={m.time} />{m.surface === 'telegram' && <span className="source">Telegram</span>}</div>
    <div className="message-text">{m.role === 'assistant' ? <RichText text={m.text} /> : m.text}</div>
    {m.role === 'assistant' && <CopyButton text={m.text} />}
  </article>;
});
export const Entries = memo(function Entries({ messages }: { messages: Message[] }) {
  return <>{messages.map((m, i) => <Fragment key={m.id}>
    {(!i || dayLabel(messages[i - 1]) !== dayLabel(m)) && <div className="date-line"><span>{dayLabel(m)}</span></div>}
    <Entry m={m} />
  </Fragment>)}</>;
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
    <footer>Searches only the messages loaded in this conversation.</footer>
  </dialog>;
}
