import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
const exec=promisify(execFile);
const image='jarvis-repo-runner:local';
const docker=(args,options={})=>exec('/usr/bin/docker',args,{env:{PATH:'/usr/bin:/bin',DOCKER_HOST:'unix:///var/run/docker.sock'},timeout:10000,maxBuffer:4*1024*1024,...options});

// Caller supplies only a coordinator-created index snapshot and validated test filename.
// No daemon socket, host HOME, git metadata, writable host mount or inherited service env.
export async function checkCandidate({snapshot,lockHash,test,ui,signal}) {
  signal.throwIfAborted();
  if(!/^test\/[a-zA-Z0-9_-]+\.test\.mjs$/.test(test)) throw Error('Choose one test/*.test.mjs file');
  const {stdout}=await docker(['image','inspect','--format','{{.Id}} {{index .Config.Labels "jarvis.lock"}}',image],{signal}).catch(()=>{throw Error('Local test image missing; run scripts/prepare-repo-runner.sh');});
  const [id,lock]=stdout.trim().split(' ');if(!/^sha256:[a-f0-9]{64}$/.test(id)||lock!==lockHash) throw Error('Rebuild the local test image for this lockfile');
  const name=`jarvis-check-${randomUUID()}`;
  const args=['run','--pull=never','--rm','--name',name,'--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--read-only','--user','1000:1000','--pids-limit','384','--cpus','3','--memory','2g','--memory-swap','2g','--log-driver','none','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--mount',`type=bind,src=${snapshot},dst=/input,readonly`,'--workdir','/tmp',id,'timeout','150','sh','-ec',
    'mkdir -p "$HOME" /tmp/work; cp -R /input/. /tmp/work/; cd /tmp/work; ln -s /deps/node_modules node_modules; node --test "$1"; pnpm test; if [ "$2" = ui ]; then pnpm web:build; mkdir /tmp/screens; UI_SCREENSHOT_DIR=/tmp/screens node /input/scripts/smoke-web-ui.mjs dist/web-preview; printf "\\nJARVIS_SCREEN="; base64 -w0 /tmp/screens/mobile-chat.png; fi','check',test,ui?'ui':'unit'];
  try {
    const r=await docker(args,{signal,timeout:165000});signal.throwIfAborted();
    if(!ui) return {};
    const marker='\nJARVIS_SCREEN=',at=r.stdout.lastIndexOf(marker);
    if(at<0) throw Error('Missing screenshot');
    const png=Buffer.from(r.stdout.slice(at+marker.length),'base64');
    if(png.length<32 || png.length>900000 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw Error('Screenshot not produced');
    return {png};
  } catch(e) {
    signal.throwIfAborted(); const log=(e.stdout??'')+'\n'+(e.stderr??'');const fail=log.indexOf('not ok');
    throw Error('Sandbox checks failed: '+(fail<0?log.slice(-2200):log.slice(fail,fail+2200)).replace(/[\x00-\x08\x0b-\x1f]/g,' '));
  } finally {await docker(['rm','-f',name]).catch(()=>{});}
}
