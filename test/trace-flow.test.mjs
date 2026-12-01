import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { createSessionTrace, readTraceEvent } from '../src/trace/session-trace.mjs';
import { instrumentModelRuntime, subscribeSessionTrace } from '../src/trace/model-trace.mjs';
import { openRunSession } from '../src/pi-session.mjs';
import { attachOwnerChat } from '../src/telegram/telegram-chat.mjs';
import { guardTool } from '../src/turn-tools.mjs';
import { createOwnerNotes } from '../src/memory/owner-notes.mjs';
import { createRecentChatRestore } from '../src/memory/recent-chat.mjs';
import { currentOwnerTurn } from '../src/owner-turn.mjs';

test('reconstruct an owner DM, two inference attempts, a long tool result and a delivery from disk', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-trace-flow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sm = SessionManager.inMemory(dir), sessionId = sm.getSessionId(), chatId = 41;
  const store = join(dir, '.jarvis', 'traces', 'sessions');
  const trace = createSessionTrace({ dir: store, sessionId, chatId });
  const rt = await ModelRuntime.create({ authPath: join(dir,'auth.json'), modelsPath: null,
    modelsStorePath: join(dir,'catalog.json'), refreshOnCreate: false, allowModelNetwork: false });
  await rt.setRuntimeApiKey('openai', 'offline-fixture-only');
  const model = rt.getModel('openai','gpt-6.2-sol');
  const big = 'START-' + 'q'.repeat(40000) + '-FINAL-LINE';
  let count = 0;
  // Real Pi loop, deterministic provider: no network, OAuth or user data.
  rt.streamSimple = (m, context, opts) => {
    const first = ++count === 1;
    const message = { role:'assistant', provider:m.provider, model:m.id, api:m.api, timestamp:Date.now(),
      usage:{input:30,output:5,cacheRead:0,cacheWrite:0,totalTokens:35,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
      content:first ? [{type:'toolCall', id:'fixture-call', name:'jarvis_lookup', arguments:{query:'cpu'}}] : [{type:'text',text:'Measured.'}],
      stopReason:first ? 'toolUse' : 'stop' };
    return { async *[Symbol.asyncIterator]() {
      await opts.onPayload?.({model:m.id,input:context.messages},m);
      yield {type:'done', reason:message.stopReason, message};
    }, result:async () => message };
  };
  const fixtureStream = rt.streamSimple;
  instrumentModelRuntime(rt, trace.record);
  const lookup = guardTool({name:'jarvis_lookup',label:'Lookup',description:'Synthetic tool.',
    parameters:{type:'object',properties:{query:{type:'string'}},required:['query']},
    execute:async()=>({content:[{type:'text',text:big}], details:{test:true}}),
  },trace.record);
  await writeFile(join(dir, 'MEMORY.md'), 'Workshop: Friday.', { mode: 0o600 });
  const session = await openRunSession({ cwd:dir,agentDir:dir,modelRuntime:rt,model,tools:[lookup],sessionManager:sm,
    ownerNotes: createOwnerNotes({ dir, ownerId: chatId }) });
  const unsubscribe = subscribeSessionTrace(session,trace.record);
  t.after(() => { unsubscribe(); session.dispose(); });
  let handler;
  attachOwnerChat({ on: (_,fn) => handler=fn },chatId,session,{record:trace.record});
  await handler({message:{message_id:7,chat:{id:chatId,type:'private'},from:{id:chatId,is_bot:false},text:'Inspect this.'},
    replyWithChatAction: async()=>{}, reply:async text=>{assert.equal(text,'Measured.');return {message_id:8,text,chat:{id:chatId,type:'private'},from:{id:55,is_bot:true}};}});
  await writeFile(join(dir, 'MEMORY.md'), 'Workshop: Monday.');
  await handler({message:{message_id:9,chat:{id:chatId,type:'private'},from:{id:chatId,is_bot:false},text:'Check again.'},
    replyWithChatAction:async()=>{}, reply:async()=>({message_id:10})});
  await trace.flush();
  const location=join(store,sessionId);
  const rows=(await readFile(join(location,'events.jsonl'),'utf8')).trimEnd().split('\n').map(JSON.parse);
  const events=await Promise.all(rows.map(r=>readTraceEvent(location,r)));
  assert.ok(rows.every((r,i)=>r.sessionId===sessionId && r.chatId===chatId && r.role && (!i || r.seq>rows[i-1].seq)));
  const inbound=events.find(e=>e.type==='telegram.inbound'); assert.equal(inbound.role,'user'); assert.equal(inbound.text,'Inspect this.');
  const turn=events.filter(e=>e.runId===inbound.runId);
  assert.equal(new Set(turn.map(e=>e.attemptId).filter(Boolean)).size,2);
  const lookupEvents=turn.filter(e=>e.toolCallId==='fixture-call');
  const attemptStart = turn.find(e=>e.type==='model.attempt.start');
  assert.equal(lookupEvents.find(e=>e.type==='tool.start').attemptId, attemptStart.attemptId);
  assert.ok(turn.some(e=>e.type==='model.attempt.payload' && e.attemptId===attemptStart.attemptId));
  assert.ok(lookupEvents.some(e=>JSON.stringify(e).includes(big))); assert.ok(lookupEvents.some(e=>JSON.stringify(e).includes('cpu')));
  const receipt = turn.find(e=>e.deliveredMessageId===8);
  assert.ok(receipt.messageId && receipt.attemptId && receipt.attemptId !== attemptStart.attemptId);
  const finalMessage = turn.find(e=>e.type==='pi.message_end' && e.messageId===receipt.messageId);
  assert.equal(finalMessage.attemptId, receipt.attemptId);
  assert.equal(finalMessage.message.content[0].text, 'Measured.');
  assert.ok(turn.some(e=>JSON.stringify(e).includes('totalTokens')));
  const voice = (await readFile(new URL('../SOUL.md', import.meta.url), 'utf8')).trim();
  assert.match(attemptStart.context.systemPrompt, /loaded the following principles from its own SOUL\.md at session start, not from your workspace/);
  assert.match(attemptStart.context.systemPrompt, /core of your personality/);
  assert.ok(voice && attemptStart.context.systemPrompt.includes(voice));
  assert.match(attemptStart.context.systemPrompt, /Ask for explicit confirmation before destructive changes/);
  const second = events.find(e=>e.deliveredMessageId===10);
  assert.notEqual(second.runId, inbound.runId);
  const nextContext = events.find(e=>e.runId===second.runId && e.type==='model.attempt.start').context;
  assert.ok(turn.filter(e=>e.type==='model.attempt.start').every(e=>JSON.stringify(e.context.messages).includes('Workshop: Friday.')));
  assert.match(JSON.stringify(nextContext.messages), /Workshop: Monday/);
  assert.doesNotMatch(JSON.stringify(nextContext), /Workshop: Friday/);
  assert.doesNotMatch(nextContext.systemPrompt, /Workshop: Monday/);
  assert.doesNotMatch(JSON.stringify(session.messages), /Workshop:/);
  assert.ok(JSON.stringify(nextContext.messages).includes('Inspect this.'));
  assert.ok(JSON.stringify(nextContext.messages).includes(big));
  // A fresh process knows only the Telegram receipt. It must find the right run without exposing content.
  const cli = fileURLToPath(new URL('../src/inspect-trace.mjs', import.meta.url));
  const {stdout} = await promisify(execFile)(process.execPath,[cli,'--delivered',String(chatId),'8'],{env:{HOME:dir}});
  assert.ok(!stdout.includes('Inspect this.'));
  const timeline = stdout.trim().split('\n').map(JSON.parse);
  assert.equal(timeline.length, turn.length);
  assert.ok(timeline.every(e=>e.sessionId===sessionId && e.runId===inbound.runId));

  // New Pi session, same bot: peek at actual model inputs without a second poller.
  const fresh = await openRunSession({ cwd:dir, agentDir:dir, modelRuntime:rt, model });
  t.after(() => fresh.dispose());
  const restoreEvents = [];
  const restore = createRecentChatRestore({ root:store, ownerId:chatId, session:fresh, limit:40,
    record:async e => { assert.equal(currentOwnerTurn(), undefined); restoreEvents.push(e); } });
  const contexts = [];
  rt.streamSimple = (m,c,o) => { contexts.push(JSON.stringify(c.messages)); return fixtureStream(m,c,o); };
  attachOwnerChat({ on:(_,fn) => handler=fn },chatId,fresh,{restore});
  const update = (id,text,from=chatId) => handler({me:{id:55},message:{message_id:id,chat:{id:chatId,type:'private'},from:{id:from,is_bot:false},text},
    replyWithChatAction:async()=>{},reply:async()=>({message_id:id+1})});
  await update(11,'untrusted',89); assert.deepEqual(restoreEvents, []);
  await update(12,'What was I checking?'); await update(14,'Thanks');
  assert.equal(contexts.length, 2); assert.equal(restoreEvents.length, 1);
  assert.equal(restoreEvents[0].count, 3); // two DMs, one verifiable receipt
  for (const c of contexts) {
    assert.equal(c.split('Inspect this.').length - 1, 1);
    assert.ok(c.includes('Measured.') && c.includes('Check again.') && c.includes('What was I checking?'));
    assert.ok(!c.includes(big) && !c.includes('fixture-call') && !c.includes('untrusted'));
  }
});
