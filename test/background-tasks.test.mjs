import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { createBackgroundTasks } from '../src/tasks/background.mjs';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';
import { withWebOwnerTurn } from '../src/owner-turn.mjs';

async function until(fn) { for(let i=0;i<300;i++){ if(fn()) return; await wait(5); } assert.fail('Timed out waiting for worker'); }
const source = {role:'user',surface:'web',runId:'request',text:'Research the public options.'};

test('restart pauses interrupted work; checkpoints and undelivered results survive, with one linked publication', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-tasks-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture.sqlite'); let h=openSharedChat(path), s=h.openTasks();
  const origin=h.append(source);
  const a=s.enqueue('request','call1','Compare A and B'); assert.equal(s.enqueue('request','call1','Compare A and B').id,a.id);
  s.claim(); s.checkpoint(a.id,'Read A'); h.close();
  h=openSharedChat(path); s=h.openTasks(); s.recover(); assert.equal(s.get(a.id).state,'paused');
  assert.ok(s.resume(a.id,'Compare A and C')); const next=s.claim(); assert.equal(next.checkpoint,'Read A'); assert.equal(next.assignment,'Compare A and C');
  s.finish(a.id,'done','C is the best fit'); h.close();
  h=openSharedChat(path); s=h.openTasks(); s.recover(); let restored='';
  const sync=h.sync('web',{sendCustomMessage:async m=>{restored=m.content;}},20,async()=>{}); await sync();
  const delivery=s.publish(); assert.equal(delivery.replyTo,origin.id); await sync(); assert.match(restored,/C is the best fit/); h.close();
  h=openSharedChat(path); s=h.openTasks(); assert.equal(s.publish(),undefined); assert.equal(h.recent().filter(r=>r.runId.startsWith('task:')).length,1); h.close();
});

test('workers never occupy the interactive lane; only the owner can spawn and cancellation rejects late findings',async t=>{
  const h=openSharedChat(':memory:'), store=h.openTasks(); h.append(source);
  const lane=createApprovalLane(), release=Promise.withResolvers(), held=Promise.withResolvers();
  const bg=createBackgroundTasks({owner:7,record:async()=>{},intervalMs:5,deliver:fn=>lane.run(fn,()=>false),
    run:async (task,signal,checkpoint)=>{checkpoint('Reading sources'); await release.promise; return {state:'done',text:`Found ${task.assignment}`};}});
  bg.start(store); t.after(async()=>{release.resolve(); held.resolve(); await bg.close(); await lane.drain(); h.close();});
  let activity=[]; const unsubscribe=bg.activity.subscribe(rows=>{activity=rows;}); t.after(unsubscribe);
  const [spawn,manage]=bg.tools, params={assignment:'A',trigger:'now'};
  await assert.rejects(spawn.execute('1',params),/owner turn/);
  await assert.rejects(withWebOwnerTurn(8,'request',()=>spawn.execute('1',params)),/primary owner/);
  const owner=fn=>withWebOwnerTurn(7,'request',fn);
  await owner(async()=>{await assert.rejects(spawn.execute('1',{...params,trigger:'recurring'}),/timestamp/);
    for(let i=1;i<=4;i++) await spawn.execute(String(i),params);});
  await until(()=>store.list().filter(t=>t.checkpoint).length===3); assert.equal(store.get(4).state,'queued'); assert.equal(store.get(4).kind,'task');
  assert.equal(activity.filter(t=>t.state==='running' && t.note==='Reading sources').length,3);
  assert.equal(activity.filter(t=>t.state==='queued').length,1);
  assert.equal(await lane.run(()=> 'chat still works',()=>false),'chat still works');
  await owner(()=>manage.execute('cancel',{action:'cancel',id:1}));
  const busy=lane.run(()=>held.promise,()=>false); release.resolve(); await until(()=>store.get(4).state==='done');
  assert.equal(store.get(1).state,'cancelled'); assert.equal(h.recent().length,1);
  held.resolve(); await busy; await until(()=>h.recent().length===4); assert.ok(h.recent().slice(1).every(m=>m.role==='assistant' && m.replyTo===1));
});
