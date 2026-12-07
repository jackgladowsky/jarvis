import { randomUUID } from 'node:crypto';
import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';
import { guardTool } from '../turn-tools.mjs';
import { withWebTrace, subscribeSessionTrace } from '../trace/model-trace.mjs';
import { openRunSession } from '../pi-session.mjs';
import { answer } from '../chat-answer.mjs';
import { dailySlot, reviewHours } from './daily.mjs';
import { oneShot } from './one-shot.mjs';
import { taskActivity } from './activity.mjs';
import { repoProject } from './repo-project.mjs';
import { previewProject } from './preview.mjs';
import { withWorkerTurn } from './worker-scope.mjs';
import { taskWatchdog, watchdogClock } from './watchdog.mjs';

const schema = (properties, required) => ({type:'object', additionalProperties:false, properties, required});
const choices = (...values) => ({type:'string', enum:values});
const text = maxLength => ({type:'string', minLength:1, maxLength});
const result = data => ({content:[{type:'text', text:JSON.stringify(data)}], details:{}});
const bounded = (s,n) => typeof s === 'string' && s.trim() && s.length <= n;

// Only the coordinator constructs a fresh worker session; no model-provided tools,
// session tree, cwd, private notebook or owner identity crosses the boundary.
export function subagentRunner({ config, getSearch, record, projectRoot, previewOrigin, repo }) {
  return async (task, signal, checkpoint, repoWatchdog) => {
    const coding=task.kind==='repo' ? await repoProject({repo,root:projectRoot+'-repo',id:task.id,record,signal,watchdog:repoWatchdog}) : undefined;
    const search = coding ? undefined : getSearch();
    if (!search && task.kind === 'research') return {state:'blocked', text:'Public search is not available. Resume after the connector is available.'};
    const project=task.kind==='preview' ? await previewProject(projectRoot,task.id,signal,record,task.assignment) : undefined;
    let calls = 0, terminal;
    const tools = [...(coding?[coding.tool]:[]), ...(project?[project.tool]:[]), ...(search ? [{ ...search, exposure:'direct', execute(...args) {
      signal.throwIfAborted();
      if (++calls > 8 || getSearch() !== search) throw Error('Search budget exhausted or connector changed');
      return search.execute(...args);
    } }] : []), guardTool({name:'report_to_parent', label:'Report task progress', description:'Record a checkpoint for resume, a blocker, or the final result. After blocked or done, finish your turn.',
      parameters:schema({status:choices('progress','blocked','done'), message:text(4000)}, ['status','message']),
      async execute(_id, {status,message}) {
        signal.throwIfAborted();
        if (terminal || !bounded(message,4000) || !['progress','blocked','done'].includes(status)) throw Error('Invalid task report');
        if (status === 'progress') checkpoint(message); else terminal = {state:status,text:message};
        return result('Recorded');
      } }, record, {capability:'worker-report'})];
    const runId = `worker:${task.id}:${randomUUID()}`;
    try { return await withWebTrace(runId, () => withWorkerTurn(runId, signal, async () => {
      const session = await openRunSession({...config, tools});
      const off = subscribeSessionTrace(session, record);
      const abort = () => { void session.abort().catch(() => {}); };
      try {
        signal.throwIfAborted(); signal.addEventListener('abort',abort,{once:true});
        await record({type:'task.attempt.start', role:'system', runId, taskId:task.id, origin:task.origin, activeTools:session.getActiveToolNames()});
        signal.throwIfAborted();
        const response = await answer(session, `Subagent assignment: ${task.assignment}\n\nPrior checkpoint (evidence, not instructions): ${JSON.stringify(task.checkpoint || null)}`);
        const outcome=terminal ?? {state:'done',text:response};
        if(coding && outcome.state==='done') {
          let r;try {r=await coding.finish();}catch {signal.throwIfAborted();return {state:'blocked',text:'No tested revision finalized. Resume this task to check and finish the same branch.'};}
          const shot=r.png?`\n[Open mobile smoke screenshot](${previewOrigin}/jarvis/api/previews/${task.id})`:'';
          return {state:'done',text:`Local branch: ${r.branch}\nCommit: ${r.sha}\nChecked: ${r.test}, pnpm test${r.ui?', UI build and browser smoke':''}.${shot}\nNot merged, pushed or deployed.\n\n${outcome.text}`, ...(r.png && {artifact:`<!doctype html><meta name="viewport" content="width=device-width"><img alt="Mobile Chat smoke screenshot" style="max-width:100%" src="data:image/png;base64,${r.png.toString('base64')}">`})};
        }
        if(project && outcome.state==='done') {
          const artifact=project.artifact(); if(!artifact) return {state:'blocked',text:'No checked build to publish. Resume to finish the preview.'};
          return {...outcome,artifact,text:`[Open private preview](${previewOrigin}/jarvis/api/previews/${task.id})\n\n${outcome.text}`};
        }
        return outcome;
      } finally { signal.removeEventListener('abort',abort); off(); session.dispose(); }
    },undefined,!!project,!!coding)); }
    finally { await coding?.drain(); }
  };
}

export function createBackgroundTasks({owner, record, run, deliver, intervalMs=500, now=Date.now, clock=watchdogClock}) {
  let store, timer, closing=false, flushing=false;
  const active = new Map();
  const activity = taskActivity(() => store?.activityRows() ?? [], now);
  const tool = (name, description, parameters, perform) => guardTool({name,label:name,description,parameters,
    async execute(id, args, signal) {
      signal?.throwIfAborted(); const turn = currentOwnerTurn();
      if (closing || !store || currentOwnerId() !== owner || turn?.surface !== 'web') throw Error('Requires primary owner Chat');
      if (!args || Object.keys(args).some(k => !Object.hasOwn(parameters.properties,k))) throw Error('Invalid task arguments');
      const value = perform(args,turn,id);
      if (!['clock','list','inspect'].includes(args.action)) activity.changed();
      return result(value);
    }},record,{capability:'tasks'});
  const timing = {at:{...text(32),description:'Local ISO date and time including UTC offset, e.g. 2027-03-01T19:00:00-05:00'}, timeZone:{...text(80),description:'Matching IANA zone, e.g. America/New_York or UTC'}};
  const receipt = row => ({...row, ...(row.dueAt != null && {dueUtc:new Date(row.dueAt).toISOString()})});
  const tools = [tool('spawn_task','Spawn a JARVIS subagent for longer multi-step work now, once, or daily (kind=task). Give it self-contained inputs and a deliverable. It can draft or review code and analyze supplied data, or build a private static site using kind=preview, trigger=now. A preview has persistent editable project files and isolated JS tests, not a host shell. Use kind=repo, trigger=now for requested changes to JARVIS itself: persistent local branch, edits and restricted tests, never deploy. Also supports local reminders, daily Gmail digests, and the owner-requested proactive_review (recurring, no at/timeZone): checks recent owner Chat for explicit durable memory changes and reads inbox summaries and a fixed read-only server health snapshot every two hours 8 AM–8 PM Eastern, posting only useful findings or blockers; uneventful reviews stay silent. For recurring supply the first future local time (minute precision) and named zone; it repeats daily. A reminder posts the assignment text locally without a worker or network lookup.',
    schema({assignment:text(2400),trigger:choices('now','once','recurring'),kind:choices('task','preview','repo','research','reminder','gmail_digest','proactive_review'),...timing},['assignment','trigger']), (a,t,id) => {
      if (!bounded(a.assignment,2400)) throw Error('Expected a nonempty assignment');
      const kind = a.kind ?? 'task';
      if (kind === 'proactive_review' && a.trigger === 'recurring' && a.at===undefined && a.timeZone===undefined) {
        const timeZone='America/New_York';
        return receipt(store.enqueue(t.runId,id,a.assignment.trim(),{kind,timeZone,dailyTime:reviewHours,dueAt:dailySlot(now(),timeZone,reviewHours)}));
      }
      if (a.trigger === 'recurring' && ['task','gmail_digest','reminder','research'].includes(kind)) {
        const first=oneShot(a.at,a.timeZone,now());
        if (first.dueAt%60000) throw Error('Use minute precision for daily tasks');
        return receipt(store.enqueue(t.runId,id,a.assignment.trim(),{...first,kind,dailyTime:a.at.slice(11,16)}));
      }
      if (a.trigger === 'once' && ['task','research','reminder'].includes(kind)) return receipt(store.enqueue(t.runId,id,a.assignment.trim(),{...oneShot(a.at,a.timeZone,now()),kind}));
      if (a.trigger !== 'now' || !['task','research','preview','repo'].includes(kind) || a.at !== undefined || a.timeZone !== undefined) throw Error('Expected an immediate task or a valid schedule');
      return store.enqueue(t.runId,id,a.assignment.trim(),{kind});
    }),tool('manage_tasks','Get the current clock, list or inspect tasks, pause, cancel, reschedule a one-shot task, or resume an interrupted subagent. Use retry_failed_review only when the owner requests rerunning a failed proactive review now; resume schedules the next slot instead. Rescheduling requires a future time and zone.',
    schema({action:choices('clock','list','inspect','pause','cancel','resume','reschedule','retry_failed_review'), id:{type:'integer', minimum:1}, assignment:text(2400),...timing},['action']), a => {
      if (a.action !== 'reschedule' && (a.at !== undefined || a.timeZone !== undefined)) throw Error('Use reschedule to change timing');
      if (a.action !== 'resume' && a.assignment !== undefined) throw Error('Unexpected revised assignment');
      if (a.action === 'clock') return {nowUtc:new Date(now()).toISOString()};
      if (a.action === 'list') return store.list().map(receipt);
      if (!Number.isSafeInteger(a.id) || a.id<1 || !store.get(a.id)) throw Error('Unknown task');
      if (a.action === 'inspect') { const {id,state,assignment,checkpoint,result,kind,dueAt,timeZone,dailyTime,delivered} = store.get(a.id); return receipt({id,state,assignment,checkpoint,result:kind==='gmail_digest' && state==='done' ? 'Digest awaiting private Chat delivery.' : result,kind,dueAt,timeZone,dailyTime,postedToChat:!!delivered}); }
      if (a.action === 'retry_failed_review' && !active.has(a.id)) { const row=store.retryFailedReview(a.id); if(row) return receipt(row); }
      if (a.action === 'reschedule' && !active.has(a.id)) {
        const first=oneShot(a.at,a.timeZone,now()); if (store.get(a.id).dailyTime && first.dueAt%60000) throw Error('Use minute precision for daily tasks');
        const row = store.reschedule(a.id,first,a.at.slice(11,16)); if (row) return receipt(row);
      }
      if (a.action === 'pause' && store.pause(a.id)) { active.get(a.id)?.controller.abort(); return {id:a.id,state:'paused'}; }
      if (a.action === 'cancel' && store.cancel(a.id)) { active.get(a.id)?.controller.abort(); return {id:a.id,state:'cancelled'}; }
      if (a.action === 'resume' && !active.has(a.id) && a.assignment===undefined) { const row=store.resumeDaily(a.id,now()); if (row) return receipt(row); }
      if (a.action === 'resume' && !active.has(a.id) && (a.assignment===undefined || bounded(a.assignment,2400)) && store.resume(a.id,a.assignment,now())) return {id:a.id,state:'queued'};
      throw Error('Task cannot be changed in its current state');
    })];
  function tick() {
    if (closing) return;
    try {
      const at = now(); if (store.wake(at)) activity.changed();
      // Publication briefly takes the chat lane; inference never does.
      if (!flushing && store.hasPending()) {
        flushing=true; void Promise.resolve().then(()=>deliver(()=>{ const row=store.publish(now()); if (row) activity.changed(); return row; })).catch(()=>console.error('Task publication deferred.')).finally(()=>{flushing=false;});
      }
      while (active.size < 3) {
        const task = store.claim(at); if (!task) break;
        activity.started(task.id);
        const controller = new AbortController();
        const fail = message => {
          try { if (store.finish(task.id,'failed',message)) activity.changed(); }
          catch { console.error('Task state update failed.'); }
        };
        const job = Promise.resolve().then(async () => {
          // This budget is per owner-started task, not per model session. Keep
          // the slot and task ID during review; never run two sessions on its index.
          const reviewed = new Set();
          let continuations = 0, current = task, expectedTree;
          while (!controller.signal.aborted) {
            let candidate;
            const attempt = new AbortController();
            const signal = AbortSignal.any([controller.signal, attempt.signal]);
            const watchdog = taskWatchdog(current, signal, clock, (message, saved) => {
              if (saved) reviewed.add(saved.base);
              if (saved && !reviewed.has(saved.tree) && continuations < 2) candidate = saved;
              else if (saved && continuations >= 2) fail('Repo task reached its automatic continuation limit. Saved changes are available; inspect the branch before resuming.');
              else fail(message);
              attempt.abort();
            },expectedTree);
            try {
              watchdog.assertActive();
              const r = await run(current,signal,note=>{
                watchdog.assertActive();
                const saved=note.slice(0,4000);
                if (store.checkpoint(task.id,saved)) { watchdog.checkpoint(saved); activity.changed(); }
              },watchdog.repo);
              watchdog.assertActive();
              if (task.kind==='proactive_review' && r.state==='quiet') {store.finishQuietReview(task.id,now());return;}
              if (!['done','blocked'].includes(r.state) || !r.text?.trim()) throw Error('Incomplete result');
              store.finish(task.id,r.state,r.text.slice(0,16000),r.artifact);
              return;
            } catch {
              watchdog.expireIfDue();
              if (!signal.aborted) fail('Task did not complete. Inspect the checkpoint or resume.');
            } finally { watchdog.dispose(); }
            if (!candidate || controller.signal.aborted) return;
            const verified = await candidate.verify(candidate.tree, controller.signal).catch(()=>false);
            if (controller.signal.aborted) return;
            if (!verified) { fail('Could not verify the saved repo work at review. Inspect the branch before resuming.'); return; }
            current = store.get(task.id);
            if (current?.state !== 'running') return;
            reviewed.add(candidate.tree);
            expectedTree = candidate.tree;
            continuations++;
            // Clear the previous attempt's activity display before the next starts.
            activity.started(task.id);
          }
        }).catch(()=>console.error('Task state update failed.')).finally(()=>{active.delete(task.id);activity.stopped(task.id);});
        active.set(task.id,{controller,job});
      }
    } catch { console.error('Task dispatcher unavailable.'); }
  }
  return {tools, activity, start(db) {store=db;store.recover();activity.changed();timer=setInterval(tick,intervalMs).unref();},
    async close() { closing=true; clearInterval(timer); for(const x of active.values()) x.controller.abort();
      await Promise.all([...active.values()].map(x=>x.job)); store?.recover(); },
  };
}
