import { useEffect, useRef, useState } from 'react';

function useCard<T>(route: string, interval: number) {
  const [data, setData] = useState<T | null>(null), [failed, setFailed] = useState(false);
  const manual = useRef<() => void>(() => {});
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); let reading = false;
    async function refresh(force = false) {
      if (document.hidden || reading) return;
      reading = true;
      setRefreshing(true);
      try {
        const res = await fetch(`/jarvis/api/${route}`, { method: force ? 'POST' : 'GET', signal: controller.signal });
        if (!res.ok) throw Error();
        const result = await res.json();
        if (!controller.signal.aborted) { setData(result); setFailed(false); }
      } catch { if (!controller.signal.aborted) { setFailed(true); if (route !== 'feeds') setData(null); } }
      finally { reading = false; if (!controller.signal.aborted) setRefreshing(false); }
    }
    const poll = () => void refresh();
    manual.current = () => void refresh(true);
    poll(); const timer = window.setInterval(poll, interval);
    document.addEventListener('visibilitychange', poll);
    return () => { clearInterval(timer); controller.abort(); document.removeEventListener('visibilitychange', poll); };
  }, [route, interval]);
  return { data, failed, refreshing, refresh: () => manual.current() };
}

type Feed = { items: { title: string; source: string; url: string; time: number | null }[]; missing: string[] };
function age(time: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes/60)}h` : `${Math.floor(minutes/1440)}d`;
}
export function Feeds({ onAsk, remaining }: { onAsk: (url: string) => void; remaining: number }) {
  const { data, failed, refreshing, refresh } = useCard<Feed>('feeds', 15 * 60_000);
  return <section><div className="feed-heading"><h2>Feeds</h2>
    <button type="button" onClick={refresh} disabled={refreshing} aria-label="Refresh feeds">{refreshing ? 'Refreshing…' : 'Refresh'}</button>
  </div><div className="home-panel feeds" aria-busy={refreshing}>
    {!data ? (failed ? 'Feeds unavailable' : 'Loading…') : <>
      {data.items.map(row => <article key={row.url}><div><a className="headline" href={row.url} target="_blank" rel="noreferrer noopener">{row.title}</a>
        <small>{row.source}{row.time !== null && <> · <time dateTime={new Date(row.time).toISOString()}>{age(row.time)}</time></>}</small></div>
        <button disabled={row.url.length > remaining} onClick={() => onAsk(row.url)} title={row.url.length > remaining ? 'Not enough room in the chat draft' : 'Add link to chat draft'}>Ask Jarvis</button></article>)}
      {failed && <small role="status">Refresh failed. Showing previous headlines.</small>}
      {data.missing.length > 0 && <small>Unavailable: {data.missing.join(', ')}</small>}
    </>}
  </div></section>;
}
type Capacity = { used: number; total: number };
type SystemData = { cpu: { load: number; cores: number }; ram: Capacity; disks: ({ path: string } & ({ state: 'mounted' } & Capacity | { state: 'not-mounted' | 'unavailable' }))[] };
const gib = (n: number) => (n / 2**30).toFixed(1);
function Metric({ label, value, fraction }: { label: string; value: string; fraction?: number }) {
  return <div className="metric"><div><span>{label}</span><small>{value}</small></div>{fraction !== undefined && <progress aria-label={label} max={1} value={Math.max(0, Math.min(1, fraction))} />}</div>;
}
function capacity({ used, total }: Capacity) { return { value: `${gib(used)} / ${gib(total)} GiB`, fraction: used / total }; }
export function SystemCard() {
  const { data, failed } = useCard<SystemData>('system', 15_000);
  return <section><h2>System</h2><div className="home-panel system-card">{!data ? (failed ? 'Stats unavailable' : 'Loading…') : <>
    <Metric label="CPU load · 1m" value={`${data.cpu.load.toFixed(2)} / ${data.cpu.cores}`} fraction={data.cpu.load / data.cpu.cores} />
    <Metric label="RAM" {...capacity(data.ram)} />
    {data.disks.map(d => <Metric key={d.path} label={d.path} {...(d.state === 'mounted' ? capacity(d) : { value: d.state === 'not-mounted' ? 'Not mounted' : 'Unavailable' })} />)}
  </>}</div></section>;
}
