import { SaxesParser } from 'saxes';

const sources = new Map([
  ['Hacker News', 'https://news.ycombinator.com/rss'],
  ['Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index'],
  ['selfh.st', 'https://selfh.st/rss/'],
  ['GamingOnLinux', 'https://www.gamingonlinux.com/article_rss.php'],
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
    if (item && path.length === 4 && ['title','link','pubDate'].includes(name)) { field = name; item[field] = ''; }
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
        rows.push({ source, title, url: url.href, time: Number.isFinite(time) ? time : null });
      }
      item = undefined;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (!rows.length) throw Error('No usable headlines');
  return rows.sort((a,b) => (b.time ?? 0) - (a.time ?? 0));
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

export function createFeeds({ read = download, now = Date.now } = {}) {
  let cache, until = 0, pending;
  async function refresh() {
    const missing = [];
    const lists = await Promise.all([...sources].map(async ([name, url]) => {
      try { return parseFeed(await read(url), name); }
      catch { missing.push(name); return []; }
    }));
    const items = [], seen = new Set();
    function add(row) {
      if (!row || seen.has(row.url) || items.length === 5) return;
      seen.add(row.url); items.push(row);
    }
    // Reserve a slot for each healthy source before filling with the newest stories.
    for (const list of lists) add(list.find(row => !seen.has(row.url)));
    lists.flat().sort((a,b) => (b.time ?? 0) - (a.time ?? 0)).forEach(add);
    cache = { items, missing: missing.sort() }; until = now() + (missing.length ? 60_000 : 600_000);
    return cache;
  }
  return (force = false) => pending ?? (!force && now() < until ? cache : (pending = refresh().finally(() => { pending = undefined; })));
}
