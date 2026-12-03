import { SaxesParser } from 'saxes';

const sources = new Map([
  ['Hacker News', 'https://news.ycombinator.com/rss'],
  ['Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index'],
]);

// Only these RSS fields leave the server. Never render descriptions or load enclosures.
export function parseFeed(xml, source) {
  const parser = new SaxesParser(), path = [], rows = [];
  let item, field;
  parser.on('doctype', () => { throw Error('DTD not supported'); });
  parser.on('opentag', ({ name }) => {
    path.push(name);
    if (path.length > 64) throw Error('Excessive nesting');
    if (path.length === 3 && path.join('/') === 'rss/channel/item') item = {};
    if (item && path.length === 4 && ['title','link','pubDate','slash:comments'].includes(name)) { field = name; item[field] = ''; }
  });
  const text = value => { if (field && path.length === 4) item[field] = (item[field] + value).slice(0, 4096); };
  parser.on('text', text); parser.on('cdata', text);
  parser.on('closetag', () => {
    if (path.length === 4) field = undefined;
    if (path.length === 3 && item) {
      const title = item.title?.replace(/\s+/g, ' ').trim().slice(0, 240);
      const url = URL.parse(item.link?.trim());
      if (title && rows.length < 100 && url && /^https?:$/.test(url.protocol) && !url.username && !url.password && url.href.length <= 2000) {
        const time = Date.parse(item.pubDate);
        rows.push({ source, title, url: url.href, time: Number.isFinite(time) ? time : null, comments: Number(item['slash:comments']) || 0 });
      }
      item = undefined;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (!rows.length) throw Error('No usable headlines');
  // HN publishes in front-page rank order. Ars exposes discussion counts, not page views.
  if (source === 'Ars Technica') rows.sort((a,b) => b.comments - a.comments || (b.time ?? 0) - (a.time ?? 0));
  return rows.map(({ comments, ...headline }) => headline);
}

async function download(url) {
  // Fixed destinations only; don't follow redirects, fetch story URLs or forward owner headers.
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(6500) });
  if (!res.ok) { await res.body?.cancel(); throw Error('Feed unavailable'); }
  const chunks = []; let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > 1024 * 1024) throw Error('Feed too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createFeeds({ read = download, now = Date.now, random = Math.random } = {}) {
  let cache, until = 0, pending, round = 0;
  const lastShown = new Map();
  async function refresh() {
    const missing = [];
    const lists = await Promise.all([...sources].map(async ([name, url]) => {
      try { return parseFeed(await read(url), name); }
      catch { missing.push(name); return []; }
    }));
    const items = [], seen = new Set(), counts = new Map();
    // Represent both sources, then favor unseen URLs and least-recent repeats.
    // Within equally fresh choices, balance the mix and weight higher ranks.
    const candidates = lists.flatMap(list => list.slice(0, 20).map((row, rank) => ({ row,
      last: lastShown.get(row.url) ?? 0, priority: -Math.log(1 - random()) * (rank + 1) })));
    const count = source => counts.get(source) ?? 0;
    while (items.length < 5) {
      const best = candidates.filter(c => !seen.has(c.row.url)).sort((a,b) =>
        Number(count(a.row.source) > 0) - Number(count(b.row.source) > 0) || a.last - b.last ||
        count(a.row.source) - count(b.row.source) || a.priority - b.priority)[0];
      if (!best) break;
      items.push(best.row); seen.add(best.row.url); counts.set(best.row.source, count(best.row.source) + 1);
    }
    if (items.length) {
      round++;
      for (const url of seen) lastShown.set(url, round);
      for (const [url, last] of lastShown) if (round - last >= 8) lastShown.delete(url);
    }
    cache = { items, missing: missing.sort() }; until = now() + (missing.length ? 60_000 : 600_000);
    return cache;
  }
  return (force = false) => pending ?? (!force && now() < until ? cache : (pending = refresh().finally(() => { pending = undefined; })));
}
