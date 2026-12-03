import {constants} from 'node:fs';
import {mkdir,lstat,open,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Script} from 'node:vm';
import {Worker} from 'node:worker_threads';
import {readPublicPost} from './public-post.mjs';
import {guardTool} from '../turn-tools.mjs';

const files=['index.html','style.css','logic.js','app.js','test.js'];
const limit=32768;
async function directory(path) {
  try {await mkdir(path,{mode:0o700});} catch(e){if(e.code!=='EEXIST') throw e;}
  const s=await lstat(path); if(!s.isDirectory() || s.uid!==process.getuid() || s.mode&0o077) throw Error('Unsafe project directory');
}
async function read(path) {
  let f; try {
    f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const s=await f.stat(); if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||s.mode&0o077||s.size>limit) throw Error('Unsafe project file');
    const b=Buffer.alloc(limit+1); const {bytesRead}=await f.read(b); if(bytesRead>limit || bytesRead!==s.size) throw Error('Project changed');
    return b.toString('utf8',0,bytesRead);
  } catch(e){if(e.code==='ENOENT') return ''; throw e;} finally{await f?.close();}
}
function testLogic(logic,tests,signal) {
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const w=new Worker(new URL('./preview-test-worker.mjs',import.meta.url),{workerData:{logic,tests},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},stdout:true,stderr:true});
    const finish=ok=>{clearTimeout(timer);signal.removeEventListener('abort',abort);void w.terminate();ok?resolve():reject(Error('Logic tests failed or timed out; test.js must finish with boolean true.'));};
    const abort=()=>finish(false),timer=setTimeout(abort,3500);
    signal.addEventListener('abort',abort,{once:true});w.once('message',r=>finish(r.ok));w.once('error',abort);w.once('exit',abort);
  });
}
export async function previewProject(root,taskId,signal,record,assignment) {
  if(!Number.isSafeInteger(taskId)||taskId<1) throw Error('Invalid project ID');
  await directory(root);const dir=join(root,String(taskId));await directory(dir);
  let checked,tail=Promise.resolve();
  const tool=guardTool({name:'jarvis_project',label:'Edit and test preview project',description:'Read/write your project files. index.html is a body fragment; CSS, logic.js and DOM app.js are bundled automatically. test.js runs with logic.js in isolated JS without a DOM, ending in boolean true. Use check after edits. No shell, imports, external resources, or backend.',
    parameters:{type:'object',additionalProperties:false,required:['action'],properties:{action:{type:'string',enum:['read','write','check','read_post']},url:{type:'string',description:'Public X/Twitter status URL from the assignment for read_post'},file:{type:'string',enum:files},content:{type:'string',maxLength:limit}}},
    execute(_id,a){const work=tail.then(async()=>{
      signal.throwIfAborted();let text;
      if(a.action==='read_post') text=await readPublicPost(a.url,assignment,signal);
      else if(a.action==='check') {
        checked=undefined;
        const [html,css,logic,js,tests]=await Promise.all(files.map(n=>read(join(dir,n))));
        if(!html.trim()||!tests.trim()) throw Error('Write index.html and test.js before checking');
        new Script(`${logic}\n;\n${js}`,{filename:'app.js'}); // parse only; never execute generated JS in Node
        await testLogic(logic,tests,signal);signal.throwIfAborted();
        checked=`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><style>${css}</style><body>${html}<script>${logic}\n;\n${js}</script></body>`;
        text='Static build and isolated JS tests passed. DOM behavior has not been browser-tested by this check.';
      } else {
        if(!files.includes(a.file)) throw Error('Unknown project filename'); const file=join(dir,a.file);
        if(a.action==='read') text=await read(file);
        else if(a.action==='write' && typeof a.content==='string' && Buffer.byteLength(a.content)<=limit){
          checked=undefined;const tmp=join(dir,randomUUID());const f=await open(tmp,'wx',0o600);
          try {await f.writeFile(a.content);signal.throwIfAborted();await rename(tmp,file);} finally {await f.close();await unlink(tmp).catch(()=>{});}
          text=`Wrote ${a.file}.`;
        } else throw Error('Invalid project operation');
      }
      return {content:[{type:'text',text}],details:{}};
    });tail=work.catch(()=>{});return work;}
  },record,{capability:'preview-project'});
  return {tool,artifact:()=>checked};
}

// Only base64 appears in the trusted outer page. Generated code runs in an
// opaque data: origin, inside an iframe with no same-origin or navigation grant.
export const previewPolicy="default-src 'none'; frame-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'";
export function previewShell(html){return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Private project preview</title><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><iframe title="Project preview" sandbox="allow-scripts" referrerpolicy="no-referrer" src="data:text/html;charset=utf-8;base64,${Buffer.from(html).toString('base64')}"></iframe>`;}
