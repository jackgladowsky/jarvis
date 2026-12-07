import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {repoProject} from '../src/tasks/repo-project.mjs';
import {withWorkerTurn} from '../src/tasks/worker-scope.mjs';
const exec=promisify(execFile);

test('private checked tree, not live changes, becomes a resumable local branch',async t=>{
  const home=await mkdtemp(join(tmpdir(),'jarvis-branch-test-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const repo=join(home,'repo'),root=join(home,'tasks');await mkdir(repo);const git=(...args)=>exec('git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=test@localhost','-c','commit.gpgSign=false',...args],{cwd:repo});
  await git('init','-q');await mkdir(join(repo,'src'));await mkdir(join(repo,'test'));await writeFile(join(repo,'src/app.mjs'),'base');await writeFile(join(repo,'test/app.test.mjs'),'test');await writeFile(join(repo,'pnpm-lock.yaml'),'lock');await writeFile(join(repo,'package.json'),'{}');await git('add','.');await git('commit','-qm','base');await writeFile(join(repo,'src/app.mjs'),'unrelated owner edit');
  const ctl=new AbortController(),signal=ctl.signal;let snapshots=0;
  const steps=[], trees=[];let checksInFlight=0, verifyTree, base;
  const watchdog={trackTree(tree, verify){base=tree;verifyTree=verify;}, stagedTree:tree=>trees.push(tree), checkedTree:tree=>steps.push(`check:${tree}`), progress:key=>steps.push(key),async check(work){
    checksInFlight++;try{return await work();}finally{checksInFlight--;}
  }};
  const args={repo,root,id:11,signal,watchdog,dependencies:async(_,fn)=>fn({}),record:async()=>{},check:async({snapshot})=>{assert.equal(checksInFlight,1);assert.notEqual(await readFile(join(snapshot,'src/app.mjs'),'utf8'),'unrelated owner edit');await assert.rejects(access(join(snapshot,'.git')));snapshots++;return {};}};
  let project=await repoProject(args);const call=a=>project.tool.execute('fixture',a);
  await withWorkerTurn('ordinary',signal,()=>assert.rejects(call({action:'list'}),/owner turn/));
  await withWorkerTurn('coding',signal,async()=>{
    assert.equal((await call({action:'read',path:'src/app.mjs'})).content[0].text,'base');
    assert.deepEqual(steps,['read:src/app.mjs']);
    await call({action:'write',path:'src/app.mjs',content:'base'});
    await assert.rejects(call({action:'write',path:'../app.mjs',content:'no'}),/Invalid source/);
    assert.deepEqual(steps,['read:src/app.mjs']);assert.deepEqual(trees,[]);assert.ok(await verifyTree(base,signal));
    await symlink(home,join(root,'11/src/outside'));await assert.rejects(call({action:'write',path:'src/outside/no.mjs',content:'no'}),/Unsafe source directory/);
    const write=content=>call({action:'write',path:'src/app.mjs',content}),check=()=>call({action:'check',test:'test/app.test.mjs'});
    for(const path of ['README.md','scripts/new/nested/helper.sh','examples/config.yaml']) await call({action:'write',path,content:'candidate'});
    for(const path of ['.git/config','../x','deep/.git/index','.gitattributes']) await assert.rejects(call({action:'write',path,content:'no'}),/Invalid source/);
    await write('candidate');
    assert.notEqual(trees.at(-1),base);assert.ok(await verifyTree(trees.at(-1),signal));assert.equal(await verifyTree(base,signal),false);
    await writeFile(join(root,'11/src/app.mjs'),'unstaged');await assert.rejects(verifyTree(trees.at(-1),signal));
    await writeFile(join(root,'11/src/app.mjs'),'candidate');
    await check();await write('revision');await assert.rejects(project.finish(),/Run check/);await check();
    const first=await project.finish();assert.equal((await git('show',first.sha+':src/app.mjs')).stdout,'revision');assert.equal(await readFile(join(repo,'src/app.mjs'),'utf8'),'unrelated owner edit');
    project=await repoProject(args);assert.equal((await call({action:'read',path:'src/app.mjs'})).content[0].text,'revision');await write('follow-up');await check();const second=await project.finish();assert.equal(first.branch,second.branch);assert.equal((await git('rev-parse',second.sha+'^')).stdout.trim(),first.sha);
    ctl.abort();await assert.rejects(write('late'));assert.equal(snapshots,3);
    assert.equal(checksInFlight,0);
    assert.equal(new Set(steps.filter(key=>key.startsWith('check:'))).size,3);
    assert.equal(new Set(trees).size,6);
  },undefined,false,true);
});
