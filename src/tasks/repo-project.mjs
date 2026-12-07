import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {guardTool} from '../turn-tools.mjs';
import {checkCandidate} from './repo-check.mjs';

const exec=promisify(execFile),safePath=/^(?:src|test|docs)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(?:mjs|tsx?|css|html|md|json)$/;
const readable=p=>safePath.test(p)||['README.md','SOUL.md','AGENTS.md','package.json'].includes(p);
const git=(cwd,args,signal)=>exec('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-c','commit.gpgSign=false',...args],{cwd,signal,timeout:15000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'JARVIS',GIT_COMMITTER_NAME:'JARVIS',GIT_AUTHOR_EMAIL:'jarvis@localhost',GIT_COMMITTER_EMAIL:'jarvis@localhost'}}).then(r=>r.stdout.trimEnd());
const entry=async p=>lstat(p).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});

// Only host-owned functions touch Git. The candidate process sees a read-only
// export of the staged tree, never the working tree, its index, or the live repo.
export async function repoProject({repo,root,id,signal,record,check=checkCandidate}) {
  if(!Number.isSafeInteger(id)||id<1) throw Error('Invalid repo task');
  await mkdir(root,{recursive:true,mode:0o700});const stat=await lstat(root);
  if(await realpath(root)!==root || stat.uid!==process.getuid() || (stat.mode&0o077)) throw Error('Unsafe project root');
  const branch=`jarvis/task-${createHash('sha256').update(root).digest('hex').slice(0,10)}-${id}`,dir=join(root,String(id));
  if(!await entry(dir)) await git(repo,['worktree','add','-b',branch,dir,'HEAD'],signal);
  const cmd=args=>git(dir,args,signal);
  if(await realpath(dir)!==dir || await cmd(['rev-parse','--show-toplevel'])!==dir || await cmd(['symbolic-ref','--short','HEAD'])!==branch || await cmd(['rev-parse','--path-format=absolute','--git-common-dir'])!==await git(repo,['rev-parse','--path-format=absolute','--git-common-dir'],signal)) throw Error('Unexpected task worktree');
  const parent=await cmd(['rev-parse','HEAD']);
  let checked,queue=Promise.resolve(),writes=0;
  const index=async()=>{
    const entries=(await cmd(['ls-files','--stage','-z'])).split('\0').filter(Boolean);
    if(entries.some(e=>!/^100(?:644|755) [a-f0-9]+ 0\t/.test(e)))throw Error('Unsupported non-regular file or conflicted index');
    return entries.map(e=>e.split('\t')[1]);
  };
  const changed=async()=>(await cmd(['diff','--cached','--name-only','-z',parent])).split('\0').filter(Boolean);
  async function operation(a) {
    signal.throwIfAborted();const files=await index();
    if(a.action==='list') return files.filter(readable).join('\n');
    if(a.action==='check') {
      checked=undefined;const changes=await changed();if(!changes.length || changes.length>32 || changes.some(p=>!safePath.test(p))) throw Error('Expected 1–32 changed source, test or docs files');
      if(!files.includes(a.test) || !/^test\/[\w-]+\.test\.mjs$/.test(a.test))throw Error('Choose a focused test file');
      const tree=await cmd(['write-tree']),ui=changes.some(p=>p.startsWith('src/web/ui/')) || a.ui===true;
      const snapshot=await mkdtemp(join(root,'snapshot-'));
      try {
        await cmd(['checkout-index','--all',`--prefix=${snapshot}/`]);
        const lockHash=await cmd(['rev-parse',`${tree}:pnpm-lock.yaml`]);
        const {png}=await check({snapshot,lockHash,test:a.test,ui,signal});signal.throwIfAborted();
        checked={tree,ui,png,test:a.test,changes};return `Passed ${a.test}, full pnpm test${ui?', UI build and synthetic browser smoke':''}.`;
      } finally {await rm(snapshot,{recursive:true,force:true});}
    }
    if(typeof a.path!=='string'||a.path.length>240||!readable(a.path)) throw Error('Invalid source path');
    const path=join(dir,a.path),folder=dirname(path);if(await realpath(folder)!==folder)throw Error('Unsafe source directory');
    const file=await entry(path);if(file && (!file.isFile()||file.nlink!==1||file.size>131072))throw Error('Unsafe or oversized source file');
    if(a.action==='read' && files.includes(a.path)) return readFile(path,'utf8');
    if(a.action!=='write'||!safePath.test(a.path)||typeof a.content!=='string'||Buffer.byteLength(a.content)>131072||a.content.includes('\0')||++writes>48)throw Error('Invalid source write');
    if(file && !files.includes(a.path)) throw Error('Refusing to overwrite an untracked file');
    await cmd(['diff','--no-ext-diff','--quiet','--',a.path]).catch(()=>{throw Error('Unstaged external edit in worktree; refusing to replace it');});
    checked=undefined; const tmp=join(folder,`.jarvis-${randomUUID()}`);
    try {await writeFile(tmp,a.content,{flag:'wx',mode:file?(file.mode&0o777):0o600});signal.throwIfAborted();await rename(tmp,path);}finally{await rm(tmp,{force:true});}
    await cmd(['add','--',a.path]);return `Staged ${a.path} on the task worktree.`;
  }
  const tool=guardTool({name:'jarvis_repo',label:'Edit and test JARVIS candidate',description:'List/read repo source or write a whole UTF-8 source/test/docs file (existing directories). Run check with a focused test/*.test.mjs. Full suite always runs; ui:true also builds and browser-tests, automatically required for src/web/ui. No shell, dependency changes, merge or deploy.',parameters:{type:'object',additionalProperties:false,required:['action'],properties:{action:{type:'string',enum:['list','read','write','check']},path:{type:'string'},content:{type:'string'},test:{type:'string'},ui:{type:'boolean'}}},execute(_id,a){const step=queue.then(()=>operation(a));queue=step.catch(()=>{});return step.then(text=>({content:[{type:'text',text}],details:{}}));}},record,{capability:'repo-project'});
  return {tool, async finish(){await queue;signal.throwIfAborted();if(!checked || await cmd(['write-tree'])!==checked.tree || await cmd(['symbolic-ref','--short','HEAD'])!==branch)throw Error('Run check after the last edit before returning a branch');
    const sha=await cmd(['commit-tree',checked.tree,'-p',parent,'-m',`Task ${id}: tested JARVIS candidate`]);await cmd(['update-ref',`refs/heads/${branch}`,sha,parent]);
    return {branch,sha,...checked};}};
}
