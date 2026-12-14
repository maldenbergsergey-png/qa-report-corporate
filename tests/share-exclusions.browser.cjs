// Publish an isolated report and update its row exclusions through the real editor.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-share-exclusions-'));
let child, browser;
async function main() {
  const listener = http.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const secret = crypto.randomBytes(32).toString('hex');
  child = spawn(process.execPath, ['server.js'], { cwd: root, env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'development',
    AUTH_SECRET: secret, AUTH_SECRET_FILE: '', DEV_LOGIN_EMAIL: 'qa@example.com',
    DEV_LOGIN_PASSWORD: crypto.randomBytes(24).toString('hex'),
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
  browser = await chromium.launch({ headless: true, ...(process.env.QA_REPORT_CHROMIUM && { executablePath: process.env.QA_REPORT_CHROMIUM }) });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const standalone = process.env.QA_REPORT_TEST_PWA === '1';
  if (standalone) await context.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => query === '(display-mode: standalone)'
      ? { matches: true } : matchMedia(query);
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  if (fs.existsSync(path.join(root, 'auth.js'))) {
    const { createSessionToken } = require(path.join(root, 'auth'));
    await context.addCookies([{ name: 'query-port-session', value: createSessionToken('qa@example.com', { env: { AUTH_SECRET: secret } }), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  }
  let phase = 'corrections', failSnapshot = false, snapshotGate, rejectPublicationSize = false;
  const requests = [], publications = new Map(), snapshots = new Map(), errors = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/shared-reports/availability') return route.fulfill({ json: { ok: true, enabled: true, requiresPublishToken: false } });
    if (url.pathname === '/api/shared-reports/prepare') {
      if (rejectPublicationSize) return route.fulfill({ status: 413, contentType: 'text/html', body: 'Payload too large' });
      const body = route.request().postDataJSON();
      requests.push(body);
      const date = new Date(Date.UTC(2026, 10, 10, 9, requests.length)).toISOString();
      const previous = body.update && publications.get(body.update.id);
      if (previous) assert.equal(body.update.ownerToken, previous.ownerToken);
      const publication = previous ? { ...previous, updatedAt: date } : {
        id: crypto.randomBytes(16).toString('hex'), createdAt: date,
        ownerToken: crypto.randomBytes(32).toString('base64url'), replyToken: crypto.randomBytes(32).toString('base64url'),
      };
      publications.set(publication.id, publication);
      snapshots.set(publication.id, body.snapshot);
      return route.fulfill({ json: { ok: true, publication } });
    }
    if (/^\/api\/shared-reports\/[a-f0-9]{32}\/author$/.test(url.pathname)) return route.fulfill({ json: { ok: true, email: 'qa@example.test', phase, round: 1 } });
    if (route.request().method() === 'DELETE' && /^\/api\/shared-reports\/[a-f0-9]{32}$/.test(url.pathname)) {
      return route.fulfill({ json: { ok: true } });
    }
    if (/^\/api\/shared-reports\/[a-f0-9]{32}$/.test(url.pathname)) {
      if (failSnapshot) return route.fulfill({ status: 503, json: { ok: false } });
      await snapshotGate;
      const id = url.pathname.split('/').at(-1);
      const snapshot = snapshots.get(id);
      const related = new URL('/shared-report/' + id, origin);
      related.searchParams.set('related', '1');
      related.hash = publications.get(id).replyToken;
      const intro = {
        ...snapshot.intro,
        fragments: [...(snapshot.intro?.fragments || []), { type: 'link', href: related.href, text: 'Связанный отчёт' }],
      };
      return route.fulfill({ json: { ok: true, report: { ...snapshot, intro, canReply: true, answers: [] } } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page.waitForSelector('#settingsButton');
  await page.evaluate(() => {
    cloudHistoryEnabled = false;
    const columns = [{ id: 'check', title: 'Проверка' }];
    const row = (id, text, status = 'НЕ ОК') => ({ id, status, cells: { check: text } });
    const issueUrl = 'https://tracker.example.test/browse/QA-42';
    applyDraftLocally({ ...draft, draftId: crypto.randomUUID(), reportId: crypto.randomUUID(),
      issueUrl, taskInfo: { issueUrl, summary: 'Проверка публикации' }, intro: '', environment: 'STAGE', overallStatus: 'НЕ ОК', numberingMode: 'section', sections: [
      { id: 'ios', title: 'iOS', columns, rows: [
        { ...row('backend', '<p>Серверная проверка</p><figure class="cell-file" data-file-name="backend.log" data-mime-type="text/plain" data-data-url="data:text/plain;base64,bG9n">backend.log</figure>'),
          bugs: [{ key: 'QA-17', issueUrl: 'https://tracker.example.test/browse/QA-17' }] },
        row('ui', 'Проверка интерфейса', 'OK'), row('last', 'Последняя проверка', 'OK'),
      ] },
      { id: 'android', title: 'Android', columns, rows: [row('android-first', 'Проверка Android')] },
      { id: 'service', title: 'Служебный раздел', columns, rows: [row('service-first', 'Служебная проверка', 'ТРЕБУЕТ УТОЧНЕНИЯ')] },
    ] });
  });
  const open = async () => {
    await page.click('#publicationMenuButton');
    await page.click(await page.locator('#shareReportManageLink').isVisible() ? '#shareReportManageLink' : '#shareReportButton');
    await page.waitForFunction(() => shareReportContext?.enabled);
  };
  const submit = async () => {
    await page.click('#shareReportPublish');
    await page.waitForFunction(() => !shareReportBusy && !shareReport.Latest.hidden && shareReport.Error.hidden);
  };
  const checkClipboardText = async expected => {
    let actual;
    for (let attempt = 0; attempt < 20; attempt++) {
      actual = await page.evaluate(() => navigator.clipboard.readText());
      if (actual === expected) return;
      await page.waitForTimeout(50);
    }
    assert.equal(actual, expected);
  };
  const copyForJira = async (published, environment, status, color, summary, detail) => {
    const url = `${origin}/shared-report/${published.id}#${published.replyToken}`;
    const expected = `*Проверено на ${environment}*\n{color:${color}}*ТЕСТ — ${status}*{color}\n\n${summary}\n\n${detail}\n[Открыть отчёт|${url}]`;
    const preview = page.locator('#shareReportPreview');
    await preview.getByRole('link', { name: 'Открыть отчёт' }).waitFor();
    assert.equal(await preview.locator('a').getAttribute('href'), url);
    assert.equal(await preview.locator('strong').first().textContent(), `Проверено на ${environment}`);
    assert.doesNotMatch(await preview.innerText(), /QA-42|Проверка публикации/);
    assert.ok((await preview.innerText()).includes(`ТЕСТ — ${status}`));
    assert.ok((await preview.innerText()).includes(summary));
    assert.ok((await preview.innerText()).includes(detail));
    const copy = page.getByRole('button', { name: 'Копировать комментарий для отчёта', exact: true });
    assert.equal((await copy.innerText()).trim(), 'Копировать');
    await copy.click();
    await checkClipboardText(expected);
    const formatted = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const html = await (await item.getType('text/html')).text();
      const document = new DOMParser().parseFromString(html, 'text/html');
      const status = document.querySelector('span[style*="color"]');
      return { status: status.textContent, color: status.style.color, link: document.querySelector('a').href,
        blankLine: /<br\s*\/?><br\s*\/?>/.test(html), text: document.body.textContent };
    });
    const rgb = color.match(/[\da-f]{2}/g).map(part => parseInt(part, 16)).join(', ');
    assert.equal(formatted.status, `ТЕСТ — ${status}`);
    assert.equal(formatted.color, `rgb(${rgb})`);
    assert.equal(formatted.link, url);
    assert.equal(formatted.blankLine, true);
    assert.ok(formatted.text.startsWith(`Проверено на ${environment}`));
    assert.doesNotMatch(formatted.text, /QA-42|Проверка публикации/);
    assert.ok(formatted.text.includes(summary));
    assert.ok(formatted.text.includes(detail));
  };
  const exclude = (section, row) => page.locator(`#shareReportExclusionList input[data-section-id="${section}"][data-row-id="${row}"]`);
  const openReport = page.locator('#shareReportOpenLink');
  await page.click('#publicationMenuButton');
  assert.equal(await openReport.isVisible(), false);
  assert.equal(await openReport.getAttribute('href'), null);
  await page.click('#publicationMenuButton');
  await open();
  await page.click('#shareReportExclusionSummary');
  assert.match(await exclude('ios', 'backend').getAttribute('aria-label'), /1\. iOS · пункт 1\./);
  assert.match(await exclude('android', 'android-first').getAttribute('aria-label'), /2\. Android · пункт 1\./);
  await page.fill('#shareReportExclusionSearch', 'серверная');
  assert.equal(await page.locator('#shareReportExclusionList .exclusion-picker-row:visible').count(), 1);
  await exclude('ios', 'backend').check();
  await page.fill('#shareReportExclusionSearch', 'Служебный раздел');
  await exclude('service', 'service-first').check();
  await page.fill('#shareReportExclusionSearch', 'нет такого пункта');
  assert.equal(await page.locator('.exclusion-picker-empty').isVisible(), true);
  await page.fill('#shareReportExclusionSearch', '');
  await page.click('#applyShareExclusions');
  assert.equal(await page.locator('#shareReportExclusionBadge').textContent(), 'Исключено: 2');
  await page.locator('#shareReportStatuses input[value="НЕ ОК"]').check();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const fits = await page.locator('.share-report-dialog').evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth;
    });
    assert.equal(fits, true);
    await page.locator('#shareReportExclusions').evaluate(node => node.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: path.join(os.tmpdir(), path.basename(root) + '-exclusions-' + width + '.png') });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await submit();
  assert.equal(requests.length, 1);
  const first = requests[0].snapshot;
  assert.deepEqual(first.sections.map(section => [section.id, section.rows.map(row => [row.id, row.number])]), [
    ['ios', [['ui', '2.'], ['last', '3.']]], ['android', [['android-first', '1.']]],
  ]);
  assert.deepEqual(requests[0].files, []);
  assert.ok(!JSON.stringify(requests[0]).includes('backend.log'));
  assert.ok(!JSON.stringify(first).includes('QA-17'));
  const publication = [...publications.values()][0];
  await copyForJira(publication, 'STAGE', 'НЕ ОК', '#de350b',
    'Пункты: OK — 2 · НЕ ОК — 1', 'Пункты, требующие внимания, доступны по ссылке:');
  const dialog = page.locator('.share-report-dialog');
  assert.equal(await dialog.getByRole('heading', { name: 'Отчёт по ссылке', exact: true }).isVisible(), true);
  assert.equal(await dialog.getByRole('heading', { name: 'Комментарий для отчёта', exact: true }).isVisible(), true);
  const createdAt = dialog.locator('#shareReportCreatedAt');
  const updatedAt = dialog.locator('#shareReportUpdatedAt');
  assert.equal(await createdAt.getAttribute('datetime'), publication.createdAt);
  assert.match(await createdAt.locator('..').innerText(), /^Создан /);
  assert.equal(await updatedAt.isHidden(), true);
  const footer = page.locator('#shareReportFooter');
  assert.equal(await footer.locator('#shareReportOpen.button-primary').isVisible(), true);
  const publicationControls = dialog.locator('.modal-header .share-report-publication-controls');
  const revoke = publicationControls.getByRole('button', { name: 'Отозвать ссылку', exact: true });
  const footerActions = await footer.locator('button:visible, a:visible').allTextContents();
  assert.deepEqual(footerActions.map(label => label.trim()), ['Копировать ссылку', 'Открыть отчёт']);
  assert.equal(await revoke.isVisible(), true);
  assert.equal(await page.locator('#shareReportManage').isHidden(), true);
  await revoke.click();
  assert.equal(await page.getByRole('heading', { name: 'Отозвать ссылку?' }).isVisible(), true);
  await page.click('#cancelConfirmButton');
  assert.equal(await revoke.evaluate(button => button === document.activeElement), true);
  const author = dialog.locator('#shareReportMeta #shareReportAuthor');
  await author.filter({ hasText: 'Аккаунт публикации: qa@example.test' }).waitFor();
  assert.equal(await author.evaluate(node => {
    const authorStyle = getComputedStyle(node);
    const dateStyle = getComputedStyle(document.getElementById('shareReportCreatedAt'));
    return authorStyle.fontSize === dateStyle.fontSize && authorStyle.color === dateStyle.color;
  }), true);
  const update = publicationControls.locator('#shareReportUpdate');
  await dialog.getByRole('button', { name: 'Изменить состав публикации', exact: true }).waitFor();
  assert.equal(await footer.isVisible(), true);
  const stored = await page.evaluate(() => sharedPublications(draft.reportId)[0]);
  assert.deepEqual(stored.publishedPoints, first.sections.flatMap(section => section.rows.map(row => JSON.stringify([section.id, row.id]))));
  assert.deepEqual(stored.excludedRows, [{ sectionId: 'ios', rowId: 'backend' }, { sectionId: 'service', rowId: 'service-first' }]);
  assert.equal(await page.evaluate(() => draft.sections.reduce((n, section) => n + section.rows.length, 0)), 5);
  assert.equal(await page.evaluate(() => sharePublicationState(sharedPublications(draft.reportId)[0]).state), 'current');
  const publishedUrl = await page.locator('#shareReportOpen').getAttribute('href');
  const editorUrl = page.url();
  const openPublishedReport = async action => {
    let reportPage;
    if (standalone) {
      await Promise.all([page.waitForURL(publishedUrl), action.click()]);
      assert.deepEqual(context.pages(), [page]);
      reportPage = page;
    } else {
      [reportPage] = await Promise.all([context.waitForEvent('page'), action.click()]);
      reportPage.on('pageerror', error => errors.push(error.message));
      await reportPage.waitForURL(publishedUrl);
      assert.equal(page.url(), editorUrl);
      assert.equal(await reportPage.evaluate(() => window.opener), null);
      assert.equal(await reportPage.evaluate(() => document.referrer), '');
    }
    await reportPage.locator('#report').waitFor();
    return reportPage;
  };
  const backToEditor = async reportPage => {
    if (!standalone) {
      await reportPage.close();
      return;
    }
    await page.goBack();
    await page.waitForURL(editorUrl);
    await page.waitForSelector('#settingsButton');
  };
  await backToEditor(await openPublishedReport(page.locator('#shareReportOpen')));
  if (await page.locator('#shareReportClose').isVisible()) await page.click('#shareReportClose');
  await page.click('#publicationMenuButton');
  assert.equal(await openReport.getAttribute('href'), publishedUrl);
  assert.equal(await page.locator('#linkPublication [data-publication-status]').textContent(), 'Нет изменений');
  assert.equal(await page.locator('#linkPublicationDetails').isVisible(), false);
  assert.equal(await page.locator('#shareReportButton').isVisible(), false);
  assert.deepEqual(await page.locator('#linkPublication [role="menuitem"]:visible').allTextContents(),
    ['Изменить состав публикации', 'Создать новую публикацию', 'Скопировать ссылку', 'Управлять ссылкой', 'Открыть отчёт']);
  assert.equal(await page.locator('#shareReportPublicationDates time').getAttribute('datetime'), publication.createdAt);
  await page.click('#shareReportCopyLink');
  await checkClipboardText(publishedUrl);
  await page.click('#publicationMenuButton');
  const reportPage = await openPublishedReport(openReport);
  await reportPage.setViewportSize({ width: 1440, height: 900 });
  await reportPage.locator('#report-filter summary').click();
  await reportPage.click('#report-filter-reset');
  assert.equal(await reportPage.locator('#report-count').textContent(), '3 из 3');
  const firstSection = reportPage.locator('#report-sections .report-section').first();
  const collapse = firstSection.getByRole('button', { name: 'Свернуть раздел' });
  assert.equal(await firstSection.locator('h2 button').count(), 1);
  await collapse.press('Enter');
  assert.equal(await firstSection.locator('h2 button').getAttribute('aria-expanded'), 'false');
  assert.equal(await firstSection.locator('table').isHidden(), true);
  assert.ok(await reportPage.locator('#report-sections .report-section').nth(1).locator('table').isVisible());
  await firstSection.getByRole('button', { name: 'Развернуть раздел' }).press('Space');
  assert.ok(await firstSection.locator('table').isVisible());
  assert.ok(!(await reportPage.locator('#report').textContent()).includes('Серверная проверка'));
  assert.ok(!(await reportPage.locator('#report').textContent()).includes('Служебная проверка'));
  const relatedReport = reportPage.getByRole('link', { name: 'Связанный отчёт' });
  const relatedUrl = await relatedReport.getAttribute('href');
  if (standalone) {
    await Promise.all([reportPage.waitForURL(relatedUrl), relatedReport.click()]);
    assert.deepEqual(context.pages(), [reportPage]);
    await reportPage.goBack();
    await reportPage.waitForURL(publishedUrl);
  } else {
    const [relatedPage] = await Promise.all([reportPage.waitForEvent('popup'), relatedReport.click()]);
    await relatedPage.waitForURL(relatedUrl);
    assert.equal(reportPage.url(), publishedUrl);
    assert.equal(await relatedPage.evaluate(() => window.opener), null);
    await relatedPage.close();
  }
  await reportPage.setViewportSize({ width: 1280, height: 900 });
  await backToEditor(reportPage);
  assert.equal(await page.locator('#publicationMenu').isVisible(), false);
  await page.click('#historyButton');
  await backToEditor(await openPublishedReport(page.locator('.history-publication-shared').getByRole('button', { name: 'Открыть', exact: true })));
  await page.reload();
  await page.waitForSelector('#settingsButton');
  await page.evaluate(() => {
    // Exclusions follow row IDs across section reordering and manual numbering.
    const next = copyDraftValue(draft);
    next.sections.reverse(); next.sections.find(section => section.id === 'ios').rows.reverse();
    ChecklistNumbering.setMode(next, 'manual');
    next.sections.find(section => section.id === 'ios').rows.find(row => row.id === 'backend').manualNumber = 'BE-7';
    applyDraftLocally(next);
  });
  await page.click('#publicationMenuButton');
  await page.click('#shareReportScopeAction');
  await page.waitForFunction(() => shareReportContext?.enabled);
  await page.click('#shareReportExclusionSummary');
  assert.equal(await exclude('ios', 'backend').isChecked(), true);
  assert.match(await exclude('ios', 'backend').getAttribute('aria-label'), /BE-7/);
  assert.equal(await exclude('service', 'service-first').isChecked(), true);
  assert.equal(await exclude('android', 'android-first').isChecked(), false);
  // Removing an exclusion brings back only that point; the same URL is updated.
  await exclude('service', 'service-first').uncheck();
  await page.click('#applyShareExclusions');
  await submit();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].update.id, publication.id);
  assert.equal(requests[1].update.nextRound, undefined);
  assert.equal(publications.size, 1);
  assert.ok(requests[1].snapshot.sections.some(section => section.id === 'service'));
  assert.ok(!JSON.stringify(requests[1].snapshot).includes('Серверная проверка'));
  assert.deepEqual(await page.locator('#shareReportPublicationDates time').evaluateAll(dates => dates.map(date => date.dateTime)),
    [publication.createdAt, publications.get(publication.id).updatedAt]);
  assert.equal(await dialog.getByRole('heading', { name: 'Отчёт по ссылке', exact: true }).isVisible(), true);
  assert.equal(await createdAt.getAttribute('datetime'), publication.createdAt);
  assert.equal(await updatedAt.getAttribute('datetime'), publications.get(publication.id).updatedAt);
  assert.match(await updatedAt.locator('..').innerText(), /^Обновлён /);
  await page.locator('#shareReportPreview a').waitFor();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width <= 390 ? 600 : 900 });
    const frame = await dialog.boundingBox();
    const actions = await footer.boundingBox();
    assert.ok(frame.x >= 0 && frame.x + frame.width <= width);
    assert.ok(actions.y + actions.height <= frame.y + frame.height + 1);
    const copyComment = await page.locator('#shareReportCopyJira').boundingBox();
    const previewHeading = await dialog.locator('#shareReportPreviewTitle').boundingBox();
    const updateBox = await update.boundingBox();
    const authorBox = await author.boundingBox();
    assert.ok(authorBox.y + authorBox.height <= updateBox.y);
    assert.ok(updateBox.y + updateBox.height <= previewHeading.y);
    assert.ok(updateBox.x >= frame.x && updateBox.x + updateBox.width <= frame.x + frame.width);
    const revokeBox = await revoke.boundingBox();
    assert.ok(revokeBox.x >= frame.x && revokeBox.x + revokeBox.width <= frame.x + frame.width);
    assert.ok(revokeBox.y + revokeBox.height <= previewHeading.y);
    if (width === 1280) {
      assert.ok(Math.abs(revokeBox.y - updateBox.y) < 1, JSON.stringify({ revokeBox, updateBox }));
      assert.ok(updateBox.x + updateBox.width < revokeBox.x);
    }
    assert.ok(copyComment.x > previewHeading.x);
    assert.ok(copyComment.y + copyComment.height <= actions.y);
    await dialog.screenshot({ path: path.join(os.tmpdir(), path.basename(root) + '-published-result-' + width + '.png') });
  }
  await update.click();
  // Empty publication is rejected without sending a request or changing the draft.
  await page.click('#shareReportExclusionSummary');
  await page.getByRole('button', { name: 'Исключить найденные', exact: true }).click();
  await page.click('#applyShareExclusions');
  assert.equal(await page.locator('#shareReportPublish').isEnabled(), false);
  assert.equal(requests.length, 2);
  await page.click('#shareReportExclusionReset');
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 0);
  await submit();
  assert.equal(requests[2].snapshot.sections.flatMap(section => section.rows).length, 5);
  assert.equal(requests[2].files.length, 1);
  assert.deepEqual(await page.evaluate(() => sharedPublications(draft.reportId)[0].excludedRows), []);
  await page.click('#shareReportClose');
  await page.evaluate(() => applyDraftLocally({ ...draft, environment: 'DEV', overallStatus: 'OK' }));
  await page.click('#publicationMenuButton');
  await page.click('#shareReportNewLink');
  await page.waitForFunction(() => shareReportContext?.enabled);
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 0);
  await page.click('#shareReportExclusionSummary');
  await exclude('android', 'android-first').check();
  await page.click('#applyShareExclusions');
  await submit();
  assert.equal(publications.size, 2);
  assert.deepEqual(await page.evaluate(() => sharedPublications(draft.reportId)[0].excludedRows), [{ sectionId: 'android', rowId: 'android-first' }]);
  const current = [...publications.values()].at(-1);
  await copyForJira(current, 'DEV', 'OK', '#14892c',
    'Пункты: OK — 2 · НЕ ОК — 1 · ТРЕБУЕТ УТОЧНЕНИЯ — 1', 'Подробности проверки — в отчёте по ссылке ниже:');
  failSnapshot = true;
  await page.selectOption('#shareReportLinkSelect', publication.id);
  await page.locator('#shareReportRetryPreview').waitFor();
  assert.equal(await page.locator('#shareReportPreview a').count(), 0);
  const priorSnapshot = snapshots.get(publication.id);
  const fallbackTitle = 'Проверка <ссылки> и вложений';
  snapshots.set(publication.id, { ...priorSnapshot, title: fallbackTitle, environment: '', overallStatus: '' });
  let releaseSnapshot;
  failSnapshot = false;
  snapshotGate = new Promise(resolve => { releaseSnapshot = resolve; });
  await page.click('#shareReportRetryPreview');
  assert.equal(await page.locator('#shareReportCopyJira').isDisabled(), true);
  const preview = page.locator('#shareReportPreview');
  const loadingHeight = (await preview.boundingBox()).height;
  releaseSnapshot();
  await preview.locator('a').waitFor();
  assert.ok((await preview.boundingBox()).height > loadingHeight, 'The preview follows the size of its content');
  assert.deepEqual(await preview.locator('strong').allTextContents(), [fallbackTitle]);
  await page.click('#shareReportCopyJira');
  await checkClipboardText(`*${fallbackTitle}*\n\nПункты: OK — 2 · НЕ ОК — 2 · ТРЕБУЕТ УТОЧНЕНИЯ — 1\n\nПодробности проверки — в отчёте по ссылке ниже:\n[Открыть отчёт|${publishedUrl}]`);
  const fallbackHtml = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const html = await (await item.getType('text/html')).text();
    const document = new DOMParser().parseFromString(html, 'text/html');
    return document.querySelector('p > strong')?.textContent;
  });
  assert.equal(fallbackHtml, fallbackTitle);
  snapshots.set(publication.id, priorSnapshot);
  await page.selectOption('#shareReportLinkSelect', current.id);
  await page.selectOption('#shareReportLinkSelect', publication.id);
  const comments = await page.evaluate(url => {
    const source = { environment: 'STAGE', overallStatus: 'OK', workflow: { phase: 'retest' }, sections: [], intro: '' };
    return {
      standard: generateMarkup({ source, forPublication: true }),
      shared: sharedJiraComment(source, url).wiki,
      withoutOverall: sharedJiraComment({ ...source, overallStatus: '' }, url).wiki,
      legacyStatuses: sharedJiraComment({ ...source, sections: [{ rows: [
        { status: 'НЕ OK' }, { status: 'ОК' }, { status: '' }, { status: 'НЕ ПРОВЕРЕНО' },
      ] }] }, url).wiki,
    };
  }, publishedUrl);
  assert.equal(comments.shared.split('\n\n')[0], comments.standard);
  assert.match(comments.shared, /ТЕСТ — OK/);
  assert.doesNotMatch(comments.shared, /Пункты:/);
  assert.equal(comments.legacyStatuses.split('\n\n')[1],
    'Пункты: OK — 1 · НЕ ОК — 1 · НЕ ПРОВЕРЕНО — 1 · Статус не указан — 1');
  assert.equal(comments.withoutOverall.split('\n\n')[0], '*Проверено на STAGE*');
  assert.doesNotMatch(await dialog.locator('#shareReportMeta').innerText(), /На доработке|Ретест/);
  await copyForJira(publication, 'STAGE', 'НЕ ОК', '#de350b',
    'Пункты: OK — 2 · НЕ ОК — 2 · ТРЕБУЕТ УТОЧНЕНИЯ — 1', 'Пункты, требующие внимания, доступны по ссылке:');
  await page.click('#shareReportCopy');
  await checkClipboardText(`${origin}/shared-report/${publication.id}#${publication.replyToken}`);
  await update.click();
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 0);
  await page.click('#shareReportCancelUpdate');
  assert.equal(await update.evaluate(button => button === document.activeElement), true);
  await page.click('#shareReportClose');
  // Compare changes only in published points, using exactly the same exclusion scope.
  const changes = await page.evaluate(() => {
    const scope = { includeImages: true, includeFiles: true, excludedRows: [{ sectionId: 'ios', rowId: 'backend' }] };
    const before = sharedContentSnapshot(draft, sharedSnapshotOptions(draft, scope));
    const next = copyDraftValue(draft);
    const ios = next.sections.find(section => section.id === 'ios');
    ios.rows.find(row => row.id === 'backend').cells.check = 'Новая серверная ошибка';
    const hidden = sharedContentSnapshot(next, sharedSnapshotOptions(next, scope));
    ios.rows.find(row => row.id === 'ui').cells.check = 'Новая ошибка интерфейса';
    const visible = sharedContentSnapshot(next, sharedSnapshotOptions(next, scope));
    return { hidden: QaReportJiraPublication.contentChanges(before, hidden), visible: QaReportJiraPublication.contentChanges(before, visible) };
  });
  assert.deepEqual(changes.hidden, []);
  assert.ok(changes.visible.length > 0);
  await page.click('#publicationMenuButton');
  assert.equal(await openReport.getAttribute('href'), `${origin}/shared-report/${current.id}#${current.replyToken}`);
  phase = 'finished';
  await page.click('#shareReportManageLink');
  await page.getByRole('button', { name: 'Отправить на новую доработку' }).click();
  assert.equal(await page.locator('#shareReportPublish').textContent(), 'Начать доработку 2');
  // A replacement of an interrupted update must announce the same round it will submit.
  await page.evaluate(() => editSharedSnapshot('replacement'));
  assert.equal(await page.locator('#shareReportPublish').textContent(), 'Начать доработку 2');
  await submit();
  assert.equal(requests.at(-1).update.nextRound, 2);
  assert.equal(requests.at(-1).update.round, 1);
  for (const link of [current, publication]) {
    await revoke.click();
    await page.click('#acceptConfirmButton');
    await page.waitForFunction(id => !shareReportBusy && !sharedPublications(draft.reportId).some(value => value.id === id), link.id);
    assert.equal(await openReport.getAttribute('href'), link === current ? publishedUrl : null);
  }
  await page.click('#shareReportClose');
  await page.click('#publicationMenuButton');
  assert.equal(await openReport.isVisible(), false);
  const attachmentPath = '/api/storage/object/pause-attachment-test';
  const attachmentUrl = origin + attachmentPath;
  const { promise: attachmentGate, resolve: releaseAttachment } = Promise.withResolvers();
  await page.route(attachmentUrl, async route => {
    await attachmentGate;
    await route.fulfill({ contentType: 'text/plain', body: 'attachment' });
  });
  const attachmentStarted = page.waitForRequest(attachmentUrl);
  const attachmentFinished = page.evaluate(async url => {
    const operation = new AbortController();
    window.stopTestPublication = () => operation.abort();
    try {
      await reportAttachmentLoader(operation.signal)({ url, type: 'text/plain' });
      return 'completed';
    } catch (error) {
      return error.name;
    } finally {
      delete window.stopTestPublication;
    }
  }, attachmentUrl);
  try {
    await attachmentStarted;
    const aborted = page.waitForEvent('requestfailed', { predicate: request => request.url() === attachmentUrl, timeout: 3000 });
    await page.evaluate(() => window.stopTestPublication());
    await aborted;
    assert.equal(await attachmentFinished, 'AbortError');
  } finally {
    releaseAttachment();
  }
  rejectPublicationSize = true;
  await page.click('#shareReportButton');
  await page.waitForFunction(() => shareReportContext?.enabled);
  await page.click('#shareReportPublish');
  await page.locator('#shareReportError').waitFor();
  assert.match(await page.locator('#shareReportError').innerText(), /меньшим объёмом вложений/);
  rejectPublicationSize = false;
  await page.click('#shareReportClose');
  phase = 'corrections';
  const source = await page.evaluate(() => {
    applyDraftLocally({ ...draft, reportId: crypto.randomUUID(), draftId: crypto.randomUUID(), publicId: createPublicId(),
      intro: 'Личный текст', sections: [{ id: 's', title: 'Раздел', columns: [{ id: 'check', title: 'Проверка' }],
        rows: [{ id: 'r', status: 'НЕ ОК', cells: { check: 'Вход по коду' } }] }],
      remarks: [{ id: 'note', text: 'Обрезка текста', ref: 'row:r', state: 'new' },
        { id: 'closed', text: 'Закрытая ошибка', state: 'closed' }] });
    return draft.publicId;
  });
  await open();
  const selectMode = mode => page.locator('#shareContent input[value="' + mode + '"] + span').click();
  await selectMode('remarks');
  await submit();
  const firstNotes = requests.at(-1);
  assert.equal(firstNotes.reportId, source);
  assert.equal(firstNotes.snapshot.publicationKind, 'remarks');
  assert.doesNotMatch(JSON.stringify(firstNotes.snapshot), /Личный текст|Вход по коду|Закрытая ошибка/);
  const linkId = await page.evaluate(() => sharedPublications(draft.reportId)[0].id);
  await page.click('#shareReportClose');
  await open();
  await page.click('#shareReportUpdate');
  const modes = page.locator('#shareContent .rm-scope-modes');
  const selectedMode = modes.locator('input:checked');
  assert.equal(await selectedMode.inputValue(), 'remarks');
  const viewport = page.viewportSize();
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.mouse.move(1, 1);
  const modeLayout = () => modes.evaluate(async group => {
    const strip = group.querySelector('.ui-mode-switch');
    const tabs = [...strip.querySelectorAll('.ui-mode-option')];
    const active = strip.querySelector('input:checked + span');
    await Promise.all(strip.getAnimations({ subtree: true }).map(animation => animation.finished));
    const indicator = getComputedStyle(strip, '::before');
    const padding = getComputedStyle(strip).paddingLeft;
    return {
      separated: group.querySelector('legend').getBoundingClientRect().bottom < strip.getBoundingClientRect().top,
      aligned: tabs.every(tab => tab.getBoundingClientRect().top === tabs[0].getBoundingClientRect().top &&
        tab.offsetHeight === tabs[0].offsetHeight),
      fits: strip.scrollWidth <= strip.clientWidth && tabs.every(tab => tab.scrollWidth <= tab.clientWidth),
      marked: Math.abs(parseFloat(indicator.width) - active.offsetWidth) < 1 &&
        Math.abs(parseFloat(indicator.left) + parseFloat(padding) - active.parentElement.offsetLeft) < 1,
      insets: [indicator.top, indicator.bottom, padding],
    };
  });
  for (const [width, color] of [[1280, 'graphite'], [375, 'light'], [320, 'dark']]) {
    await page.setViewportSize({ width, height: 860 });
    await page.evaluate(color => { document.documentElement.dataset.theme = color; }, color);
    if (process.env.QA_REPORT_SCREENSHOTS) await page.locator('.share-report-dialog').screenshot({
      animations: 'disabled', path: path.join(process.env.QA_REPORT_SCREENSHOTS, path.basename(root) + '-scope-' + color + '.png'),
    });
    assert.deepEqual(await modeLayout(), { separated: true, aligned: true, fits: true, marked: true, insets: ['3px', '3px', '3px'] }, 'Mode control at ' + width);
  }
  await page.setViewportSize(viewport);
  await page.evaluate(color => { document.documentElement.dataset.theme = color; }, theme);
  await selectedMode.press('ArrowLeft');
  assert.equal(await selectedMode.inputValue(), 'checklist');
  assert.equal(await selectedMode.evaluate(input => getComputedStyle(input.nextElementSibling).outlineStyle), 'solid');
  assert.ok((await modeLayout()).marked);
  await selectMode('both');
  assert.ok((await modeLayout()).marked);
  await page.locator('#shareContent input[data-context]').check();
  await submit();
  const combined = requests.at(-1);
  assert.equal(combined.update.id, linkId);
  assert.equal(combined.snapshot.referenceSections[0].rows[0].id, 'r');
  assert.equal(combined.snapshot.sections[0].rows[0].ref, 'row:r');
  assert.deepEqual(combined.snapshot.sections[0].rows.map(row => row.id), ['rm-note']);
  await page.click('#shareReportClose');
  phase = 'retest';
  await open();
  await page.getByRole('button', { name: 'Добавить замечания в ретест' }).click();
  assert.equal(await page.locator('#shareContent input[value="note"]').isDisabled(), true);
  assert.equal(await page.locator('#shareReportPublish').isDisabled(), true);
  assert.equal(await page.locator('#shareContent .rm-scope-modes').isVisible(), false);
  await page.locator('#shareContent input[value="closed"]').check();
  await submit();
  assert.equal(requests.at(-1).update.additionsOnly, true);
  assert.equal(requests.at(-1).snapshot.sections[0].rows.length, 2);
  await page.click('#shareReportClose');
  // Enter through the normal editor route so the author, source and round are all checked.
  await page.evaluate(() => saveDraft());
  const finished = { ...requests.at(-1).snapshot, id: linkId, answers: [], canReply: false, workflow: {
    phase: 'finished', author: true, publicId: source, editorPath: '/report/' + source, round: 1, rounds: [1],
    finishedAt: new Date().toISOString(), required: [['qa-remarks', 'rm-note']],
    results: [{ sectionId: 'qa-remarks', rowId: 'rm-note', status: 'OK', comment: 'Исправлено' }],
  } };
  await page.route(origin + '/api/shared-reports/account', route => route.fulfill({ json: {} }));
  await page.route(origin + '/api/shared-reports/' + linkId, route => route.fulfill({ json: { ok: true, report: finished } }));
  const transfer = async () => {
    await page.evaluate(data => sessionStorage.setItem('qa-retest-transfer', JSON.stringify(data)),
      { id: linkId, token: publications.get(linkId).replyToken, round: 1 });
    await page.goto(origin + '/report/from-link?source=' + source + '&retest=' + linkId);
    await page.getByRole('button', { name: 'Перенести выбранные' }).waitFor();
  };
  await transfer();
  await page.click('#cancelConfirmButton');
  assert.equal(await page.evaluate(() => draft.remarks[0].state), 'new');
  await transfer();
  await page.click('#acceptConfirmButton');
  await page.waitForFunction(() => draft.remarks[0].state === 'closed');
  await page.evaluate(() => draftWriteQueue);
  await page.goto(origin + '/report/' + source);
  await page.waitForFunction(() => editorReadyForPwaUpdate);
  assert.deepEqual(await page.evaluate(() => [draft.remarks[0].state, draft.remarks[0].retests[0].comment,
    draft.sections[0].rows[0].status]), ['closed', 'Исправлено', 'НЕ ОК']);
  assert.equal(await page.evaluate(report => QaRemarks.retestPlan(draft, report, report.workflow.results).changes.length, finished), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: publication navigation in ' + (standalone ? 'the PWA window' : 'a new browser tab') + ' and publication scope regressions');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
  fs.rmSync(temp, { recursive: true, force: true });
});
