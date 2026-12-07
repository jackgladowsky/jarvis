import { homedir } from 'node:os';
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { loadAuth } from '../mcp/google-mcp.mjs';

import { youtubeProfile } from '../mcp/google-profiles.mjs';
const videoId = id => typeof id === 'string' && /^[\w-]{11}$/.test(id);
const channelId = id => typeof id === 'string' && /^UC[\w-]{22}$/.test(id);
const plain = s => typeof s === 'string' ? s.trim().slice(0, 220) : '';
function shuffle(list, random) {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [result[i], result[j]] = [result[j], result[i]]; }
  return result;
}
function pick(id, snippet, reason) {
  if (!videoId(id) || !plain(snippet?.title) || !channelId(snippet?.channelId)) return;
  return { id, title: plain(snippet.title), channel: plain(snippet.channelTitle), reason };
}

// No watch history, playlists other than channel uploads, external search, or model calls.
export async function buildPool(list, random = Math.random) {
  const subscriptions = new Set(); let pageToken, partial = false;
  // Need complete membership to honestly call a channel a discovery. Bound large accounts.
  for (let page = 0; page < 20; page++) {
    const data = await list('subscriptions', { part:'snippet', mine:'true', maxResults:50,
      fields:'nextPageToken,items/snippet/resourceId/channelId', ...(pageToken && { pageToken }) });
    for (const x of data.items) if (channelId(x.snippet?.resourceId?.channelId)) subscriptions.add(x.snippet.resourceId.channelId);
    pageToken = data.nextPageToken; if (!pageToken) break;
  }
  const followed = [], discover = [], likedIds = new Set();
  const sampled = shuffle(subscriptions, random).slice(0, 6);
  if (sampled.length) {
    const channels = await list('channels', { part:'contentDetails', id:sampled.join(','), fields:'items/contentDetails/relatedPlaylists/uploads' });
    const results = await Promise.allSettled(channels.items.map(async x => {
      const playlistId = x.contentDetails?.relatedPlaylists?.uploads;
      if (!playlistId) return [];
      const uploads = await list('playlistItems', { part:'snippet,status', playlistId, maxResults:8,
        fields:'items(status/privacyStatus,snippet(title,resourceId/videoId,videoOwnerChannelId,videoOwnerChannelTitle))' });
      return uploads.items.filter(v => v.status?.privacyStatus === 'public' && subscriptions.has(v.snippet?.videoOwnerChannelId)).map(v =>
        pick(v.snippet.resourceId?.videoId, { ...v.snippet, channelId:v.snippet.videoOwnerChannelId, channelTitle:v.snippet.videoOwnerChannelTitle }, 'From your subscriptions')).filter(Boolean);
    }));
    for (const r of results) { if (r.status === 'fulfilled') followed.push(...r.value); else partial = true; }
  }
  if (!pageToken) {
    try {
      const liked = await list('videos', { part:'snippet', myRating:'like', maxResults:50, fields:'items(id,snippet(title,categoryId,tags))' });
      for (const x of liked.items) likedIds.add(x.id);
      const seed = shuffle(liked.items, random).find(x => plain(x.snippet?.title) && (x.snippet.tags?.some(t => plain(t)) || /^\d+$/.test(x.snippet.categoryId)));
      if (seed) {
        const s = seed.snippet, tag = s.tags?.map(plain).find(Boolean);
        // One discovery search per pool, not per dashboard read or reshuffle.
        const data = await list('search', { part:'snippet', type:'video', maxResults:30,
          ...(tag ? { q:tag.slice(0, 80) } : { videoCategoryId:s.categoryId }), fields:'items(id/videoId,snippet(title,channelId,channelTitle))' });
        for (const x of data.items) if (!subscriptions.has(x.snippet?.channelId) && !likedIds.has(x.id?.videoId)) {
          const row = pick(x.id?.videoId, x.snippet, `Because you liked “${plain(s.title)}”`); if (row) discover.push(row);
        }
      }
    } catch { partial = true; }
  } else partial = true;
  return { followed:followed.filter(v => !likedIds.has(v.id)), discover, partial };
}

const privateDir = join(homedir(), '.jarvis/youtube');
async function identity() {
  try {
    const s = await lstat(join(privateDir, 'grant.json'));
    if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o077 || s.nlink !== 1) throw Error();
    return `${s.ino}:${s.ctimeMs}`;
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function fetchPool() {
  const { oauth } = await loadAuth(privateDir, privateDir, youtubeProfile.scope);
  const { token } = await oauth.getAccessToken(); if (!token) throw Error();
  return buildPool(async (resource, params) => {
    const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`); url.search = new URLSearchParams(params);
    const r = await fetch(url, { headers:{ Authorization:`Bearer ${token}` }, redirect:'error', signal:AbortSignal.timeout(8000) });
    if (!r.ok) { await r.body?.cancel(); throw Error('YouTube unavailable'); }
    const data = await r.json(); if (!Array.isArray(data.items)) throw Error('Invalid YouTube response'); return data;
  });
}

export function createYoutube({ key = identity, fetch = fetchPool, random = Math.random, now = Date.now } = {}) {
  let owner, pool, picks, pending, updated = 0, retryAt = 0;
  return async (different = false) => {
    const current = await key();
    if (current !== owner) { owner = current; pool = picks = pending = undefined; retryAt = 0; }
    if (!current) return { status:'disconnected', items:[] };
    if (pending) return pending;
    if (picks && !different) return picks;
    const run = async () => {
      // Reuse candidates while shuffling; ordinary visits never rotate the selection.
      if (!pool || now() - updated >= 3600_000) {
        if (now() < retryAt) return { status:'unavailable', items:picks?.items ?? [] };
        try {
          const fresh = await fetch(); if (owner !== current) return { status:'disconnected', items:[] };
          pool = fresh; updated = now();
        } catch { if (owner === current) retryAt = now() + 60_000; return { status:'unavailable', items:owner === current ? picks?.items ?? [] : [] }; }
      }
      const prior = new Set(picks?.items.map(i => i.id)), seen = new Set(), items = [];
      for (const [rows, max] of [[pool.followed,3],[pool.discover,2]]) {
        let n = 0;
        for (const row of shuffle(rows,random).sort((a,b) => Number(prior.has(a.id)) - Number(prior.has(b.id)))) {
          if (seen.has(row.id)) continue;
          items.push(row); seen.add(row.id); if (++n === max) break;
        }
      }
      picks = { status:pool.partial ? 'partial' : 'ok', items }; return picks;
    };
    const p = run(); pending = p;
    try { return await p; } finally { if (pending === p) pending = undefined; }
  };
}
