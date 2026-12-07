// Only public package coordinates cross into the networked resolver. No checkout,
// candidate lockfile, lifecycle scripts, host environment, or npm configuration.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exec=promisify(execFile);
export const runnerImage='jarvis-repo-runner:local';
export const docker=(args,opts={})=>exec('/usr/bin/docker',args,{env:{PATH:'/usr/bin:/bin',DOCKER_HOST:'unix:///var/run/docker.sock'},timeout:10000,maxBuffer:4*1024*1024,...opts});
export function publicManifest(p) {
  const out={private:true};
  if(p.pnpm || p.workspaces || p.overrides || p.resolutions || p.bundledDependencies) throw Error('Workspace or custom dependency resolution needs a matching trusted runner');
  for(const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies']) {
    if(!p[key]) continue;
    const pairs=Object.entries(p[key]).sort(([a],[b])=>a.localeCompare(b,'en'));
    if(pairs.length>128 || pairs.some(([name,version])=> name.length>214 || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) || typeof version!=='string' || !/^[~^]?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))) throw Error('Choose public registry dependencies with explicit semver versions');
    out[key]=Object.fromEntries(pairs);
  }
  return JSON.stringify(out);
}
export const depsKey=p=>createHash('sha256').update(publicManifest(p)).digest('hex');
export async function withRepoDependencies({manifest,lockHash,signal},fn) {
  const coordinates=publicManifest(manifest),key=depsKey(manifest);
  const info=(await docker(['image','inspect','--format','{{.Id}} {{index .Config.Labels "jarvis.deps"}} {{index .Config.Labels "jarvis.lock"}}',runnerImage],{signal})).stdout.trim().split(' ');
  if(!/^[a-f0-9]{64}$/.test(info[1]??'')) throw Error('Prepare the updated repo runner before testing');
  if(info[1]===key) return fn(info[2]===lockHash?{}:{lock:(await docker(['run','--rm','--pull=never','--read-only','--network','none',info[0],'cat','/deps/pnpm-lock.yaml'],{signal})).stdout});
  const dir=await mkdtemp(join(tmpdir(),'jarvis-public-deps-')),name='jarvis-deps-'+randomUUID(),volume=name+'-modules';
  try {
    await writeFile(join(dir,'package.json'),coordinates,{mode:0o644});
    await docker(['volume','create','--driver','local','--opt','type=tmpfs','--opt','device=tmpfs','--opt','o=size=1g,uid=1000,gid=1000,mode=0700',volume],{signal});
    await docker(['run','--detach','--rm','--pull=never','--name',name,'--cap-drop','ALL','--security-opt','no-new-privileges','--user','1000:1000','--read-only','--memory','2g','--memory-swap','2g','--pids-limit','128','--cpus','2','--log-driver','none','--tmpfs','/tmp:rw,nosuid,nodev,size=1g,mode=1777','--mount',`type=bind,src=${join(dir,'package.json')},dst=/manifest.json,readonly`,'--mount',`type=volume,src=${volume},dst=/output,volume-nocopy`,info[0],'sleep','360'],{signal});
    // No user-provided shell, config or installer hook. Seed from the trusted
    // image lock, not URLs or resolutions in a candidate-controlled lockfile.
    await docker(['exec',name,'sh','-ec','mkdir -p "$HOME"; cd /output; cp /manifest.json package.json; cp /deps/pnpm-lock.yaml .; pnpm install --no-frozen-lockfile --store-dir=/tmp/store --ignore-scripts --registry=https://registry.npmjs.org --reporter=silent'],{signal,timeout:145000}).catch(()=>{signal.throwIfAborted();throw Error('Public dependency install failed; check registry availability and package versions');});
    const lock=(await docker(['exec',name,'cat','/output/pnpm-lock.yaml'],{signal})).stdout;
    if(!lock.startsWith('lockfileVersion:') || Buffer.byteLength(lock)>512*1024) throw Error('Invalid generated dependency lock');
    return await fn({volume,lock});
  } finally {
    await docker(['rm','-f',name]).catch(()=>{});await docker(['volume','rm',volume]).catch(()=>{});await rm(dir,{recursive:true,force:true});
  }
}
