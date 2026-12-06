// Checklist runs with isolated history and synthetic attachments.
// QA_REPORT_PLAYWRIGHT may point at an existing Playwright installation.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-checklist-runs-'));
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  if (fs.existsSync(path.join(root, 'auth.js'))) {
    const { createSessionToken } = require(path.join(root, 'auth'));
    await context.addCookies([{ name: 'query-port-session', value: createSessionToken('qa@example.com', { env: { AUTH_SECRET: secret } }), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Never contact a real Jira or external attachment service.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin ? route.continue() : route.abort();
  });
  page.setDefaultTimeout(10000);
  await page.route(origin + '/old-editor', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(origin + '/old-editor');
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('qa-report-editor', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('reports', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  }));
  await page.goto(origin);
  await page.waitForSelector('#settingsButton');
  await page.evaluate(async () => {
    applyDraftLocally({ ...draft, environment: 'DEV', overallStatus: 'НЕ ОК', numberingMode: 'manual',
      sections: [
        { id: 'first', title: 'Счёт', columns: [{ id: 'check', title: 'Проверка' }, { id: 'actual', title: 'Fair' },
          { id: 'comment', title: 'Комментарий' }], rows: [{ id: 'one', manualNumber: '7', status: 'НЕ ОК',
          cells: { check: 'Скачать счёт',
            actual: '<p>Пустой PDF</p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">',
            comment: 'Требование из ТЗ' } }] },
        { id: 'second', title: 'Оплата', columns: [{ id: 'custom', title: 'Fair' }, { id: 'expected', title: 'Ожидаемый результат' }],
          rows: [{ id: 'two', manualNumber: '8', status: 'OK', cells: { custom: 'Ответ API', expected: 'Сохранено' } }] },
      ] });
    await saveDraft();
    window.sourceReport = { id: draft.reportId, url: location.pathname, publicationPrefix: sharedReportPrefix(draft.reportId) };
  });
  const opener = page.locator('#checklistRunsButton');
  assert.equal(await opener.evaluate(node =>
    node.closest('#reportContextArea') && node.previousElementSibling.matches('.report-context-status') &&
    node.nextElementSibling.matches('.report-publication')), true);
  await opener.getByText('Новый прогон', { exact: true }).waitFor();
  await opener.click();
  const form = page.locator('#checklistRunForm');
  await form.waitFor();
  assert.equal(await page.evaluate(async () => (await openDatabase()).version), 2);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await form.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth;
  }));
  const environments = form.getByRole('listbox', { name: 'Окружения' });
  await form.getByRole('combobox', { name: 'Окружение' }).press('ArrowDown');
  await environments.waitFor();
  await page.keyboard.press('Escape');
  await environments.waitFor({ state: 'hidden' });
  assert.ok(await form.isVisible());
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'hidden' });
  assert.ok(await opener.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
  }));
  await opener.getByText('Новый прогон', { exact: true }).waitFor();
  assert.equal(await page.evaluate(async () => (await getChecklistRuns(draft.reportId)).length), 0);
  await page.setViewportSize({ width: 1440, height: 1000 });

  await opener.click();
  const groups = form.locator('#checklistRunColumns details');
  await groups.nth(0).locator('summary').click();
  await groups.nth(1).locator('summary').click();
  const alignment = await form.locator('label:has(input[type="checkbox"]):visible').evaluateAll(labels =>
    labels.map(label => {
      const [checkbox, text] = label.children;
      const box = checkbox.getBoundingClientRect();
      const titleCenter = text.getBoundingClientRect().top + parseFloat(getComputedStyle(text).lineHeight) / 2;
      return { title: text.firstChild.textContent.trim(), offset: box.top + box.height / 2 - titleCenter };
    }));
  for (const { title, offset } of alignment) {
    assert.ok(Math.abs(offset) <= 1, `${title}: checkbox center differs by ${offset}px`);
  }
  const first = groups.nth(0).getByRole('checkbox', { name: /^Fair/ });
  const second = groups.nth(1).getByRole('checkbox', { name: /^Fair/ });
  assert.equal(await first.isChecked(), true);
  assert.equal(await second.isChecked(), false);
  await second.check();
  await form.getByRole('button', { name: 'Показать окружения' }).click();
  await environments.getByRole('option', { name: 'STAGE', exact: true }).click();
  await form.locator('#checklistRunResetStatuses').uncheck();
  await form.getByRole('button', { name: 'Начать прогон' }).click();
  await page.waitForFunction(() => document.querySelector('#checklistRunsLabel').textContent === 'Прогон 2');
  assert.equal(await page.evaluate(() => draft.environment), 'STAGE');
  assert.equal(await page.evaluate(() => draft.overallStatus), '');
  assert.notEqual(await page.evaluate(() => location.pathname), await page.evaluate(() => window.sourceReport.url));
  assert.deepEqual(await page.evaluate(() => draft.sections.map(section => section.rows[0].status)), ['НЕ ПРОВЕРЕНО', 'НЕ ПРОВЕРЕНО']);
  assert.deepEqual(await page.evaluate(() => draft.sections.map(section => section.rows[0].manualNumber)), ['7', '8']);
  assert.equal(await page.evaluate(() => draft.sections[0].rows[0].cells.actual), '');
  assert.equal(await page.evaluate(() => draft.sections[0].rows[0].cells.comment), 'Требование из ТЗ');
  assert.equal(await page.evaluate(() => draft.sections[1].rows[0].cells.custom), '');
  const active = await page.evaluate(() => {
    const exported = window.QaReportFile.documentFields(draft);
    return { environment: exported.environment, actual: exported.sections[0].rows[0].cells.actual,
      matchesSourcePublication: sharedReportPrefix(draft.reportId) === window.sourceReport.publicationPrefix };
  });
  assert.deepEqual(active, { environment: 'STAGE', actual: '', matchesSourcePublication: false });

  await page.locator('tr[data-row-id="one"] .row-menu-button').click();
  await page.getByText('Сравнить с предыдущим прогоном', { exact: true }).click();
  const comparison = page.locator('#checklistRunCompareDialog');
  await comparison.waitFor();
  assert.match(await comparison.textContent(), /Пустой PDF/);
  assert.equal(await comparison.locator('img').count(), 1);
  await comparison.getByRole('button', { name: 'Закрыть' }).click();

  await page.locator('tr[data-row-id="one"] .checklist-run-status-hint').click();
  await page.waitForFunction(() => draft.sections[0].rows[0].status === 'НЕ ОК');
  await page.evaluate(async () => { await saveDraft(); });
  await page.reload();
  await page.waitForFunction(() => draft.checklistRun?.number === 2 && draft.sections[0].rows[0].status === 'НЕ ОК');
  assert.equal(await page.locator('tr[data-row-id="one"] .checklist-run-status-hint').count(), 0);
  await opener.click();
  await page.locator('#checklistRunsList').getByRole('button', { name: 'DEV · Прогон 1' }).click();
  await page.waitForFunction(() => draft.environment === 'DEV');
  assert.equal(await page.evaluate(() => draft.overallStatus), 'НЕ ОК');
  assert.match(await page.evaluate(() => draft.sections[0].rows[0].cells.actual), /Пустой PDF/);
  assert.match(await page.evaluate(() => draft.sections[0].rows[0].cells.actual), /data:image/);

  await opener.click();
  await page.locator('#newChecklistRun').click();
  await groups.nth(1).locator('summary').click();
  assert.equal(await second.isChecked(), true, 'last choice is remembered per section and column');
  await form.getByRole('combobox', { name: 'Окружение' }).fill('Ручной стенд QA');
  await environments.getByRole('option', { name: /Нет совпадений/ }).waitFor();
  await form.getByRole('button', { name: 'Начать прогон' }).click();
  await page.waitForFunction(() => draft.checklistRun?.number === 3);
  assert.equal(await page.locator('.checklist-run-status-hint').count(), 0);
  await opener.click();
  await page.locator('#checklistRunsDialog').waitFor();
  assert.equal(await page.evaluate(() => draft.environment), 'Ручной стенд QA');
  assert.equal(await page.locator('#checklistRunsList').getByRole('button', { name: 'STAGE · Прогон 2' }).count(), 1);
  assert.deepEqual(errors, []);
  console.log('Миграция истории, очистка полей, перенос статусов, сравнение, сохранение и переключение прогонов проверены.');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  child?.kill();
  fs.rmSync(temp, { recursive: true, force: true });
});
