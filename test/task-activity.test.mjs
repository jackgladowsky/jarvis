import assert from 'node:assert/strict';
import test from 'node:test';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { taskActivity } from '../src/tasks/activity.mjs';

test('owner activity projects checkpoints and parallel worker tool lifetimes without their payloads', async t => {
  const h=openSharedChat(':memory:'); t.after(()=>h.close());
  const s=h.openTasks(); h.append({role:'user',surface:'web',runId:'r',text:'Fixture'});
  const id=s.enqueue('r','1','Compare plans\nextra inputs').id;
  const {id: scheduledId}=s.enqueue('r','2','Tomorrow',{dueAt:Date.now()+86400000});
  const a=taskActivity(s.activityRows), pushes=[]; const off=a.subscribe(rows=>pushes.push(rows));
  const runningRow=()=>a.snapshot().find(row=>row.id===id);
  assert.equal(s.claim().id,id); a.started(id); s.checkpoint(id,'Found prices.\nLong working notes'); a.changed();
  const call=(type,toolName,toolCallId,more={})=>a.observe({kind:'worker',type,runId:`worker:${id}:fixture`,toolName,toolCallId,arguments:{text:'PRIVATE'},result:'PRIVATE',...more});
  call('tool.start','exa__web_search_exa','first'); call('tool.start','jarvis_project','second');
  assert.equal(runningRow().tool,'Working on the preview'); call('tool.outcome','jarvis_project','second');
  call('tool.start','jarvis_project','nope',{kind:undefined});
  await Promise.resolve(); assert.equal(pushes.length,1); const [rows]=pushes;
  const row=rows.find(row=>row.id===id), scheduled=rows.find(row=>row.id===scheduledId);
  assert.equal(rows.length,2); assert.equal(row.trigger,'now'); assert.equal(scheduled.trigger,'once'); assert.equal(row.title,'Compare plans'); assert.equal(row.note,'Found prices.');
  assert.equal(row.tool,'Searching the web'); assert.ok(row.updatedAt>0); assert.ok(row.toolSince>0);
  assert.doesNotMatch(JSON.stringify(row),/extra inputs|Long working notes|PRIVATE/);
  call('tool.outcome','exa__web_search_exa','first'); assert.equal(runningRow().tool,null);
  s.finish(id,'blocked','Which plan?\nextra'); a.stopped(id); assert.equal(runningRow().note,'Which plan?');
  off(); await Promise.resolve(); assert.equal(pushes.length,1);
});

test('a scheduled worker keeps its origin through execution and completion; recurring work re-arms', t => {
  const h=openSharedChat(':memory:'); t.after(()=>h.close());
  const s=h.openTasks(), due=Date.UTC(2026,11,8,12); h.append({role:'user',surface:'web',runId:'r',text:'Fixture'});
  const snap=taskActivity(s.activityRows).snapshot;
  for(const [call,dailyTime] of [['once',null],['recurring','12:00']]) {
    const {id}=s.enqueue('r',call,'Work',{dueAt:due,timeZone:'UTC',dailyTime}); const get=()=>snap().find(t=>t.id===id);
    assert.equal(get().state,'scheduled'); assert.equal(get().nextAt,due); assert.equal(get().trigger,call);
    s.claim(due); assert.equal(get().state,'running'); assert.equal(get().nextAt,null); assert.equal(get().trigger,call);
    s.finish(id,'done','Complete'); s.publish(due); assert.equal(get().trigger,call);
    assert.equal(get().state,dailyTime?'scheduled':'done'); assert.equal(get().nextAt,dailyTime?due+86400000:null);
  }
});

test('private review details and full finished results never appear in the drawer',()=>{
  const h=openSharedChat(':memory:'); try {
    const s=h.openTasks(); h.append({role:'user',surface:'web',runId:'r',text:'x'});
    for(const [kind,state] of [['gmail_digest','blocked'],['proactive_review','done'],['task','done']]) {
      const {id}=s.enqueue('r',kind,kind==='task'?'Test task':'private preferences',{kind});s.claim();
      s.checkpoint(id,kind==='task'?'Tested':'private mail');s.finish(id,state,'secret deliverable');
    }
    s.enqueue('r','reminder','Reminder',{kind:'reminder'});
    const rows=taskActivity(s.activityRows).snapshot(); assert.equal(rows.length,3);
    assert.doesNotMatch(JSON.stringify(rows),/private preferences|private mail|secret deliverable|Reminder/);
  } finally {h.close();}
});
