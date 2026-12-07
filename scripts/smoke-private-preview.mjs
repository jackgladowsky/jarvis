// Browser integration for the trusted preview shell. Only a fixed sample page runs.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {previewPolicy,previewShell} from '../src/tasks/preview.mjs';
const profile=await mkdtemp(join(tmpdir(),'jarvis-preview-browser-'));
const site='<meta name=viewport content="width=device-width,initial-scale=1"><button>0</button><script>const b=document.querySelector("button");b.onclick=()=>b.textContent=1;b.click();parent.postMessage({count:b.textContent,width:innerWidth},"*")</script>';
const http=createServer((_req,res)=>res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':previewPolicy}).end(previewShell(site)));
http.listen(0,'127.0.0.1'); await once(http,'listening');
const chrome=spawn(process.env.CHROME_BIN||'google-chrome',['--headless','--disable-gpu','--no-first-run','--no-proxy-server','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'});
const exited=once(chrome,'exit');let socket;
async function poll(fn){for(let i=0;i<160;i++){const r=await fn();if(r)return r;await wait(50);}throw Error('Browser check timed out');}
try {
  const port=await poll(()=>readFile(join(profile,'DevToolsActivePort'),'utf8').then(x=>x.split('\n')[0]).catch(()=>false));
  const page=(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x=>x.type==='page');
  socket=new WebSocket(page.webSocketDebuggerUrl);await once(socket,'open');let n=0;const calls=new Map();
  socket.onmessage=({data})=>{const m=JSON.parse(data);if(m.id){calls.get(m.id)?.(m);calls.delete(m.id);}};
  const cdp=(method,params={})=>new Promise((yes,no)=>{calls.set(++n,m=>m.error?no(Error(m.error.message)):yes(m.result));socket.send(JSON.stringify({id:n,method,params}));});
  await cdp('Page.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:1});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'if(window===top)addEventListener("message",e=>window.sample={origin:e.origin,...e.data})'});
  await cdp('Page.navigate',{url:`http://127.0.0.1:${http.address().port}/`});
  const info=await poll(async()=>(await cdp('Runtime.evaluate',{expression:'window.sample',returnByValue:true})).result.value);
  assert.deepEqual(info,{origin:'null',count:'1',width:390});console.log('390px phone preview: sample button works in an opaque origin.');
} finally {socket?.close();chrome.kill();await exited;http.close();await rm(profile,{recursive:true,force:true});}
