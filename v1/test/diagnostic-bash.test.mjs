import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxArgs, execDiagnostic, probeSandbox, IMAGE } from '../src/diagnostic-bash.mjs';

test('launcher fixes image, user, namespace and mounts independent of command text', () => {
  const args = sandboxArgs('jarvis-diag-test', 'PID COMMAND RSS\n42 example 123', 2);
  for (const item of ['--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65534:65534', IMAGE]) assert.ok(args.includes(item));
  assert.ok(!args.some(a => /^(?:-v|--mount|--volume|--privileged|--pid=host|--env-file)/.test(a)));
});

test('invalid commands and already-cancelled calls fail before launch', async () => {
  await assert.rejects(execDiagnostic('x'.repeat(65537), '/', {}), /Invalid/);
  await assert.rejects(execDiagnostic('true', '/', { signal: AbortSignal.abort() }), /aborted/);
});

test('real sandbox runs diagnostics but cannot access a host canary; enforces a timeout', { skip: process.env.JARVIS_TEST_SANDBOX !== '1' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-host-canary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'canary'), 'synthetic secret');
  await probeSandbox();
  let output = '';
  const result = await execDiagnostic(`test ! -r '${dir}/canary' && test ! -w /etc && test -z "$JARVIS_SECRET" && grep '^MemAvailable:' /proc/meminfo && printf '%s\\n' "$HOST_TOP_RSS" | head -1`, dir,
    { env: { JARVIS_SECRET: 'not-for-shell' }, onData(b) { output += b; } });
  assert.equal(result.exitCode, 0); assert.match(output, /MemAvailable:/); assert.match(output, /PID.*RSS/);
  await assert.rejects(execDiagnostic('sleep 60', '/', { timeout: 1, onData() {} }), /limit|timeout/);
});
