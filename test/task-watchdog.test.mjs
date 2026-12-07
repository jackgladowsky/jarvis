import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { openSharedChat } from '../src/memory/shared-chat.mjs';
import { withWebOwnerTurn } from '../src/owner-turn.mjs';
import { createBackgroundTasks } from '../src/tasks/background.mjs';

const minute = 60_000;
const done = {state:'done',text:'Finished'};
function fakeClock() {
  let at=0, id=0;
  const timers=new Map();
  return {now:()=>at, setTimeout(fn,delay){timers.set(++id,{fn,at:at+delay});return id;}, clearTimeout:id=>timers.delete(id),
    pending:()=>timers.size, advance(ms){
      const until=at+ms;
      for (;;) {
        const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
        if (!next || next[1].at>until) break;
        at=next[1].at;timers.delete(next[0]);next[1].fn();
      }
      at=until;
    }};
}
async function until(fn) {
  for(let i=0;i<200;i++){if(fn()) return;await wait(1);}
  assert.fail('Dispatcher did not settle');
}
async function attempt(t, options={kind:'repo'}, prior) {
  const chat=openSharedChat(':memory:'), store=chat.openTasks(), clock=fakeClock();
  const now=Date.parse('2027-03-01T19:00:00Z');
  chat.append({role:'user',surface:'web',runId:'req',text:'Do work'});
  const {id}=store.enqueue('req','1','Do work',options);
  if (prior) {store.claim(now);store.checkpoint(id,prior);store.pause(id);store.resume(id,undefined,now);}
  const release=Promise.withResolvers();
  let worker;
  const bg=createBackgroundTasks({owner:7, record:async()=>{}, deliver:async()=>{}, intervalMs:1, clock, now:()=>now,
    run:(_task,signal,checkpoint,repo)=>{worker={signal,checkpoint,repo};return release.promise;}});
  t.after(async()=>{release.resolve(done);await bg.close();chat.close();});
  bg.start(store);
  await until(()=>worker);
  return {...worker, clock, release, row:()=>store.get(id), cancel:()=>withWebOwnerTurn(7,'req',()=>bg.tools[1].execute('c',{action:'cancel',id})),
    observeStart:()=>bg.activity.observe({type:'tool.start',kind:'worker',runId:`worker:${id}:fake`,toolCallId:'tool',toolName:'jarvis_repo'})};
}

test('repo progress and a quiet bounded check can cross five minutes and complete',async t=>{
  const {clock,signal,checkpoint,repo,release,row}=await attempt(t);
  clock.advance(5*minute+30_000);assert.equal(signal.aborted,false);
  repo.progress('write:src/file:rev1');
  checkpoint('Staged the implementation');
  clock.advance(7*minute+45_000); // 15 seconds left on ordinary idle.
  const testRun=Promise.withResolvers();
  const checking=repo.check(async()=>{await testRun.promise;repo.checkedTree('tree1');});
  clock.advance(165_000);assert.equal(signal.aborted,false);assert.equal(row().state,'running');
  testRun.resolve();await checking;
  clock.advance(minute);release.resolve(done);
  await until(()=>row().state==='done');
  assert.equal(row().checkpoint,'Staged the implementation');
  assert.equal(clock.pending(),0);
});

test('tool starts alone do not prevent the idle failure; a late result cannot overwrite it',async t=>{
  const {clock,signal,observeStart,release,row}=await attempt(t);
  clock.advance(8*minute-1);observeStart();assert.equal(signal.aborted,false);
  clock.advance(1);assert.equal(signal.aborted,true);assert.equal(row().state,'failed');assert.match(row().result,/stalled/i);
  release.resolve(done);await wait(0);assert.equal(row().state,'failed');
});

test('resumed and alternating duplicate notes are still saved but do not reset the idle clock',async t=>{
  const {clock,checkpoint,signal,row}=await attempt(t,{kind:'task'},'Read source');
  clock.advance(minute);checkpoint('Reviewed the tests');
  clock.advance(2*minute);checkpoint('  READ   SOURCE ');
  clock.advance(minute);checkpoint('Reviewed the tests');
  clock.advance(5*minute);assert.equal(signal.aborted,true);assert.match(row().result,/stalled/i);
  assert.equal(row().checkpoint,'Reviewed the tests');
});

test('novel narration has finite idle credit even below the hard budget',async t=>{
  const {clock,checkpoint,row}=await attempt(t,{kind:'preview'});
  for(let i=1;i<=7;i++){clock.advance(2*minute);checkpoint(`Milestone ${i}`);}
  clock.advance(6*minute);
  assert.match(row().result,/stalled/i);assert.equal(row().checkpoint,'Milestone 7');
});

test('a check does not permanently renew idle if its outcome repeats',async t=>{
  const {clock,repo,row}=await attempt(t);
  repo.checkedTree('same-tree');
  clock.advance(7*minute);
  await repo.check(async()=>{clock.advance(2*minute);repo.checkedTree('same-tree');});
  assert.match(row().result,/stalled/i);
});

test('an unfinished repo check cannot bypass its bounded lease at review',async t=>{
  const {clock,signal,repo,row}=await attempt(t);
  for(let i=1;i<10;i++){clock.advance(3*minute);repo.progress(`write:${i}`);}
  const waiting=Promise.withResolvers(), checking=repo.check(()=>waiting.promise);
  clock.advance(3*minute-1);assert.equal(signal.aborted,false);
  clock.advance(1);assert.equal(signal.aborted,false);
  clock.advance(7*minute);assert.equal(signal.aborted,true);assert.match(row().result,/30-minute review/i);
  waiting.resolve();await checking;
});

test('scheduled work and protected review retries retain the five-minute cap',async t=>{
  for(const options of [{kind:'task',dueAt:Date.parse('2027-03-01T19:00:00Z')},{kind:'gmail_digest'},{kind:'proactive_review'}]) {
    const {clock,signal,checkpoint,repo,row}=await attempt(t,options);
    assert.equal(repo,undefined);
    clock.advance(5*minute-1);checkpoint('Almost done');assert.equal(signal.aborted,false);
    clock.advance(1);assert.equal(signal.aborted,true);assert.match(row().result,/5-minute.*budget/i);
  }
});

test('owner cancellation clears the watchdog, including an active check lease',async t=>{
  const {clock,signal,checkpoint,repo,release,row,cancel}=await attempt(t);
  checkpoint('Candidate staged');
  const waiting=Promise.withResolvers(), checking=repo.check(()=>waiting.promise);
  await cancel();assert.equal(signal.aborted,true);assert.equal(clock.pending(),0);
  clock.advance(31*minute);assert.throws(()=>checkpoint('Late'));
  waiting.resolve();await checking;release.resolve(done);await wait(0);
  assert.equal(row().state,'cancelled');assert.equal(row().checkpoint,'Candidate staged');assert.equal(row().result,'');
});

async function reviewFixture(t, verify=async()=>true) {
  const chat=openSharedChat(':memory:'), store=chat.openTasks(), clock=fakeClock(), attempts=[];
  chat.append({role:'user',surface:'web',runId:'review',text:'Do work'});
  const {id}=store.enqueue('review','1','Do work',{kind:'repo'});
  const bg=createBackgroundTasks({owner:7,record:async()=>{},deliver:fn=>fn(),intervalMs:1,clock,
    async run(task, signal, checkpoint, repo) {
      const first=attempts.at(-1), startTree=first?.tree ?? 'base';
      repo.trackTree(startTree, verify);
      const work=Promise.withResolvers();
      const row={task,signal,checkpoint,repo,tree:startTree,release:work.resolve};
      attempts.push(row);
      return await work.promise;
    }});
  t.after(async()=>{const closed=bg.close();attempts.forEach(a=>a.release(done));await closed;chat.close();});
  bg.start(store);
  await until(()=>attempts.length===1);
  return {attempts,clock,row:()=>store.get(id),posts:()=>chat.recent().filter(r=>r.runId.startsWith('task:')),
    cancel:()=>withWebOwnerTurn(7,'review',()=>bg.tools[1].execute('c',{action:'cancel',id}))};
}
function reachReview(clock, attempt, tree) {
  for(let i=1;i<=4;i++) {clock.advance(6*minute);attempt.repo.progress(`read:${i}`);}
  if (tree) {attempt.tree=tree;attempt.repo.stagedTree(tree);}
  clock.advance(6*minute);
}

test('review waits for the old runner and verifies saved work before resuming the same task',async t=>{
  const verifying=Promise.withResolvers();let reviewed;
  const {attempts,clock,row,posts}=await reviewFixture(t,(tree,signal)=>{reviewed={tree,signal};return verifying.promise;});
  const first=attempts[0];first.checkpoint('Finish reviewing the staged fix');
  reachReview(clock,first,'new-tree');
  assert.ok(first.signal.aborted);assert.equal(row().state,'running');assert.equal(reviewed,undefined);
  first.release(done); // A late result is not published in place of the new attempt.
  await until(()=>reviewed);assert.equal(reviewed.tree,'new-tree');assert.equal(reviewed.signal.aborted,false);
  assert.equal(attempts.length,1);assert.equal(posts().length,0);
  verifying.resolve(true);await until(()=>attempts.length===2);
  const second=attempts[1];assert.equal(second.task.id,first.task.id);assert.equal(second.task.checkpoint,'Finish reviewing the staged fix');
  second.release(done);await until(()=>posts().length===1);assert.equal(row().state,'done');
});

test('review does not restart for narration and reads alone, or if the checkout fails verification',async t=>{
  for (const tree of [undefined,'changed-outside']) {
    let checked=0;
    const {attempts,clock,row}=await reviewFixture(t,async()=>{checked++;return false;});
    attempts[0].checkpoint('Making progress');reachReview(clock,attempts[0],tree);
    attempts[0].release(done);await until(()=>row().state==='failed');
    assert.equal(checked,tree?1:0);assert.equal(attempts.length,1);
    assert.match(row().result,tree?/could not verify/i:/without new saved progress/i);
  }
});

test('returning to a reviewed tree or exceeding two continuations stops automatic restarts',async t=>{
  for (const repeated of [true,false]) {
    const {attempts,clock,row}=await reviewFixture(t);
    reachReview(clock,attempts[0],'tree-a');attempts[0].release(done);await until(()=>attempts.length===2);
    reachReview(clock,attempts[1],repeated?'base':'tree-b');attempts[1].release(done);
    if (!repeated) {
      await until(()=>attempts.length===3);reachReview(clock,attempts[2],'tree-c');attempts[2].release(done);
    }
    await until(()=>row().state==='failed');assert.equal(attempts.length,repeated?2:3);
    assert.match(row().result,repeated?/without new saved progress/i:/continuation limit/i);
  }
});

test('a bounded check can finish across a review boundary and cancellation suppresses continuation',async t=>{
  const {attempts,clock,row,cancel}=await reviewFixture(t);
  const first=attempts[0];
  for(let i=1;i<=3;i++){clock.advance(6*minute);first.repo.progress(`read:${i}`);}
  first.tree='new-tree';first.repo.stagedTree(first.tree);
  clock.advance(6*minute);first.repo.progress('read:another');
  clock.advance(4*minute);const check=Promise.withResolvers();
  const checking=first.repo.check(async()=>{await check.promise;first.repo.checkedTree(first.tree);});
  clock.advance(3*minute);assert.equal(first.signal.aborted,false);
  check.resolve();await checking;assert.equal(first.signal.aborted,true);
  assert.equal(row().state,'running'); // The completed check renewed the older edit.
  await cancel();first.release(done);await wait(5);
  assert.equal(row().state,'cancelled');assert.equal(attempts.length,1);
});
