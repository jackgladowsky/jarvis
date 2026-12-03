import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { createBackgroundTasks } from '../src/tasks/background.mjs';
import { catchUpMs, oneShot } from '../src/tasks/one-shot.mjs';
import { withWebOwnerTurn } from '../src/owner-turn.mjs';

const source = {role:'user',surface:'web',runId:'origin',text:'Set a reminder.'};
const at = '2027-03-01T19:00:00-05:00', timeZone = 'America/New_York', due = Date.parse(at);
const when = (ms,kind) => ({dueAt:ms,timeZone:'UTC',kind});
const until=async f=>{for(let i=0;i<300;i++){if(f())return;await wait(5);}assert.fail('Dispatcher timed out');};

test('one-shot times reject implicit zones, normalized dates, DST gaps, wrong offsets and past instants',()=>{
  for (const [s,z] of [['2027-02-30T19:00:00-05:00',timeZone],['2027-03-14T02:30:00-05:00',timeZone],
    ['2027-11-07T01:30:00',timeZone],[at,'Mars/Test'],[at,'UTC'],[at,undefined]]) assert.throws(()=>oneShot(s,z,0));
  assert.throws(()=>oneShot(at,timeZone,due),/future/);
  const fold=off=>oneShot(`2027-11-07T01:30:00-${off}:00`,timeZone,0).dueAt;
  assert.equal(fold('05')-fold('04'),3600000);
  assert.deepEqual(oneShot(at,timeZone,due-1),{dueAt:due,timeZone});
});

test('verified owner schedules, moves and cancels reminders; no model, public query or worker needed',async t=>{
  let now=due-3600000, runs=0, busy=true;
  const h=openSharedChat(':memory:'), store=h.openTasks(); h.append(source);
  const bg=createBackgroundTasks({owner:7,now:()=>now,record:async()=>{},intervalMs:4,
    run:async()=>{runs++;throw Error('not a research assignment');},deliver:fn=>busy?false:fn()});
  bg.start(store); t.after(async()=>{await bg.close(); h.close();});
  const [spawn,manage]=bg.tools;
  const call=(tool,id,a)=>withWebOwnerTurn(7,'origin',async()=>JSON.parse((await tool.execute(id,a)).content[0].text));
  const req={trigger:'once',kind:'reminder',at,timeZone,assignment:'Submit the worksheet'};
  await assert.rejects(withWebOwnerTurn(8,'origin',()=>spawn.execute('bad',req)),/owner/);
  await assert.rejects(call(spawn,'bad',{...req,trigger:'now'})); await assert.rejects(call(spawn,'bad',{...req,timeZone:undefined}));
  const a=await call(spawn,'r',req), b=await call(spawn,'r',req); assert.deepEqual(a,b);
  assert.equal(a.dueUtc,'2027-03-02T00:00:00.000Z'); assert.equal(a.state,'scheduled');
  const c=await call(spawn,'c',req); await call(manage,'cancel',{action:'cancel',id:c.id});
  now=due; await until(()=>store.get(a.id).state==='done'); assert.equal(h.recent().length,1);
  const revised=await call(manage,'move',{action:'reschedule',id:a.id,at:'2027-03-01T19:05:00-05:00',timeZone});
  busy=false; await wait(20); assert.equal(h.recent().length,1);
  now=revised.dueAt; await until(()=>h.recent().length===2);
  assert.equal(h.recent()[1].text,'Reminder: Submit the worksheet');assert.equal(h.recent()[1].replyTo,1);
  assert.equal(runs,0); assert.equal(store.get(c.id).state,'cancelled'); assert.equal(store.publish(),undefined);
});

test('migrate immediate tasks; reopen scheduled work, catch up once and mark stale occurrences missed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-once-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'chat.sqlite'); const old=new DatabaseSync(path);
  old.exec(`CREATE TABLE background_tasks(id INTEGER PRIMARY KEY, origin TEXT NOT NULL, call TEXT NOT NULL,assignment TEXT NOT NULL,state TEXT NOT NULL,checkpoint TEXT NOT NULL DEFAULT '',result TEXT NOT NULL DEFAULT '', delivered INTEGER NOT NULL DEFAULT 0, UNIQUE(origin,call)) STRICT;
    INSERT INTO background_tasks(origin,call,assignment,state,checkpoint) VALUES('origin','old','Compare A','paused','A checked');`);old.close();
  let h=openSharedChat(path), s=h.openTasks(); h.append(source);
  assert.equal(s.get(1).kind,'research'); assert.equal(s.get(1).checkpoint,'A checked');
  const r=s.enqueue('origin','r','Reminder',when(due,'reminder')), w=s.enqueue('origin','w','Compare A and B',when(due,'research'));
  const stale=s.enqueue('origin','late','Old reminder',when(due-catchUpMs-1,'reminder'));
  const staleJob=s.enqueue('origin','late2','Old research',when(due-catchUpMs-1,'research'));
  assert.equal(s.resume(w.id,undefined,due-1),false); s.wake(due-catchUpMs-2); assert.equal(s.claim(due-catchUpMs-2),undefined); h.close();
  h=openSharedChat(path); s=h.openTasks(); s.recover(); s.wake(due);
  assert.equal(s.get(stale.id).state,'missed'); assert.equal(s.get(staleJob.id).state,'missed'); assert.equal(s.get(r.id).delivered,0);
  assert.equal(s.claim(due).id,w.id); assert.equal(s.claim(due),undefined); h.close();
  h=openSharedChat(path); s=h.openTasks(); s.recover(); s.wake(due+1000); assert.equal(s.get(w.id).state,'paused');
  assert.equal(s.publish().text,'Reminder: Reminder'); h.close();
  h=openSharedChat(path); s=h.openTasks(); s.wake(due+2000); assert.equal(s.publish(),undefined); assert.equal(h.recent().length,2); h.close();
});
