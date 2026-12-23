const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
function worker(fetcher, windows = []) {
  const handlers = {}, stored = new Map(); let activated = false;
  class Request { constructor(url, options) { this.url = url; this.options = options; } }
  const cache = { async put(url, response) { stored.set(url, response); }, async match(url) { return stored.get(url); } };
  vm.runInNewContext(source, {
    URL, Request, Response, fetch: fetcher,
    caches: { async open() { return cache; }, async keys() { return []; } },
    self: { location: { origin: 'https://qa.test' }, registration: { scope: 'https://qa.test/' },
      clients: { async claim() {}, async matchAll() { return windows; } },
      async skipWaiting() { activated = true; }, addEventListener: (name, handler) => handlers[name] = handler },
  });
  return { handlers, stored, activated: () => activated };
}
function dispatch(w, name, event) {
  let result;
  w.handlers[name]({ ...event, waitUntil: promise => result = promise, respondWith: promise => result = promise });
  return result;
}
test('corporate cache never contains editor HTML, API or login responses', async () => {
  const w = worker(async () => new Response('asset'));
  await dispatch(w, 'install', {});
  assert.ok(w.stored.size > 5);
  for (const url of w.stored.keys()) {
    assert.ok(!url.includes('/api/') && !url.includes('login') && url !== '/' && !url.endsWith('.html'));
    assert.ok(fs.existsSync(path.join(__dirname, '..', url.split('?')[0])));
  }
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  for (const [, url] of html.matchAll(/(?:src|href)="(\/[^"#]+\.(?:js|css)(?:\?[^"#]*)?)"/g)) assert.ok(w.stored.has(url), url);
});
test('Docker image includes every script referenced by the editor', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  for (const match of html.matchAll(/<script[^>]+src="\/([^"?]+\.js)(?:\?[^"#]*)?"/g)) {
    assert.match(dockerfile, new RegExp(`(?:^|\\s)${match[1].replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}(?:\\s|$)`, 'm'), match[1]);
  }
});
test('navigation preserves server authorization redirect even with a cached editor', async () => {
  const response = new Response(null, { status: 302, headers: { Location: '/login' } });
  const w = worker(async () => response); w.stored.set('/', new Response('PRIVATE EDITOR'));
  const result = await dispatch(w, 'fetch', { request: { url: 'https://qa.test/report/abcd1234', method: 'GET', mode: 'navigate' } });
  assert.equal(result, response);
});
test('offline navigation is a connection message, never the editor', async () => {
  const w = worker(async () => { throw new Error('offline'); });
  const url = 'https://qa.test/shared-report/private-id?view=private-query#private-token';
  const result = await dispatch(w, 'fetch', { request: { url, method: 'GET', mode: 'navigate' } });
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer');
  const html = await result.text();
  assert.match(html, /Нет связи с сервером/);
  assert.match(html, /корпоративный VPN/);
  assert.match(html, /Попробовать снова/);
  assert.doesNotMatch(html, /app\.js|contenteditable|indexedDB|private-|\b(?:src|href)=|<form/i);
  const script = html.match(/<script>([^]*?)<\/script>/)[1];
  const style = html.match(/<style>([^]*?)<\/style>/)[1];
  assert.doesNotMatch(script.replace(/localStorage\.getItem\('qa-report-(?:shared-)?theme'\)/g, ''), /localStorage/);
  const hash = text => createHash('sha256').update(text).digest('base64');
  assert.equal(result.headers.get('Content-Security-Policy'),
    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; " +
    `style-src 'sha256-${hash(style)}'; script-src 'sha256-${hash(script)}'`);
  assert.equal(w.stored.size, 0);
});
test('offline page does not replace errors returned by the server', async () => {
  const response = new Response('maintenance', { status: 503 });
  const w = worker(async () => response);
  const request = { url: 'https://qa.test/', method: 'GET', mode: 'navigate' };
  assert.equal(await dispatch(w, 'fetch', { request }), response);
});
test('cached script does not override server denial', async () => {
  const response = new Response(null, { status: 401 });
  const asset = source.match(/['"](\/app\.js\?v=\d+)['"]/)[1];
  const w = worker(async () => response); w.stored.set(asset, new Response('cached script'));
  assert.equal(await dispatch(w, 'fetch', { request: { url: `https://qa.test${asset}`, method: 'GET', mode: 'cors' } }), response);
});
test('failed download prevents installation', async () => {
  const w = worker(async () => new Response(null, { status: 403 }));
  await assert.rejects(dispatch(w, 'install', {})); assert.equal(w.stored.size, 0);
});
for (const other of [false, true]) test(`update ${other ? 'allows multiple windows' : 'allows sole window'}`, async () => {
  const windows = [{ id: 'a', url: 'https://qa.test/' }];
  if (other) windows.push({ id: 'b', url: 'https://qa.test/report/abcd1234' });
  const w = worker(async () => new Response(''), windows); let reply;
  await dispatch(w, 'message', { data: { type: 'APPLY_UPDATE' }, source: { id: 'a' }, ports: [{ postMessage: data => reply = data }] });
  assert.equal(reply.ok, true); assert.equal(w.activated(), true);
});

test('Docker image includes every asset required to install the PWA, including workers', () => {
  const root = path.resolve(__dirname, '..');
  const context = { self: { addEventListener() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'sw.js'), 'utf8') + '\nthis.assets = SHELL;', context);
  const sources = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').split('\n')
    .filter(line => /^COPY\s/.test(line)).flatMap(line => line.trim().split(/\s+/)
      .slice(1).filter(word => !word.startsWith('--')).slice(0, -1));
  for (const asset of context.assets) {
    const relative = asset === '/' ? 'index.html' : asset.split('?')[0].replace(/^\//, '');
    const copied = sources.some(source => source === relative ||
      (fs.existsSync(path.join(root, source)) && fs.statSync(path.join(root, source)).isDirectory()
        && relative.startsWith(source.replace(/\/$/, '') + '/')));
    assert.equal(copied, true, `Required PWA asset absent from Docker image: ${relative}`);
  }
});

// Portable/shared snapshots capture their task parser when the script loads.
// A missing dependency fails later while history compares a published report.
test("task metadata dependencies load before portable report snapshots", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*src="([^"?]+)(?:\?[^"\s]*)?"/g)].map(match => match[1]);
  for (const [dependency, consumer] of [["/tracker-links.js", "/task-context.js"], ["/task-context.js", "/report-file.js"]]) {
    assert.ok(scripts.indexOf(dependency) >= 0 && scripts.indexOf(dependency) < scripts.indexOf(consumer), `${dependency} must precede ${consumer}`);
  }
});
