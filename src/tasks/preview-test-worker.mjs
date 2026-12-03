// Isolated JS tests: no WASI filesystem, network, Node bindings, imports or host callbacks.
import {parentPort,workerData} from 'node:worker_threads';
import {readFile} from 'node:fs/promises';
import {QuickJS} from 'quickjs-wasi';
try {
  const wasm=await readFile(new URL(import.meta.resolve('quickjs-wasi/quickjs.wasm')));
  const until=Date.now()+900;
  const vm=await QuickJS.create({wasm,memoryLimit:8*1024*1024,interruptHandler:()=>Date.now()>until});
  try {
    const v=vm.evalCode(`${workerData.logic}\n;\n${workerData.tests}`, 'project-tests.js');
    try { if(!v.isBool || !v.toBoolean()) throw Error('Expected passing tests'); }
    finally {v.dispose();}
    parentPort.postMessage({ok:true});
  } finally {vm.dispose();}
} catch {parentPort.postMessage({ok:false});}
