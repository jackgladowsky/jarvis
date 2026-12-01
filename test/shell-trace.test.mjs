import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appendShellTrace } from '../src/trace/shell-trace.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-shell-trace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'traces');
  return { root, dir, file: join(dir, 'shell-trace.jsonl') };
}

test('appends one JSON record per event to a fixed owner-only file', async t => {
  const { root, dir, file } = await fixture(t);
  const outside = join(root, 'outside.jsonl');
  await writeFile(outside, 'untouched');
  const first = { type: 'intent', path: outside, tracePath: outside, stdout: 'one\ntwo' };
  await appendShellTrace(dir, first);
  const prefix = await readFile(file, 'utf8');
  assert.equal((await stat(dir)).mode & 0o7777, 0o700);
  assert.equal((await stat(file)).mode & 0o7777, 0o600);

  // Reusing broader paths must not leave new records readable by others.
  await chmod(dir, 0o755);
  await chmod(file, 0o644);
  const second = { type: 'result', exitCode: 0 };
  await appendShellTrace(dir, second);
  const log = await readFile(file, 'utf8');
  assert.equal(log, prefix + JSON.stringify(second) + '\n');
  assert.deepEqual(log.trimEnd().split('\n').map(line => JSON.parse(line)), [first, second]);
  assert.equal((await stat(dir)).mode & 0o7777, 0o700);
  assert.equal((await stat(file)).mode & 0o7777, 0o600);
  assert.deepEqual(await readdir(dir), ['shell-trace.jsonl']);
  assert.equal(await readFile(outside, 'utf8'), 'untouched');
});

test('redacts credentials in shell output, assignments and common headers', async t => {
  const { dir, file } = await fixture(t);
  const bot = '123456789:FakeBotToken_ExampleOnly_ABC123456789';
  await appendShellTrace(dir, {
    command: `OPENAI_API_KEY="example key with spaces" GITHUB_TOKEN='fixture-github' curl https://api.telegram.org/bot${bot}/getMe`,
    stdout: 'ordinary output\nreceived bEaReR fixture.bearer-token+123=\nfinished',
    stderr: [
      'Authorization: Basic fixture-basic',
      'Proxy-Authorization: Digest username="fixture-user", response="fixture-digest"',
      '{"X-API-Key":"fixture-api-header","Accept":"application/json"}',
      "curl -H 'Cookie: session=fixture-cookie; another=fixture-cookie-part'",
      'request?access_token=fixture-query&limit=10',
      'TOKEN=fixture-token; done',
      String.raw`--api-key=fixture-escaped\ value API_TOKEN=$'fixture-shell quoted'`,
    ].join('\n'),
    headers: {
      Authorization: 'fixture-unknown-auth-scheme data',
      'X-API-KEY': 'fixture-structured-key',
      'X-Auth-Key': 'fixture-auth-key',
      'Set-Cookie': ['fixture-set-cookie-1', 'fixture-set-cookie-2'],
      'X-Telegram-Bot-Api-Secret-Token': 'fixture-webhook-secret',
      Accept: 'application/json',
    },
    headerPairs: [['Proxy-Authorization', 'Basic fixture-pair'], ['X-Auth-Token', 'fixture-auth-token']],
    env: { apiKey: 'fixture-camel-key', apiToken: 'fixture-camel-token', SLACK_BOT_TOKEN: 'fixture-env-token', TERM: 'dumb' },
  });
  const log = await readFile(file, 'utf8');
  assert.doesNotMatch(log, /fixture-|fixture\.bearer|example key with spaces|FakeBotToken/);
  const entry = JSON.parse(log);
  assert.equal(entry.stdout, 'ordinary output\nreceived bEaReR [REDACTED]\nfinished');
  assert.ok(entry.stderr.includes('{"X-API-Key":"[REDACTED]","Accept":"application/json"}'));
  assert.match(entry.stderr, /access_token=\[REDACTED\]&limit=10/);
  assert.equal(entry.headers.Authorization, '[REDACTED]');
  assert.equal(entry.headers.Accept, 'application/json');
  assert.equal(entry.env.TERM, 'dumb');
  assert.deepEqual(entry.headerPairs, [['Proxy-Authorization', '[REDACTED]'], ['X-Auth-Token', '[REDACTED]']]);
});

test('scrubs before truncation and bounds nested payload strings', async t => {
  const { dir, file } = await fixture(t);
  await appendShellTrace(dir, {
    output: { stdout: 'x'.repeat(4060) + ' Bearer should-not-appear' + 'y'.repeat(20_000) + ' ' + 'z'.repeat(500) },
    args: ['😀'.repeat(10_000)],
  });
  const log = await readFile(file, 'utf8');
  assert.doesNotMatch(log, /should-not-appear/);
  const entry = JSON.parse(log);
  for (const text of [entry.output.stdout, entry.args[0]]) {
    assert.ok(text.length <= 4096);
    assert.match(text, /\[TRUNCATED\]$/);
  }
  assert.match(entry.output.stdout, /Bearer \[REDACTED\]/);
});

test('refuses symlink destinations without touching their targets', async t => {
  const { root, dir, file } = await fixture(t);
  const target = join(root, 'target.jsonl');
  await mkdir(dir);
  await writeFile(target, 'untouched');
  await symlink(target, file);
  await assert.rejects(appendShellTrace(dir, { type: 'intent' }), { code: 'ELOOP' });
  assert.equal(await readFile(target, 'utf8'), 'untouched');

  const alias = join(root, 'alias');
  await symlink(dir, alias, 'dir');
  await assert.rejects(appendShellTrace(alias, { type: 'intent' }), { code: /^(ELOOP|ENOTDIR)$/ });
});
