import { AsyncLocalStorage } from 'node:async_hooks';
import { currentOwnerTurn } from '../owner-turn.mjs';

// A background invocation is never an owner turn. Only the runner creates this
// scope; tool names in an assignment, model output or web input cannot grant it.
const runs = new AsyncLocalStorage();
export function workerTurn(name, capability) {
  const run = runs.getStore();
  if (!run?.active || run.signal.aborted) return;
  if (run.mailTool) return capability==='gmail' && name===run.mailTool ? run.turn : undefined;
  if ((name === 'exa__web_search_exa' && capability === 'public-web-search') ||
      (name === 'report_to_parent' && capability === 'worker-report')) return run.turn;
}
export async function withWorkerTurn(runId, signal, fn, mailTool) {
  if (currentOwnerTurn()) throw Error('Worker must start outside an owner turn');
  const run = { turn: Object.freeze({ runId, surface:'web', kind:'worker' }), signal, mailTool, active:true };
  try { return await runs.run(run, fn); } finally { run.active = false; }
}
