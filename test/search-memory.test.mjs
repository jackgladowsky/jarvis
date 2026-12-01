import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionTrace } from '../src/trace/session-trace.mjs';
import { createSearchMemory } from '../src/memory/search-memory.mjs';
import { withOwnerTurn } from '../src/owner-turn.mjs';
import { guardTool } from '../src/turn-tools.mjs';

const owner = 41, bot = 55;
const dm = (id, text, who = owner) => ({ message_id: id, chat: { id: who, type: 'private' }, from: { id: who, is_bot: false }, text });
const turn = (fn, who = owner) => withOwnerTurn(dm(900, 'recall', who), who, fn);
const call = async (s, args) => JSON.parse((await s.tool.execute('test-call', args)).content[0].text);
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-recall-test-'));
  const events = [], documents = [], opened = [];
  t.after(async () => { for (const s of opened) await s.close(); await rm(dir, { recursive: true, force: true }); });
  const load = async () => ({ async embed(text) {
    documents.push(text);
    const v = new Float32Array(384); v[/workshop|quote|estimate/i.test(text) ? 1 : 0] = 1; return v;
  }, async close() {} });
  function service(loader = load) {
    const m = createSearchMemory({ dir, ownerId: owner, sessionId: 'current', load: loader, record: async e => events.push(e) });
    opened.push(m); m.start(bot); return m;
  }
  const writer = (sessionId, chatId = owner) => createSessionTrace({ dir: join(dir,'traces','sessions'), sessionId, chatId }).record;
  async function exchange(write, id, question, answer, { sender = bot, who = owner, kind = 'answer', status = 'delivered' } = {}) {
    const runId = `run-${id}`;
    await write({ type: 'telegram.inbound', runId, telegramMessageId: id, text: question, botId: sender, message: dm(id, question, who) });
    await write({ type: 'telegram.delivery.outcome', runId, kind, status, deliveredMessageId: id+1,
      receipt: { ...dm(id+1,answer,who), from: { id: sender, is_bot: true } } });
  }
  return { dir, documents, events, opened, service, writer, exchange };
}

test('rank candidates, open stable IDs with bounded neighbors, and update/reopen without embedding duplicates', async t => {
  const f = await fixture(t), write = f.writer('past');
  for (let i=1;i<9;i++) await f.exchange(write, i*10, i===4?'Set the workshop price':'How is the server?', i===4?'Agreed on $450.':'Online.');
  await f.exchange(write, 100, 'uncertain', 'not confirmed', { status:'uncertain' });
  await f.exchange(write, 110, 'busy request', 'busy reply', { kind:'busy' });
  await f.exchange(f.writer('other-bot'), 120, 'another bot', 'private', {sender:72});
  await f.exchange(f.writer('other-owner', 73), 130, 'another owner', 'private', {who:73});
  await write({type:'tool.outcome', runId:'run-40', text:'TOOL_SECRET'});
  const s = f.service();
  const result = await turn(() => call(s,{query:'estimate'})); assert.equal(result.status, 'candidates');
  assert.equal(result.matches.length,5); assert.equal(result.matches[0].id,'ex_40'); assert.equal(result.matches[0].assistant,'Agreed on $450.');
  assert.equal(f.events.at(-1).type,'tool.outcome');
  assert.equal((await stat(join(f.dir,'recall','41-55.sqlite'))).mode & 0o777, 0o600);
  assert.equal(f.documents.length,9); assert.doesNotMatch(JSON.stringify(f.documents), /uncertain|busy|TOOL_SECRET|another/);
  const same = await turn(() => call(s,{id:'ex_40',before:2,after:1}));
  assert.equal(same.match.firstDeliveredId,41); assert.deepEqual(same.before.map(x=>x.id),['ex_20','ex_30']); assert.deepEqual(same.after.map(x=>x.id),['ex_50']);
  for (const id of [100,110,120,130]) assert.equal((await turn(() => call(s,{id:`ex_${id}`}))).status,'not_found');
  await f.exchange(f.writer('current'), 200, 'New workshop estimate?', 'Correction: $420.'); s.changed();
  assert.equal((await turn(() => call(s,{query:'quote',limit:8}))).matches[0].id,'ex_200');
  await f.opened.pop().close(); const count = f.documents.length; const restarted = f.service();
  assert.equal((await turn(() => call(restarted,{id:'ex_200'}))).match.assistant,'Correction: $420.');
  assert.equal(f.documents.length,count);
});

test('memory never inherits an old owner turn, mixes with host/mail, or accepts caller scope', async t => {
  const f = await fixture(t), s=f.service();
  await assert.rejects(call(s,{query:'hello'}),/active turn/);
  await turn(() => assert.rejects(call(s,{id:'ex_1'}),/active turn/),99);
  for (const args of [{query:'x',id:'ex_1'},{query:'x',limit:9},{query:'x',ownerId:41},{id:'ex_2',before:3},{id:'../../file'}]) {
    await turn(() => assert.rejects(call(s,args),/Invalid/));
  }
  for(const capability of ['other','gmail']) {
    const other=guardTool({name:'fixture',async execute(){return {content:[]};}}, async()=>{}, {capability});
    await turn(async()=>{await call(s,{id:'ex_1'}); await assert.rejects(other.execute('x',{}),/cannot be mixed/);});
    await turn(async()=>{await other.execute('x',{}); await assert.rejects(call(s,{id:'ex_1'}),/cannot be mixed/);});
  }
});

test('opening an exchange ID never waits on the embedding model', { timeout: 3000 }, async t => {
  const f = await fixture(t), gate = Promise.withResolvers();
  await f.exchange(f.writer('past'),1,'Question','Delivered');
  const s = f.service(() => gate.promise);
  try { assert.equal((await turn(() => call(s,{id:'ex_1'}))).match.assistant,'Delivered'); }
  finally { gate.resolve({ embed: async () => new Float32Array(384).fill(1), close: async () => {} }); }
});

test('an unavailable embedding model does not turn a failed search into an empty result or block exact lookup', async t => {
  const f=await fixture(t); await f.exchange(f.writer('past'),1,'Question','Delivered');
  const s=f.service(async()=>{throw Error('missing weights');});
  await turn(()=>assert.rejects(call(s,{query:'Question'}),/unavailable/));
  const exact=await turn(()=>call(s,{id:'ex_1'})); assert.equal(exact.match.assistant,'Delivered');
});
