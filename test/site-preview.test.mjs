import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openSharedChat} from '../src/memory/shared-chat.mjs';
import {previewProject} from '../src/tasks/preview.mjs';
import {readPublicPost} from '../src/tasks/public-post.mjs';
import {withWorkerTurn} from '../src/tasks/worker-scope.mjs';

test('checked versions publish atomically with results; revise the same link or take it offline',()=>{
  const h=openSharedChat(':memory:');try{
    h.append({role:'user',surface:'web',text:'Build a site',runId:'request'});const s=h.openTasks();const {id}=s.enqueue('request','build','Make a counter',{kind:'preview'});
    assert.equal(s.claim().id,id); s.finish(id,'done','built','version one');assert.equal(s.preview(id),undefined);s.publish();assert.equal(s.preview(id),'version one');
    assert.ok(s.resume(id,'Add a reset button'));s.claim();s.finish(id,'done','updated','version two');assert.equal(s.preview(id),'version one');s.publish();assert.equal(s.preview(id),'version two');
    assert.ok(s.cancel(id));assert.equal(s.preview(id),undefined);assert.equal(s.finish(id,'done','late','stale'),false);
  }finally{h.close();}
});

test('project scope, failed tests and stale checks cannot supply a publishable artifact',async t=>{
  const root=await mkdtemp(join(tmpdir(),'preview-fixture-'));t.after(()=>rm(root,{recursive:true,force:true}));const signal=new AbortController().signal;
  const p=await previewProject(root,1,signal,async()=>{},'counter');const call=a=>p.tool.execute('fixture',a);
  await assert.rejects(withWorkerTurn('research',signal,()=>call({action:'check'})),/owner turn/);
  await withWorkerTurn('preview',signal,async()=>{
    await assert.rejects(call({action:'read',file:'../private'}),/filename/);
    await call({action:'write',file:'index.html',content:'<main>Counter</main>'});
    await call({action:'write',file:'test.js',content:'false'});await assert.rejects(call({action:'check'}),/tests failed/);assert.equal(p.artifact(),undefined);
    await call({action:'write',file:'test.js',content:'typeof process === "undefined" && typeof require === "undefined" && typeof fetch === "undefined"'});await call({action:'check'});assert.ok(p.artifact());
    await call({action:'write',file:'app.js',content:'function {'});assert.equal(p.artifact(),undefined);await assert.rejects(call({action:'check'}),SyntaxError);
  },undefined,true);
});

test('public post lookup fetches only the fixed oEmbed endpoint for an assigned status and returns text, not markup',async()=>{
  const url='https://x.com/example/status/123',assignment=`Use ${url}?utm_source=test.`,signal=new AbortController().signal;
  const fetchImpl=async(u,init)=>{assert.equal(u.origin,'https://publish.twitter.com');assert.equal(init.redirect,'error');return Response.json({html:'<blockquote><p>Three &amp; four</p></blockquote>'});};
  assert.match(await readPublicPost(url,assignment,signal,fetchImpl),/Three & four/);
  await assert.rejects(readPublicPost('https://example.test',assignment,signal,fetchImpl),/exact public status/);
  await assert.rejects(readPublicPost(url,'Another link',signal,fetchImpl),/exact public status/);
});
