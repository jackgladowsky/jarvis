import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFeed, createFeeds } from '../src/dashboard/feeds.mjs';
import { systemStats } from '../src/dashboard/system.mjs';

const rss = items => `<rss><channel>${items}</channel></rss>`;
const item = (url, title = 'News &amp; updates') => `<item><title>${title}</title><link>${url}</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>not exported</description></item>`;
test('RSS accepts plain headline fields only, rejects DTD and unusable links', () => {
  const xml = rss(item('https://news.example/post') + item('javascript:void(0)') + item('https://user@news.example/') + item('/relative'));
  assert.deepEqual(parseFeed(xml, 'Sample'), [{ source:'Sample', title:'News & updates', url:'https://news.example/post', time:1704067200000 }]);
  assert.throws(() => parseFeed('<!DOCTYPE rss>' + xml, 'Sample'));
});
test('popularity follows HN feed order and Ars discussion count, not publication order', () => {
  const xml = rss(item('https://ex.test/front') + item('https://ex.test/discussed').replace('</item>', '<slash:comments>42</slash:comments></item>'));
  assert.equal(parseFeed(xml, 'Ars Technica')[0].url, 'https://ex.test/discussed');
  assert.equal(parseFeed(xml, 'Hacker News')[0].url, 'https://ex.test/front');
});
test('mix both sources, rotate away from recent links, coalesce and cache reads', async () => {
  let calls = 0, now = 0;
  const feeds = createFeeds({ now: () => now, read: async url => {
    calls++;
    if (now > 600000 && url.includes('arstechnica')) throw Error('offline');
    return rss(Array.from({length: 12}, (_, i) => item(`${url}/${i}`)).join(''));
  } });
  const [a,b] = await Promise.all([feeds(), feeds()]);
  assert.deepEqual(a,b); assert.equal(calls, 2); assert.equal(a.items.length, 5);
  assert.deepEqual(new Set(a.items.map(row => row.source)), new Set(['Hacker News','Ars Technica']));
  await feeds(); assert.equal(calls, 2);
  now = 1000; const [forced, concurrent] = await Promise.all([feeds(true), feeds()]);
  assert.strictEqual(forced, concurrent); assert.equal(calls, 4); assert.deepEqual(forced.missing, []);
  assert.equal(new Set([...forced.items, ...a.items].map(x => x.url)).size, 10);
  assert.strictEqual(await feeds(), forced); assert.equal(calls, 4);
  now = 901000; const partial = await feeds(); assert.deepEqual(partial.missing, ['Ars Technica']); assert.equal(partial.items.length, 5);
  assert.ok(partial.items.every(x => x.source === 'Hacker News'));
});
test('disk capacity is read only for exact mounted paths; missing mounts never inherit root figures', async () => {
  const reads = [];
  const stats = await systemStats({ mounts: async () => '1 2 8:1 / / rw - ext4 dev rw\n2 1 8:2 / /srv rw - ext4 dev rw\n3 1 8:3 / /mnt/storage-old rw - ext4 dev rw', usage: async path => {
    reads.push(path); if (path === '/srv') throw Error(); return { blocks:100, bfree:30, bsize:1024 };
  } });
  assert.deepEqual(reads, ['/', '/srv']); assert.deepEqual(stats.disks, [ { path:'/', state:'mounted', used:71680, total:102400 }, { path:'/srv', state:'unavailable' }, { path:'/mnt/storage', state:'not-mounted' } ]);
});
