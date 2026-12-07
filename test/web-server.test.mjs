import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWebServer, webSettings } from '../src/web/chat-server.mjs';

const origin = 'https://private.example:8443';
const passcode = 'a'.repeat(48);

test('web is opt-in and only accepts an exact HTTPS origin or explicit local preview', () => {
  assert.equal(webSettings({}), undefined);
  assert.throws(() => webSettings({ JARVIS_WEB_ORIGIN: origin }));
  for (const value of [origin + '/', 'http://private.example', origin + '/jarvis/', 'https://user@private.example']) {
    assert.throws(() => webSettings({ JARVIS_WEB_ORIGIN: value, JARVIS_WEB_PASSCODE: passcode }));
  }
  assert.deepEqual(webSettings({ JARVIS_WEB_ORIGIN: origin, JARVIS_WEB_PASSCODE: passcode }), { origin, passcode });
});

test('owner login, CSRF protection, private history, streaming, busy response and logout over HTTP', async t => {
  const dist = await mkdtemp(join(tmpdir(), 'jarvis-web-http-'));
  await writeFile(join(dist, 'index.html'), 'fixture app');
  const seen = [];
  let isReady = false, notify;
  const server = await createWebServer({ origin, passcode, dist, ready: () => isReady,
    feeds: () => ({ items: [], missing: [] }), system: () => ({ fixture: true }), codexUsage: () => ({ windows: [] }), youtube: different => ({ different }),
    history: () => [{ text: 'owner-only message' }], subscribe(fn) { notify = fn; return () => { notify = undefined; }; }, async run(text, emit) {
      seen.push(text);
      if (text === 'busy') return false;
      emit('accepted', { message: { text } });
      emit('delta', { text: 'Hello' });
      emit('done', { message: { text: 'Hello' } });
      return true;
    } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await rm(dist, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/jarvis/`;
  const api = (route, options) => fetch(`${base}api/${route}`, options);
  const post = (route, data, headers) => api(route, { method: 'POST', body: JSON.stringify(data),
    headers: { 'content-type': 'application/json', origin, ...headers } });
  const shell = await fetch(base);
  assert.equal(await shell.text(), 'fixture app');
  assert.match(shell.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await api('history')).status, 401);
  assert.equal((await api('events')).status, 401);
  for (const name of ['feeds', 'system', 'codex-usage', 'youtube']) assert.equal((await api(name)).status, 401);
  assert.equal((await post('chat', { text: 'unsigned' })).status, 401);
  assert.equal((await post('login', { passcode }, { origin: 'https://other.example' })).status, 403);
  assert.equal((await post('login', { passcode }, { 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post('login', { passcode: 'wrong' })).status, 401);
  const login = await post('login', { passcode });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /^jarvis_chat=[a-f0-9]{64}; Path=\/jarvis\/api\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  assert.ok(!setCookie.includes(passcode));
  const headers = { cookie: setCookie.split(';')[0] };
  assert.equal((await api('history', { headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await post('youtube', {}, { ...headers, origin:'https://other.example' })).status, 403);
  assert.deepEqual(await (await post('youtube', {}, headers)).json(), { different:true });
  for (const name of ['feeds', 'system', 'codex-usage', 'youtube']) {
    assert.equal((await api(name, { headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await api(name, { headers })).status, 200);
  }
  const history = await api('history', { headers });
  assert.equal(history.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await history.json(), { messages: [{ text: 'owner-only message' }] });
  assert.equal((await post('chat', { text: 'hi' }, headers)).status, 503);
  isReady = true;
  assert.equal((await post('chat', { text: 'refuse' }, { ...headers, origin: origin.replace(':8443', '') })).status, 403);
  assert.equal((await post('chat', { text: ' ' }, headers)).status, 400);
  assert.equal((await post('chat', { text: 'a'.repeat(33000) }, headers)).status, 400);
  assert.equal((await post('chat', { text: 'busy' }, headers)).status, 409);
  const reply = await post('chat', { text: ' Hi ' }, headers);
  assert.match(reply.headers.get('content-type'), /ndjson/);
  assert.deepEqual((await reply.text()).trim().split('\n').map(JSON.parse), [
    { type: 'accepted', message: { text: 'Hi' } }, { type: 'delta', text: 'Hello' }, { type: 'done', message: { text: 'Hello' } },
  ]);
  assert.deepEqual(seen, ['busy', 'Hi']);
  const stream = await api('events', { headers, signal: AbortSignal.timeout(3000) });
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /event: snapshot\ndata: .*owner-only message/);
  // A UI release is visible on refresh without disconnecting an authenticated stream.
  await writeFile(join(dist, 'index.next'), 'new fixture app');
  await rename(join(dist, 'index.next'), join(dist, 'index.html'));
  assert.equal(await (await fetch(base)).text(), 'new fixture app');
  notify({ id: 11, surface: 'telegram', text: 'new row' });
  assert.match((await reader.read()).value, /event: row\ndata: .*new row/);
  assert.equal((await post('logout', {}, headers)).status, 200);
  notify({ id: 12, text: 'must not leak after logout' });
  assert.equal((await reader.read()).value, 'event: locked\ndata: {}\n\n');
  assert.equal((await reader.read()).done, true);
  assert.equal(notify, undefined);
  assert.equal((await api('history', { headers })).status, 401);
});
