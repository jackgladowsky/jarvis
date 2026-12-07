import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createCodexUsage } from '../dashboard/codex-usage.mjs';
import {previewShell,previewPolicy} from '../tasks/preview.mjs';
import { createYoutube } from '../dashboard/youtube.mjs';
import { createFeeds } from '../dashboard/feeds.mjs';
import { systemStats } from '../dashboard/system.mjs';

const base = '/jarvis/';
const api = `${base}api/`;
const cookie = 'jarvis_chat';
const age = 60 * 60 * 24 * 7;
const digest = value => createHash('sha256').update(value).digest();
const mime = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };

export function webSettings(env) {
  if (!env.JARVIS_WEB_ORIGIN) return undefined;
  const origin = new URL(env.JARVIS_WEB_ORIGIN);
  const passcode = env.JARVIS_WEB_PASSCODE;
  if (origin.origin !== env.JARVIS_WEB_ORIGIN || (origin.protocol !== 'https:' && origin.origin !== 'http://127.0.0.1:18765')) throw new Error('Invalid private web origin');
  if (env.JARVIS_WEB_TAILSCALE_LOGIN !== undefined) {
    const tailscaleLogin = env.JARVIS_WEB_TAILSCALE_LOGIN;
    if (origin.protocol !== 'https:' || !/^[a-z0-9][a-z0-9@.+_-]{0,253}$/i.test(tailscaleLogin)) throw new Error('Expected exact Tailscale owner login');
    return { origin: origin.origin, tailscaleLogin };
  }
  if (!/^[a-f0-9]{48,128}$/.test(passcode ?? '')) throw new Error('Invalid private web passcode');
  return { origin: origin.origin, passcode };
}

class BadRequest extends Error {}
async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new BadRequest('Expected JSON.');
  let bytes = 0;
  const chunks = [];
  // Stop consuming at the hard limit, but leave the socket available for the error response.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 32_768) throw new BadRequest('Request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new BadRequest('Invalid JSON.'); }
}

export async function createWebServer({ origin, passcode, tailscaleLogin, dist, history, subscribe, approvals, preview, taskActivity, run, ready = () => true, feeds = createFeeds(), system = systemStats, codexUsage = createCodexUsage(), youtube = createYoutube() }) {
  if (approvals && !tailscaleLogin) throw new Error('Owner approvals require exact Tailscale authentication');
  const indexPath = join(dist, 'index.html');
  const secret = tailscaleLogin ? undefined : digest(passcode);
  const sessions = new Map();
  const cookieHeader = (token, duration) => `${cookie}=${token}; Path=${api}; HttpOnly; SameSite=Strict; Max-Age=${duration}${origin.startsWith('https:') ? '; Secure' : ''}`;
  let windowStart = 0, attempts = 0;
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch(error => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof BadRequest) {
        res.setHeader('Connection', 'close');
        send(res, 400, { error: error.message });
      } else send(res, 500, { error: 'JARVIS couldn’t finish the request.' });
    });
  });
  const send = (res, code, data) => res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const { url, method } = req;
    if (method === 'GET') {
      if (url === '/' || url === '/jarvis') return res.writeHead(302, { Location: base }).end();
      if (url === base) {
        // The deployer installs immutable assets first, then renames this entrypoint.
        const index = await readFile(indexPath);
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(index);
      }
      const asset = /^\/jarvis\/assets\/([\w-]+\.(js|css|svg))$/.exec(url);
      if (asset) {
        const data = await readFile(join(dist, 'assets', asset[1])).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (data) return res.writeHead(200, { 'Content-Type': mime[asset[2]] }).end(data);
      }
    }
    if (!url?.startsWith(api)) return send(res, 404, { error: 'Not found.' });
    const previewMatch = method==='GET' && preview && tailscaleLogin && /^\/jarvis\/api\/previews\/([1-9]\d{0,14})$/.exec(url);
    const navigation=previewMatch && req.headers['sec-fetch-mode']==='navigate' && req.headers['sec-fetch-dest']==='document';
    if ((!navigation && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
        (method === 'POST' && req.headers.origin !== origin)) return send(res, 403, { error: 'Open JARVIS from its private URL.' });
    const now = Date.now();
    // Serve strips client identity headers and injects the authenticated login.
    // Never trust that header on a TCP listener (including loopback).
    if (tailscaleLogin && (typeof server.address() !== 'string' ||
        req.headersDistinct['tailscale-user-login']?.length !== 1 || req.headers['tailscale-user-login'] !== tailscaleLogin)) {
      return send(res, 403, { error: 'Connect with the owner’s Tailscale account.' });
    }
    if (!tailscaleLogin && method === 'POST' && url === `${api}login`) {
      if (now - windowStart >= 60_000) { attempts = 0; windowStart = now; }
      if (attempts >= 8) return send(res, 429, { error: 'Too many attempts. Try again in a minute.' });
      attempts++;
      const code = (await json(req))?.passcode;
      if (typeof code !== 'string' || !timingSafeEqual(secret, digest(code.trim()))) return send(res, 401, { error: 'That passcode didn’t match.' });
      attempts = 0;
      for (const [key, expiry] of sessions) if (expiry <= now) sessions.delete(key);
      if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
      const token = randomBytes(32).toString('hex');
      sessions.set(token, now + age * 1000);
      res.setHeader('Set-Cookie', cookieHeader(token, age));
      return send(res, 200, { ok: true });
    }
    const token = (req.headers.cookie ?? '').split(';').map(c => c.trim()).find(c => c.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
    const authorized = () => Boolean(tailscaleLogin) || (sessions.get(token) ?? 0) > Date.now();
    if (!authorized()) return send(res, 401, { error: 'Sign in to continue.' });
    if (previewMatch) {
      const html=preview(Number(previewMatch[1])); if(!html) return send(res,404,{error:'Preview not published.'});
      res.setHeader('Content-Security-Policy',previewPolicy);
      res.setHeader('Cross-Origin-Opener-Policy','same-origin');
      return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(previewShell(html));
    }
    if ((method === 'GET' || method === 'POST') && url === `${api}feeds`) return send(res, 200, await feeds(method === 'POST'));
    if ((method === 'GET' || method === 'POST') && url === `${api}youtube`) return send(res, 200, await youtube(method === 'POST'));
    if (method === 'GET' && url === `${api}codex-usage`) return send(res, 200, await codexUsage());
    if (method === 'GET' && url === `${api}system`) return send(res, 200, await system());
    if (!tailscaleLogin && method === 'POST' && url === `${api}logout`) {
      sessions.delete(token);
      res.setHeader('Set-Cookie', cookieHeader('', 0));
      return send(res, 200, { ok: true });
    }
    if (method === 'GET' && url === `${api}events` && subscribe) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
      const write = frame => {
        if (res.destroyed || res.writableEnded) return;
        if (!authorized()) { res.end('event: locked\ndata: {}\n\n'); return; }
        if (res.writableLength > 256_000) { res.destroy(); return; }
        res.write(frame);
      };
      // Subscribe and snapshot synchronously, so reconnect never misses the
      // transition between catch-up and the next committed message.
      const off = subscribe(message => write(`event: row\ndata: ${JSON.stringify(message)}\n\n`));
      const cards = rows => write(`event: approvals\ndata: ${JSON.stringify(rows)}\n\n`);
      const stopCards = approvals?.subscribe(cards);
      if (approvals) cards(approvals.list());
      const tasks = rows => write(`event: task-activity\ndata: ${JSON.stringify(rows)}\n\n`);
      const activity = tailscaleLogin && taskActivity;
      const stopTasks = activity ? activity.subscribe(tasks) : undefined;
      if (activity) tasks(activity.snapshot());
      const timer = setInterval(() => write(': heartbeat\n\n'), 15_000).unref();
      res.once('close', () => { off(); stopCards?.(); stopTasks?.(); clearInterval(timer); });
      write(`event: snapshot\ndata: ${JSON.stringify(history())}\n\n`);
      return;
    }
    if (method === 'GET' && url === `${api}history`) return send(res, 200, { messages: history(), ...(tailscaleLogin && { auth: 'tailscale' }) });
    if (method === 'POST' && url === `${api}approval` && approvals) {
      const value = await json(req);
      if (!await approvals.decide(value?.id, value?.choice, value?.writeShown)) return send(res, 409, { error: 'This permission request is no longer available.' });
      return send(res, 200, { ok: true });
    }
    if (method !== 'POST' || url !== `${api}chat`) return send(res, 404, { error: 'Not found.' });
    if (!ready()) return send(res, 503, { error: 'JARVIS is starting up. Try again in a moment.' });
    const body = await json(req), value = body?.text, replyTo = body?.replyTo;
    if (replyTo !== undefined && (!Number.isSafeInteger(replyTo) || replyTo < 1)) throw new BadRequest('Invalid reply target.');
    const text = typeof value === 'string' && value.trim();
    if (!text || text.length > 4000) throw new BadRequest('Enter a message between 1 and 4,000 characters.');
    if (res.destroyed) return;
    let beat;
    const emit = (type, body) => {
      if (res.destroyed) return;
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
        beat = setInterval(() => { if (!res.destroyed) res.write('\n'); }, 10_000).unref();
      }
      if (res.writableLength > 256_000) { res.destroy(); return; }
      res.write(JSON.stringify({ type, ...body }) + '\n');
    };
    try {
      if (!await run(text, emit, replyTo) && !res.destroyed) return send(res, 409, { error: 'JARVIS is busy with another message. Try again when it finishes.' });
      if (!res.destroyed) res.end();
    } finally { clearInterval(beat); }
  }
  return server;
}
