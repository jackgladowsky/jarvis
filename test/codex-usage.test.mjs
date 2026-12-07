import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountUsage, createCodexUsage, recentTokens } from '../src/dashboard/codex-usage.mjs';
import { createSessionTrace } from '../src/trace/session-trace.mjs';
import { archiveSession } from '../src/trace/archive-session.mjs';

function fixture(replies) {
  // Separate process, real stdio framing, no credentials or Codex installation.
  return (_bin, args, options) => {
    assert.deepEqual(args, ['app-server', '--listen', 'stdio://']);
    const js = `const replies=${JSON.stringify(replies)};
      require('readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method}=JSON.parse(line); if(!id) return;
        process.stdout.write(JSON.stringify({id,...replies[method]})+'\\n');
      });`;
    return spawn(process.execPath, ['-e', js], options);
  };
}
const login = { initialize: { result: {} }, 'account/read': { result: { account: { type:'chatgpt',email:'private@example.test' } } } };
test('Codex reads only account aggregates; partial token RPC failures preserve quota', async () => {
  const limits = { rateLimits: { primary: { usedPercent:100 } }, rateLimitsByLimitId: { codex: {
    primary: { usedPercent:12, windowDurationMins:300, resetsAt:2000000000 }, secondary: { usedPercent:0, windowDurationMins:10080 } } } };
  for (const lifetimeTokens of [null, 0, 450000]) {
    const replies = { ...login, 'account/rateLimits/read': { result:limits }, 'account/usage/read': lifetimeTokens === null
      ? { error: { message:'unsupported' } } : { result:{ summary:{ lifetimeTokens } } } };
    assert.deepEqual(await accountUsage({ start:fixture(replies) }), { accountTokens:lifetimeTokens, windows:[
      { left:88, minutes:300, resetsAt:2000000000000 }, { left:100, minutes:10080, resetsAt:null }] });
  }
  assert.deepEqual(await accountUsage({ start:fixture({ ...login, 'account/read': { result:{ account:{ type:'apikey' } } } }) }),
    { windows:[], accountTokens:null });
});
test('local estimate deduplicates Codex usage across archived and plain traces', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-')); t.after(() => rm(dir, {force:true, recursive:true}));
  for (const sessionId of ['one','two']) {
    const trace = createSessionTrace({ dir, sessionId, chatId:1 });
    for (const [provider,responseId,n] of [['openai-codex','repeat',15],['openai','ignore',999],['openai-codex',sessionId,2]]) {
      await trace.record({type:'model.attempt.end',message:{provider,responseId,usage:{ totalTokens:n }}});
    }
    await trace.record({type:'session.end'});
    if (sessionId === 'one') await archiveSession(join(dir, sessionId));
  }
  assert.deepEqual(await recentTokens(dir, Date.now()), { tokens:19, partial:false });
  assert.deepEqual(await recentTokens(dir, Date.now()+8*86400_000), { tokens:0, partial:false });
});
test('unavailable account does not block local estimates; coalesce and expire cache', async () => {
  let n=0, time=10;
  const usage=createCodexUsage({ now:()=>time, account:async()=>{ n++; throw Error('private'); }, local:async()=>({tokens:42,partial:false}) });
  const [a,b]=await Promise.all([usage(),usage()]); assert.deepEqual(a,b); assert.equal(a.recent.tokens,42); assert.deepEqual(a.windows,[]);
  await usage(); assert.equal(n,1); time+=300000; await usage(); assert.equal(n,2);
});
