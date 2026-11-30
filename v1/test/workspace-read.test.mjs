import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from '@earendil-works/pi-coding-agent';
import { makeWorkspaceRead } from '../src/workspace-read.mjs';

const linux = { skip: process.platform !== 'linux' };
const boundaryError = /^Cannot read: expected a staged regular file in the workspace$/;

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'jarvis-read-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  await mkdir(join(workspace, 'docs'), { recursive: true, mode: 0o700 });
  await writeFile(join(workspace, 'docs', 'notes.txt'), 'first\nsecond\nthird');
  return { root, workspace, tool: makeWorkspaceRead(workspace) };
}

function read(tool, path, range = {}, ctx) {
  return tool.execute('test-read', { path, ...range }, undefined, undefined, ctx);
}

async function rejectsPath(tool, path, ctx) {
  await assert.rejects(read(tool, path, {}, ctx), { message: boundaryError }, JSON.stringify(path));
}

test('jarvis_read uses the real Pi text result, line ranges and continuation notices', linux, async t => {
  const { root, workspace, tool } = await fixture(t);
  assert.equal(tool.name, 'jarvis_read');
  assert.equal(tool.parameters.properties.path.type, 'string');
  assert.equal(tool.parameters.properties.offset.type, 'number');
  await writeFile(join(root, 'notes.txt'), 'OUTSIDE_CWD_CANARY');
  const first = await read(tool, './docs/notes.txt', { offset: 1, limit: 2 }, { cwd: root });
  const expected = 'first\nsecond\n\n[1 more lines in file. Use offset=3 to continue.]';
  assert.deepEqual(first.content, [{ type: 'text', text: expected }]);
  assert.equal(first.structuredContent, expected);
  const next = await read(tool, join(workspace, 'docs', 'notes.txt'), { offset: 3 });
  assert.equal(next.structuredContent, 'third');
  await assert.rejects(read(tool, 'docs/notes.txt', { offset: 4 }), /Offset 4 is beyond end of file/);
  await rejectsPath(tool, 'notes.txt', { cwd: root });
  await assert.rejects(tool.execute('cancelled', { path: 'docs/notes.txt' }, AbortSignal.abort()), /Operation aborted/);
});

test('Pi line limits paginate and oversized lines do not suggest host commands', linux, async t => {
  const { workspace, tool } = await fixture(t);
  const lines = Array.from({ length: DEFAULT_MAX_LINES + 2 }, (_, i) => `line ${i + 1}`);
  await writeFile(join(workspace, 'many.txt'), lines.join('\n'));
  await writeFile(join(workspace, 'wide.txt'), `${'x'.repeat(DEFAULT_MAX_BYTES + 1)}\nafter`);

  const first = await read(tool, 'many.txt');
  assert.equal(first.details.truncation.truncatedBy, 'lines');
  assert.equal(first.details.truncation.outputLines, DEFAULT_MAX_LINES);
  assert.match(first.structuredContent, new RegExp(`Use offset=${DEFAULT_MAX_LINES + 1} to continue`));
  const next = await read(tool, 'many.txt', { offset: DEFAULT_MAX_LINES + 1 });
  assert.equal(next.structuredContent, lines.slice(DEFAULT_MAX_LINES).join('\n'));

  const wide = await read(tool, 'wide.txt');
  assert.equal(wide.details.truncation.firstLineExceedsLimit, true);
  assert.match(wide.structuredContent, /Use offset=2 to continue/);
  assert.doesNotMatch(wide.content[0].text, /bash|sed/);
  assert.equal((await read(tool, 'wide.txt', { offset: 2 })).structuredContent, 'after');
});

test('outside canaries, traversal, symlinks, hardlinks and non-regular entries are denied', linux, async t => {
  const { workspace, tool } = await fixture(t);
  const sibling = `${workspace}-outside`;
  await mkdir(sibling);
  const canary = join(sibling, 'instance-env-canary');
  await writeFile(canary, 'SYNTHETIC_OUTSIDE_SECRET');
  await symlink(canary, join(workspace, 'out-link'));
  await symlink('docs/notes.txt', join(workspace, 'inside-link'));
  await symlink(sibling, join(workspace, 'out-dir'));
  await symlink('docs', join(workspace, 'inside-dir'));
  await link(canary, join(workspace, 'hard-link'));

  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(join(workspace, 'socket'), resolve);
  });
  try {
    for (const path of [
      canary, '../workspace-outside/instance-env-canary', 'docs/../docs/notes.txt',
      `${workspace}/docs/../docs/notes.txt`, 'out-link', 'inside-link',
      'out-dir/instance-env-canary', 'inside-dir/notes.txt', 'hard-link', 'socket', 'docs',
      `${workspace}/docs`, `file://${canary}`, 'docs/notes.txt/', 'docs/notes.txt\0suffix',
    ]) {
      await rejectsPath(tool, path, { cwd: sibling });
    }
  } finally {
    await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  }
  assert.equal((await read(tool, 'docs/notes.txt')).structuredContent, 'first\nsecond\nthird');
});

test('workspace setup rejects symlink ancestors and later workspace replacements are denied', linux, async t => {
  const { root, workspace, tool } = await fixture(t);
  const alias = join(root, 'alias');
  await symlink(workspace, alias);
  assert.throws(() => makeWorkspaceRead(alias), /Cannot initialize the workspace read boundary/);
  assert.throws(() => makeWorkspaceRead(join(alias, 'docs')), /Cannot initialize the workspace read boundary/);

  const replacement = join(root, 'replacement');
  await mkdir(join(replacement, 'docs'), { recursive: true });
  await writeFile(join(replacement, 'docs', 'notes.txt'), 'REPLACEMENT_CANARY');
  await rename(workspace, join(root, 'parked'));
  await symlink(replacement, workspace);
  await rejectsPath(tool, 'docs/notes.txt');
  await rm(workspace);
  await rename(replacement, workspace);
  await rejectsPath(tool, 'docs/notes.txt');
});
