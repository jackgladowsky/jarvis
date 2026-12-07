import { useEffect, useRef, useState } from 'react';
import { Icon } from './conversation';

export type TaskRow = { trigger: 'now' | 'once' | 'recurring'; nextAt: number | null; id: number; title: string; state: string; note: string; updatedAt: number | null; tool: string | null; toolSince: number | null };
function elapsed(at: number, now: number) {
  const s = Math.max(0, Math.floor((now-at)/1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s/60)}m` : s < 86400 ? `${Math.floor(s/3600)}h` : `${Math.floor(s/86400)}d`;
}
const dateTime = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
const badges = {
  scheduled:['clock','Scheduled','Waiting for its scheduled start.'],
  blocked:['barrier','Blocked','The worker couldn’t continue.'], paused:['pause','Paused','Not running. Can be resumed.'],
  running:['pulse','Running','Work in progress'], queued:['clock','Queued','Waiting to start'], done:['check','Done','Work finished'],
  failed:['failed','Failed','The run ended with an error.'], cancelled:['stop','Cancelled','The task was stopped.'], missed:['missed','Missed','The scheduled start was missed.'],
} as const;
function TaskItem({ task:t, now, stale, post, jump }: {task:TaskRow; now:number; stale:boolean; post?:number; jump:(id:number)=>void}) {
  const tool = !stale && t.tool;
  const [icon,state,hint] = badges[t.state as keyof typeof badges] ?? ['clock',t.state,'Status unavailable'];
  // Older servers use this placeholder even before a private report is posted.
  const note = t.note === 'See the private task update in Chat.' ? '' : t.note;
  const next = t.nextAt != null ? `${t.trigger === 'recurring' ? 'Next' : 'Once'} · ${dateTime.format(t.nextAt)}` : '';
  const peek = next || tool || (t.state !== 'paused' && note) || hint;
  return <li><details className="task-item" data-state={t.state}>
    <summary><span className="task-symbol" title={state} aria-label={state} role="img"><Icon name={icon} /></span><strong>{t.title}</strong><span className="task-arrow"><Icon name="chevron" /></span><span className="task-peek">{peek}</span></summary>
    <div className="task-info">
      {tool && <p><b>Now</b> {tool}{t.toolSince !== null && ` · ${elapsed(t.toolSince,now)}`}</p>}
      <p className="task-caption">{state} · {next || hint}</p>
      {note && <p><b>{t.state === 'blocked' ? 'Reason' : 'Checkpoint'}</b> {note}</p>}
      {post !== undefined ? <button className="task-post" onClick={() => jump(post)}><Icon name="chat" /> Last {state.toLowerCase()} update in Chat</button> : t.state === 'blocked' && <p className="task-caption">No matching update in recent Chat.</p>}
      <small>#{t.id}{t.updatedAt !== null && ` · Updated ${elapsed(t.updatedAt,now)} ago`}</small>
    </div>
  </details></li>;
}
export function TaskDrawer({ rows, stale, posts, onLocate }: { rows: TaskRow[]; stale: boolean; posts: Map<string,number>; onLocate:(id:number)=>void }) {
  const [mode, setMode] = useState<'closed' | 'peek' | 'pinned'>('closed'), [now, setNow] = useState(Date.now);
  const open = mode !== 'closed';
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null);
  const timer = useRef<number | undefined>(undefined);
  function clearTimer() { window.clearTimeout(timer.current); }
  function close() {
    clearTimer();
    if (panel.current?.contains(document.activeElement)) trigger.current?.focus({preventScroll:true});
    setMode('closed');
  }
  useEffect(() => clearTimer, []);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const t=window.setInterval(() => setNow(Date.now()),5000);
    const escape=(e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) close(); };
    const outside = (e: PointerEvent) => { if (e.target instanceof Node && !trigger.current?.parentElement?.contains(e.target)) setMode('closed'); };
    window.addEventListener('keydown',escape); document.addEventListener('pointerdown',outside);
    return () => { clearInterval(t); window.removeEventListener('keydown',escape); document.removeEventListener('pointerdown',outside); };
  },[open]);
  const running = rows.filter(t => t.state === 'running');
  const blocked = rows.filter(t => t.state === 'blocked');
  const list = (tasks: TaskRow[]) => <ul>{tasks.map(t => <TaskItem key={t.id} task={t} now={now} stale={stale} post={posts.get(`${t.id}:${t.state}`)} jump={id => { close(); onLocate(id); }} />)}</ul>;
  function section(title: string, tasks: TaskRow[], scheduled: boolean) {
    if (!tasks.length) return null;
    const active = ['blocked','running','queued'].flatMap(state => tasks.filter(t => t.state === state));
    const upcoming = tasks.filter(t => t.state === 'scheduled').sort((a,b) => (a.nextAt ?? 0)-(b.nextAt ?? 0));
    const paused = tasks.filter(t => t.state === 'paused');
    const recent = tasks.filter(t => ['done','failed','cancelled','missed'].includes(t.state)).slice(0,6);
    return <section className="task-group" aria-label={title}>
      <h3><Icon name={scheduled ? 'calendar' : 'pulse'} />{title}</h3>
      {!!active.length && list(active)}
      {!!upcoming.length && <details className="task-recent"><summary>Upcoming · {upcoming.length}</summary>{list(upcoming)}</details>}
      {!!paused.length && <details className="task-recent"><summary>Paused · {paused.length}</summary>{list(paused)}</details>}
      {!!recent.length && <details className="task-recent"><summary>Recently finished · {recent.length}</summary>{list(recent)}</details>}
    </section>;
  }
  const label = stale ? 'Activity · reconnecting' : `Activity · ${running.length} running${blocked.length ? ` · ${blocked.length} blocked` : ''}`;
  return <div className="task-edge" onPointerEnter={e => {
    if (e.pointerType !== 'mouse') return;
    clearTimer(); timer.current = window.setTimeout(() => setMode(m => m === 'closed' ? 'peek' : m),140);
  }} onPointerLeave={() => {
    clearTimer(); timer.current = window.setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setMode(m => m === 'peek' ? 'closed' : m);
    },220);
  }} onBlur={e => {
    if (mode === 'peek' && !e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) close();
  }}>
    <button type="button" className="tasks-toggle" ref={trigger} aria-expanded={open} aria-controls={open ? 'task-drawer' : undefined}
      aria-label={label} title={label} data-signal={!stale && blocked.length ? 'blocked' : !stale && running.length ? 'working' : 'idle'}
      onClick={() => { clearTimer(); setMode(m => m === 'pinned' ? 'closed' : 'pinned'); }}><span aria-hidden="true" /></button>
    {open && <aside ref={panel} className="task-drawer" id="task-drawer" aria-label="Background activity"><header><h2><Icon name="pulse" /> Activity</h2><button type="button" aria-label="Close activity" onClick={close}><Icon name="close" /></button></header>
      {stale && <p role="status">Reconnecting · showing last known activity</p>}
      {!rows.length && <p className="task-empty">No workers.</p>}
      {section('On demand',rows.filter(t => t.trigger === 'now'),false)}
      {section('Scheduled',rows.filter(t => t.trigger === 'once' || t.trigger === 'recurring'),true)}
      {section('Workers',rows.filter(t => !t.trigger),false)}
    </aside>}</div>;
}
