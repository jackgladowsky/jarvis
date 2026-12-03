import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPool, createYoutube } from '../src/dashboard/youtube.mjs';
import { readonlyGrant } from '../src/google-consent.mjs';
import { youtubeProfile } from '../src/mcp/google-profiles.mjs';

const channel = n => 'UC' + String(n).padStart(22,'0'), id = n => String(n).padStart(11,'0');
const video = n => ({ id:id(n), title:'synthetic video', channel:'channel', reason:'reason' });
test('YouTube consent accepts only its separate read-only scope', () => {
  const token = { scope:youtubeProfile.scope, access_token:'fixture', refresh_token:'fixture' };
  assert.equal(readonlyGrant(token,youtubeProfile).scope,'https://www.googleapis.com/auth/youtube.readonly');
  assert.throws(() => readonlyGrant({ ...token, scope:token.scope + ' email' },youtubeProfile));
});
test('uploads and discovery exclude liked videos; all subscription pages constrain discovery', async () => {
  const seen = [];
  const pool = await buildPool(async (resource,p) => {
    seen.push(resource);
    if (resource === 'subscriptions') return {items:[{snippet:{resourceId:{channelId:channel(p.pageToken ? 2 : 1)}}}], ...(!p.pageToken && {nextPageToken:'two'})};
    if (resource === 'channels') return {items:[{contentDetails:{relatedPlaylists:{uploads:'up'}}}]};
    if (resource === 'playlistItems') return {items:[1,2].map(n => ({status:{privacyStatus:'public'},snippet:{resourceId:{videoId:id(n)},videoOwnerChannelId:channel(1),title:'Upload'}}))};
    if (resource === 'videos') return {items:[{id:id(2),snippet:{title:'Gardening',tags:['seedlings']}}]};
    assert.equal(resource,'search'); assert.equal(p.q,'seedlings');
    return {items:[1,2,3].map(n => ({id:{videoId:id(n)},snippet:{channelId:channel(n),title:'Result'}}))};
  });
  assert.deepEqual(pool.followed.map(x=>x.id),[id(1)]); assert.deepEqual(pool.discover.map(x=>x.id),[id(3)]);
  assert.match(pool.discover[0].reason,/Gardening/); assert.equal(seen.filter(x=>x==='search').length,1);
});
test('five stable picks, deliberate rotation reuses the pool and disconnect clears personal data', async () => {
  let grant=null, reads=0, time=0;
  const get=createYoutube({ key:async()=>grant, now:()=>time, random:()=>0.5, fetch:async()=>{
    reads++; return { followed:[1,2,3,4,5,6,1].map(video), discover:[7,8,9,10].map(video), partial:false };
  } });
  assert.equal((await get()).status,'disconnected'); assert.equal(reads,0); grant='A';
  const [a,b]=await Promise.all([get(),get()]); assert.equal(reads,1); assert.deepEqual(a,b); assert.equal(a.items.length,5);
  time+=86400000; assert.deepEqual(await get(),a); assert.equal(reads,1);
  const c=await get(true); assert.equal(new Set([...a.items,...c.items].map(x=>x.id)).size,10); assert.equal(reads,2);
  await get(true); assert.equal(reads,2); grant=null; assert.deepEqual(await get(),{status:'disconnected',items:[]});
});
test('missing likes and empty subscriptions do not become generic trending videos', async()=>{
  const pool=await buildPool(async resource=>{assert.ok(['subscriptions','videos'].includes(resource));return {items:[]};});
  assert.deepEqual(pool,{followed:[],discover:[],partial:false});
});
