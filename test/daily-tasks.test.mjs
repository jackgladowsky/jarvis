import test from 'node:test';
import assert from 'node:assert/strict';
import {dailySlot} from '../src/tasks/daily.mjs';
import {openSharedChat} from '../src/memory/shared-chat.mjs';
import {createBackgroundTasks} from '../src/tasks/background.mjs';
import {withWebOwnerTurn} from '../src/owner-turn.mjs';

const utc=s=>Date.parse(s+'Z');
test('daily wall times survive both DST transitions; gaps skip and folds do not run twice',()=>{
  const ny='America/New_York';
  assert.equal(dailySlot(utc('2027-03-13T12:00'),ny,'07:00'),utc('2027-03-14T11:00'));
  assert.equal(dailySlot(utc('2027-03-13T07:30'),ny,'02:30'),utc('2027-03-15T06:30'));
  assert.equal(dailySlot(utc('2027-11-06T05:30'),ny,'01:30'),utc('2027-11-07T05:30'));
  assert.equal(dailySlot(utc('2027-11-07T05:30'),ny,'01:30'),utc('2027-11-08T06:30'));
});
test('daily digest coalesces downtime, advances cursor only with the posted result, and pauses on a blocker',async t=>{
  const h=openSharedChat(':memory:'),s=h.openTasks();h.append({role:'user',surface:'web',text:'Daily inbox digest',runId:'owner'});
  const now=utc('2027-03-01T06:00');
  const bg=createBackgroundTasks({owner:7,now:()=>now,record:async()=>{},intervalMs:60000});bg.start(s);t.after(async()=>{await bg.close();h.close();});
  const call=(i,id,args)=>withWebOwnerTurn(7,'owner',async()=>JSON.parse((await bg.tools[i].execute(id,args)).content[0].text));
  const req={trigger:'recurring',kind:'gmail_digest',at:'2027-03-02T07:00Z',timeZone:'UTC',assignment:'Summarize my inbox.'};
  const row=await call(0,'r',req);assert.deepEqual(await call(0,'r',req),row);assert.equal(row.dailyTime,'07:00');
  const late=utc('2027-03-09T07:15');s.wake(late);const first=s.claim(late);assert.equal(first.dueAt,utc('2027-03-09T07:00'));assert.equal(first.digestCursor,null);
  s.finish(row.id,'done','Summary');s.recover();assert.equal(s.get(row.id).digestCursor,null);s.publish(late);
  assert.equal(s.get(row.id).digestCursor,first.dueAt);assert.equal(s.get(row.id).dueAt,utc('2027-03-10T07:00'));assert.equal(s.publish(late),undefined);
  const next=s.claim(s.get(row.id).dueAt);s.finish(next.id,'blocked','Reconnect Gmail.');s.publish(next.dueAt);s.wake(next.dueAt+86400000);
  assert.equal(s.get(row.id).state,'blocked');assert.equal(s.get(row.id).digestCursor,first.dueAt);assert.equal(s.publish(next.dueAt),undefined);
  assert.equal(h.recent().length,3);assert.equal((await call(1,'stop',{action:'cancel',id:row.id})).state,'cancelled');assert.equal(s.claim(next.dueAt+86400000),undefined);
});
