import { memo, useEffect, useState } from 'react';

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
    }} /><small role="status">{failed ? 'Not saved — browser storage unavailable.' : 'Only in this browser · Not shared with chat'}</small>
  </div></section>;
}

export const Dashboard = memo(function Dashboard({ busy, approvals, live }: { busy: boolean; approvals: number; live: boolean }) {
  return <main className="home" aria-label="Dashboard"><div className="home-column">
    <section><h2>Workspace</h2><div className="home-panel home-launch"><div><small>JARVIS / PERSONAL WORKSPACE</small><h1>Ask Jarvis</h1><p>Pick up your conversation or start with a question.</p></div>
      <a className="open-chat" href="#chat">Open chat <span aria-hidden="true">→</span></a>
      <div className="home-session" role="status"><span className="channel"><i className={busy ? 'working' : live ? 'online' : ''} />{approvals ? 'Approval waiting in Chat' : busy ? 'Jarvis is responding in Chat' : live ? 'Connected' : 'Connecting'}</span></div>
    </div></section>
    <Scratchpad />
  </div><Today /></main>;
});
