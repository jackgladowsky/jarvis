// Optional visual/interaction check. Build the frontend first. No production
// credentials, browser profile, model, Telegram poller or chat data are used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const profile = await mkdtemp(join(tmpdir(), 'jarvis-ui-check-'));
const dist = resolve(process.argv[2] || 'dist/web-preview');
const approval = Promise.withResolvers();
const finishReply = Promise.withResolvers();
let decisionPosts = 0, documentReads = 0, streamOpens = 0, chatPosts = 0;
const date = new Date().toISOString();
let messages = [], authenticated = false, subscribers = new Set();
const row = (text, role, surface = 'web') => ({ id: messages.length + 1, text, role, time: date, surface });
// No auth material is needed for this fixture. It deliberately starts at the
// passcode view before switching to a synthetic conversation.
const app = createServer(async (req, res) => {
  const send = body => res.end(JSON.stringify(body));
  if (req.url === '/jarvis/api/login') { authenticated = true; return send({ ok: true }); }
  if (!authenticated && req.url.startsWith('/jarvis/api/')) { res.statusCode = 401; return send({}); }
  if (req.url === '/jarvis/api/history') return send({ messages });
  if (req.url === '/jarvis/api/youtube') return send({ status:'ok', items:[{ id:'a1234567890', title:req.method === 'POST' ? 'Different video' : 'Fixture video', channel:'Sample', reason:'From your subscriptions' }] });
  if (req.url === '/jarvis/api/feeds') return send({ items: [{ source: 'Hacker News', title: req.method === 'POST' ? 'Refreshed fixture article' : 'Fixture article', url: 'https://example.test/story', time: Date.now() }], missing: [] });
  if (req.url === '/jarvis/api/codex-usage') return send({ windows:[{ minutes:300, left:73, resetsAt:null }], accountTokens:null, recent:{ tokens:42000, partial:false }, checkedAt:Date.now() });
  if (req.url === '/jarvis/api/system') return send({ cpu:{ load:1, cores:4 }, ram:{ used:2**30, total:4*2**30 }, disks:[{ path:'/mnt/storage', state:'not-mounted' }] });
  if (req.url === '/jarvis/api/events') {
    streamOpens++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`event: snapshot\ndata: ${JSON.stringify(messages)}\n\n`);
    res.write('event: task-activity\ndata: []\n\n');
    subscribers.add(res); res.once('close', () => subscribers.delete(res)); return;
  }
  if (req.url === '/jarvis/api/approval') {
    decisionPosts++;
    let body = ''; for await (const chunk of req) body += chunk;
    if (body !== JSON.stringify({ id: 'fixture', choice: 'DENY_ONCE' })) { res.writeHead(409).end(); return; }
    for (const sub of subscribers) sub.write('event: approvals\ndata: []\n\n');
    approval.resolve(); return send({ ok: true });
  }
  if (req.url === '/jarvis/api/chat') {
    chatPosts++;
    let body = ''; for await (const chunk of req) body += chunk;
    const message = row(JSON.parse(body).text, 'user'); messages.push(message);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ type: 'accepted', message }) + '\n');
    const expire = message.text === 'Let it expire';
    const card = { id: expire ? 'expires' : 'fixture', name: 'search_threads', target: '<sample target>', choices: ['ALLOW_ONCE','DENY_ONCE'], expiresAt: Date.now() + (expire ? 750 : 60_000) };
    for (const sub of subscribers) sub.write(`event: approvals\ndata: ${JSON.stringify([card])}\n\n`);
    if (expire) { // Deliberately omit the removal SSE, like a stalled event stream.
      await delay(850);
      const answer = row('The request expired.', 'assistant'); messages.push(answer);
      return res.end(JSON.stringify({ type: 'done', message: answer }) + '\n');
    }
    await approval.promise;
    const partial = 'A **formatted reply** with [a source](https://example.com).\n\n```js\nconst tag = "<b>";';
    res.write(JSON.stringify({ type: 'delta', text: partial }) + '\n'); await finishReply.promise;
    const answer = row(partial + '\n```\n\n| Key | Value |\n| --- | --- |\n| Mode | `test` |\n\n- [x] Done\n\n![remote](https://example.com/pixel.png)', 'assistant'); answer.activity = { count: 0, durationMs: 420, tools: [] }; messages.push(answer);
    return res.end(JSON.stringify({ type: 'done', message: answer }) + '\n');
  }
  if (req.url === '/jarvis/api/logout') { authenticated = false; return send({}); }
  const asset = /^\/jarvis\/assets\/([\w-]+\.(js|css|svg))$/.exec(req.url);
  if (!['/', '/chat', '/jarvis/'].includes(req.url) && !asset) { res.writeHead(404).end(); return; }
  if (!asset) documentReads++;
  const type = asset ? { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[asset[2]] : 'text/html';
  try { const data = await readFile(join(dist, asset ? `assets/${asset[1]}` : 'index.html'));
    res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'" }).end(data);
  } catch { res.writeHead(500).end(); }
});
app.listen(0, '127.0.0.1'); await once(app, 'listening');
const baseURL = `http://127.0.0.1:${app.address().port}`;
const legacy = process.env.UI_LEGACY_ROUTES === '1';
const url = baseURL + (legacy ? '/jarvis/' : '/');
const chatURL = legacy ? url + '#chat' : baseURL + '/chat';
const dashboardURL = legacy ? url + '#dashboard' : url;
const chrome = spawn(process.env.CHROME_BIN || 'google-chrome', ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
let socket;
async function wait(fn) {
  for (let i = 0; i < 150; i++) { const value = await fn(); if (value) return value; await delay(40); }
  throw Error('Timed out waiting for ' + fn.toString().slice(0, 160));
}
try {
  const port = await wait(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(s => s.split('\n')[0]).catch(() => false));
  const page = await wait(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.url === url && t.type === 'page'));
  socket = new WebSocket(page.webSocketDebuggerUrl); await once(socket, 'open');
  let seq = 0; const pending = new Map(), exceptions = [];
  socket.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text); });
  const cdp = (method, params = {}) => new Promise((ok, no) => { const id = ++seq; pending.set(id, r => r.error ? no(r.error) : ok(r.result)); socket.send(JSON.stringify({ id, method, params })); });
  const ev = async expression => { const r = await cdp('Runtime.evaluate', { expression, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const shown = async text => {
    try { await wait(() => ev(`document.body?.innerText.includes(${JSON.stringify(text)})`)); }
    catch (cause) { throw Error(`The UI did not display ${JSON.stringify(text)}`, { cause }); }
  };
  const screenshot = async name => {
    if (!process.env.UI_SCREENSHOT_DIR) return;
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(process.env.UI_SCREENSHOT_DIR, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const size = (width, height, mobile = false) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await cdp('Runtime.enable'); await size(1280, 800); await shown('Workspace access');
  const links = await ev("Array.from(document.querySelectorAll('.workspace-nav a'), a => [a.textContent, a.href])");
  assert.deepEqual(links, [['Dashboard', dashboardURL], ['Chat', chatURL]]);
  const select = async name => {
    await ev(`Array.from(document.querySelectorAll('.workspace-nav a')).find(a => a.textContent === '${name}').click()`);
    await wait(() => ev(`document.querySelector('.workspace-nav [aria-current=page]').textContent === '${name}'`));
  };
  assert.equal(await ev("document.querySelector('.home')"), null); // gated even at the default URL
  await ev("document.querySelector('#passcode').focus()"); await cdp('Input.insertText', { text: 'fixture' });
  await ev("document.querySelector('form button').click()"); await wait(() => ev("!!document.querySelector('.home #scratchpad')"));
  await ev("document.querySelector('#scratchpad').focus()"); await cdp('Input.insertText', { text: 'Device-local fixture' });
  assert.equal(await ev(`document.querySelector('.home').innerText.includes('YouTube · For you')`), false);
  await shown('Hacker News'); await shown('Not mounted'); await shown('73% left'); await shown('JARVIS tokens · last 7 days');
  await ev(`document.querySelector('button[aria-label="Refresh feeds"]').click()`); await shown('Refreshed fixture article');
  const widthOf = selector => ev(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width`);
  await size(1920, 1000); assert.equal(await widthOf('.workspace'), 1920); assert.equal(await widthOf('.home'), 1920);
  await screenshot('wide-dashboard'); await size(1280, 800); await screenshot('desktop-dashboard');
  await ev("document.querySelector('.feeds button').click()"); await wait(() => ev(`location.href === '${chatURL}' && document.querySelector('.chat textarea').value.endsWith('https://example.test/story')`));
  assert.equal(chatPosts, 0);
  const task = { id:3,trigger:'now',nextAt:null,state:'running',title:'Compare fixture plans',note:'Found both prices.',tool:'Searching the web',updatedAt:Date.now(),toolSince:Date.now() };
  const activity = (...rows) => { for (const sub of subscribers) sub.write(`event: task-activity\ndata: ${JSON.stringify(rows)}\n\n`); };
  await wait(() => subscribers.size); activity(task);
  await wait(() => ev(`!!document.querySelector('button[aria-label="Activity · 1 running"]')`));
  const center = selector => ev(`(() => {const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  const move = point => cdp('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
  await ev(`document.querySelector('.chat textarea').focus()`);
  assert.ok(await ev(`!document.querySelector('.workspace-mast .tasks-toggle')`));
  await move(await center('.tasks-toggle')); await shown('Searching the web');
  assert.ok(await ev(`!document.querySelector('.task-item[open], .task-recent') && document.querySelector('.task-peek').innerText === 'Searching the web'`));
  await move(await center('.task-drawer')); await delay(300);
  assert.ok(await ev(`!!document.querySelector('.task-drawer') && document.activeElement.matches('.chat textarea')`));
  await move({x:20,y:20}); await wait(() => ev(`!document.querySelector('.task-drawer')`));
  await ev(`document.querySelector('.tasks-toggle').focus()`);
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); await shown('Searching the web');
  await ev(`document.querySelector('.task-item summary').click()`); await shown('Found both prices.');
  activity({...task,id:7,trigger:'once'}, {...task,id:8,trigger:'recurring',state:'scheduled',nextAt:Date.now()+86400000,tool:null}, {...task,id:9,state:'done',tool:null}, {...task,state:'blocked',note:'Which price cap?',tool:null}); await shown('Which price cap?');
  assert.ok(await ev(`document.querySelector('.task-item').matches('[open][data-state="blocked"]') && !!document.querySelector('.task-recent:not([open])')`));
  assert.ok(await ev(`document.querySelector('[aria-label="On demand"] .task-item').dataset.state === 'blocked' && document.querySelector('[aria-label="Scheduled"] .task-item').dataset.state === 'running' && document.querySelector('.tasks-toggle').ariaLabel === 'Activity · 1 running · 1 blocked'`));
  await ev(`document.querySelector('[aria-label="Scheduled"] .task-recent summary').click()`); await shown('Next ·');
  await shown('No matching update in recent Chat.');
  assert.ok(await ev(`!!document.querySelector('.task-symbol[aria-label="Blocked"] svg') && !document.querySelector('.task-post')`));
  await ev(`document.querySelector('button[aria-label="Close activity"]').click()`);
  assert.ok(await ev(`!document.querySelector('.task-drawer') && document.querySelector('.chat textarea').value.endsWith('https://example.test/story')`));
  await select('Dashboard');
  await wait(() => subscribers.size); await ev("document.querySelector('.home .composer textarea').focus()");
  await ev("document.querySelector('.home .composer textarea').select()");
  await cdp('Input.insertText', { text: 'Let it expire' });
  assert.equal(chatPosts, 0); assert.equal(await ev('location.href'), dashboardURL);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await shown('Let it expire'); assert.equal(await ev('location.href'), chatURL); assert.equal(chatPosts, 1);
  await shown('Closes automatically'); await wait(() => ev("!document.querySelector('.permission')"));
  await shown('The request expired.'); assert.equal(decisionPosts, 0);
  await ev("document.querySelector('textarea').focus()"); await cdp('Input.insertText', { text: 'First message' }); await ev("document.querySelector('.send').click()");
  await shown('Search Gmail?'); await shown('<sample target>'); await ev("Array.from(document.querySelectorAll('.permission button')).find(b => b.textContent === 'Deny').click()");
  await wait(() => ev("document.querySelector('.streaming .code-block pre code')?.textContent === 'const tag = \"<b>\";' && document.querySelector('.streaming strong')?.textContent === 'formatted reply'"));
  await ev("document.querySelector('.chat .composer textarea').focus()");
  assert.equal(await ev("getComputedStyle(document.activeElement.closest('.composer')).boxShadow"), 'none');
  await cdp('Input.insertText', { text: 'Unsent draft' });
  await select('Dashboard'); await shown('Responding…');
  assert.equal(await ev("document.querySelector('.home .composer textarea').value"), 'Unsent draft');
  assert.equal(await ev("document.querySelector('.home .send').disabled"), true);
  assert.equal(await ev("document.querySelector('#scratchpad').value"), 'Device-local fixture');
  finishReply.resolve(); await wait(() => ev("!document.querySelector('.home .send').disabled"));
  await ev('history.back()'); await shown('formatted reply');
  assert.equal(await ev("document.querySelector('.composer textarea').value"), 'Unsent draft');
  await wait(() => ev("document.querySelector('.assistant table td code')?.textContent === 'test'"));
  await wait(() => ev("document.querySelector('.code-block .token.keyword')?.textContent === 'const'"));
  assert.equal(await ev("document.querySelector('.task-list-item input')?.checked"), true);
  assert.equal(await ev("document.querySelector('.assistant img')"), null);
  await cdp('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await cdp('Page.bringToFront');
  await cdp('Runtime.evaluate', { expression: `document.querySelector('button[aria-label="Copy code"]').click()`, userGesture: true });
  await wait(() => ev("document.querySelector('button[aria-label=Copied]') !== null"));
  const clipboard = await cdp('Runtime.evaluate', { expression: 'navigator.clipboard.readText()', awaitPromise: true, returnByValue: true });
  assert.equal(clipboard.result.value, 'const tag = "<b>";');
  assert.equal(await ev("document.querySelector('.thread .activity, .thread .byline, .thread .date-line')"), null);
  const messageFill = role => ev(`getComputedStyle(document.querySelector('.thread .${role} .message-text')).backgroundColor`);
  assert.notEqual(await messageFill('user'), await messageFill('assistant'));
  assert.ok(await ev(`['.chat', '.chat .composer'].every(s => getComputedStyle(document.querySelector(s)).borderTopColor === 'rgba(0, 0, 0, 0)') && getComputedStyle(document.querySelector('.dock-wrap')).borderTopWidth === '0px'`));
  assert.ok(await ev("Array.from(document.querySelectorAll('.thread .message')).every(el => el.firstElementChild.matches('.message-text') && el.lastElementChild.querySelector('summary time[datetime]') && !el.innerText.includes('Reply'))"));
  await cdp('Runtime.evaluate', { expression: `document.querySelector('.user .message-footer > .copy').click()`, userGesture: true });
  await wait(() => ev(`document.querySelector('.user .message-footer > .copy').ariaLabel === 'Copied'`));
  await ev("document.querySelector('.user .message-meta summary').click(); document.querySelector('.user .reply-link').click()"); await shown('Reply to you');
  await ev("document.querySelector('[aria-label=\"Cancel reply\"]').click()");
  await wait(() => subscribers.size); await delay(240); await screenshot('desktop-chat');
  const desktopLane = await widthOf('.dock'); await size(1920, 1000);
  const chatAligned = () => ev(`['left','right'].every(edge => Math.abs(document.querySelector('.chat').getBoundingClientRect()[edge] - document.querySelector('.workspace-nav').getBoundingClientRect()[edge]) < 1)`);
  assert.ok(await chatAligned()); assert.ok(await widthOf('.dock') > desktopLane);
  const centered = selector => ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 8; })()`);
  assert.ok(await centered('.thread')); assert.ok(await centered('.dock'));
  assert.equal(await widthOf('.thread'), await widthOf('.dock'));
  assert.ok(await widthOf('.thread') < 0.7 * await widthOf('.chat'));
  const replySpansLane = () => ev(`(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const reply = rect('.assistant .message-text > p'), bubble = rect('.user .message-text');
    return reply.left < bubble.left && Math.abs(reply.right - bubble.right) < 1;
  })()`);
  assert.ok(await replySpansLane(), 'Reply prose should reach the right edge of the user bubble');
  await screenshot('wide-chat'); await size(1280, 800);
  const digest = { ...row('Task #6 · done\n\nYour morning digest.', 'assistant'), runId: 'task:6:fixture' };
  messages.push(digest);
  for (const sub of subscribers) sub.write(`event: row\ndata: ${JSON.stringify(digest)}\n\n`);
  await shown('Your morning digest.');
  assert.equal(await ev("document.body.innerText.includes('Task #6 · done')"), false);
  for (let i = 0; i < 24; i++) {
    const m = row(`Note ${i}. ${'A line of sample conversation. '.repeat(5)}`, 'assistant', 'telegram'); m.activity = { count: 1, durationMs: 1380, tools: [{ name: 'search_memory', status: 'done' }] }; messages.push(m);
    for (const sub of subscribers) sub.write(`event: row\ndata: ${JSON.stringify(m)}\n\n`);
  }
  const toolsBelowChat = () => ev("document.querySelector('.chat').firstElementChild.matches('.scroll') && document.querySelector('.find-button').getBoundingClientRect().top >= document.querySelector('.chat .composer').getBoundingClientRect().bottom");
  const inlineFooter = () => ev(`Array.from(document.querySelectorAll('.thread .message-footer')).every(footer => {
    const rect = s => footer.querySelector(s)?.getBoundingClientRect();
    const copy = rect('.copy'), time = rect('.message-meta summary'), activity = rect('.activity summary');
    const adjacent = (a, b) => b.left >= a.right && b.left - a.right <= 8 && Math.abs(a.top - b.top) < 1;
    return adjacent(copy, time) && (activity ? adjacent(activity, copy) : Math.abs(copy.left - footer.getBoundingClientRect().left) < 1);
  })`);
  await shown('Note 23.'); assert.ok(await inlineFooter()); await ev("document.querySelector('.thread article:last-child .activity summary').click()"); await shown('Search conversation history');
  await ev("document.querySelector('.thread article:last-child .activity summary').click()"); assert.ok(await toolsBelowChat());
  await size(280, 700, true);
  assert.ok(await replySpansLane());
  assert.equal(await widthOf('.dock'), await ev("document.querySelector('.chat').clientWidth"));
  assert.equal(await ev("document.querySelector('.tasks-toggle').getBoundingClientRect().right"),280);
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  const tap = async selector => {await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[await center(selector)]}); await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});};
  await tap('.tasks-toggle'); await shown('Which price cap?');
  await tap('.task-item summary'); await wait(() => ev(`!!document.querySelector('.task-item[open]')`));
  const receipt = { ...row('Task #3 · blocked\n\nFixture blocker report.', 'assistant'), runId:'task:3:fixture' };
  messages.push(receipt); for (const sub of subscribers) sub.write(`event: row\ndata: ${JSON.stringify(receipt)}\n\n`);
  await shown('Last blocked update in Chat'); await tap('.task-post');
  await wait(() => ev(`document.activeElement.id === 'message-${receipt.id}' && !document.querySelector('.task-drawer')`));
  activity({...task,state:'paused',tool:null}); await wait(() => ev(`document.querySelector('.tasks-toggle').dataset.signal === 'idle'`));
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:false});
  assert.equal(await ev('document.documentElement.scrollWidth <= innerWidth'), true);
  await size(390, 844, true); assert.ok(await inlineFooter()); assert.ok(await chatAligned()); assert.ok(await toolsBelowChat()); await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await ev("document.querySelector('.find-button').click()"); await shown('Find a message');
  await cdp('Input.insertText', { text: 'Note 3.' }); await wait(() => ev("document.querySelectorAll('.results button').length === 1"));
  await ev("document.querySelector('.results button').click()"); await wait(() => ev("document.activeElement?.textContent.includes('Note 3.') && !document.querySelector('dialog')"));
  await shown('Latest messages'); await screenshot('mobile-chat');
  const position = await ev("document.querySelector('.scroll').scrollTop");
  await select('Dashboard'); await screenshot('mobile-dashboard');
  assert.equal(await ev('document.documentElement.scrollWidth <= innerWidth'), true);
  await select('Chat'); assert.equal(await ev("document.querySelector('.scroll').scrollTop"), position);
  assert.deepEqual([documentReads, streamOpens, chatPosts], [1, 1, 2]);
  await ev("document.querySelector('.latest').click()");
  assert.equal(await ev('document.activeElement.tagName'), 'TEXTAREA');
  assert.equal(await ev("getComputedStyle(document.querySelector('.message')).animationName"), 'none');
  await ev("document.querySelector('[aria-label=\"Sign out\"]').click()"); await shown('Workspace access');
  assert.deepEqual(exceptions, []); console.log('Desktop and mobile UI smoke passed.');
} finally {
  socket?.close(); const done = chrome.exitCode === null && chrome.signalCode === null ? once(chrome, 'exit') : Promise.resolve();
  chrome.kill('SIGTERM'); app.close(); app.closeAllConnections(); await done;
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
