import assert from 'node:assert/strict';
import test from 'node:test';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';
import { createWebApprovals } from '../src/web/approvals.mjs';
import { withWebOwnerTurn, currentOwnerTurn } from '../src/owner-turn.mjs';

const owner = 41, run = fn => withWebOwnerTurn(owner, 'run-a', fn);
const request = { name: 'search_threads', target: 'in:inbox', toolCallId: 'x', choices: ['ALLOW_ONCE','DENY_ONCE'] };
test('web decisions are owner/run scoped, offered, journaled and single use', async () => {
  const seen = [], writes = [], gate = Promise.withResolvers();
  const a = createWebApprovals({ owner, record: async e => { writes.push(e); await gate.promise; } });
  a.subscribe(cards => seen.push(cards));
  await assert.rejects(a.ask(request)); await assert.rejects(withWebOwnerTurn(42,'run',() => a.ask(request)));
  const decision = run(() => a.ask(request)); const [{id}] = a.list();
  assert.deepEqual(Object.keys(seen.at(-1)[0]).sort(), ['choices','expiresAt','id','name','runId','target']);
  assert.equal(await a.decide(id,'ALLOW_TOOL_ALWAYS'),false); assert.equal(await a.decide('missing','ALLOW_ONCE'),false);
  const accepted = a.decide(id,'ALLOW_ONCE'); assert.equal(await a.decide(id,'DENY_ONCE'),false);
  assert.equal(writes[0].runId,'run-a'); gate.resolve(); assert.equal(await accepted,true); assert.equal(await decision,'ALLOW_ONCE');
  assert.deepEqual(a.list(),[]); assert.equal(await a.decide(id,'ALLOW_ONCE'),false);
});
test('Calendar card is restricted to the allowed operation, choices and current web owner', async () => {
  const events = [], a = createWebApprovals({ owner, record: async e => events.push(e) });
  await assert.rejects(run(() => a.ask({ ...request, name: 'unregistered_operation' })));
  const removal = run(() => a.ask({ ...request, name: 'delete_event', local: true }));
  const [writeCard] = a.list();
  assert.ok(writeCard.local && writeCard.write);
  assert.equal(await a.decide(writeCard.id, 'ALLOW_ONCE'), false); // stale read-only UI
  await a.decide(writeCard.id, 'DENY_ONCE');
  assert.equal(await removal, 'DENY_ONCE');
  const pending = run(() => a.ask({ ...request, name: 'list_events', target: 'Primary calendar' }));
  const [card] = a.list();
  assert.equal(card.name, 'list_events');
  assert.equal(await a.decide(card.id, 'ALLOW_TOOL_ALWAYS'), false);
  assert.equal(await a.decide(card.id, 'DENY_ONCE'), true);
  assert.equal(await pending, 'DENY_ONCE');
  assert.equal(events[0].type, 'calendar.permission.decision');
});

test('an unattended expiry releases the lane, publishes removal and never grants or denies the next request', async () => {
  const lane = createApprovalLane(), decisions = [], snapshots = [], a = createWebApprovals({ owner, ttl: 40, record: async e => decisions.push(e) });
  a.subscribe(cards => snapshots.push(cards));
  const ask = id => lane.run(() => withWebOwnerTurn(owner, id, () => a.ask(request)), () => assert.fail('lane still busy'));
  await assert.rejects(ask('first'), /permission request ended/i);
  const stale = snapshots[0][0];
  assert.deepEqual(snapshots.at(-1), []); assert.deepEqual(decisions, []);
  const next = ask('second'); await Promise.resolve();
  const [fresh] = a.list(); assert.notEqual(fresh.id, stale.id);
  assert.equal(await a.decide(stale.id, 'ALLOW_ONCE'), false);
  assert.equal(await a.decide(fresh.id, 'ALLOW_ONCE'), true); assert.equal(await next, 'ALLOW_ONCE');
  assert.deepEqual(decisions.map(d => d.runId), ['second']);
});

test('closed, aborted, expired or unrecorded cards cannot grant permission', async () => {
  for (const failure of ['abort','expired','trace','close','scope']) {
    const a = createWebApprovals({ owner, ttl: failure === 'expired' ? 8 : 1000, record: async () => { if (failure === 'trace') throw Error(); } });
    const c = new AbortController(); let answer;
    const done = run(() => { answer = a.ask({ ...request, signal:c.signal }); return failure === 'scope' ? undefined : answer; });
    const [{id}] = a.list(); const rejected = assert.rejects(done ?? answer);
    if (failure === 'abort') c.abort(); else if (failure === 'close') a.close();
    else if (failure !== 'expired') { assert.equal(await a.decide(id,'ALLOW_ONCE'),false); a.close(); }
    await rejected; assert.equal(await a.decide(id,'ALLOW_ONCE'),false); assert.equal(currentOwnerTurn(),undefined);
  }
});
