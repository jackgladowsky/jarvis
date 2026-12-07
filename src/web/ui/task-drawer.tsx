import { useEffect, useRef, useState } from 'react';

export type TaskRow = { id: number; title: string; state: string; note: string; updatedAt: number | null; tool: string | null; toolSince: number | null };
function elapsed(at: number, now: number) {
  const s = Math.max(0, Math.floor((now-at)/1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s/60)}m` : s < 86400 ? `${Math.floor(s/3600)}h` : `${Math.floor(s/86400)}d`;
}
export function TaskDrawer({ rows, stale }: { rows: TaskRow[]; stale: boolean }) {
  const [open, setOpen] = useState(false), [now, setNow] = useState(Date.now);
  const trigger = useRef<HTMLButtonElement>(null), closeButton = useRef<HTMLButtonElement>(null);
  function close() { setOpen(false); trigger.current?.focus(); }
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus(); setNow(Date.now());
    const t=window.setInterval(() => setNow(Date.now()),5000);
    const escape=(e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) close(); };
    window.addEventListener('keydown',escape);
    return () => { clearInterval(t); window.removeEventListener('keydown',escape); };
  },[open]);
  const running = rows.filter(t => t.state === 'running');
  const active = [...running,...rows.filter(t => t.state === 'queued')];
  const attention = rows.filter(t => ['paused','blocked'].includes(t.state));
  const recent = rows.filter(t => ['done','failed','cancelled','missed'].includes(t.state)).slice(0,6);
  const list = (tasks: TaskRow[]) => <ul>{tasks.map(t => <li key={t.id}>
    <small>#{t.id} · {t.state}</small><strong>{t.title}</strong>
    {t.note && <p>{t.note}</p>}
    {t.tool && !stale ? <small>{t.tool}{t.toolSince !== null && ` · ${elapsed(t.toolSince,now)}`}</small> :
      t.updatedAt !== null && <small>Last update {elapsed(t.updatedAt,now)} ago</small>}
  </li>)}</ul>;
  return <><button type="button" className="tasks-toggle" ref={trigger} aria-expanded={open} aria-controls={open ? 'task-drawer' : undefined}
    aria-label={`Activity${stale ? ' · reconnecting' : ` · ${running.length} running`}`} onClick={() => setOpen(!open)}>Activity{!stale && running.length > 0 && <span> · {running.length}<span className="tasks-wide"> running</span></span>}</button>
    {open && <aside className="task-drawer" id="task-drawer" aria-label="Background activity"><header><h2>Activity</h2><button type="button" ref={closeButton} aria-label="Close activity" onClick={close}>Close</button></header>
      {stale && <p role="status">Reconnecting · showing last known activity</p>}
      <h3>Running</h3>{active.length ? list(active) : <p>No active workers.</p>}
      <h3>Needs you</h3>{attention.length ? list(attention) : <p>Nothing needs your attention.</p>}
      <details><summary>Recently finished · {recent.length}</summary>{recent.length ? list(recent) : <p>No recent tasks.</p>}</details>
    </aside>}</>;
}
