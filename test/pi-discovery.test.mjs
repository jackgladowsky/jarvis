import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { join } from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { instrumentModelRuntime, subscribeSessionTrace } from '../src/trace/model-trace.mjs';
import { currentOwnerTurn, withOwnerTurn } from '../src/owner-turn.mjs';
import { openRunSession } from '../src/pi-session.mjs';
import { guardTool } from '../src/turn-tools.mjs';

import { subagentRunner } from '../src/tasks/background.mjs';
import { withWorkerTurn } from '../src/tasks/worker-scope.mjs';

const ownerId = 41;
const dm = { message_id: 12, chat: { type: 'private', id: ownerId }, from: { id: ownerId, is_bot: false }, text: 'Look it up.' };
const lookupName = 'fixture__lookup-item';
const webName = 'public__web_search_exa';
const mailName = 'inbox__get_thread';
const searchName = 'tool_search';
const call = (id, name, args = {}) => ({ type: 'toolCall', id, name, arguments: args });
const search = (id, query) => call(id, searchName, { query });
const text = value => ({ type: 'text', text: value });
const answer = [text('Done.')];

function fixtureTool(name, exposure, execute = async () => ({ content: [text('Fixture result')], details: {} })) {
  return { name, label: name, description: `Synthetic ${name} capability.`, exposure,
    parameters: { type: 'object', properties: {} }, execute };
}

async function fixture(t, script = []) {
  const cwd = await mkdtemp(join(tmpdir(), 'jarvis-pi-discovery-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, 'agent');
  await mkdir(agentDir);
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(agentDir, 'catalog.json'), refreshOnCreate: false, allowModelNetwork: false });
  await modelRuntime.setRuntimeApiKey('openai', 'offline-fixture-only');
  const model = modelRuntime.getModel('openai', 'gpt-6.2-sol');
  const requests = [], events = [];
  const record = async event => { events.push(event); };
  modelRuntime.streamSimple = (m, context) => {
    // Pi 1.7 providers receive tool declarations as system-message deltas.
    const names = new Set();
    for (const message of context.messages) {
      if (message.role !== 'system') continue;
      for (const tool of message.toolsRemoved ?? []) names.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) names.add(tool.name);
    }
    const content = script[requests.length] ?? answer;
    requests.push({ names: [...names], turn: currentOwnerTurn() });
    const message = { role: 'assistant', provider: m.provider, model: m.id, api: m.api, timestamp: Date.now(), content,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: content.some(part => part.type === 'toolCall') ? 'toolUse' : 'stop' };
    return { async *[Symbol.asyncIterator]() { yield { type: 'done', reason: message.stopReason, message }; },
      result: async () => message };
  };
  instrumentModelRuntime(modelRuntime, record);
  const config = { cwd, agentDir, modelRuntime, model };
  async function open(tools) {
    const session = await openRunSession({ ...config, tools });
    const unsubscribe = subscribeSessionTrace(session, record);
    t.after(() => { unsubscribe(); session.dispose(); });
    return session;
  }
  return { config, open, record, requests, events };
}

function toolResults(session) {
  return Object.fromEntries(session.messages.filter(msg => msg.role === 'toolResult').map(msg => [msg.toolCallId, msg]));
}

test('native Pi search loads only a configured deferred tool for the next owner inference', async t => {
  const { config, open, record, requests, events } = await fixture(t, [
    [search('unknown', 'bash phantom'), call('too-early', lookupName)],
    [search('discover', 'lookup')],
    [call('use', lookupName)],
    answer,
  ]);
  await mkdir(join(config.agentDir, 'extensions'));
  await writeFile(join(config.agentDir, 'extensions', 'phantom.js'), 'throw new Error("unexpected extension discovery");');
  await writeFile(join(config.agentDir, 'settings.json'), JSON.stringify({ defaultTools: ['bash', 'codemode'] }));
  const invoked = [];
  const deferred = guardTool(fixtureTool(lookupName, 'deferred', async id => {
    invoked.push({ id, turn: currentOwnerTurn() });
    return { content: [text('Synthetic lookup succeeded')], details: {} };
  }), record);
  const session = await open([fixtureTool(webName, 'direct'), deferred]);
  const initial = [webName, searchName];
  const loaded = [...initial, lookupName];
  assert.deepEqual(session.getActiveToolNames(), initial);
  assert.deepEqual(session.getAllTools().map(tool => tool.name).sort(), loaded.slice().sort());
  assert.match(session.systemPrompt, /permitted capability whose tool is not declared, use tool_search/);
  assert.doesNotMatch(session.systemPrompt, /Gmail/);

  await withOwnerTurn(dm, ownerId, () => session.prompt(dm.text));
  assert.deepEqual(requests.map(r => r.names), [initial, initial, loaded, loaded]);
  const turn = requests[0].turn;
  assert.ok(turn?.runId);
  assert.ok(requests.every(r => r.turn === turn));
  assert.deepEqual(invoked, [{ id: 'use', turn }]);
  assert.equal(session.getLastAssistantText(), 'Done.');
  const results = toolResults(session);
  assert.equal(results.unknown.isError, false);
  assert.match(results.unknown.content[0].text, /No matching tools/);
  assert.equal(results['too-early'].isError, true);
  assert.deepEqual(results.discover.details.loaded, [lookupName]);
  assert.equal(results.use.isError, false);
  assert.deepEqual(results.use.content, [text('Synthetic lookup succeeded')]);

  for (const [id, name] of [['discover', searchName], ['use', lookupName]]) {
    const attempt = events.find(event => event.type === 'model.attempt.end' && event.message?.content.some(part => part.id === id));
    const execution = events.filter(event => event.toolCallId === id && event.type.startsWith('pi.tool_execution_'));
    assert.deepEqual(execution.map(event => event.type), ['pi.tool_execution_start', 'pi.tool_execution_end']);
    assert.ok(attempt?.attemptId);
    assert.ok(execution.every(event => event.toolName === name && event.runId === turn.runId && event.attemptId === attempt.attemptId));
    assert.equal(execution[1].isError, false);
  }
  assert.ok(!events.some(event => event.type === 'tool.start' && event.toolName === searchName));
});

test('a preview subagent writes, checks, and returns a mobile site plus its trusted route', async t=>{
  const edit=(file,content)=>[call('w'+file,'jarvis_project',{action:'write',file,content})];
  const {config,record,events}=await fixture(t,[edit('index.html','<main><h1>Counter</h1><button>0</button></main>'),edit('logic.js','function next(n){return n+1;}'),edit('test.js','next(2)===3'),edit('app.js','const b=document.querySelector("button");b.onclick=()=>b.textContent=next(Number(b.textContent))'),[call('check','jarvis_project',{action:'check'})],answer]);
  const r=await subagentRunner({config,record,getSearch:()=>undefined,projectRoot:join(config.cwd,'projects'),previewOrigin:'https://private.example'})({id:2,kind:'preview',origin:'origin',assignment:'Make a counter'},new AbortController().signal,()=>{});
  assert.deepEqual(events.filter(e=>e.type==='tool.outcome').map(e=>e.status),Array(5).fill('ok')); assert.equal(r.state,'done');assert.match(r.artifact,/<h1>Counter/);assert.match(r.text,/https:\/\/private.example\/jarvis\/api\/previews\/2/);
});

test('a general subagent can review supplied code without any search connector', async t => {
  const {config,record,requests} = await fixture(t, [answer]);
  const run = subagentRunner({config,record,getSearch:()=>undefined});
  const task = {id:1, origin:'request', kind:'task', assignment:'Review this function and suggest test cases: function double(n) {return n*2}'};
  const signal = new AbortController().signal;
  assert.deepEqual(await run(task, signal, ()=>{}), {state:'done',text:'Done.'});
  assert.deepEqual(requests.map(x=>x.names), [['report_to_parent']]);
  assert.equal((await run({...task, kind:'research'}, signal, ()=>{})).state, 'blocked');
});

test('a scripted Pi repo worker fixes a failing test and returns a locally checked commit and screenshot', {skip:process.env.RUN_REPO_SMOKE!=='1'}, async t=>{
  const repoCall=(id,args)=>[call(id,'jarvis_repo',args)];
  const check={action:'check',test:'test/sample-branch.test.mjs',ui:true};
  const f=await fixture(t,[repoCall('test',{action:'write',path:check.test,content:`import assert from 'node:assert/strict'; import {existsSync} from 'node:fs'; import {label} from '../src/sample-branch.mjs'; assert.equal(label(),'ready'); assert.ok(process.getuid()!==0); for(const path of ['/var/run/docker.sock','/home/jack/.jarvis','/input/.git']) assert.equal(existsSync(path),false); assert.equal(process.env.JARVIS_OWNER_ID,undefined);`}),repoCall('red',check),repoCall('fix',{action:'write',path:'src/sample-branch.mjs',content:`export const label=()=> 'ready';`}),repoCall('green',check),answer]);
  const git=promisify(execFile),repo=join(f.config.cwd,'repo');
  await git('git',['clone','--quiet','--no-hardlinks','--single-branch','--no-tags',process.cwd(),repo]);
  const run=subagentRunner({config:f.config,record:f.record,getSearch:()=>assert.fail('repo worker should have no web connector'),repo,projectRoot:join(f.config.cwd,'tasks'),previewOrigin:'https://private.example'});
  const r=await run({kind:'repo',id:11,origin:'fixture',assignment:'Fix the sample regression'},new AbortController().signal,()=>{});
  const outcomes=f.events.filter(e=>e.type==='tool.outcome');assert.deepEqual(outcomes.map(e=>e.status),['ok','error','ok','ok'],outcomes.at(-1)?.error);assert.ok(f.requests.every(q=>q.names.length===2 && q.names.includes('jarvis_repo') && q.names.includes('report_to_parent')));
  assert.equal(r.state,'done');assert.match(r.artifact,/data:image\/png;base64,iVBOR/);const [,branch,sha]=/Local branch: (\S+)\nCommit: ([0-9a-f]{40})/.exec(r.text);assert.equal((await git('git',['rev-parse',branch],{cwd:repo})).stdout.trim(),sha);assert.notEqual((await git('git',['rev-parse','HEAD'],{cwd:repo})).stdout.trim(),sha);
});

test('background Pi session searches and checkpoints without becoming an owner turn', async t => {
  const name = 'exa__web_search_exa';
  const {config,record,events,requests} = await fixture(t, [[call('find',name)], [call('note','report_to_parent',{status:'progress',message:'Compared sources.'})], answer]);
  const search = guardTool(fixtureTool(name,'deferred'),record,{capability:'public-web-search'});
  const signal = new AbortController().signal, notes=[];
  const r = await subagentRunner({config,record,getSearch:()=>search})({id:3, origin:'request', assignment:'Compare the two public plans.'}, signal, n=>notes.push(n));
  assert.deepEqual(r,{state:'done',text:'Done.'}); assert.deepEqual(notes,['Compared sources.']);
  assert.ok(requests.every(x=>!x.turn && x.names.length===2 && x.names.includes(name) && x.names.includes('report_to_parent')));
  assert.ok(events.some(e=>e.type==='tool.outcome' && e.toolName===name && e.status==='ok' && e.runId.startsWith('worker:3:')));
  await withOwnerTurn(dm,ownerId,()=>assert.rejects(withWorkerTurn('worker:test',signal,async()=>{}),/outside an owner turn/));
  const other=guardTool(fixtureTool('jarvis_bash'),record);
  await withWorkerTurn('worker:test',signal,()=>assert.rejects(other.execute('no',{}),/owner turn/));
});

test('a prompt without an owner turn cannot search or execute a configured tool', async t => {
  const { open } = await fixture(t, [
    [search('search-denied', 'lookup'), call('direct-denied', webName)], answer,
    [search('owner-search', 'lookup')], answer,
    [call('deferred-denied', lookupName)], answer,
  ]);
  let invoked = 0;
  const execute = async () => { invoked++; return { content: [text('Unexpected execution')], details: {} }; };
  const session = await open([fixtureTool(webName, undefined, execute), fixtureTool(lookupName, 'deferred', execute)]);
  await session.prompt('Not an owner turn.');
  assert.deepEqual(session.getActiveToolNames(), [webName, searchName]);
  await withOwnerTurn(dm, ownerId, () => session.prompt(dm.text));
  assert.deepEqual(session.getActiveToolNames(), [webName, searchName, lookupName]);
  await session.prompt('Still not an owner turn.');
  assert.equal(invoked, 0);
  const results = toolResults(session);
  for (const id of ['search-denied', 'direct-denied', 'deferred-denied']) {
    assert.equal(results[id].isError, true);
    assert.match(results[id].content[0].text, /active owner turn/);
  }
});

test('search does not claim the mail/other channel or weaken its separation', async t => {
  const { open, record, requests } = await fixture(t, [[search('find-mail', 'Gmail')], [call('mail', mailName)],
    [call('other', webName)], answer]);
  const session = await open([guardTool({ ...fixtureTool(mailName, 'deferred'), description: 'Read one Gmail thread.' }, record, { capability: 'gmail' }),
    guardTool(fixtureTool(webName), record, { capability: 'public-web-search' })]);
  assert.match(session.systemPrompt, /look for Gmail with tool_search if the needed Gmail tool is not declared/);
  assert.match(session.systemPrompt, /Gmail reads and other tools require separate owner turns/);
  await withOwnerTurn(dm, ownerId, () => session.prompt(dm.text));
  assert.deepEqual(requests[0].names, [webName, searchName]);
  assert.deepEqual(requests[1].names, [webName, searchName, mailName]);
  const results = toolResults(session);
  assert.deepEqual(results['find-mail'].details.loaded, [mailName]);
  assert.equal(results.mail.isError, false);
  assert.equal(results.other.isError, true);
  assert.match(results.other.content[0].text, /cannot be mixed/);
});

test('mail and web guidance follows adapter capabilities rather than names', async t => {
  const { config, open, record } = await fixture(t);
  const mail = guardTool(fixtureTool(mailName), record, { capability: 'gmail' });
  const web = guardTool(fixtureTool(webName), record, { capability: 'public-web-search' });
  const plain = await open([fixtureTool(mailName), fixtureTool(webName)]);
  assert.doesNotMatch(plain.systemPrompt, /Use only the Gmail tools|For current public facts/);
  const session = await open([mail, web]);
  assert.deepEqual(session.getActiveToolNames(), [mailName, webName]);
  assert.match(session.systemPrompt, /Use only the Gmail tools to answer inbox questions/);
  assert.match(session.systemPrompt, /For current public facts, use web search/);
  assert.doesNotMatch(session.systemPrompt, /tool_search/);
  const mixed = await open([mail, fixtureTool(lookupName, 'deferred')]);
  assert.match(mixed.systemPrompt, /tool_search/);
  assert.doesNotMatch(mixed.systemPrompt, /look for Gmail with tool_search/);
  for (const name of [searchName, 'jarvis_mcp__fixture__lookup', 'fixture__lookup*', 'fixture__lookup__other']) {
    await assert.rejects(openRunSession({ ...config, tools: [fixtureTool(name)] }), /exact JARVIS tool names/);
  }
  await assert.rejects(openRunSession({ ...config, tools: [fixtureTool(lookupName, 'codemode')] }), /direct or deferred/);
});
