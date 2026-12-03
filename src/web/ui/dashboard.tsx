import { memo, useEffect, useState, type ReactNode } from 'react';

import { CodexCard, Feeds, SystemCard, YoutubeCard } from './widgets';

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const month = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function Today() {
  const [now, setNow] = useState(() => new Date());
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const leading = (start.getDay() + 6) % 7;
  const days = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  return <aside className="home-column">
    <section><h2>Local time</h2><div className="home-panel home-clock"><span>{weekday.format(now)}</span><strong>{time.format(now)}</strong></div></section>
    <CodexCard />
    <SystemCard />
    <section><h2>Calendar</h2><div className="home-panel">
      <div className="month-heading"><span aria-live="polite">{month.format(start)}</span><button aria-label="Previous month" onClick={() => setOffset(n => n - 1)}>‹</button><button aria-label="Next month" onClick={() => setOffset(n => n + 1)}>›</button></div>
      <div className="month-grid">{['Mo','Tu','We','Th','Fr','Sa','Su'].map(day => <small key={day}>{day}</small>)}
        {Array.from({ length: leading }, (_, i) => <span key={`blank${i}`} />)}
        {Array.from({ length: days }, (_, i) => <span key={i} aria-current={!offset && i + 1 === now.getDate() ? 'date' : undefined}>{i + 1}</span>)}
      </div></div></section>
  </aside>;
}

// An explicitly device-local note. Never include it in chat, requests or telemetry.
function Scratchpad() {
  const key = 'jarvis.workspace.scratchpad.v1';
  const [note, setNote] = useState(() => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } });
  const [failed, setFailed] = useState(false);
  return <section><h2><label htmlFor="scratchpad">Scratchpad</label></h2><div className="home-panel">
    <textarea id="scratchpad" rows={4} maxLength={12000} placeholder="Jot down a thought…" value={note} onChange={e => {
      const value = e.target.value; setNote(value);
      try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); setFailed(false); } catch { setFailed(true); }
    }} />{failed && <small role="alert">Not saved — browser storage unavailable.</small>}
  </div></section>;
}

import { PageLink } from './routes';

export const Dashboard = memo(function Dashboard({ busy, approvals, children, onAsk, remaining }: { busy: boolean; approvals: number; children: ReactNode; onAsk: (url: string) => void; remaining: number }) {
  return <main className="home" aria-label="Dashboard"><div className="home-column">
    <section><div className="home-chat-heading"><h2>Chat</h2>{(busy || approvals > 0) && <PageLink to="chat" role="status">{approvals ? 'Review approval' : 'Responding…'}</PageLink>}</div>
      {children}
    </section>
    <Feeds onAsk={onAsk} remaining={remaining} />
    <YoutubeCard />
    <Scratchpad />
  </div><Today /></main>;
});
