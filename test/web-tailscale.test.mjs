import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWebServer, webSettings } from '../src/web/chat-server.mjs';

const origin = 'https://private.example:8443', login = 'owner@example.test';
function call(address, route, headers = {}, payload) {
  return new Promise((resolve, reject) => {
    // This fixture closes and reopens the same socket path. Don't reuse a
    // keep-alive connection to the previous server during the restart check.
    const req = request({ ...address, agent: false, path: `/jarvis/api/${route}`, method: payload ? 'POST' : 'GET',
      headers: { ...headers, ...(payload && { 'Content-Type': 'application/json' }) } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on('error', reject); req.end(payload ? JSON.stringify(payload) : undefined);
  });
}

test('exact Serve owner on private socket needs no cookie, including after restart', async t => {
  const env = { JARVIS_WEB_ORIGIN: origin, JARVIS_WEB_TAILSCALE_LOGIN: login };
  const config = webSettings(env);
  assert.deepEqual(config, { origin, tailscaleLogin: login });
  for (const invalid of ['', ' *', '*', 'x,y']) assert.throws(() => webSettings({ ...env, JARVIS_WEB_TAILSCALE_LOGIN: invalid }));
  assert.throws(() => webSettings({ ...env, JARVIS_WEB_ORIGIN: 'http://127.0.0.1:18765' }));
  const dist = await mkdtemp(join(tmpdir(), 'jarvis-sso-'));
  t.after(() => rm(dist, { recursive: true, force: true }));
  await writeFile(join(dist, 'index.html'), 'test');
  const socketPath = join(dist, 'test.sock');
  const options = { ...config, dist, preview:id=>id===2?'<main>Private sample site</main>':undefined, history: () => ['private'], approvals: { decide: async (id, choice) => id === 'test' && choice === 'DENY_ONCE' }, run: async (_text, emit) => { emit('done', {}); return true; } };
  const who = { 'Tailscale-User-Login': login };
  for (let i = 0; i < 2; i++) {
    const server = await createWebServer(options);
    server.listen(socketPath); await once(server, 'listening');
    try {
      const addr = { socketPath };
      const res = await call(addr, 'history', who);
      assert.deepEqual(JSON.parse(res.text), { messages: ['private'], auth: 'tailscale' });
      assert.equal(res.headers['set-cookie'], undefined);
      const p=await call(addr,'previews/2',{...who,'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','Sec-Fetch-Site':'none'});
      assert.equal(p.status,200);assert.match(p.text,/sandbox="allow-scripts"/);assert.ok(!p.text.includes('allow-same-origin'));assert.match(p.headers['content-security-policy'],/connect-src 'none'/);assert.ok(!p.text.includes('<main>'));
      assert.equal((await call(addr,'previews/3',who)).status,404);
      for (const headers of [{},  { 'Tailscale-User-Login': 'other@example.test' }, { 'Tailscale-User-Login': [login, login] }]) {
        for (const route of ['history', 'events', 'login', 'chat', 'approval','previews/2']) assert.equal((await call(addr, route, { ...headers, origin }, ['login','chat','approval'].includes(route) ? {} : undefined)).status, 403);
      }
      assert.equal((await call(addr, 'chat', { ...who, origin: 'https://other.example' }, { text: 'hi' })).status, 403);
      assert.equal((await call(addr, 'approval', { ...who, origin: 'https://other.example' }, { id: 'test', choice: 'DENY_ONCE' })).status, 403);
      assert.equal((await call(addr, 'approval', { ...who, origin }, { id: 'test', choice: 'DENY_ONCE' })).status, 200);
      assert.equal((await call(addr, 'chat', { ...who, origin }, { text: 'hi' })).status, 200);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  const tcp = await createWebServer(options);
  tcp.listen(0, '127.0.0.1'); await once(tcp, 'listening');
  try { assert.equal((await call({ host: '127.0.0.1', port: tcp.address().port }, 'history', who)).status, 403); }
  finally { await new Promise(resolve => tcp.close(resolve)); }
});
