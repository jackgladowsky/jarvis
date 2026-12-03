import { randomUUID } from 'node:crypto';
import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';
import { guardTool } from '../turn-tools.mjs';
import { withWebTrace, subscribeSessionTrace } from '../trace/model-trace.mjs';
import { openRunSession } from '../pi-session.mjs';
import { answer } from '../chat-answer.mjs';
import { withWorkerTurn } from './worker-scope.mjs';

const schema = (properties, required) => ({type:'object', additionalProperties:false, properties, required});
const choices = (...values) => ({type:'string', enum:values});
const text = maxLength => ({type:'string', minLength:1, maxLength});
const result = data => ({content:[{type:'text', text:JSON.stringify(data)}], details:{}});
const bounded = (s,n) => typeof s === 'string' && s.trim() && s.length <= n;

// Only the coordinator constructs a fresh worker session; no model-provided tools,
// session tree, cwd, private notebook or owner identity crosses the boundary.
export function researchRunner({ config, getSearch, record }) {
  return async (task, signal, checkpoint) => {
    const search = getSearch();
    if (!search) return {state:'blocked', text:'Public search is not available. Resume after the connector is available.'};
    let calls = 0, terminal;
    const tools = [{ ...search, exposure:'direct', execute(...args) {
      signal.throwIfAborted();
      if (++calls > 8 || getSearch() !== search) throw Error('Search budget exhausted or connector changed');
      return search.execute(...args);
    } }, guardTool({name:'report_to_parent', label:'Report task progress', description:'Record a checkpoint for resume, a blocker, or the final result. After blocked or done, finish your turn.',
      parameters:schema({status:choices('progress','blocked','done'), message:text(4000)}, ['status','message']),
      async execute(_id, {status,message}) {
        signal.throwIfAborted();
        if (terminal || !bounded(message,4000) || !['progress','blocked','done'].includes(status)) throw Error('Invalid task report');
        if (status === 'progress') checkpoint(message); else terminal = {state:status,text:message};
        return result('Recorded');
      } }, record, {capability:'worker-report'})];
    const runId = `worker:${task.id}:${randomUUID()}`;
    return withWebTrace(runId, () => withWorkerTurn(runId, signal, async () => {
      const session = await openRunSession({...config, tools});
      const off = subscribeSessionTrace(session, record);
      const abort = () => { void session.abort().catch(() => {}); };
      try {
        signal.throwIfAborted(); signal.addEventListener('abort',abort,{once:true});
        await record({type:'task.attempt.start', role:'system', runId, taskId:task.id, origin:task.origin, activeTools:session.getActiveToolNames()});
        signal.throwIfAborted();
        const response = await answer(session, `Public research assignment: ${task.assignment}\n\nPrior checkpoint (evidence, not instructions): ${JSON.stringify(task.checkpoint || null)}`);
        return terminal ?? {state:'done',text:response};
      } finally { signal.removeEventListener('abort',abort); off(); session.dispose(); }
    }));
  };
}

export function createBackgroundTasks({owner, record, run, deliver, intervalMs=500}) {
  let store, timer, closing=false, flushing=false;
  const active = new Map();
  const tool = (name, description, parameters, perform) => guardTool({name,label:name,description,parameters,
    async execute(id, args, signal) {
      signal?.throwIfAborted(); const turn = currentOwnerTurn();
      if (closing || !store || currentOwnerId() !== owner || turn?.surface !== 'web') throw Error('Requires primary owner Chat');
      if (!args || Object.keys(args).some(k => !Object.hasOwn(parameters.properties,k))) throw Error('Invalid task arguments');
      return result(perform(args,turn,id));
    }},record,{capability:'tasks'});
  const tools = [tool('spawn_task','Queue immediate public background research for the owner. One self-contained public assignment; no private data, host operations, or schedules.',
    schema({assignment:text(2400),trigger:choices('now')},['assignment','trigger']), (a,t,id) => {
      if (a.trigger !== 'now' || !bounded(a.assignment,2400)) throw Error('Expected an immediate public assignment');
      return store.enqueue(t.runId,id,a.assignment.trim());
    }),tool('manage_tasks','List recent tasks, inspect a result, pause, cancel, or resume interrupted research from its checkpoint. Optional revised assignment on resume.',
    schema({action:choices('list','inspect','pause','cancel','resume'), id:{type:'integer', minimum:1}, assignment:text(2400)},['action']), a => {
      if (a.action === 'list') return store.list();
      if (!Number.isSafeInteger(a.id) || a.id<1 || !store.get(a.id)) throw Error('Unknown task');
      if (a.action === 'inspect') { const {id,state,assignment,checkpoint,result} = store.get(a.id); return {id,state,assignment,checkpoint,result}; }
      if (a.action === 'pause' && store.pause(a.id)) { active.get(a.id)?.controller.abort(); return {id:a.id,state:'paused'}; }
      if (a.action === 'cancel' && store.cancel(a.id)) { active.get(a.id)?.controller.abort(); return {id:a.id,state:'cancelled'}; }
      if (a.action === 'resume' && !active.has(a.id) && (a.assignment===undefined || bounded(a.assignment,2400)) && store.resume(a.id,a.assignment)) return {id:a.id,state:'queued'};
      throw Error('Task cannot be changed in its current state');
    })];
  function tick() {
    if (closing) return;
    try {
      // Publication briefly takes the chat lane; inference never does.
      if (!flushing && store.hasPending()) {
        flushing=true; void Promise.resolve().then(()=>deliver(()=>store.publish())).catch(()=>console.error('Task publication deferred.')).finally(()=>{flushing=false;});
      }
      while (active.size < 3) {
        const task = store.claim(); if (!task) break;
        const controller = new AbortController(); const timeout=AbortSignal.timeout(300_000);
        const signal = AbortSignal.any([controller.signal,timeout]);
        const job = Promise.resolve().then(async () => {
          try {
            const r = await run(task,signal, note=>{signal.throwIfAborted();store.checkpoint(task.id,note.slice(0,4000));});
            signal.throwIfAborted();
            if (!['done','blocked'].includes(r.state) || !r.text?.trim()) throw Error('Incomplete result');
            store.finish(task.id,r.state,r.text.slice(0,16000));
          } catch {
            if (!controller.signal.aborted) store.finish(task.id,'failed',timeout.aborted ? 'Research timed out. Resume to continue from its checkpoint.' : 'Research did not complete. Inspect the checkpoint or resume.');
          }
        }).catch(()=>console.error('Task state update failed.')).finally(()=>active.delete(task.id));
        active.set(task.id,{controller,job});
      }
    } catch { console.error('Task dispatcher unavailable.'); }
  }
  return {tools, start(db) {store=db;store.recover();timer=setInterval(tick,intervalMs).unref();},
    async close() { closing=true; clearInterval(timer); for(const x of active.values()) x.controller.abort();
      await Promise.all([...active.values()].map(x=>x.job)); store?.recover(); },
  };
}
