import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publicManifest,withRepoDependencies} from '../src/tasks/repo-dependencies.mjs';
import {checkCandidate} from '../src/tasks/repo-check.mjs';

test('the public installer receives package coordinates, not scripts, source, private URLs or configuration',()=>{
  const p={dependencies:{'is-number':'7.0.0'},scripts:{install:'never sent'},description:'private'};
  assert.deepEqual(JSON.parse(publicManifest(p)),{private:true,dependencies:p.dependencies});
  for(const version of ['file:../private','git+ssh://example.invalid/private','https://example.invalid/a.tgz'])assert.throws(()=>publicManifest({dependencies:{x:version}}),/public registry/);
  assert.throws(()=>publicManifest({...p,pnpm:{overrides:{}}}),/custom dependency/);
});

test('a changed public dependency graph works offline in a real candidate test without running installation scripts',{skip:process.env.RUN_REPO_DEPS_SMOKE!=='1'},async t=>{
  const manifest={dependencies:{'is-number':'7.0.0'},scripts:{preinstall:'exit 7',test:'node --test test/*.test.mjs'}};
  const signal=new AbortController().signal,snapshot=await mkdtemp(join(tmpdir(),'jarvis-dep-test-'));
  t.after(()=>rm(snapshot,{recursive:true,force:true}));await mkdir(join(snapshot,'test'));
  await writeFile(join(snapshot,'package.json'),JSON.stringify(manifest));
  await writeFile(join(snapshot,'test/dep.test.mjs'),`import check from 'is-number'; import assert from 'node:assert/strict'; import {networkInterfaces} from 'node:os'; import {existsSync} from 'node:fs'; assert.equal(check(7),true); assert.ok(Object.values(networkInterfaces()).flat().every(i=>i.internal)); assert.equal(existsSync('/var/run/docker.sock'),false);`);
  await withRepoDependencies({manifest,signal},async({volume,lock})=>{
    assert.match(lock,/is-number@7\.0\.0/);await writeFile(join(snapshot,'pnpm-lock.yaml'),lock);
    assert.deepEqual(await checkCandidate({snapshot,volume,signal,test:'test/dep.test.mjs'}),{});
  });
});
