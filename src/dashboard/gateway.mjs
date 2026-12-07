import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

// Use a separate Serve origin and a separate socket from the tool-bearing app.
// Glance never receives the owner's login, cookies or other client headers.
export function createDashboardGateway({ ownerLogin, port = 18766 }) {
  if (!/^[a-z0-9][a-z0-9@.+_-]{0,253}$/i.test(ownerLogin ?? '')) throw new Error('Expected exact Tailscale owner login');
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15_000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    const reply = (status, text) => res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text + '\n');
    if (typeof server.address() !== 'string' || req.headersDistinct['tailscale-user-login']?.length !== 1 ||
        req.headers['tailscale-user-login'] !== ownerLogin) {
      return reply(403, 'Connect with the owner’s Tailscale account to open the dashboard.');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return reply(405, 'The dashboard gateway is read-only.');
    }
    if (!/^\/(?!\/)/.test(req.url) || req.url.includes('\\')) return reply(400, 'Invalid dashboard path.');

    const upstream = request({ host: '127.0.0.1', port, method: req.method, path: req.url }, incoming => {
      for (const name of ['content-type', 'content-length', 'last-modified', 'etag', 'location']) {
        if (incoming.headers[name]) res.setHeader(name, incoming.headers[name]);
      }
      res.writeHead(incoming.statusCode);
      pipeline(incoming, res, () => {});
    });
    upstream.setTimeout(15_000, () => upstream.destroy());
    upstream.on('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else reply(502, 'Glance is unavailable. Try again in a moment.');
    });
    res.once('close', () => { if (!res.writableFinished) upstream.destroy(); });
    upstream.end();
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const socket = process.argv[2];
  if (!socket?.startsWith('/')) throw new Error('Expected an absolute Serve Unix socket path');
  process.umask(0o177); // 0600 from the first instant the socket exists.
  createDashboardGateway({ ownerLogin: process.env.JARVIS_WEB_TAILSCALE_LOGIN }).listen(socket);
}
