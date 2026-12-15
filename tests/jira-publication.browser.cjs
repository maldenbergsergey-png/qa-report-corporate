// Synthetic publication workflow; all external traffic is blocked.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const corporate = fs.existsSync(path.join(root, 'auth.js'));
const api = require(path.join(root, 'jira-publication'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-jira-publication-'));
let child, browser;
(async () => {
  const listener = http.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`, secret = crypto.randomBytes(32).toString('hex');
  child = spawn(process.execPath, ['server.js'], { cwd: root, env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'development', AUTH_SECRET: secret, AUTH_SECRET_FILE: '',
    DEV_LOGIN_EMAIL: 'qa@example.com', DEV_LOGIN_PASSWORD: crypto.randomBytes(24).toString('hex'),
    REPORTS_DB_PATH: path.join(temp, 'reports.sqlite'), QA_REPORT_PUBLIC_URL: origin,
    QA_STORAGE_ACCESS_KEY: '', QA_STORAGE_SECRET_KEY: '', QA_STORAGE_ACCESS_KEY_FILE: '', QA_STORAGE_SECRET_KEY_FILE: '',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; if (log.includes('QA Report:')) resolve(); });
    child.stderr.on('data', chunk => fs.appendFileSync(path.join(temp, 'server.log'), chunk));
    child.once('exit', code => reject(Error(`Server exited: ${code}`)));
    setTimeout(() => reject(Error('Server startup timeout')), 10000).unref();
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  if (corporate) {
    const { createSessionToken } = require(path.join(root, 'auth'));
    await context.addCookies([{ name: 'query-port-session', value: createSessionToken('qa@example.com', { env: { AUTH_SECRET: secret } }), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  }
  let creates = 0, updates = 0, preflights = 0, failureStatus = 0;
  const comments = new Map();
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (/\/api\/(?:agent\/)?jira\/(?:update-comment|comment)$/.test(url.pathname)) {
      const body = route.request().postDataJSON();
      let id, publishedAt;
      if (url.pathname.endsWith('/update-comment')) {
        id = String(body.commentId);
        if (failureStatus || !comments.has(id)) return route.fulfill({ status: failureStatus || 404, json: { error: failureStatus ? 'Synthetic Jira failure' : 'Связанный комментарий удалён или недоступен. Можно опубликовать отчёт заново.' } });
        assert.equal(api.fingerprint(comments.get(id)), body.expectedBodyHash);
        if (body.checkOnly) { preflights++; return route.fulfill({ json: { ok: true, verified: true, commentId: id } }); }
        updates++; publishedAt = '2026-10-08T10:00:00.000Z';
      } else { creates++; id = String(10000 + creates); publishedAt = `2026-10-08T09:0${creates}:00.000Z`; }
      comments.set(id, body.comment.body);
      return route.fulfill({ status: url.pathname.endsWith('/update-comment') ? 200 : 201, json: {
        apiRevision: 9, verified: true, commentId: id, bodyHash: api.fingerprint(body.comment.body), publishedAt,
        commentUrl: api.commentUrl(body.issueUrl, id),
      } });
    }
    return route.continue();
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(origin); await page.waitForSelector('.cell-editor');
  async function prepare() {
    await page.evaluate(() => {
      cloudHistoryEnabled = false;
      isJiraReadyToPublish = async () => true;
      uploadPendingImages = async () => {};
      window.open = () => null;
      if (typeof jiraSettings !== 'undefined') jiraSettings = { transport: 'agent', baseUrl: 'https://jira.example', type: 'data-center' };
      if (typeof validateJiraSettings === 'function') validateJiraSettings = () => {};
    });
  }
  await prepare();
  const conversion = await page.evaluate(() => {
    const html = '<p>GET /items/{id} {color:red}literal{color} unmatched { }</p>'
      + '<p><span style="color:#0052cc">Color {value}</span></p>'
      + '<ul><li><a href="https://example.test/?value={original}">Label {name}</a></li></ul>'
      + '<pre class="cell-code-block"><code>{"id": {"value": 1}}</code></pre>'
      + '<p><code>const item = { id: 1 };</code></p>'
      + '<span class="jira-file-placeholder" data-jira-name="log{original}.json">file</span>'
      + '<img data-jira-name="shot{original}.png">';
    const wiki = jiraCell(html, {forPublication: true});
    const imported = parseJiraMarkup('h2. 1. Endpoint \\[id\\]\n||Text \\[value\\]||Status||\n|' + wiki + '|OK|').sections[0];
    const importedHtml = document.createElement('div');
    importedHtml.innerHTML = Object.values(imported.rows[0].cells)[0];
    return { wiki, original: jiraCell(html), imported, importedCode: importedHtml.querySelector('pre').textContent,
      adf: typeof htmlToAdfBlocks === 'function' ? htmlToAdfBlocks(html, {forPublication: true}) : null };
  });
  for (const literal of [String.raw`/items/\[id\]`,
    String.raw`\[color:red\]literal\[color\]`, String.raw`unmatched \[ \]`,
    String.raw`{color:#0052cc}Color \[value\]{color}`,
    String.raw`[Label \[name\]|https://example.test/?value={original}]`,
    '{code}\n{"id": {"value": 1}}\n{code}', '{{const item = { id: 1 };}}',
    '[^log{original}.json]', '!shot{original}.png|thumbnail!']) {
    assert.ok(conversion.wiki.includes(literal), literal);
  }
  assert.ok(conversion.original.includes('/items/{id}'), 'Ordinary export keeps source braces');
  assert.equal(conversion.imported.title, 'Endpoint [id]');
  assert.equal(conversion.imported.columns[0].title, 'Text [value]');
  assert.equal(conversion.imported.rows.length, 1);
  assert.equal(conversion.imported.columns.length, 1);
  const importedCell = Object.values(conversion.imported.rows[0].cells)[0];
  assert.ok(importedCell.includes('/items/[id]'));
  assert.equal(conversion.importedCode, '{"id": {"value": 1}}');
  if (conversion.adf) {
    const text = JSON.stringify(conversion.adf);
    assert.ok(text.includes('/items/[id]'));
    assert.ok(text.includes('const item = { id: 1 };'));
    assert.equal(conversion.adf.find(node => node.type === 'codeBlock').content[0].text, '{"id": {"value": 1}}');
    assert.ok(!text.includes(String.raw`\[id\]`), 'ADF contains no wiki escapes');
  }
  await page.click('#reportContextEdit');
  await page.fill('#issueUrl', '');
  assert.equal(await page.locator('#publishButton').innerText(), 'Указать задачу');
  await page.click('#publicationMenuButton'); await page.click('#publishButton');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'issueUrl');
  await page.fill('#issueUrl', 'https://example.test/not-a-task');
  assert.equal(await page.locator('#trackerPublication [data-publication-status]').innerText(), 'Проверьте ссылку на задачу');
  await page.fill('#issueUrl', 'https://jira.example/browse/QA-1');
  await page.click('#reportEnvironmentButton'); await page.fill('#environment', 'STAGE {zone}');
  await page.click('#reportStatusButton'); await page.locator('#overallStatusOptions [data-value="НЕ ОК"]').click();
  await page.locator('.cell-editor').first().fill('GET /api/items/{id}');
  await page.evaluate(() => {
    document.querySelector('.section-title').value = 'Endpoints {group}';
    document.querySelector('th[data-column-id] input').value = 'Check {column}';
    elements.introEditor.innerHTML = '<p>Description {context}</p><pre class="cell-code-block"><code>{"id": 1}</code></pre>';
    collectDocumentFields();
    const retest = window.QaReportRetest;
    const section = draft.sections[0];
    const row = section.rows[0];
    const rounds = [
      { round: 1, entries: [
        { role: 'developer', status: 'fixed', comment: 'Исправили форму', updatedAt: '2026-12-02T09:00:00Z' },
        { role: 'tester', status: 'НЕ ОК', comment: 'Ошибка осталась', updatedAt: '2026-12-02T09:00:00Z' },
      ] },
      { round: 2, entries: [
        { role: 'developer', status: 'fixed', comment: 'Повторное исправление', updatedAt: '2026-12-02T10:00:00Z' },
        { role: 'tester', status: 'OK', comment: 'Проверка пройдена', updatedAt: '2026-12-02T11:00:00Z' },
      ] },
    ];
    retest.applyMerge({ changes: [{ section, row, rounds }] }, { id: 'a'.repeat(32) },
      escapeHtml, value => value.slice(11, 16));
    for (const column of section.columns) if (!retest.isHistoryColumn(column)) column.width = 950;
    draft.pinnedColumns = { number: true, status: true };
    renderSections();
  });
  const editorScroll = page.locator('.table-scroll').first();
  for (const width of [1440, 600]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const position of [0, 0.5, 1]) {
      const geometry = await editorScroll.evaluate(async (scroll, position) => {
        const max = scroll.scrollWidth - scroll.clientWidth;
        scroll.scrollLeft = max * position;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const section = scroll.closest('.check-section');
        const rect = selector => section.querySelector(selector).getBoundingClientRect();
        return { max, statusLeft: rect('.status-cell').left, status: rect('.status-cell').right, header: rect('.status-header').right,
          actions: rect('.row-actions').left, actionsHeader: rect('.actions-header').left,
          history: rect('.retest-history-cell').right };
      }, position);
      assert.ok(geometry.max > 150);
      assert.ok(Math.abs(geometry.status - geometry.actions) < 1.5, 'Pinned body columns are adjacent');
      assert.ok(Math.abs(geometry.header - geometry.actionsHeader) < 1.5, 'Pinned header columns are adjacent');
      assert.ok(Math.abs(geometry.status - geometry.header) < 1.5, 'Status header aligns with its body');
      if (position === 1) assert.ok(geometry.history - geometry.statusLeft < 1.5, 'Scroll reveals the history before status');
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await editorScroll.evaluate(scroll => { scroll.scrollLeft = 0; });
  const publicationSource = await page.evaluate(() => JSON.stringify(draftContentSnapshot()));
  const { preparedWiki, optInWiki, importedHistory, defaultAdf, optInAdf, singleRoundWiki } = await page.evaluate(() => {
    const preparedWiki = trackerPublicationBody('wiki', {});
    const optInWiki = trackerPublicationBody('wiki', { includeRetestColumns: true });
    const section = parseJiraMarkup(optInWiki).sections[0];
    const history = section.columns.find(column => column.title === 'История проверки');
    const adf = typeof generateAdfDocument === 'function';
    const retest = window.QaReportRetest;
    const historyHtml = retest.timelineHtml([{ round: 1, entries: [{ role: 'tester', status: 'OK' }] }],
      'a'.repeat(32), escapeHtml, () => '');
    const singleRoundWiki = jiraCell(historyHtml, { forPublication: true, retestHistory: true });
    return { preparedWiki, optInWiki, singleRoundWiki, importedHistory: history && section.rows[0].cells[history.id],
      defaultAdf: adf && trackerPublicationBody('adf', {}),
      optInAdf: adf && trackerPublicationBody('adf', { includeRetestColumns: true }) };
  });
  assert.doesNotMatch(preparedWiki, /История проверки|Исправили форму|Ошибка осталась/);
  assert.match(optInWiki, /\|\|История проверки\|\|Статус\|\|/);
  assert.ok(optInWiki.includes('*Доработка 1* · 09:00'));
  assert.ok(singleRoundWiki.startsWith('*Доработка 1*'));
  assert.equal(optInWiki.match(/09:00/g).length, 1);
  assert.ok(optInWiki.includes('Ответ участника — {color:#14892c}*Исправлено*{color}'));
  assert.ok(optInWiki.includes('Ретест — {color:#de350b}*НЕ ОК*{color}'));
  assert.ok(optInWiki.includes('Ответ участника — {color:#14892c}*Исправлено*{color} · 10:00'));
  assert.ok(optInWiki.includes('Ретест — {color:#14892c}*OK*{color} · 11:00'));
  assert.match(importedHistory, /Доработка 1[\s\S]*Исправили форму[\s\S]*Ошибка осталась[\s\S]*Доработка 2[\s\S]*Проверка пройдена/);
  if (optInAdf) {
    assert.doesNotMatch(JSON.stringify(defaultAdf), /История проверки|Исправили форму/);
    const rows = optInAdf.content.find(node => node.type === 'table').content;
    const index = rows[0].content.findIndex(cell => cell.content[0].content[0].text === 'История проверки');
    assert.ok(index >= 0);
    const paragraphs = rows[1].content[index].content;
    assert.deepEqual(paragraphs.map(paragraph => paragraph.content.map(node => node.text).join('')), [
      'Доработка 1 · 09:00', 'Ответ участника — Исправлено', 'Исправили форму',
      'Ретест — НЕ ОК', 'Ошибка осталась', 'Доработка 2', 'Ответ участника — Исправлено · 10:00',
      'Повторное исправление', 'Ретест — OK · 11:00', 'Проверка пройдена',
    ]);
    assert.deepEqual(paragraphs[0].content[0].marks, [{ type: 'strong' }]);
    assert.deepEqual(paragraphs[3].content.find(node => node.text === 'НЕ ОК').marks, [
      { type: 'strong' }, { type: 'textColor', attrs: { color: '#de350b' } },
    ]);
  }
  for (const literal of [String.raw`STAGE \[zone\]`, String.raw`Endpoints \[group\]`,
    String.raw`Check \[column\]`, String.raw`Description \[context\]`, String.raw`/api/items/\[id\]`,
    '{code}\n{"id": 1}\n{code}']) assert.ok(preparedWiki.includes(literal), literal);
  assert.equal(await page.evaluate(() => JSON.stringify(draftContentSnapshot())), publicationSource, 'Preparing a comment keeps the draft');
  if (!corporate) {
    const adf = await page.evaluate(() => JSON.stringify(generateAdfDocument({forPublication: true})));
    for (const literal of ['STAGE [zone]', 'Endpoints [group]', 'Check [column]', 'Description [context]', '/api/items/[id]']) assert.ok(adf.includes(literal), literal);
    assert.equal(await page.evaluate(() => JSON.stringify(draftContentSnapshot())), publicationSource);
  }
  await page.click('#publicationMenuButton'); await page.click('#publishButton');
  assert.equal(await page.locator('#publishIncludeRetest').isVisible(), true);
  assert.equal(await page.locator('#publishIncludeRetest').isChecked(), false);
  await page.click('#acceptPublishScopeButton');
  await page.waitForFunction(() => !publishInProgress);
  assert.equal(creates, 1); assert.equal(await page.locator('#trackerPublication [data-publication-status]').textContent(), 'Нет изменений');
  assert.equal(comments.get('10001'), preparedWiki, 'Jira receives the converted comment');
  await page.evaluate(() => {
    const publication = draft.jiraPublication;
    const { contentSnapshot, ...legacy } = publication;
    window.restorePublicationSnapshot = () => { draft.jiraPublication = publication; renderPublicationState(); };
    draft.jiraPublication = legacy;
    renderPublicationState();
  });
  await page.waitForFunction(() => document.querySelector('#trackerPublication').dataset.state === 'current');
  await page.evaluate(() => window.restorePublicationSnapshot());
  assert.equal(await page.locator('.cell-editor').first().innerText(), 'GET /api/items/{id}');
  const first = await page.evaluate(() => structuredClone(draft.jiraPublication));
  assert.equal(first.firstPublishedAt, '2026-10-08T09:01:00.000Z');
  assert.match(await page.locator('#publicationInfo').innerText(), /Опубликован/);
  assert.equal(await page.locator('#publishButton').getAttribute('hidden'), '');
  assert.equal(await page.locator('#trackerPublicationDetails').getAttribute('hidden'), '');
  assert.equal(await page.locator('#publicationInfo a').textContent(), 'Открыть в Jira');
  assert.equal(await page.locator('#publicationInfo a').getAttribute('href'), 'https://jira.example/browse/QA-1?focusedCommentId=10001#comment-10001');
  await page.click('#publishCancelButton');
  await page.evaluate(() => {
    const publication = draft.jiraPublication;
    window.restorePublicationSnapshot = () => { draft.jiraPublication = publication; renderPublicationState(); };
    draft.jiraPublication = { ...publication, split: true, parts: [publication.parts[0], null, { ...publication.parts[0], commentId: '10003' }] };
    renderPublicationState();
  });
  await page.click('#publicationMenuButton');
  assert.equal(await page.locator('#publishButton').textContent(), 'Продолжить публикацию');
  assert.equal(await page.locator('#publishScopeAction').isVisible(), false);
  const parts = page.locator('#publicationParts');
  const openParts = page.locator('#trackerPublication').getByRole('menuitem', { name: 'Открыть в Jira' });
  assert.equal(await parts.isVisible(), false);
  await openParts.press('Enter');
  assert.equal(await openParts.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await parts.getByRole('menuitem').allTextContents(), ['Открыть часть 1', 'Открыть часть 3']);
  await openParts.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Открыть часть 1');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#publicationMenu').isVisible(), false);
  await page.evaluate(() => window.restorePublicationSnapshot());
  await page.locator('.cell-editor').first().fill('PATCH /api/items/{itemId}');
  await page.waitForFunction(() => document.querySelector('#publishButton').textContent === 'Обновить отчёт');
  assert.equal(await page.locator('.publication-attention').isVisible(), true);
  await page.locator('#publicationMenuButton').press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'publishButton');
  assert.equal(await page.locator('#trackerPublicationDetails').isVisible(), true);
  assert.match(await page.locator('#trackerPublicationDetails').innerText(), /Содержимое пунктов/);
  assert.equal(await page.locator('#publishButton use').getAttribute('href'), '#icon-upload');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#trackerPublicationDetails').isVisible(), false);
  await page.locator('.cell-editor').first().fill('GET /api/items/{id}');
  await page.waitForFunction(() => document.querySelector('#trackerPublication').dataset.state === 'current');
  await page.locator('.cell-editor').first().fill('PATCH /api/items/{itemId}');
  await page.click('#copyMenuButton'); await page.click('#publishExportButton');
  assert.equal(await page.locator('#publishIncludeRetest').isChecked(), false);
  await page.locator('#publishIncludeRetest').check();
  await page.click('#acceptPublishScopeButton');
  await page.waitForFunction(() => !publishInProgress);
  assert.equal(creates, 1); assert.equal(updates, 1); assert.equal(preflights, 1);
  assert.match(comments.get('10001'), /История проверки[\s\S]*Проверка пройдена/);
  assert.ok(comments.get('10001').includes(String.raw`/api/items/\[itemId\]`), 'Updates also convert the text');
  assert.equal(await page.locator('.cell-editor').first().innerText(), 'PATCH /api/items/{itemId}');
  assert.equal(await page.evaluate(() => draft.jiraPublication.firstPublishedAt), first.firstPublishedAt);
  assert.equal(await page.evaluate(() => draft.jiraPublication.lastPublishedAt), '2026-10-08T10:00:00.000Z');
  await page.click('#publishCancelButton');
  await page.reload(); await page.waitForSelector('.cell-editor'); await prepare();
  assert.equal(await page.locator('#trackerPublication [data-publication-status]').textContent(), 'Нет изменений');
  await page.evaluate(() => openHistory());
  assert.equal(await page.locator('.history-publication-info a').first().getAttribute('href'), 'https://jira.example/browse/QA-1?focusedCommentId=10001#comment-10001');
  assert.match(await page.locator('.history-publication-info').first().innerText(), /Опубликован[\s\S]*Обновлён/);
  await page.evaluate(() => closeHistory());
  await page.click('#publicationMenuButton'); await page.click('#publishAgainButton');
  assert.equal(await page.locator('#confirmModal').isVisible(), true);
  await page.click('#acceptConfirmButton');
  assert.equal(await page.locator('#publishIncludeRetest').isChecked(), false, 'A new comment starts with history excluded');
  await page.click('#acceptPublishScopeButton');
  await page.waitForFunction(() => !publishInProgress);
  assert.doesNotMatch(comments.get('10002'), /История проверки|Исправили форму/);
  assert.equal(creates, 2); assert.equal(comments.size, 2); assert.equal(await page.evaluate(() => draft.jiraPublication.parts[0].commentId), '10002');
  await page.click('#publishCancelButton');
  await page.click('#reportContextEdit');
  await page.fill('#issueUrl', 'https://jira.example/browse/QA-2');
  assert.equal(await page.locator('#publishButton').innerText(), 'Опубликовать в Jira');
  await page.fill('#issueUrl', 'https://jira.example/browse/QA-1');
  assert.equal(await page.locator('#trackerPublication [data-publication-status]').textContent(), 'Нет изменений');
  // Publication bindings and attachment options survive the real local history round trip.
  const persisted = await page.evaluate(async () => {
    const document = structuredClone(draft), id = crypto.randomUUID();
    document.reportId = id; document.publicId = createPublicId();
    document.jiraPublication.reportId = id; document.jiraPublication.token = "should-not-persist";
    document.jiraPublication.includeImages = false; document.jiraPublication.includeFiles = true;
    const normalized = normalizeDraft(document);
    await saveReportSnapshot("publication-fixture", normalized);
    const report = await getReportRecord(id);
    const list = (await getAllHistoryReports()).find(record => record.id === id);
    const link = historyPublication(list);
    await deleteReportRecord(id);
    return { list: link, document: report.document.jiraPublication };
  });
  assert.equal(persisted.list.parts[0].commentId, '10002');
  assert.equal(persisted.list.includeImages, false);
  assert.equal(persisted.list.includeFiles, true);
  assert.deepEqual(persisted.document, persisted.list);
  assert.equal(JSON.stringify(persisted).includes('should-not-persist'), false);
  const screenshots = process.env.QA_REPORT_SCREENSHOTS;
  if (screenshots) fs.mkdirSync(screenshots, { recursive: true });
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark', 'graphite']) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    const bounds = await page.locator('.report-heading').evaluate(node => [...node.querySelectorAll('button, a, time')].map(child => ({ left: child.getBoundingClientRect().left, right: child.getBoundingClientRect().right })));
    assert.ok(bounds.every(rect => rect.left >= 0 && rect.right <= width), `${theme}/${width}: heading overflow`);
    if (screenshots) await page.locator('.report-heading').screenshot({ animations: 'disabled', path: path.join(screenshots, `${corporate ? 'corporate' : 'public'}-${theme}-${width}.png`) });
    await page.click('#publicationMenuButton');
    assert.equal(await page.locator('#publishAgainButton').isVisible(), true);
    const placement = await page.locator('.report-publication').evaluate(node => {
      const trigger = node.querySelector('#publicationMenuButton').getBoundingClientRect(), menu = node.querySelector('#publicationMenu').getBoundingClientRect();
      return { triggerBottom: trigger.bottom, menuTop: menu.top, menuLeft: menu.left, menuRight: menu.right,
        menuReceivesPointer: !!document.elementFromPoint(menu.left + menu.width / 2, menu.top + menu.height / 2)?.closest('#publicationMenu') };
    });
    assert.ok(placement.menuTop >= placement.triggerBottom && placement.menuLeft >= 0 && placement.menuRight <= width,
      `${theme}/${width}: publication menu placement ${JSON.stringify(placement)}`);
    assert.equal(placement.menuReceivesPointer, true, `${theme}/${width}: publication menu is covered`);
    if (screenshots && width === 1440 && theme === 'dark') await page.screenshot({ path: path.join(screenshots, 'publication-menu.png') });

    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#publicationMenu').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'publicationMenuButton');
  }
  // Simulate an available PWA update without activating a service worker.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'graphite';
    const spacer = document.createElement('div');
    spacer.id = 'publicationScrollFixture'; spacer.style.height = '1000px';
    spacer.setAttribute('aria-hidden', 'true'); document.body.append(spacer);
    document.querySelector('#updateAppContainer').hidden = false;
    window.scrollTo(0, 0);
  });
  const popoverHit = await page.evaluate(() => {
    const button = document.querySelector('#publicationMenuButton').getBoundingClientRect();
    const hint = document.querySelector('#updateAppHint');
    // Align the real popover over the action to cover overlap at any layout width.
    // No stacking styles are changed by the fixture.
    Object.assign(hint.style, { position: 'fixed', left: `${button.left}px`, right: 'auto', top: `${button.top - 24}px` });
    document.querySelector('#updateAppButton').focus({ preventScroll: true });
    return !!document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2)?.closest('#updateAppHint');
  });
  assert.equal(popoverHit, true, 'Publication action must stay behind the update popover');
  if (screenshots) await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `${corporate ? 'corporate' : 'public'}-update-popover.png`) });
  await page.evaluate(() => {
    document.activeElement.blur();
    document.querySelector('#updateAppHint').removeAttribute('style');
    document.querySelector('#updateAppContainer').hidden = true;
    const button = document.querySelector('#publicationMenuButton').getBoundingClientRect();
    const topbar = document.querySelector('.topbar').getBoundingClientRect();
    window.scrollTo(0, window.scrollY + button.top + button.height / 2 - topbar.height / 2);
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const scrolled = await page.evaluate(() => {
    const button = document.querySelector('#publicationMenuButton').getBoundingClientRect();
    const topbar = document.querySelector('.topbar').getBoundingClientRect();
    const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
    return { separated: button.top >= topbar.bottom - 1, actionReceivesPointer: !!hit?.closest('#publicationMenuButton') };
  });
  assert.equal(scrolled.separated, true, 'Sticky publication action must remain below the header');
  assert.equal(scrolled.actionReceivesPointer, true, 'Sticky publication action must remain clickable');
  if (screenshots) await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `${corporate ? 'corporate' : 'public'}-scrolled-header.png`) });
  await page.evaluate(() => { document.querySelector('#publicationScrollFixture').remove(); window.scrollTo(0, 0); });
  // The current binding survives access and temporary failures.
  await page.locator('.cell-editor').first().fill('Изменение перед повторной отправкой');
  const beforeMissing = await page.evaluate(async () => {
    cloudHistoryEnabled = true;
    await saveDraft({ collect: false });
    await draftWriteQueue;
    return { link: structuredClone(draft.jiraPublication), record: await getReportRecord(draft.reportId) };
  });
  for (const status of [403, 502]) {
    failureStatus = status;
    await page.click('#publicationMenuButton'); await page.click('#publishButton'); await page.click('#acceptPublishScopeButton');
    await page.waitForFunction(() => !publishInProgress);
    assert.deepEqual(await page.evaluate(() => draft.jiraPublication), beforeMissing.link);
    assert.equal(await page.locator('#publishButton').innerText(), 'Обновить отчёт');
    await page.click('#publishCancelButton');
    await page.evaluate(() => closeJiraSettings());
  }
  failureStatus = 0;
  await page.locator('.cell-editor').first().fill('Правка перед удалением комментария');
  await page.waitForFunction(() => undoStack.length > 0 && historyCurrent === serializeDraft());
  const oldCreates = creates, oldUpdates = updates;
  comments.delete(beforeMissing.link.parts[0].commentId);
  const detectedAfter = Date.now();
  await page.click('#publicationMenuButton'); await page.click('#publishButton'); await page.click('#acceptPublishScopeButton');
  await page.waitForFunction(() => !publishInProgress);
  assert.equal(await page.evaluate(() => draft.jiraPublication), null);
  assert.equal(await page.locator('#publishButton').innerText(), 'Опубликовать в Jira');
  assert.equal(await page.locator('#publishExportButton').innerText(), 'Опубликовать в Jira');
  assert.equal(await page.locator('#publicationInfo').getAttribute('hidden'), '');
  assert.match(await page.locator('#publishErrorText').innerText(), /Связь и даты публикации удалены/);
  assert.equal(creates, oldCreates); assert.equal(updates, oldUpdates);
  await page.click('#publishCancelButton');
  const missingRecord = await page.evaluate(() => getReportRecord(draft.reportId));
  assert.equal(missingRecord.document.jiraPublication, null);
  assert.equal(missingRecord.createdAt, beforeMissing.record.createdAt);
  assert.ok(Date.parse(missingRecord.updatedAt) >= detectedAfter);
  await page.waitForFunction(async () => (await getReportRecord(draft.reportId)).document.jiraPublication === null);
  const historyMissing = await page.evaluate(async () => historyPublication((await getAllHistoryReports()).find(r => r.id === draft.reportId)));
  assert.equal(historyMissing, null);
  await page.evaluate(() => openHistory());
  assert.equal(await page.locator('.history-publication-info').count(), 0);
  await page.evaluate(() => closeHistory());
  await page.evaluate(() => undo());
  assert.equal(await page.evaluate(() => draft.jiraPublication), null);
  await page.evaluate(() => redo());
  assert.equal(await page.evaluate(() => draft.jiraPublication), null);
  await page.reload(); await page.waitForSelector('.cell-editor'); await prepare();
  assert.equal(await page.locator('#publishButton').innerText(), 'Опубликовать в Jira');
  assert.equal(await page.locator('#publicationInfo').getAttribute('hidden'), '');
  // Publishing again is an explicit click and starts fresh publication dates.
  await page.click('#publicationMenuButton'); await page.click('#publishButton'); await page.click('#acceptPublishScopeButton');
  await page.waitForFunction(() => !publishInProgress);
  const replacement = await page.evaluate(() => structuredClone(draft.jiraPublication));
  assert.equal(creates, oldCreates + 1);
  assert.notEqual(replacement.parts[0].commentId, beforeMissing.link.parts[0].commentId);
  assert.equal(replacement.firstPublishedAt, replacement.lastPublishedAt);
  assert.notEqual(replacement.firstPublishedAt, beforeMissing.link.firstPublishedAt);
  assert.doesNotMatch(await page.locator('#publicationInfo').innerText(), /Обновлён/);
  assert.equal(await page.evaluate(previous => writeJiraPublication(previous, null, previous), beforeMissing.link), false);
  assert.equal(await page.evaluate(() => draft.jiraPublication.parts[0].commentId), replacement.parts[0].commentId);
  await page.click('#publishCancelButton');
  await page.evaluate(() => {
    const row = draft.sections[0].rows[0];
    draft.remarks = [{ id: 'note', text: 'Текст обрезается', ref: 'row:' + row.id, state: 'new', severity: 'high' }];
    renderPublicationState();
  });
  const commentId = replacement.parts[0].commentId;
  for (const mode of ['remarks', 'both']) {
    await page.click('#publicationMenuButton');
    await page.click('#publishScopeAction');
    const picker = page.locator('#publishContent');
    if (mode === 'both') assert.equal(await picker.locator('input[value="remarks"]').isChecked(), true);
    await picker.locator('input[value="' + mode + '"] + span').click();
    if (mode === 'remarks') {
      assert.equal(await picker.locator('input[data-context]').isChecked(), true);
      await picker.locator('input[data-context]').uncheck();
    } else {
      assert.equal(await picker.locator('input[data-context]').isChecked(), false);
      await picker.locator('input[data-context]').check();
    }
    assert.equal(await page.locator('#publishStatusList').isVisible(), mode === 'both');
    if (process.env.QA_REPORT_SCREENSHOTS) await page.screenshot({ animations: 'disabled',
      path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'tracker-' + mode + '.png') });
    await page.click('#acceptPublishScopeButton');
    await page.waitForFunction(() => !publishInProgress);
    assert.match(comments.get(commentId), /Пункт чек-листа[\s\S]*Текст обрезается[\s\S]*Высокий[\s\S]*Новое/);
    assert.equal(comments.get(commentId).includes('Проверено на'), mode === 'both');
    if (mode === 'remarks') {
      assert.match(comments.get(commentId), /Пункт 1\.1/);
      assert.doesNotMatch(comments.get(commentId), /Endpoints/);
    }
    assert.deepEqual(await page.evaluate(() => draft.jiraPublication.remarkScope.ids), ['note']);
    assert.equal(await page.evaluate(() => draft.jiraPublication.remarkScope.mode), mode);
    assert.equal(await page.locator('#trackerPublication').getAttribute('data-state'), 'current');
    await page.click('#publishCancelButton');
  }
  await page.evaluate(() => openHistory());
  await page.getByRole('button', { name: /^Другие действия с отчётом/ }).first().click();
  await page.getByRole('menuitem', { name: 'Создать копию', exact: true }).first().click();
  await page.waitForFunction(() => draft.jiraPublication === null);
  assert.match(await page.locator('#publishButton').innerText(), /^(Указать задачу|Опубликовать в Jira)$/);
  assert.deepEqual(errors, []);
  console.log(`${corporate ? 'Corporate' : 'Public'} publication UI: create, update, new comment, persistence, history, copy, responsive layout, missing-comment reset and explicit replacement OK`);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); child?.kill();
  if (child) await new Promise(resolve => child.once('exit', resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
