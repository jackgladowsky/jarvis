import assert from 'node:assert/strict';
import test from 'node:test';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { taskActivity } from '../src/tasks/activity.mjs';

test('owner activity projects checkpoints and parallel worker tool lifetimes without their payloads', async t => {
  const h=openSharedChat(':memory:'); t.after(()=>h.close());
  const s=h.openTasks(); h.append({role:'user',surface:'web',runId:'r',text:'Fixture'});
  const id=s.enqueue('r','1','Compare plans\nextra inputs').id;
  s.enqueue('r','2','Tomorrow',{dueAt:Date.now()+86400000});
  const a=taskActivity(s.activityRows), pushes=[]; const off=a.subscribe(rows=>pushes.push(rows));
  assert.equal(s.claim().id,id); a.started(id); s.checkpoint(id,'Found prices.\nLong working notes'); a.changed();
  const call=(type,toolName,toolCallId,more={})=>a.observe({kind:'worker',type,runId:`worker:${id}:fixture`,toolName,toolCallId,arguments:{text:'PRIVATE'},result:'PRIVATE',...more});
  call('tool.start','exa__web_search_exa','first'); call('tool.start','jarvis_project','second');
  assert.equal(a.snapshot()[0].tool,'Working on the preview'); call('tool.outcome','jarvis_project','second');
  call('tool.start','jarvis_project','nope',{kind:undefined});
  await Promise.resolve(); assert.equal(pushes.length,1); const [row]=pushes[0];
  assert.equal(pushes[0].length,1); assert.equal(row.title,'Compare plans'); assert.equal(row.note,'Found prices.');
  assert.equal(row.tool,'Searching the web'); assert.ok(row.updatedAt>0); assert.ok(row.toolSince>0);
  assert.doesNotMatch(JSON.stringify(row),/extra inputs|Long working notes|PRIVATE/);
  call('tool.outcome','exa__web_search_exa','first'); assert.equal(a.snapshot()[0].tool,null);
  s.finish(id,'blocked','Which plan?\nextra'); a.stopped(id); assert.equal(a.snapshot()[0].note,'Which plan?');
  off(); await Promise.resolve(); assert.equal(pushes.length,1);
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
