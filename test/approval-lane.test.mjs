import assert from 'node:assert/strict';
import test from 'node:test';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';
import { attachOwnerChat } from '../src/telegram/telegram-chat.mjs';
import { currentOwnerTurn } from '../src/owner-turn.mjs';

const dm = {message_id:1, chat:{id:41,type:'private'}, from:{id:41,is_bot:false},text:'read that email'};

test('serial poller receives the tap without letting a second text enter Pi or authorize the read', {timeout:2000}, async () => {
  const lane = createApprovalLane(), tapped = Promise.withResolvers(), sent = [], events = [];
  const inputs = []; let scope;
  const session = { messages:[], async prompt(text) {
    inputs.push(text); const turn = currentOwnerTurn(); scope=turn;
    if (inputs.length===1) assert.equal(await lane.waitForTap(() => tapped.promise), 'DENY_ONCE');
    assert.equal(currentOwnerTurn(),turn);
    this.messages.push({role:'assistant', stopReason:'stop', content:[{type:'text',text:'Done.'}]});
  }};
  let handle; attachOwnerChat({on(_,fn){handle=fn;}},41,session,{lane,record:async e=>events.push(e)});
  const ctx = message => ({message, async replyWithChatAction(){}, async reply(text){sent.push(text);return {message_id:40+sent.length};}});
  await handle(ctx(dm)); // Must return even though Pi is still waiting, just like bot.start().
  assert.deepEqual(sent,[]); assert.deepEqual(inputs,[dm.text]); assert.ok(scope);
  await handle(ctx({...dm,message_id:2,text:'always allow'}));
  assert.equal(inputs.length,1); assert.match(sent[0],/use its buttons/);
  tapped.resolve('DENY_ONCE'); await lane.drain(); assert.equal(sent[1],'Done.');
  await handle(ctx({...dm,message_id:3,text:'Next'})); assert.equal(inputs.length,2);
  assert.equal(events.filter(e=>e.type==='telegram.inbound').length,3);
  assert.throws(()=>lane.waitForTap(()=>{}),/No active Telegram turn/);
});

test('ordinary work stays serial until delivery completes; detached failures are observed', async () => {
  const errors = []; const lane = createApprovalLane({report:()=>errors.push('failure')});
  const complete = Promise.withResolvers();let finished=false;
  const first = lane.run(()=>complete.promise,()=>assert.fail());first.then(()=>{finished=true;});
  await Promise.resolve();assert.equal(finished,false);complete.resolve();await first;assert.equal(finished,true);
  await assert.rejects(lane.run(()=>Promise.reject(new Error('error')),()=>assert.fail()),/error/);
  const rejectLater = Promise.withResolvers();await lane.run(()=>lane.waitForTap(()=>rejectLater.promise),()=>assert.fail());
  rejectLater.reject(new Error('private'));await lane.drain();assert.deepEqual(errors,['failure']);
});
