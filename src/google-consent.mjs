// Interactive setup only. This code does not run in the Telegram service.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { link, lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OAuth2Client } from 'google-auth-library';

import { googleProfiles, youtubeProfile } from './mcp/google-profiles.mjs';
const gmail = googleProfiles.find(p => p.id === 'gmail');
export const scope = gmail.scope;
const redirect = 'http://127.0.0.1:18764/oauth/callback';

// Return the search/read grant only; never store the callback code or short-lived access token.
export function readonlyGrant(tokens, { scope } = gmail) {
  const scopes = new Set((tokens.scope ?? '').trim().split(/\s+/));
  if (scopes.size !== 1 || !scopes.has(scope) || !tokens.refresh_token || !tokens.access_token) {
    throw new Error('Missing or unexpected grant');
  }
  return { scope, refresh_token: tokens.refresh_token };
}

export async function startConsent({ oauth, save, profile = gmail, port = 18764, ttl = 10 * 60_000 }) {
  const state = randomBytes(32).toString('base64url');
  const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
  const url = oauth.generateAuthUrl({ scope: [profile.scope], state, access_type: 'offline', prompt: 'consent',
    include_granted_scopes: false, code_challenge: codeChallenge, code_challenge_method: 'S256' });
  let used = false, timer;
  const { promise: done, resolve } = Promise.withResolvers();
  // Bind before printing the URL. No landing page that dispenses consent links, request logs or external assets.
  const server = createServer(async (req, res) => {
    const reply = (status, msg) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'", Connection: 'close' }); res.end(msg); };
    if (req.method !== 'GET' || req.headers.host !== `127.0.0.1:${server.address()?.port}` || !req.url?.startsWith('/oauth/callback?')) {
      reply(404, 'Not found.'); return;
    }
    const params = new URLSearchParams(req.url.slice('/oauth/callback?'.length));
    if (used || params.getAll('state').length !== 1 || params.get('state') !== state) { reply(400, 'Invalid or expired request.'); return; }
    used = true;
    let ok = false;
    try {
      if (!params.has('error') && params.getAll('code').length === 1 && params.get('code')) {
        const { tokens } = await oauth.getToken({ code: params.get('code'), codeVerifier, redirect_uri: redirect });
        await save(readonlyGrant(tokens, profile));
        ok = true;
      }
    } catch { /* Don't log Google SDK exceptions: they may include credentials or request bodies. */ }
    reply(ok ? 200 : 400, ok ? `${profile.label} grant saved. You can close this tab.` : 'Consent did not complete. No new grant saved.');
    clearTimeout(timer); server.close(); resolve(ok);
  });
  await new Promise((yes, no) => { server.once('error', no); server.listen(port, '127.0.0.1', yes); });
  timer = setTimeout(() => { if (!used) { used = true; server.close(); server.closeAllConnections(); resolve(false); } }, ttl);
  return { url, done, port: server.address().port };
}

export async function main(id) {
  const profile = [...googleProfiles, youtubeProfile].find(p => (p.store ?? p.id) === id);
  if (!profile) throw new Error('Unknown Google profile');
  if (!process.stdout.isTTY) throw new Error('Interactive terminal required');
  process.umask(0o077);
  const base = join(homedir(), '.jarvis'), dir = join(base, profile.store ?? profile.id);
  const clientDir = join(base, profile.clientStore ?? profile.id);
  if (profile.store) await mkdir(dir, { mode: 0o700, recursive: true });
  const clientPath = join(clientDir, 'client.json'), dest = join(dir, 'grant.json');
  for (const [path, directory] of [[dir, true], [clientDir, true], [clientPath, false]]) {
    const s = await lstat(path);
    if (s.uid !== process.getuid() || (s.mode & 0o077) || !(directory ? s.isDirectory() : s.isFile())) throw new Error('Unsafe credential location');
  }
  if (await lstat(dest).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; })) {
    console.error(`A ${profile.label} grant already exists. Not replacing it.`); return 1;
  }
  const { web } = JSON.parse(await readFile(clientPath, 'utf8'));
  if (!web?.client_id || !web.client_secret) throw new Error('Missing web client');
  const oauth = new OAuth2Client({ clientId: web.client_id, clientSecret: web.client_secret, redirectUri: redirect });
  const { url, done } = await startConsent({ oauth, profile, save: async grant => {
    const tmp = join(dir, `.pending-${randomUUID()}`);
    const file = await open(tmp, 'wx', 0o600);
    try {
      try { await file.writeFile(JSON.stringify(grant)); await file.sync(); } finally { await file.close(); }
      await link(tmp, dest); // Atomic publish; never replace a prior grant.
    } finally { await unlink(tmp); }
  } });
  console.log(`Open this Google link in the browser on the computer running SSH (valid for 10 minutes):\n\n${url}\n`);
  if (!await done) { console.error('Consent denied, failed, or expired. No new grant saved.'); return 1; }
  console.log(`Verified the ${profile.label} grant (${profile.scope}) and saved it privately.`); return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(process.argv[2]); }
  catch { console.error('Usage: node src/google-consent.mjs gmail|calendar|calendar-write|youtube. Check the private client file, terminal, and local port.'); process.exitCode = 1; }
}
