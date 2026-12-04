import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {systemStats} from '../dashboard/system.mjs';

const run=promisify(execFile);
const services=['jarvis.service','jarvis-domain-gateway.service'];
async function activeState(unit,signal) {
  const {stdout}=await run('/usr/bin/systemctl',['--user','show',unit,'--property=ActiveState','--value'],{signal,timeout:2000,maxBuffer:1024});
  const state=stdout.trim();
  return ['active','inactive','failed','activating','deactivating','reloading'].includes(state)?state:'unavailable';
}

// Fixed local observations only. No command, unit, path or argument comes from a model.
export async function serverHealth(signal,{stats=systemStats,state=activeState}={}) {
  signal.throwIfAborted();
  const [resources,units]=await Promise.all([
    stats().catch(()=>null),Promise.all(services.map(async unit=>({unit,state:await state(unit,signal).catch(()=>'unavailable')})))
  ]);
  signal.throwIfAborted();
  return {resources,units};
}
