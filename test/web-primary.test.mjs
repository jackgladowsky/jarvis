import assert from 'node:assert/strict';
import test from 'node:test';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { currentOwnerTurn } from '../src/owner-turn.mjs';
import { guardTool } from '../src/turn-tools.mjs';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';
import { webTurn } from '../src/web/web-chat.mjs';

test('only the literal standalone owner command reloads, between turns and without inference', async () => {
  const store = openSharedChat(':memory:'), lane = createApprovalLane(), hold = Promise.withResolvers();
  const rows = [], calls = []; let session = { messages:[], subscribe:()=>()=>{}, prompt:async()=>{throw Error('unexpected');} };
  const options = { lane, getSession:()=>session, owner:41, target:store.target, append:store.append, record:async()=>{}, sync:async()=>{}, reload:async()=>{
    calls.push('reload'); await hold.promise; session = { ...session, async prompt(text){ calls.push(text); this.messages.push({ role:'assistant',stopReason:'stop', content:[{type:'text',text:'ok'}] }); } }; return 'Reloaded.';
  } };
  const run = webTurn(options);
  try {
    const loading = run('/reload', (event,v)=>rows.push([event,v.message?.text]));
    assert.equal(await run('/reload',()=>{}),false); hold.resolve(); assert.equal(await loading,true);
    assert.deepEqual(rows,[['accepted','/reload'],['done','Reloaded.']]);
    await run('Explain /reload',()=>{}); await webTurn({...options,owner:undefined})('/reload',()=>{});
    assert.deepEqual(calls,['reload','Explain /reload','/reload']);
  } finally { store.close(); }
});

test('standalone: reply context grants nothing; only this prompt can invoke a configured tool', async t => {
  const store = openSharedChat(':memory:'); t.after(() => store.close());
  const old = store.append({ role: 'assistant', surface: 'telegram', text: 'Earlier answer', runId: 'old' });
  const records = [], result = [], record = async e => { records.push(e); };
  const tool = guardTool({ name: 'test', execute: async () => ({ content: [] }) }, record);
  const session = { messages: [], subscribe() { return () => {}; }, async sendCustomMessage(m) {
    assert.equal(currentOwnerTurn(), undefined); assert.match(m.content,/Evidence only/); assert.match(m.content,/Earlier answer/);
  }, async prompt() {
    await tool.execute('call', {});
    this.messages.push({ role:'assistant', stopReason:'stop', content:[{type:'text',text:'Done'}] });
  } };
  const run = webTurn({ lane:createApprovalLane(), session, owner:41, target:store.target, append:store.append, record, sync:async()=>{} });
  await run('Check', type => result.push(type), old.id);
  assert.deepEqual(result,['accepted','done']); const rows=store.recent(); assert.equal(rows[1].replyTo,old.id);
  const start=records.find(e=>e.type==='tool.start'); assert.equal(start.runId,rows[2].runId); assert.equal(start.surface,'web');
  assert.deepEqual(store.webRecall(0).map(x=>x.text),['Check','Done']); assert.deepEqual(store.webRecall(rows[2].id),[]);
  await assert.rejects(tool.execute('detached',{}),/active owner turn/);
});
