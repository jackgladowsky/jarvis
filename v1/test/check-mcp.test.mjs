import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile), script = fileURLToPath(new URL('../src/check-mcp.mjs', import.meta.url));
test('operator check does not use global Pi config or print bad private config', async t => {
  const home = await mkdtemp(join(tmpdir(), 'jarvis-check-mcp-'));
  t.after(() => rm(home, { recursive:true, force:true }));
  const dir = join(home, '.jarvis-v1'); await mkdir(dir,{mode:0o700});
  await mkdir(join(home,'.pi','agent'),{recursive:true});
  await writeFile(join(home,'.pi','agent','mcp.json'),'this global file must not be parsed');
  const run = () => exec(process.execPath,[script],{env:{HOME:home}});
  assert.match((await run()).stdout,/No enabled MCP servers/);
  await writeFile(join(dir,'mcp.json'),'seed_private_unparseable',{mode:0o600});
  await assert.rejects(run(),e=>e.code===1 && e.stderr.includes('configuration check failed') && !e.stderr.includes('seed_private'));
});
