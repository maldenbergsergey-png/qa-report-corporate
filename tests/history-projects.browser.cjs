// History loading regression. All data is synthetic and external requests are blocked.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-history-projects-'));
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
    QA_STORAGE_ACCESS_KEY: '', QA_STORAGE_SECRET_KEY: '',
    QA_STORAGE_ACCESS_KEY_FILE: '', QA_STORAGE_SECRET_KEY_FILE: '',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; if (log.includes('QA Report:')) resolve(); });
    child.stderr.on('data', chunk => fs.appendFileSync(path.join(temp, 'server.log'), chunk));
    child.once('exit', code => reject(Error(`Server exited: ${code}`)));
    setTimeout(() => reject(Error('Server startup timeout')), 10000).unref();
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
  if (corporate) {
    const { createSessionToken } = require(path.join(root, 'auth'));
    await context.addCookies([{ name: 'query-port-session', value: createSessionToken('qa@example.com', { env: { AUTH_SECRET: secret } }), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  }
  const page = await context.newPage();
  async function chooseFilter(id, value) {
    await page.click(`#${id}Button`);
    await page.locator(`.history-filter-popover:popover-open button[data-value="${value}"]`).click();
    await page.locator('.history-filter-popover:visible').first().waitFor({ state: 'hidden' });
  }
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page.waitForSelector('.cell-editor');
  // Use real IndexedDB for existing reports and synthetic cloud metadata.
  const seed = async () => page.evaluate(async () => {
    await clearReportHistory();
    const keys = ['SHOP-1', 'shop-2', 'APP-3', ''];
    const reports = keys.map((key, index) => {
      const document = normalizeDraft({ ...clone(DEFAULT_DRAFT),
        reportId: `fixture-${index}`, draftId: `draft-${index}`, publicId: `abc000${index + 1}`,
        issueUrl: index === 1 ? `https://tasks.example.test/browse/${key}` : key,
        releaseVersion: ['2.10', ' 2.1 ', '2.1', 'none'][index],
        environment: 'STAGE', updatedAt: '2026-10-08T09:00:00.000Z',
      });
      return { id: document.reportId, publicId: document.publicId, document,
        issueKey: key.toUpperCase(), issueUrl: document.issueUrl,
        title: key || 'Без задачи', historyComment: index === 1 ? 'Ретест оплаты' : '',
        updatedAt: document.updatedAt };
    });
    await dbTransaction('readwrite', store => reports.forEach(report => store.put(report)));
    applyDraftLocally(reports[0].document);
    window.cloudFixture = [{ id: 'cloud', publicId: 'abc0005', issueKey: 'CLOUD-5',
      title: 'Облачный чек-лист', updatedAt: '2026-10-08T08:00:00.000Z', source: 'server' }];
    await dbTransaction('readwrite', store => store.put({ ...window.cloudFixture[0],
      document: normalizeDraft({ ...clone(DEFAULT_DRAFT), reportId: 'cloud', publicId: 'abc0005', issueUrl: 'CLOUD-5' }),
    }));
  });
  const useCloud = async () => page.evaluate(() => {
    getServerReports = async () => [{ id: 'cloud', publicId: 'abc0005', issueKey: 'CLOUD-5',
      title: 'Облачный чек-лист', updatedAt: '2026-10-08T08:00:00.000Z', source: 'server' }];
  });
  const openProjects = async () => {
    await page.click('#settingsButton');
    await page.click('[data-settings-section="projects"]');
    await page.waitForSelector('[data-project-key="SHOP"]');
  };
  const openHistory = async () => {
    await page.click('#historyButton');
    await page.waitForSelector('.history-note-edit');
  };
  const screenshot = async name => {
    if (!process.env.QA_REPORT_SCREENSHOTS) return;
    fs.mkdirSync(process.env.QA_REPORT_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, `${name}.png`) });
  };
  const controlsFit = selector => page.locator(selector).evaluate(async modal => {
    await Promise.allSettled(modal.getAnimations().map(animation => animation.finished));
    const bounds = modal.getBoundingClientRect();
    return modal.scrollWidth <= modal.clientWidth && [...modal.querySelectorAll('input, select, button, .history-item')]
      .filter(node => node.getBoundingClientRect().width > 0).every(node => {
        // On mobile the navigation is a horizontally scrollable tab strip.
        const nav = node.closest('.settings-sidebar');
        const scrollable = nav && getComputedStyle(nav).overflowX === 'auto';
        const initial = nav?.scrollLeft;
        if (scrollable) node.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' });
        const rect = node.getBoundingClientRect();
        const area = scrollable ? nav.getBoundingClientRect() : bounds;
        if (scrollable) nav.scrollLeft = initial;
        return rect.left >= Math.max(bounds.left, area.left) - 1 && rect.right <= Math.min(bounds.right, area.right) + 1;
      });
  });
  await seed();
  const oldDocument = await page.evaluate(async () => JSON.stringify((await getReportRecord('fixture-1')).document));
  await openHistory();
  assert.equal(await page.locator('.history-item').count(), 5);
  assert.equal(await page.locator('#historyProjectFilter').isHidden(), true);
  assert.equal(await page.locator('#historyProjectFilterButton .ui-select-chevron use').getAttribute('href'), '#icon-chevron-down');
  assert.deepEqual(await page.locator('#historyProjectFilter option').evaluateAll(options => options.map(option => option.value)), ['', 'APP', 'CLOUD', 'SHOP', 'none']);
  assert.equal(await page.locator('.history-project-label').filter({ hasText: /^SHOP$/ }).count(), 2);
  await chooseFilter('historyProjectFilter', 'SHOP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  await page.fill('#historySearch', 'оплаты');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 1);
  assert.equal(await page.locator('.history-item h3').innerText(), 'SHOP-2');
  // Preserve a pending comment before switching projects.
  await page.locator('.history-note-edit').click();
  await page.locator('.history-comment-field').fill('Ретест оплаты — сохранён');
  await chooseFilter('historyProjectFilter', 'APP');
  await page.waitForSelector('.history-empty');
  await page.fill('#historySearch', '');
  await page.waitForSelector('.history-note-edit');
  assert.equal(await page.locator('.history-item h3').innerText(), 'APP-3');
  await chooseFilter('historyProjectFilter', 'none');
  await page.waitForFunction(() => document.querySelector('.history-item h3')?.textContent === 'Без задачи');
  await chooseFilter('historyProjectFilter', '');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 5);
  await page.click('#closeHistoryButton');

  await openProjects();
  assert.deepEqual(await page.locator('#projectSettingsList code').allTextContents(), ['APP', 'CLOUD', 'SHOP']);
  const name = 'Магазин <товары> "главный"';
  await page.fill('[data-project-key="SHOP"]', name);
  await page.fill('[data-project-key="APP"]', 'Application');
  await page.fill('[data-project-key="CLOUD"]', 'Cloud');
  await page.fill('[data-project-color-key="SHOP"]', '#oops');
  await page.click('#saveJiraSettingsButton');
  assert.equal(await page.locator('#saveJiraSettingsButton').getAttribute('class').then(value => value.includes('is-saved')), false);
  assert.equal(await page.locator('[data-project-color-key="SHOP"]').getAttribute('aria-invalid'), 'true');
  assert.equal(await page.evaluate(() => localStorage.getItem('qa-report-project-colors-v1')), null);
  await page.fill('[data-project-color-key="SHOP"]', 'E5484D');
  assert.equal(await page.inputValue('[data-project-color-picker="SHOP"]'), '#e5484d');
  await page.locator('[data-project-color-picker="APP"]').evaluate(input => {
    input.value = '#235bbb'; input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.inputValue('[data-project-color-key="APP"]'), '#235bbb');
  await page.click('#saveJiraSettingsButton');
  assert.equal(await page.locator('.settings-save-label').innerText(), 'Сохранено');
  await screenshot('projects-settings');
  await page.click('#closeJiraSettingsButton');
  await openHistory();
  assert.equal(await page.locator('.history-project-label').filter({ hasText: name }).count(), 2);
  assert.equal(await page.locator('.history-project-label').filter({ hasText: name }).first().evaluate(node => node.style.getPropertyValue('--project-color')), '#e5484d');
  assert.equal(await page.locator('.history-project-label').filter({ hasText: name }).first().evaluate(node => getComputedStyle(node, '::before').backgroundColor), 'rgb(229, 72, 77)');
  assert.equal(await page.locator('#historyProjectFilter option[value="SHOP"]').innerText(), name);
  await page.fill('#historySearch', 'магазин');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  assert.match(await page.locator('#historyUsage').innerText(), /Показано: 2 из 5/);
  assert.equal(await page.locator('.history-project-label img').count(), 0);
  await page.fill('#historySearch', '');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 5);
  for (const theme of ['light', 'graphite', 'dark']) {
    await page.evaluate(value => applyTheme(value), theme);
    assert.equal(await controlsFit('.history-modal'), true, theme);
    await screenshot(`${theme}-projects-history`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await controlsFit('.history-modal'), true, 'mobile history');
  assert.equal(await page.locator('#historyList').evaluate(node => node.scrollWidth <= node.clientWidth), true);
  await screenshot('mobile-projects-history');
  await page.click('#closeHistoryButton');
  await openProjects();
  assert.equal(await controlsFit('.settings-modal'), true, 'mobile projects');
  await screenshot('mobile-projects-settings');
  // Switching settings sections keeps unsaved edits; closing discards them.
  await page.fill('[data-project-key="SHOP"]', 'Несохранённое');
  await page.fill('[data-project-color-key="SHOP"]', '#fff');
  await page.click('[data-settings-section="columns"]');
  await page.click('[data-settings-section="projects"]');
  assert.equal(await page.inputValue('[data-project-key="SHOP"]'), 'Несохранённое');
  await page.click('#closeJiraSettingsButton');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.reload();
  await page.waitForSelector('.cell-editor');
  await useCloud();
  await openProjects();
  assert.equal(await page.inputValue('[data-project-key="SHOP"]'), name);
  assert.equal(await page.inputValue('[data-project-color-key="SHOP"]'), '#e5484d');
  assert.equal(await page.inputValue('[data-project-color-key="APP"]'), '#235bbb');
  await page.locator('[data-project-row="SHOP"] [data-reset-project-color]').click();
  assert.equal(await page.inputValue('[data-project-color-key="SHOP"]'), '');
  await page.fill('[data-project-key="SHOP"]', '');
  await page.click('#saveJiraSettingsButton');
  await page.click('#closeJiraSettingsButton');
  await openHistory();
  assert.equal(await page.locator('.history-project-label').filter({ hasText: /^SHOP$/ }).count(), 2);
  assert.equal(await page.locator('.history-project-label').filter({ hasText: /^SHOP$/ }).first().getAttribute('style'), null);
  assert.equal(await page.evaluate(async () => (await getReportRecord('fixture-1')).historyComment), 'Ретест оплаты — сохранён');
  assert.equal(await page.evaluate(async () => JSON.stringify((await getReportRecord('fixture-1')).document)), oldDocument);
  await chooseFilter('historyProjectFilter', 'SHOP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  await page.click('#closeHistoryButton');
  await openHistory();
  // Parent choices are unique and searchable. Project changes clear a narrower parent.
  await chooseFilter('historyProjectFilter', '');
  await page.evaluate(async () => {
    const report = await getReportRecord('fixture-1');
    report.document.taskInfo = { issueUrl: report.document.issueUrl, summary: 'Оплата заказа с длинным названием задачи, которое должно целиком поместиться в карточке на узком экране',
      parent: { issueUrl: 'https://tasks.example.test/browse/SHOP-100', summary: 'Оформление заказа' } };
    const appReport = await getReportRecord('fixture-2');
    appReport.document.issueUrl = 'https://tasks.example.test/browse/APP-3';
    appReport.document.taskInfo = { issueUrl: appReport.document.issueUrl,
      parent: { issueUrl: 'https://tasks.example.test/browse/APP-100' } };
    await dbTransaction('readwrite', store => { store.put(report); store.put(appReport); });
    await renderHistoryList();
  });
  await chooseFilter('historyProjectFilter', 'APP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 1);
  assert.equal(await page.locator('#historyParentFilter option[value="none"]').count(), 0);
  await chooseFilter('historyProjectFilter', '');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 5);
  await page.click('#historyParentFilterButton');
  assert.equal(await page.locator('.history-filter-popover:popover-open button').filter({ hasText: /^Без родительской задачи$/ }).count(), 1);
  await page.locator('.history-filter-popover:popover-open button[data-value="none"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 3);
  assert.match(await page.locator('#historyUsage').innerText(), /Показано: 3 из 5/);
  await page.click('#historyResetFilters');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 5);
  assert.equal(await page.inputValue('#historyParentFilter'), '');
  assert.equal(await page.locator('#historyResetFilters').isDisabled(), true);
  for (const width of [320, 390, 1600]) {
    await page.setViewportSize({ width, height: 1000 });
    const title = page.locator('.history-task-title').filter({ hasText: /^Оплата заказа/ });
    assert.equal(await title.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).whiteSpace === 'normal'), true);
    await page.click('#historyParentFilterButton');
    assert.equal(await page.locator('.history-filter-popover:popover-open').evaluate(panel => {
      const rect = panel.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && panel.scrollWidth <= panel.clientWidth;
    }), true);
    await screenshot(`${width}-parent-filter`);
    await page.keyboard.press('Escape');
  }
  await page.click('#historyParentFilterButton');
  await page.locator('.history-filter-popover:popover-open input').fill('Оформление');
  assert.equal(await page.locator('.history-filter-popover:popover-open button').count(), 1);
  await page.locator('.history-filter-popover:popover-open button').click();
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 1);
  assert.equal(await page.locator('.history-item h3').innerText(), 'SHOP-2');
  const releaseTrigger = page.locator('#historyReleaseFilterButton');
  const parentTrigger = page.locator('#historyParentFilterButton');
  assert.equal((await releaseTrigger.boundingBox()).y, (await parentTrigger.boundingBox()).y);
  assert.deepEqual(await page.locator('#historyReleaseFilter option').evaluateAll(options => options.map(option => option.value)),
    ['', 'none', 'release:2.1', 'release:2.10', 'release:none']);
  await releaseTrigger.click();
  await page.locator('.history-filter-popover:popover-open input').fill('2.1');
  await page.locator('.history-filter-popover:popover-open button[data-value="release:2.10"]').click();
  await page.waitForSelector('.history-empty');
  await chooseFilter('historyReleaseFilter', 'release:2.1');
  await page.waitForSelector('.history-item');
  assert.equal(await page.locator('.history-item h3').innerText(), 'SHOP-2');
  assert.match(await page.locator('#historyUsage').innerText(), /Показано: 1 из 5/);
  await page.locator('#historyLoadReleaseTasks').waitFor();
  await page.setViewportSize({ width: 390, height: 1000 });
  assert.equal(await controlsFit('.history-modal'), true, 'mobile history with both task load actions');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await chooseFilter('historyParentFilter', '');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  await chooseFilter('historyReleaseFilter', 'none');
  await page.waitForFunction(() => document.querySelector('.history-item h3')?.textContent === 'CLOUD-5');
  await chooseFilter('historyReleaseFilter', 'release:none');
  await page.waitForFunction(() => document.querySelector('.history-item h3')?.textContent === 'Без задачи');
  await chooseFilter('historyProjectFilter', 'SHOP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  assert.equal(await page.inputValue('#historyReleaseFilter'), '');
  assert.deepEqual(await page.locator('#historyReleaseFilter option').evaluateAll(options => options.map(option => option.value)),
    ['', 'release:2.1', 'release:2.10']);
  await chooseFilter('historyReleaseFilter', 'release:2.1');
  await chooseFilter('historyParentFilter', 'https://tasks.example.test/browse/SHOP-100');
  await page.fill('#historySearch', 'оплата');
  await chooseFilter('historySort', 'created');
  await page.click('#historyResetFilters');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 5);
  assert.equal(await page.inputValue('#historyProjectFilter'), '');
  assert.equal(await page.inputValue('#historyParentFilter'), '');
  assert.equal(await page.inputValue('#historySearch'), '');
  assert.equal(await page.inputValue('#historySort'), 'created');
  assert.equal(await page.locator('#historyProjectFilterButton').evaluate(node => node === document.activeElement), true);
  assert.equal(await page.inputValue('#historyReleaseFilter'), '');
  assert.equal(await releaseTrigger.innerText(), 'Все релизы');
  await chooseFilter('historySort', 'updated');
  await page.click('#historyParentFilterButton');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#historyModal').isVisible(), true);
  assert.equal(await page.locator('#historyParentFilterButton').evaluate(node => node === document.activeElement), true);
  await chooseFilter('historyParentFilter', 'https://tasks.example.test/browse/APP-100');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 1);
  await chooseFilter('historyProjectFilter', 'SHOP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  assert.equal(await page.inputValue('#historyParentFilter'), '');
  await page.click('#closeHistoryButton');

  // Tracker inventory saves drafts into history while the active editor stays open.
  const baseUrl = 'https://tasks.example.test';
  const task = key => ({ issueUrl: `${baseUrl}/browse/${key}`, summary: `Задача ${key}`, projectKey: 'SHOP' });
  await page.route('**/api/jira/connections', route => route.fulfill({
    json: { instances: [{ id: 'fixture-jira', connected: true, baseUrl }] },
  }));
  await page.route('**/api/jira/issue-children', route => {
    const { csrfToken, ...payload } = route.request().postDataJSON();
    assert.ok(csrfToken);
    assert.deepEqual(payload, { instanceId: 'fixture-jira', issueKey: 'SHOP-100' });
    return route.fulfill({ json: { ok: true, parent: task('SHOP-100'), tasks: [task('SHOP-2'), task('SHOP-101')] } });
  });
  await page.route('**/api/jira/issue-release', route => {
    const { csrfToken, ...payload } = route.request().postDataJSON();
    assert.ok(csrfToken);
    assert.deepEqual(payload, { instanceId: 'fixture-jira', projectKey: 'SHOP', releaseVersion: '2.1' });
    return route.fulfill({ json: { ok: true, releaseVersion: '2.1', tasks: [task('SHOP-2'), task('SHOP-102'), task('SHOP-102')] } });
  });
  await openHistory();
  const editor = await page.evaluate(() => ({ id: draft.reportId, url: location.href, issue: elements.issueUrl.value }));
  const assertEditorUnchanged = async () => {
    assert.equal(await page.locator('#historyModal').isVisible(), true);
    assert.deepEqual(await page.evaluate(() => ({ id: draft.reportId, url: location.href, issue: elements.issueUrl.value })), editor);
  };
  const inventory = page.locator('.history-task-inventory');
  const create = inventory.getByRole('button', { name: 'Создать чек-лист' });
  await chooseFilter('historyParentFilter', `${baseUrl}/browse/SHOP-100`);
  await page.click('#historyLoadTasks');
  await create.waitFor();
  await create.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.history-item h3')].some(item => item.textContent === 'SHOP-101'));
  await assertEditorUnchanged();
  assert.equal(await create.count(), 0);
  await chooseFilter('historyParentFilter', '');
  await chooseFilter('historyReleaseFilter', 'release:2.1');
  await page.click('#historyLoadReleaseTasks');
  await create.waitFor();
  assert.equal(await create.count(), 1);
  assert.match(await inventory.locator('h3').innerText(), /Задачи релиза 2\.1 · 2/);
  await create.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.history-item h3')].some(item => item.textContent === 'SHOP-102'));
  await assertEditorUnchanged();
  assert.equal(await create.count(), 0);
  await page.evaluate(async ({ baseUrl, assertEditor }) => {
    const records = await getAllReports();
    const parent = records.find(record => record.issueKey === 'SHOP-101');
    const release = records.find(record => record.issueKey === 'SHOP-102');
    if (parent?.document.taskInfo?.parent?.issueUrl !== `${baseUrl}/browse/SHOP-100`
      || release?.document.releaseVersion !== '2.1' || release?.document.taskInfo?.summary !== 'Задача SHOP-102'
      || release.document.sections[0].rows.some(row => row.status !== 'НЕ ПРОВЕРЕНО')) throw new Error('Incorrect draft');
    if (draft.reportId !== assertEditor) throw new Error('Different report opened');
    await deleteReportRecord(parent.id);
    await deleteReportRecord(release.id);
  }, { baseUrl, assertEditor: editor.id });
  await page.click('#historyResetFilters');
  await page.click('#closeHistoryButton');

  // The chosen project remains usable while history is loading.
  await page.evaluate(() => {
    window.originalHistoryRead = getAllHistoryReports;
    getAllHistoryReports = async () => {
      await new Promise(resolve => { window.releaseProjectHistory = resolve; });
      return window.originalHistoryRead();
    };
  });
  await page.click('#historyButton');
  await page.waitForSelector('.history-skeleton');
  await chooseFilter('historyProjectFilter', 'APP');
  await page.waitForFunction(() => typeof window.releaseProjectHistory === 'function');
  await page.evaluate(() => window.releaseProjectHistory());
  await page.waitForFunction(() => document.querySelector('.history-item h3')?.textContent === 'APP-3');
  await page.click('#closeHistoryButton');
  await page.evaluate(async () => {
    getAllHistoryReports = window.originalHistoryRead;
    window.bulkCloud = [{ id: 'cloud', publicId: 'abc0005', issueKey: 'CLOUD-5', title: 'Облачный чек-лист', updatedAt: '2026-10-08T08:00:00.000Z', source: 'server' }];
    window.failCloudDelete = true;
    const originalDelete = deleteReportRecord;
    deleteReportRecord = async id => {
      if (id === 'cloud' && window.failCloudDelete) throw Error('fixture temporary failure');
      await originalDelete(id);
    };
    await dbTransaction('readwrite', store => store.put({ id: 'cloud', publicId: 'abc0005', issueKey: 'CLOUD-5',
      document: normalizeDraft({ ...clone(DEFAULT_DRAFT), reportId: 'cloud', publicId: 'abc0005', issueUrl: 'CLOUD-5' }),
      updatedAt: '2026-10-08T08:00:00.000Z' }));
  });
  await openHistory();
  assert.equal(await page.locator('#saveHistorySnapshotButton').count(), 0);
  assert.equal(await page.locator('[data-history-select]').count(), 0);
  assert.equal(await page.locator('#deleteSelectedHistoryButton').isHidden(), true);
  await chooseFilter('historyProjectFilter', 'SHOP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  await page.click('#historySelectionToggle');
  await page.waitForSelector('[data-history-select="fixture-0"]');
  const selectedReport = await page.evaluate(() => draft.reportId);
  await page.locator('.history-item').filter({ has: page.locator('[data-history-select="fixture-1"]') }).locator('.history-task-title').click();
  assert.equal(await page.locator('[data-history-select="fixture-1"]').isChecked(), true);
  assert.equal(await page.locator('#historyModal').isVisible(), true);
  assert.equal(await page.evaluate(() => draft.reportId), selectedReport);
  assert.equal(await page.locator('[data-history-ai]:visible').count(), 0);
  assert.equal(await page.locator('#historySelectAll').evaluate(input => input.indeterminate), true);
  await page.locator('#historySelectAll').check();
  assert.equal(await page.locator('[data-history-select]:checked').count(), 2);
  await chooseFilter('historyProjectFilter', 'APP');
  await page.waitForSelector('[data-history-select="fixture-2"]');
  await page.locator('#historySelectAll').check();
  assert.equal(await page.locator('#historySelectionCount').innerText(), 'Выбрано: 3 · Скрыто фильтром: 2');
  await page.click('#deleteSelectedHistoryButton');
  await page.waitForSelector('#confirmModal:not([hidden])');
  assert.match(await page.locator('#confirmModalMessage').innerText(), /\(3\)/);
  assert.match(await page.locator('#confirmModalMessage').innerText(), /скрытых текущим фильтром: 2/);
  await page.click('#cancelConfirmButton');
  assert.equal(await page.locator('#historySelectionCount').innerText(), 'Выбрано: 3 · Скрыто фильтром: 2');
  await chooseFilter('historyProjectFilter', '');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 5);
  await screenshot('history-selection');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await controlsFit('.history-modal'), true, 'mobile selection');
  await screenshot('mobile-history-selection');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.click('#historySelectionExit');
  await page.waitForFunction(() => document.querySelectorAll('[data-history-select]').length === 0);
  await page.click('#historySelectionToggle');
  await page.waitForSelector('[data-history-select="cloud"]');
  await page.locator('[data-history-select="cloud"]').check();
  await page.locator('[data-history-select="fixture-2"]').check();
  await page.click('#deleteSelectedHistoryButton');
  await page.click('#acceptConfirmButton');
  await page.waitForFunction(() => !historyDeleting);
  assert.match(await page.locator('#toast').innerText(), /Удалено: 1. Не удалось удалить: 1/);
  assert.equal(await page.locator('[data-history-select="cloud"]').isChecked(), true);
  assert.equal(await page.locator('[data-history-select="fixture-2"]').count(), 0);
  await page.evaluate(() => { window.failCloudDelete = false; });
  await page.click('#deleteSelectedHistoryButton');
  await page.click('#acceptConfirmButton');
  await page.waitForFunction(() => !historyDeleting);
  assert.equal(await page.locator('[data-history-select="cloud"]').count(), 0);
  assert.equal(await page.evaluate(async () => (await getReportRecord('cloud')) === undefined), true);
  assert.equal(await page.evaluate(() => window.bulkCloud.length), 1, 'deleting a browser copy keeps its cloud copy');
  assert.equal(await page.locator('#deleteSelectedHistoryButton').isDisabled(), true);
  await chooseFilter('historyProjectFilter', 'SHOP');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 2);
  await page.locator('#historySelectAll').check();
  await page.click('#deleteSelectedHistoryButton');
  await page.click('#acceptConfirmButton');
  await page.waitForFunction(() => !historyDeleting);
  assert.equal(await page.evaluate(async () => (await getReportRecord('fixture-0')) === undefined && (await getReportRecord('fixture-1')) === undefined), true);
  assert.equal(await page.evaluate(() => draft.reportId === 'fixture-0'), false);
  await page.click('#closeHistoryButton');
  await page.reload();
  await page.waitForSelector('.cell-editor');
  assert.equal(await page.evaluate(() => draft.reportId === 'fixture-0'), false);
  await openHistory();
  assert.equal(await page.locator('[data-history-select]').count(), 0);
  assert.equal(await page.locator('#deleteSelectedHistoryButton').isHidden(), true);
  assert.equal(await page.locator('.history-item h3').filter({ hasText: /^SHOP-/ }).count(), 0);
  await page.click('#closeHistoryButton');
  // A closed settings request cannot overwrite a reopened form.
  await page.evaluate(() => {
    window.pendingProjectReads = [];
    getAllHistoryReports = () => new Promise(resolve => window.pendingProjectReads.push(resolve));
  });
  await page.click('#settingsButton');
  await page.click('[data-settings-section="projects"]');
  await page.waitForFunction(() => window.pendingProjectReads.length === 1);
  assert.equal(await page.locator('.project-settings-skeleton').count(), 3);
  assert.equal(await page.locator('#projectSettingsList').getAttribute('aria-busy'), 'true');
  assert.equal(await page.locator('.project-settings-skeleton .history-skeleton-bar').first().evaluate(node => getComputedStyle(node).animationName), 'history-skeleton-pulse');
  assert.doesNotMatch(await page.locator('#projectSettingsList').innerText(), /Загружаем проекты/);
  await screenshot('projects-loading');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await controlsFit('.settings-modal'), true, 'mobile project skeleton');
  await screenshot('mobile-projects-loading');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.project-settings-skeleton .history-skeleton-bar').first().evaluate(node => getComputedStyle(node).animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.click('#closeJiraSettingsButton');
  await page.click('#settingsButton');
  await page.click('[data-settings-section="projects"]');
  await page.waitForFunction(() => window.pendingProjectReads.length === 2);
  await page.evaluate(() => window.pendingProjectReads[1]([{ issueKey: 'SHOP-1' }]));
  await page.waitForSelector('[data-project-key="SHOP"]');
  await page.fill('[data-project-key="SHOP"]', 'Новая правка');
  await page.evaluate(() => window.pendingProjectReads[0]([{ issueKey: 'APP-1' }]));
  assert.equal(await page.inputValue('[data-project-key="SHOP"]'), 'Новая правка');
  assert.equal(await page.locator('[data-project-key="APP"]').count(), 0);
  assert.equal(await page.locator('#projectSettingsList').getAttribute('aria-busy'), 'false');
  assert.deepEqual(errors, []);
  console.log('History projects browser checks passed:', corporate ? 'corporate' : 'public');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  child?.kill();
  fs.rmSync(temp, { recursive: true, force: true });
});
