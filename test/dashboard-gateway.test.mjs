import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDashboardGateway } from '../src/dashboard/gateway.mjs';

const ownerLogin = 'owner@example.test';
const login = 'Tailscale-User-Login';
const get = (options, headers, method = 'GET') => new Promise((resolve, reject) => {
  const req = request({ ...options, headers, method }, async res => {
    try {
      let body = '';
      for await (const chunk of res) body += chunk;
      resolve({ status: res.statusCode, headers: res.headers, body });
    } catch (error) { reject(error); }
  });
  req.on('error', reject);
  req.end();
});

async function listen(server, ...args) {
  server.listen(...args);
  await once(server, 'listening');
}
const close = server => new Promise(resolve => server.close(resolve));

test('the dashboard gateway fails closed with no exact owner configured', () => {
  for (const ownerLogin of [undefined, '', '*', 'not a login']) {
    assert.throws(() => createDashboardGateway({ ownerLogin }), /exact Tailscale owner/);
  }
});

test('only the exact socket owner reaches Glance, without forwarding authority', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'jarvis-dashboard-'));
  const socketPath = join(directory, 'serve.sock');
  const seen = [];
  const glance = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'unsafe=example', 'Access-Control-Allow-Origin': '*' }).end('fixture');
  });
  await listen(glance, 0, '127.0.0.1');
  const port = glance.address().port;
  const gateway = createDashboardGateway({ ownerLogin, port });
  const tcp = createDashboardGateway({ ownerLogin, port });
  try {
    await listen(gateway, socketPath);
    await listen(tcp, 0, '127.0.0.1');
    const client = { socketPath, path: '/api/pages/dashboard/content/?preview=1' };
    for (const headers of [{}, { [login]: 'visitor@example.test' }, { [login]: [ownerLogin, ownerLogin] }]) {
      assert.equal((await get(client, headers)).status, 403);
    }
    assert.equal((await get({ hostname: '127.0.0.1', port: tcp.address().port }, { [login]: ownerLogin })).status, 403);
    const allowed = { [login]: ownerLogin, Authorization: 'Bearer fixture', Cookie: 'jarvis_chat=fixture', 'X-Forwarded-For': 'fixture' };
    assert.equal((await get(client, allowed, 'POST')).status, 405);
    assert.equal((await get({ ...client, path: '//elsewhere.test' }, allowed)).status, 400);
    assert.equal(seen.length, 0);
    const page = await get(client, allowed);
    assert.equal(page.status, 200);
    assert.equal(page.body, 'fixture');
    assert.equal(page.headers['content-type'], 'text/html');
    assert.equal(page.headers['set-cookie'], undefined);
    assert.equal(page.headers['access-control-allow-origin'], undefined);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal(seen[0].url, client.path);
    assert.equal(seen[0].method, 'GET');
    for (const header of [login.toLowerCase(), 'authorization', 'cookie', 'x-forwarded-for']) assert.equal(seen[0].headers[header], undefined);
    assert.equal((await get(client, allowed, 'HEAD')).body, '');
    assert.equal(seen[1].method, 'HEAD');
    await close(glance);
    assert.equal((await get(client, allowed)).status, 502);
  } finally {
    await Promise.all([close(gateway), close(tcp), close(glance)]);
    await rm(directory, { recursive: true, force: true });
  }
});
