import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadMcpConfig } from '../src/mcp/mcp-config.mjs';

const exa = 'https://mcp.exa.ai/mcp?tools=web_search_exa';
const gmail = 'https://gmailmcp.googleapis.com/mcp/v1';
const example = 'https://mcp.example.test/v1/mcp';
const entry = (overrides = {}) => ({
  url: example, exposure: 'hidden', toolExposure: { lookup: 'direct' }, ...overrides,
});
const wrap = (server, name = 'example') => ({ mcpServers: { [name]: server } });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-mcp-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'mcp.json');
  const write = bytes => writeFile(path, bytes, { mode: 0o600 });
  const save = config => write(JSON.stringify(config));
  const reject = async (config, reason = /Invalid MCP configuration/) => {
    await save(config);
    await assert.rejects(loadMcpConfig(path), reason);
  };
  return { dir, path, write, save, reject };
}

test('missing config is empty; normalizes entries without resolving credentials or rewriting tool names', async t => {
  const { dir, path, save } = await fixture(t);
  assert.deepEqual(await loadMcpConfig(path), []);
  assert.deepEqual(await loadMcpConfig(join(dir, 'missing-parent', 'mcp.json')), []);
  await save({ mcpServers: {} });
  assert.deepEqual(await loadMcpConfig(path), []);

  const exaHeaders = { 'x-api-key': '${EXA_API_KEY}' };
  const exampleHeaders = { Authorization: 'Bearer ${JARVIS_MCP_EXAMPLE_API_KEY}', 'X-Key': '${JARVIS_MCP_EXAMPLE_KEY}' };
  const exaTools = { web_search_exa: 'direct' };
  const exampleTools = { look_up_2: 'deferred', 'list-models': 'direct', list_models: 'deferred' };
  await save({ mcpServers: {
    exa: entry({ url: exa, headers: exaHeaders, toolExposure: exaTools }),
    example: entry({ url: 'https://MCP.EXAMPLE.TEST:443/v1/mcp', headers: exampleHeaders, toolExposure: exampleTools }),
    later: entry({ enabled: false, toolExposure: {} }),
  } });
  assert.deepEqual(await loadMcpConfig(path), [
    { name: 'exa', url: exa, headers: exaHeaders, toolExposure: exaTools, enabled: true, adapter: 'standard' },
    { name: 'example', url: example, headers: exampleHeaders, toolExposure: exampleTools, enabled: true, adapter: 'standard' },
    { name: 'later', url: example, headers: {}, toolExposure: {}, enabled: false, adapter: 'standard' },
  ]);
});

test('rejects unsupported schema, transports, discovery, and invalid exposure even on disabled entries', async t => {
  const { reject } = await fixture(t);
  for (const config of [null, [], {}, { servers: {} }, { mcpServers: [] }, { mcpServers: {}, autoDiscover: true }]) {
    await reject(config);
  }
  for (const overrides of [
    { command: 'node' }, { stdio: {} }, { shell: true }, { transport: 'stdio' }, { env: {} }, { args: [] },
    { discovery: true }, { tools: ['lookup'] }, { exposure: 'direct' }, { exposure: undefined },
    { enabled: 'false' }, { adapter: 'generic' }, { adapter: null }, { headers: [] },
    { toolExposure: undefined }, { toolExposure: [] }, { toolExposure: {} },
    { toolExposure: { lookup: 'hidden' } }, { toolExposure: { lookup: true } },
  ]) await reject(wrap(entry(overrides)));
  await reject(wrap(entry({ enabled: false, command: 'node' })));
  await reject({ mcpServers: { safe: entry(), unsafe: entry({ enabled: false, url: 'http://mcp.example.test/' }) } });
});

test('keeps names exact and bounded for <server>__<tool>', async t => {
  const { path, save, reject } = await fixture(t);
  const server = 's'.repeat(20);
  const tool = 'r'.repeat(42);
  await save(wrap(entry({ toolExposure: { [tool]: 'direct' } }), server));
  const [loaded] = await loadMcpConfig(path);
  assert.equal(`${loaded.name}__${Object.keys(loaded.toolExposure)[0]}`.length, 64);
  await reject(wrap(entry({ toolExposure: { [`${tool}r`]: 'direct' } }), server));
  await reject(wrap(entry({ enabled: false, toolExposure: {} }), 's'.repeat(62)));
  for (const name of ['', 'foo__bar', 'foo_bar', 'foo-', 'FOO', ' example', 'constructor', 'prototype', '__proto__', 'tostring']) {
    await reject(wrap(entry(), name));
  }
  const hyphen = entry({ url: `${example}?tools=list-models`, toolExposure: { 'list-models': 'direct' } });
  await save(wrap(hyphen));
  assert.equal((await loadMcpConfig(path))[0].url, hyphen.url);
  await reject(wrap({ ...hyphen, toolExposure: { list_models: 'direct' } }), /exact tools query selector/);
  for (const name of ['', '*', 'lookup*', 'look.up', '-look', 'look-', 'look--up', 'look_-up', 'LOOKUP', 'look__up', '_lookup', 'lookup_', 'lookup\n',
    'constructor', 'prototype', '__proto__', 'valueof', 'hasownproperty']) {
    await reject(wrap(entry({ toolExposure: { [name]: 'direct' } })));
  }
});

test('credential references are whole values and confined to the server namespace; Exa is pinned', async t => {
  const { reject, save, path } = await fixture(t);
  for (const ref of ['Bearer literal-synthetic-secret', '$JARVIS_MCP_EXAMPLE_KEY', '${EXA_API_KEY}',
    '${TELEGRAM_BOT_TOKEN}', '${JARVIS_GMAIL_TOKEN}', '${JARVIS_MCP_OTHER_KEY}', '${JARVIS_MCP_EXAMPLEOTHER_KEY}',
    '${JARVIS_MCP_EXAMPLE_}', '${JARVIS_MCP_EXAMPLE_KEY}\n', 'bearer ${JARVIS_MCP_EXAMPLE_KEY}',
    'Bearer  ${JARVIS_MCP_EXAMPLE_KEY}', '${JARVIS_MCP_EXAMPLE_KEY} extra', '${JARVIS_MCP_EXAMPLE_KEY}${TELEGRAM_BOT_TOKEN}', 42]) {
    await reject(wrap(entry({ headers: { Authorization: ref } })), /credential reference scoped to the server/);
  }
  for (const name of ['telegram', 'pi', 'jarvis']) {
    await reject(wrap(entry({ headers: { 'X-Key': '${TELEGRAM_BOT_TOKEN}' } }), name));
  }
  const exaEntry = entry({ url: exa, toolExposure: { web_search_exa: 'direct' }, headers: { 'X-Api-Key': '${EXA_API_KEY}' } });
  const reservedExa = /Exa requires its exact search endpoint/;
  await reject(wrap(exaEntry, 'alias'), /credential reference scoped to the server/);
  await save(wrap({ ...exaEntry, headers: { 'X-Api-Key': '${JARVIS_MCP_PUBLIC_KEY}' } }, 'public'));
  assert.equal((await loadMcpConfig(path))[0].name, 'public');
  for (const url of [example, 'https://mcp.exa.ai/mcp', 'https://MCP.EXA.AI/mcp?tools=web_search_exa']) {
    await reject(wrap({ ...exaEntry, url }, 'exa'), reservedExa);
  }
  await reject(wrap(entry({ url: 'https://mcp.exa.ai.:443/mcp' })), reservedExa);
  const ref = '${JARVIS_MCP_EXAMPLE_KEY}';
  for (const headers of [{ Authorization: ref, authorization: ref }, { 'Bad Header': ref }, { 'X-Key\r\n': ref },
    { Host: ref }, { 'X-Forwarded-Host': ref }, { 'MCP-Session-Id': ref }, { constructor: ref }]) {
    await reject(wrap(entry({ headers })), /unsafe or duplicate header name/);
  }
});

test('only accepts HTTPS endpoints without credential syntax or arbitrary query data', async t => {
  const { path, save, reject } = await fixture(t);
  for (const url of ['http://mcp.example.test/mcp', ' https://mcp.example.test/mcp', 'https://mcp.example.test /mcp',
    'https:mcp.example.test/mcp', 'https:///mcp.example.test/mcp', 'https://fixture@mcp.example.test/mcp',
    'https://@mcp.example.test/mcp', `${example}#`, `${example}#fragment`, `${example}?`,
    `${example}?token=synthetic-secret`, `${example}?%61pi_key=synthetic-secret`, `${example}?apiKey=synthetic-secret`,
    `${example}?tools=lookup&token=synthetic-secret`, `${example}?tools=lookup&tools=lookup`, `${example}?tools=lookup,lookup`,
    `${example}?tools=*`, `${example}?tools=unlisted`, `${example}?tools=lookup,`, `${example}/\${JARVIS_MCP_EXAMPLE_KEY}`,
    `${example}/%24%7BJARVIS_MCP_EXAMPLE_KEY%7D`, `${example}/token/synthetic-secret`, `${example}/sk-synthetic-secret`]) {
    await reject(wrap(entry({ url })), /endpoint|selector/);
  }
  const url = `${example}?tools=lookup,other_tool`;
  await save(wrap(entry({ url, toolExposure: { lookup: 'direct', other_tool: 'deferred' } })));
  assert.equal((await loadMcpConfig(path))[0].url, url);
});

test('Gmail is tied to its exact read-only adapter endpoint, independent of the server name', async t => {
  const { path, save, reject } = await fixture(t);
  await reject(wrap(entry(), 'gmail'), /Gmail requires its read-only adapter/);
  const adapter = 'gmail-readonly';
  const toolExposure = { search_threads: 'deferred', get_thread: 'direct' };
  const config = entry({ url: gmail, adapter, toolExposure });
  await save(wrap(config, 'inbox'));
  assert.deepEqual(await loadMcpConfig(path), [
    { name: 'inbox', url: gmail, headers: {}, toolExposure, enabled: true, adapter },
  ]);
  for (const url of [gmail, 'https://GMAILMCP.GOOGLEAPIS.COM/mcp/v1', 'https://gmailmcp.googleapis.com.:443/mcp/v1',
    'https://gmailmcp%2egoogleapis.com/mcp/v1', 'https://gmailmcp.googleapis.com:8443/mcp',
    'https://alias.gmailmcp.googleapis.com/mcp/v1']) {
    await reject(wrap({ ...config, url, adapter: 'standard' }, 'inbox'));
  }
  for (const url of [example, `${gmail}/`, `${gmail}?tools=get_thread`, 'https://gmailmcp.googleapis.com:443/mcp/v1',
    'https://GMAILMCP.GOOGLEAPIS.COM/mcp/v1', 'https://gmailmcp.googleapis.com./mcp/v1']) {
    await reject(wrap({ ...config, url }, 'inbox'), /Gmail requires its exact endpoint/);
  }
  await reject(wrap({ ...config, headers: { Authorization: '${JARVIS_MCP_INBOX_KEY}' } }, 'inbox'), /Gmail requires/);
  await reject(wrap({ ...config, toolExposure: { ...toolExposure, send_message: 'deferred' } }, 'inbox'), /Gmail requires/);
  await reject(wrap({ ...config, enabled: false, toolExposure: { send_message: 'direct' } }, 'inbox'), /Gmail requires/);

  await reject(wrap({ ...config, adapter: undefined, toolExposure: { send_message: 'direct' } }, 'inbox'), /Gmail requires/);
  await reject(wrap({ ...config, adapter: undefined, headers: { Authorization: '${JARVIS_MCP_INBOX_KEY}' } }, 'inbox'), /Gmail requires/);
  const readOnly = { ...config, toolExposure: { get_thread: 'direct' } };
  await reject({ mcpServers: { inbox: config, second: readOnly } }, /only one enabled Gmail entry/);
  await save({ mcpServers: { inbox: { ...config, enabled: false }, second: readOnly } });
  const entries = await loadMcpConfig(path);
  assert.deepEqual(entries.map(({ enabled }) => enabled), [false, true]);
  assert.deepEqual(entries[1].toolExposure, { get_thread: 'direct' });
});

test('Google OAuth selects only a pinned read-only profile and never a configurable destination or grant', async t => {
  const { path, save, reject } = await fixture(t);
  const serverUrl = 'https://calendarmcp.googleapis.com/mcp/v1';
  const calendar = { serverUrl, oauth: 'google', exposure: 'hidden', toolExposure: { list_events: 'deferred' } };
  await save({ mcpServers: { agenda: calendar, gmail: { url: gmail, oauth: 'google', exposure: 'hidden', toolExposure: { get_thread: 'deferred' } } } });
  assert.deepEqual((await loadMcpConfig(path)).map(s => s.adapter), ['calendar-readonly', 'gmail-readonly']);
  for (const overrides of [{ serverUrl: example }, { url: serverUrl }, { scope: 'calendar' }, { grant: '../gmail/grant.json' },
    { adapter: 'standard' }, { oauth: true }, { toolExposure: { create_event: 'direct' } }, { headers: { Authorization: '${JARVIS_MCP_AGENDA_KEY}' } }]) {
    await reject(wrap({ ...calendar, ...overrides }, 'agenda'));
  }
  await reject(wrap({ ...calendar, oauth: undefined, adapter: 'standard', serverUrl: 'https://CALENDARMCP.GOOGLEAPIS.COM.:443/mcp/v1self' }, 'other'));
  await reject({ mcpServers: { agenda: calendar, second: calendar } });
  const write = { ...calendar, oauth: undefined, adapter: 'calendar-readwrite', toolExposure: { delete_event: 'deferred', search_events: 'deferred' } };
  await save(wrap(write, 'calendar'));
  assert.equal((await loadMcpConfig(path))[0].adapter, 'calendar-readwrite');
  await reject({ mcpServers: { agenda: calendar, second: write } });
  await reject(wrap({ ...write, serverUrl: gmail }, 'agenda'));
});

test('requires an exact 0600 owner file, private parent, and no links or special files', async t => {
  const { dir, path, save } = await fixture(t);
  const unsafe = /trusted owner-only 0600 regular file/;
  await save(wrap(entry()));
  for (const mode of [0o400, 0o644, 0o660, 0o700, 0o1600]) {
    await chmod(path, mode);
    await assert.rejects(loadMcpConfig(path), unsafe);
  }
  await chmod(path, 0o600);
  const publicDir = join(dir, 'public');
  await mkdir(publicDir);
  await chmod(publicDir, 0o750);
  const publicPath = join(publicDir, 'mcp.json');
  await writeFile(publicPath, JSON.stringify(wrap(entry())), { mode: 0o600 });
  await assert.rejects(loadMcpConfig(publicPath), unsafe);
  await assert.rejects(loadMcpConfig(publicDir), unsafe);

  const fifo = join(dir, 'fifo');
  execFileSync('mkfifo', ['-m', '600', fifo]);
  await assert.rejects(loadMcpConfig(fifo), unsafe);

  for (const [name, target] of [['linked.json', path], ['dangling.json', join(dir, 'missing')], ['linked-dir', dir]]) {
    await symlink(target, join(dir, name));
  }
  await assert.rejects(loadMcpConfig(join(dir, 'linked.json')), unsafe);
  await assert.rejects(loadMcpConfig(join(dir, 'dangling.json')), unsafe);
  await assert.rejects(loadMcpConfig(join(dir, 'linked-dir', 'mcp.json')), unsafe);
  await chmod(publicDir, 0o700);
  assert.equal((await loadMcpConfig(publicPath)).length, 1);
  await assert.rejects(loadMcpConfig(join(dir, 'linked-dir', 'public', 'mcp.json')), unsafe);
  await link(path, join(dir, 'hardlink.json'));
  await assert.rejects(loadMcpConfig(path), unsafe);
});

test('bounds size, rejects invalid UTF-8 and ambiguous JSON, and keeps errors free of config data', async t => {
  const { path, write } = await fixture(t);
  const json = '{"mcpServers":{}}';
  const atLimit = json.padEnd(64 * 1024, ' ');
  await write(atLimit);
  assert.deepEqual(await loadMcpConfig(path), []);
  await write(`${atLimit} `);
  await assert.rejects(loadMcpConfig(path), /size limit/);
  await write(Buffer.concat([Buffer.from(json), Buffer.from([0xff])]));
  await assert.rejects(loadMcpConfig(path), /valid UTF-8 JSON/);
  await write('{"mcpServers":{},"mcpSer\\u0076ers":{}}');
  await assert.rejects(loadMcpConfig(path), /duplicate JSON property/);
  await write(`{"mcpServers":{"example":{"url":"${example}","exposure":"hidden","toolExposure":{"lookup":"direct","lookup":"deferred"}}}}`);
  await assert.rejects(loadMcpConfig(path), /duplicate JSON property/);

  const secret = 'not-a-real-secret-canary';
  for (const payload of [`{"mcpServers": ${secret}`, JSON.stringify(wrap(entry({ url: `${example}?token=${secret}` }))),
    JSON.stringify(wrap(entry({ headers: { Authorization: `Bearer ${secret}` } }))),
    JSON.stringify(wrap(entry({ [`extra-${secret}`]: true })))]) {
    await write(payload);
    await assert.rejects(loadMcpConfig(path), error => {
      assert.match(error.message, /Invalid MCP configuration/);
      assert.ok(!error.stack.includes(secret));
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});
