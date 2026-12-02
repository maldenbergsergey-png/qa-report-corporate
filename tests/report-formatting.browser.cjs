// Match the editor's text formatting in Preview and after a snapshot is stored and read.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, existsSync, mkdirSync, rmSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fixture } = require('./helpers/shared-report-server.cjs');

const root = path.resolve(__dirname, '..');
const screenshots = process.env.QA_REPORT_SCREENSHOTS;
const html = '<p><b><span style="color:#de350b">Жирный цветной текст</span></b> и <font color="#0052cc">старый цвет</font>.</p>'
  + '<div><figure class="cell-file" data-file-name="sample.txt" data-mime-type="text/plain" data-data-url="data:text/plain;base64,ZXhhbXBsZQ==">sample.txt</figure></div>'
  + '<p><span style="font-style:italic; text-decoration:underline line-through">Выделенный текст</span></p>'
  + '<ol><li><a href="https://example.test/docs?a=1#result"><i>Ссылка</i></a></li><li><code>requestId</code></li></ol>';

async function verifyFormatting(content, attachmentSelector) {
  const css = (text, property) => content.getByText(text, { exact: true })
    .evaluate((node, name) => getComputedStyle(node).getPropertyValue(name), property);
  assert.equal(await css('Жирный цветной текст', 'font-weight'), '700');
  assert.equal(await css('Жирный цветной текст', 'color'), 'rgb(222, 53, 11)');
  assert.equal(await css('старый цвет', 'color'), 'rgb(0, 82, 204)');
  assert.equal(await css('Выделенный текст', 'font-style'), 'italic');
  assert.equal(await css('Выделенный текст', 'text-decoration-line'), 'underline line-through');
  assert.equal(await css('Ссылка', 'font-style'), 'italic');
  assert.equal(await content.getByRole('link', { name: 'Ссылка' }).getAttribute('href'), 'https://example.test/docs?a=1#result');
  assert.deepEqual(await content.locator('ol > li').allTextContents(), ['Ссылка', 'requestId']);
  assert.equal(await content.locator('li code').textContent(), 'requestId');
  const ordered = await content.evaluate((node, selector) => [...node.querySelectorAll(`p, ${selector}, ol`)]
    .filter(part => part.textContent.trim()).map(part => part.tagName), attachmentSelector);
  assert.deepEqual(ordered, ['P', attachmentSelector === '.files' ? 'UL' : 'BUTTON', 'P', 'OL']);
}

test('Preview and the published snapshot retain text formatting, code, links and placement of attachments', { timeout: 30000 }, async t => {
  const listener = http.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const temp = mkdtempSync(path.join(tmpdir(), 'qa-report-formatting-'));
  const secret = randomBytes(32).toString('hex');
  const server = spawn(process.execPath, ['server.js'], { cwd: root, env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'development',
    AUTH_SECRET: secret, AUTH_SECRET_FILE: '', DEV_LOGIN_EMAIL: 'author@example.test',
    DEV_LOGIN_PASSWORD: randomBytes(24).toString('hex'), REPORTS_DB_PATH: path.join(temp, 'reports.sqlite'),
    QA_REPORT_PUBLIC_URL: origin, QA_STORAGE_ACCESS_KEY: '', QA_STORAGE_SECRET_KEY: '',
    QA_STORAGE_ACCESS_KEY_FILE: '', QA_STORAGE_SECRET_KEY_FILE: '',
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { server.kill(); rmSync(temp, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (chunk.toString().includes('QA Report:')) resolve(); });
    server.once('exit', code => reject(new Error('Server exited: ' + code)));
    setTimeout(() => reject(new Error('Server startup timeout')), 10000).unref();
  });

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  async function openContext(url) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    return context;
  }
  const editorContext = await openContext(origin);
  if (existsSync(path.join(root, 'auth.js'))) {
    const { createSessionToken } = require('../auth');
    const value = createSessionToken('author@example.test', { env: { AUTH_SECRET: secret } });
    await editorContext.addCookies([{ name: 'query-port-session', value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  }

  const page = await editorContext.newPage();
  await page.goto(origin);
  await page.locator('#previewButton').waitFor();
  const prepared = await page.evaluate(async html => {
    cloudHistoryEnabled = false;
    applyDraftLocally({ ...draft, issueUrl: '', intro: html, sections: [{
      id: 'section', title: 'Форматирование', columns: [{ id: 'actual', title: 'Фактический результат' }],
      rows: [{ id: 'row', status: 'OK', cells: { actual: html } }],
    }] });
    collectDocumentFields();
    const options = sharedSnapshotOptions(draft, { includeImages: true, includeFiles: true });
    const original = sharedContentSnapshot(draft, options);
    const recolored = structuredClone(draft);
    const part = document.createElement('template');
    part.innerHTML = draft.intro;
    part.content.querySelector('b span').style.color = 'green';
    recolored.intro = part.innerHTML;
    const { snapshot, files } = await window.QaReportFile.prepareSharedSnapshot(draft, options);
    return { snapshot, files: files.map(({ id, name, type, bytes }) => ({ id, name, type, data: btoa(String.fromCharCode(...bytes)) })),
      changed: original.intro !== sharedContentSnapshot(recolored, options).intro };
  }, html);
  assert.equal(prepared.changed, true, 'Changing only a color should mark the publication as changed');

  await page.click('#previewButton');
  await page.locator('#previewModal .intro-toggle').click();
  await verifyFormatting(page.locator('#previewModal td.report-cell'), '.report-attachment');
  await verifyFormatting(page.locator('#previewIntroContent'), '.report-attachment');
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, 'formatted-preview.png') });
  }

  const sharing = await fixture(t);
  const result = await sharing.json('', { method: 'POST', body: {
    publishKey: randomBytes(32).toString('base64url'), snapshot: prepared.snapshot, files: prepared.files,
  } });
  assert.equal(result.status, 201);
  const { id, readToken } = result.data.publication;
  const reader = await openContext(sharing.origin);
  const shared = await reader.newPage();
  await shared.goto(`${sharing.origin}/shared-report/${id}#${readToken}`);
  await shared.locator('#report').waitFor();
  await shared.locator('#report-intro-toggle').click();
  await verifyFormatting(shared.locator('td.report-cell'), '.files');
  await verifyFormatting(shared.locator('#report-overview .intro-content'), '.files');
  assert.equal(await shared.locator('#answer-panel-check').textContent(), prepared.snapshot.sections[0].rows[0].cells.actual.text);
  if (screenshots) {
    await shared.screenshot({ path: path.join(screenshots, 'formatted-shared.png') });
    await shared.locator('#report-intro-toggle').click();
    await shared.setViewportSize({ width: 390, height: 900 });
    await verifyFormatting(shared.locator('td.report-cell'), '.files');
    await shared.screenshot({ path: path.join(screenshots, 'formatted-shared-390.png') });
  }
});
