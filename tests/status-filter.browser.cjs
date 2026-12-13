// Checklist status-filter regression with isolated history and synthetic attachments.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-status-filter-'));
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
  await page.goto(origin);
  await page.waitForSelector('#settingsButton');
  const popoverColors = {
    graphite: { accent: 'rgb(239, 68, 68)', accentHover: 'rgb(255, 90, 90)', border: 'rgb(105, 117, 134)', surface: 'rgb(31, 35, 41)', hover: 'rgb(38, 42, 48)' },
    dark: { accent: 'rgb(87, 157, 255)', accentHover: 'rgb(133, 184, 255)', border: 'rgb(100, 119, 149)', surface: 'rgb(29, 38, 53)', hover: 'rgb(45, 59, 80)' },
    light: { accent: 'rgb(12, 102, 228)', accentHover: 'rgb(0, 85, 204)', border: 'rgb(115, 130, 154)', surface: 'rgb(255, 255, 255)', hover: 'rgb(235, 236, 240)' },
  };
  for (const [theme, width] of [['graphite', 1440], ['graphite', 390], ['dark', 1440], ['light', 1440]]) {
    await page.evaluate(theme => applyTheme(theme), theme);
    const colors = popoverColors[theme];
    await page.setViewportSize({ width, height: 900 });
    const taskTrigger = page.locator('#reportContextEdit');
    await taskTrigger.hover();
    assert.deepEqual(await taskTrigger.locator('#reportContextKey').evaluate(label => {
      const style = getComputedStyle(label);
      return [style.color, style.textDecorationLine, style.textUnderlineOffset];
    }), [colors.accent, 'underline', '1px']);
    await taskTrigger.click();
    const panel = page.locator('#taskDetailsPanel');
    const issue = panel.locator('#issueUrl');
    const fetch = panel.getByRole('button', { name: 'Загрузить' });
    assert.equal(await fetch.isDisabled(), true);
    assert.equal(await fetch.evaluate(button => getComputedStyle(button).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.deepEqual(await issue.evaluate(input => {
      const focusStyle = getComputedStyle(input);
      return [input === document.activeElement, focusStyle.outlineColor, focusStyle.outlineWidth, focusStyle.outlineOffset];
    }), [true, colors.accent, '1px', '-1px']);
    const done = panel.getByRole('button', { name: 'Готово' });
    const doneText = await done.evaluate(button => getComputedStyle(button).color);
    assert.equal(await done.evaluate(button => getComputedStyle(button).backgroundColor), colors.accent);
    await done.hover();
    assert.deepEqual(await done.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.color];
    }), [colors.accentHover, doneText]);
    await issue.fill('QA-123');
    assert.equal(await fetch.isEnabled(), true);
    assert.deepEqual(await fetch.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.borderColor, Boolean(button.querySelector('svg'))];
    }), ['rgba(0, 0, 0, 0)', colors.border, false]);
    const fetchText = await fetch.evaluate(button => getComputedStyle(button).color);
    await fetch.hover();
    assert.deepEqual(await fetch.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.borderColor, style.color];
    }), [colors.hover, colors.accent, fetchText]);
    await page.mouse.move(0, 0);
    const [fieldBox, buttonBox] = await Promise.all([issue.boundingBox(), fetch.boundingBox()]);
    assert.equal(fieldBox.height, buttonBox.height);
    if (width === 1440) assert.equal(fieldBox.y, buttonBox.y);
    assert.ok(await panel.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && element.scrollWidth <= element.clientWidth + 1;
    }), 'The task form and buttons fit inside the viewport');
    await panel.screenshot({ path: path.join(temp, `task-${theme}-${width}.png`) });
    await issue.fill('');
    const closeName = width === 1440 ? 'Готово' : 'Закрыть форму задачи';
    await panel.getByRole('button', { name: closeName }).click();
    assert.equal(await panel.isHidden(), true);
    assert.equal(await page.locator('#reportContextEdit').evaluate(button => button === document.activeElement), true);
  }
  const checkboxColors = {
    graphite: ['rgb(239, 68, 68)', 'rgb(255, 90, 90)', 'rgb(217, 64, 64)'],
    dark: ['rgb(87, 157, 255)', 'rgb(133, 184, 255)', 'rgb(68, 127, 207)'],
    light: ['rgb(12, 102, 228)', 'rgb(0, 85, 204)', 'rgb(0, 76, 185)'],
  };
  for (const [theme, [accent, hover, pressed]] of Object.entries(checkboxColors)) {
    await page.evaluate(theme => applyTheme(theme), theme);
    await page.click('#selectionFilterButton');
    await page.mouse.move(0, 0);
    const option = page.locator('#selectionFilterOptions input').first();
    await page.locator('#selectionFilterAll').focus();
    await page.keyboard.press('Tab');
    assert.deepEqual(await option.evaluate(input => {
      const style = getComputedStyle(input);
      return [input.matches(':focus-visible'), style.outlineWidth, style.borderWidth, style.outlineColor];
    }), [true, '1px', '1px', accent]);
    const fill = () => option.evaluate(input => getComputedStyle(input).backgroundColor);
    assert.equal(await fill(), accent);
    await option.hover();
    assert.equal(await fill(), hover);
    await page.mouse.down();
    assert.equal(await fill(), pressed);
    await page.mouse.up();
    assert.equal(await option.isChecked(), false);
    assert.equal(await page.locator('#selectionFilterAll').evaluate(input => input.indeterminate), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#selectionFilterMenu').isHidden(), true);
  }
  await page.evaluate(() => applyTheme('graphite'));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });

  await page.evaluate(() => {
    cloudHistoryEnabled = false;
    applyDraftLocally({ ...draft, draftId: crypto.randomUUID(), reportId: crypto.randomUUID(), numberingMode: 'hierarchical', environment: 'STAGE', overallStatus: 'OK', intro: '<p>Full intro</p>', sections: [
      { id: 'first', title: 'First', statusSort: true, columns: [{ id: 'check', title: 'Проверка' }], rows:
        Object.keys(STATUS_META).map((status, i) => ({ id: `row-${i}`, status, cells: { check: `Token-${i}` + (i === 0 ? '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA5sAAAAASUVORK5CYII=">' : '') } })) },
      { id: 'second', title: 'Second', columns: [{ id: 'check', title: 'Проверка' }], rows: [
        { id: 'second-fail', status: 'НЕ ОК', cells: { check: 'SecondFailure' } },
        { id: 'blank', status: 'НЕ ПРОВЕРЕНО', cells: { check: '' } },
      ] },
      { id: 'hidden', title: 'HiddenSection', columns: [{ id: 'check', title: 'Проверка' }], rows: [
        { id: 'hidden-ok', status: 'OK', cells: { check: 'HiddenOK' } },
      ] },
    ] });
  });
  const rows = () => page.locator('#sections tr[data-row-id]').evaluateAll(nodes => nodes.map(n => n.dataset.rowId));
  const chooseFilter = async statuses => {
    await page.click('#selectionFilterButton');
    await page.check('#selectionFilterAll');
    await page.uncheck('#selectionFilterAll');
    assert.equal(await page.locator('#selectionFilterCount').textContent(), '0 из 7');
    for (const status of statuses) await page.check(`#selectionFilterOptions input[value="${status}"]`);
    assert.equal(await page.locator('#selectionFilterCount').textContent(), `${statuses.length} из 7`);
    await page.click('#selectionFilterApply');
  };
  assert.equal((await rows()).length, 10);
  assert.equal(await page.locator('#summaryTotal').textContent(), '9');
  const summaryStatus = page.locator('#summaryList').getByRole('button', { name: 'НЕ ОК 2', exact: true });
  await summaryStatus.locator('.summary-count').click();
  assert.deepEqual(await rows(), ['row-1', 'second-fail']);
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: 1 из 7');
  assert.equal(await summaryStatus.getAttribute('aria-pressed'), 'true');
  assert.equal(await summaryStatus.evaluate(button => button === document.activeElement), true);
  await page.keyboard.press('Space');
  assert.equal((await rows()).length, 10);
  assert.equal(await summaryStatus.getAttribute('aria-pressed'), 'false');
  // Pending cell edits survive removing their row from the DOM.
  await page.locator('[data-row-id="hidden-ok"] .cell-editor').fill('Hidden edited');
  await page.click('#selectionToggle');
  await page.check('#selectionAll');
  await chooseFilter(['НЕ ОК', 'ЗАБЛОКИРОВАНО']);
  assert.deepEqual(await rows(), ['row-1', 'row-4', 'second-fail']);
  assert.equal(await page.locator('#selectionCount').textContent(), 'Выбрано: 3');
  assert.equal(await page.locator('#summaryTotal').textContent(), '3');
  assert.deepEqual(await page.locator('#summaryList .summary-label').allTextContents(), ['НЕ ОК', 'ЗАБЛОКИРОВАНО']);
  assert.match(await page.locator('#reportStatusFilterSummary').textContent(), /3 из 10/);
  assert.equal(await page.locator('[data-section-id="hidden"]').count(), 0);
  assert.deepEqual(await page.locator('#sections .row-number-text').allTextContents(), ['1.2', '1.5', '2.1']);
  // Global, section and by-status selection operate only on the current view.
  await page.uncheck('#selectionAll');
  await page.check('[data-selection-section="first"]');
  assert.equal(await page.locator('#selectionCount').textContent(), 'Выбрано: 2');
  await page.click('#selectionStatusButton');
  assert.ok(await page.locator('#selectionStatusMenu').evaluate(menu => {
    const r = menu.getBoundingClientRect();
    return [r.left + 12, r.left + r.width / 2, r.right - 12]
      .every(x => menu.contains(document.elementFromPoint(x, r.top + 18)));
  }), 'Selection menu header stays above the action buttons');
  await page.check('#selectionStatusOptions input[value="OK"]');
  await page.click('#selectionStatusApply');
  assert.equal(await page.locator('#selectionCount').textContent(), 'Выбрано: 0');
  assert.deepEqual(await rows(), ['row-1', 'row-4', 'second-fail']);
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: 2 из 7');
  assert.equal(await page.locator('#selectionFilterButton.filter-active').count(), 1);
  assert.equal(await page.locator('#reportStatusFilterBody, .report-status-filter-chip').count(), 0);
  assert.equal(await page.locator('#selectionStatusButton').textContent().then(s => s.trim()), 'По статусу');
  const statusButton = page.locator('#selectionStatusButton');
  const badge = page.locator('#selectionStatusBadge');
  assert.equal(await badge.isHidden(), true);
  const initialWidth = (await statusButton.boundingBox()).width;
  await statusButton.click();
  await page.check('#selectionStatusOptions input[value="НЕ ОК"]');
  await page.check('#selectionStatusOptions input[value="ЗАБЛОКИРОВАНО"]');
  await page.click('#selectionStatusApply');
  assert.equal(await badge.textContent(), '2');
  assert.equal(await badge.isVisible(), true);
  assert.match(await statusButton.getAttribute('aria-description'), /НЕ ОК, ЗАБЛОКИРОВАНО/);
  assert.ok((await statusButton.boundingBox()).width - initialWidth <= 26);
  assert.equal(await page.locator('#selectionCount').textContent(), 'Выбрано: 3');
  await statusButton.click();
  const statusOption = page.locator('#selectionStatusOptions input[value="НЕ ОК"]');
  assert.equal(await statusOption.isChecked(), true);
  await statusOption.uncheck();
  await page.keyboard.press('Escape');
  assert.equal(await badge.textContent(), '2');
  await statusButton.click();
  assert.equal(await statusOption.isChecked(), true);
  await page.keyboard.press('Escape');
  await page.uncheck('[data-selection-row="row-1"]');
  assert.equal(await badge.isHidden(), true);
  await page.check('#selectionAll');
  assert.equal(await page.locator('#selectionCount').textContent(), 'Выбрано: 3');
  // Both close actions discard staged options and return focus to the trigger.
  await page.click('#selectionFilterButton');
  const pendingStatus = page.locator('#selectionFilterOptions input[value="OK"]');
  await pendingStatus.check();
  await page.getByRole('button', { name: 'Закрыть фильтр статусов' }).click();
  assert.equal(await page.locator('#selectionFilterMenu').isHidden(), true);
  assert.equal(await page.locator('#selectionFilterButton').evaluate(button => button === document.activeElement), true);
  assert.equal((await rows()).length, 3);
  await page.click('#selectionFilterButton');
  assert.equal(await pendingStatus.isChecked(), false);
  await pendingStatus.check();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#selectionFilterButton').evaluate(n => n === document.activeElement), true);
  assert.equal((await rows()).length, 3);
  // Exiting selection leaves a visible way to change or reset the filter.
  await page.click('#selectionExit');
  assert.equal(await page.locator('#selectionToolbar').isHidden(), true);
  assert.equal(await page.locator('#reportStatusFilterBar').isVisible(), true);
  const snapshot = await page.evaluate(async () => {
    await saveDraft();
    const saved = await getReportRecord(draft.reportId);
    return { count: saved.document.sections.flatMap(s => s.rows).length,
      hidden: saved.document.sections.find(s => s.id === 'hidden').rows[0].cells.check,
      hasAttachment: saved.document.sections[0].rows[0].cells.check.includes('<img'),
      hasFilterField: Object.hasOwn(saved.document, 'reportStatusFilter') };
  });
  assert.deepEqual(snapshot, { count: 10, hidden: 'Hidden edited', hasAttachment: true, hasFilterField: false });
  // The same statuses seed both new and linked publication; users may change them.
  await page.evaluate(() => { void askPublishScope(); });
  assert.deepEqual(await page.locator('#publishStatusList input:checked').evaluateAll(ns => ns.map(n => n.value)), ['НЕ ОК', 'ЗАБЛОКИРОВАНО']);
  assert.match(await page.locator('#publishScopeSummary').textContent(), /строк — 3/);
  assert.equal(await page.locator('#publishStatusFilterHint').isVisible(), true);
  await page.click('#closePublishScopeButton');
  await page.evaluate(() => { void askPublishScope({ statuses: ['OK'], sectionIds: ['first', 'second', 'hidden'] }); });
  assert.deepEqual(await page.locator('#publishStatusList input:checked').evaluateAll(ns => ns.map(n => n.value)), ['НЕ ОК', 'ЗАБЛОКИРОВАНО']);
  await page.check('#publishStatusList input[value="OK"]');
  assert.match(await page.locator('#publishScopeSummary').textContent(), /строк — 5/);
  await page.click('#closePublishScopeButton');
  // Native HTML copy and markup/Excel exporters exclude hidden rows and images.
  await page.click('#copyMenuButton');
  await page.click('#copyVisualButton');
  assert.deepEqual(await page.locator('#htmlCopyStatusList input:checked').evaluateAll(ns => ns.map(n => n.value)), ['НЕ ОК', 'ЗАБЛОКИРОВАНО']);
  assert.equal(await page.locator('#htmlCopyStatusFilterHint').isVisible(), true);
  await page.click('#acceptHtmlCopyScopeButton');
  await page.waitForFunction(() => document.getElementById('acceptHtmlCopyScopeButton').textContent === 'Скопировано в буфер обмена');
  const clipboard = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read(); return (await item.getType('text/html')).text();
  });
  assert.match(clipboard, /Token-1|Token-4/); assert.doesNotMatch(clipboard, /Token-0|Hidden edited|<img/);
  await page.keyboard.press('Escape');
  const beforePreview = await page.evaluate(() => serializeDraft());
  await page.click('#previewButton');
  const preview = page.locator('#previewModal');
  assert.equal(await preview.isVisible(), true);
  assert.equal(await preview.evaluate(n => n.clientWidth === innerWidth && n.clientHeight === innerHeight), true);
  assert.deepEqual(await preview.locator('table').first().locator('thead th:not([aria-hidden])').allTextContents(), ['№', 'Проверка', 'Статус']);
  assert.equal(await preview.locator('[contenteditable], textarea').count(), 0);
  assert.equal(await preview.getByText('Token-1', { exact: true }).isVisible(), true);
  assert.equal(await preview.getByText('Hidden edited', { exact: true }).isVisible(), false);
  assert.equal(await preview.getByText('Full intro', { exact: true }).isVisible(), true);
  await preview.locator('#previewFilter summary').click();
  await preview.locator('.preview-filter-reset').click();
  assert.equal(await preview.getByText('Hidden edited', { exact: true }).isVisible(), true);
  await preview.getByRole('button', { name: 'Открыть изображение: Изображение' }).click();
  assert.equal(await preview.locator('.report-image-dialog').isVisible(), true);
  await page.keyboard.press('Escape');
  const imageDialog = preview.locator('.report-image-dialog');
  assert.equal(await imageDialog.getAttribute('open'), null);
  await imageDialog.waitFor({ state: 'hidden' });
  assert.equal(await preview.isVisible(), true);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  assert.equal(await preview.getAttribute('open'), null);
  await preview.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#previewButton').evaluate(node => node === document.activeElement), true);
  assert.equal(await page.evaluate(() => serializeDraft()), beforePreview);
  assert.deepEqual(await rows(), ['row-1', 'row-4', 'second-fail']);
  await page.evaluate(() => showChecklistPreview({
    title: 'Проверка фильтра',
    sections: [{ title: 'Проверки', columns: [], rows: [{ number: '1', status: 'OK', cells: {} }] }],
  }, new Set(['НЕ ОК'])));
  const previewFilter = page.locator('#previewFilter');
  assert.equal(await previewFilter.locator('input[value="OK"]').isEnabled(), true);
  assert.equal(await previewFilter.locator('input[value="НЕ ОК"]').isChecked(), true);
  await previewFilter.locator('summary').click();
  await previewFilter.locator('.preview-filter-reset').click();
  await previewFilter.locator('summary').click();
  await previewFilter.locator('input[value="OK"]').check();
  await preview.locator('h1').click();
  assert.match(await preview.locator('.counts').textContent(), /1 из 1/);
  await page.keyboard.press('Escape');
  const excel = await page.evaluate(() => buildXlsxWorksheet({ statuses: reportStatusFilter }));
  assert.match(excel.sharedStringsXml, /Token-1/); assert.doesNotMatch(excel.sharedStringsXml, /Token-0|Hidden edited/);
  // A complete portable backup keeps filtered-out content and attachments.
  const portable = await page.evaluate(async () => {
    const packed = await window.QaReportFile.pack(clone(draft));
    const unpacked = await window.QaReportFile.unpack(packed.blob);
    return { count: unpacked.document.sections.flatMap(s => s.rows).length,
      hidden: unpacked.document.sections.find(s => s.id === 'hidden').rows[0].cells.check };
  });
  assert.deepEqual(portable, { count: 10, hidden: 'Hidden edited' });
  // Finish the pending typing step before testing a separate status undo.
  await page.waitForFunction(() => historyCurrent === serializeDraft());
  // Changing a visible status removes just that row; undo returns it.
  await page.locator('[data-row-id="row-1"] .status-select-trigger').click();
  await page.locator('#reportSelectList').getByRole('option', { name: 'OK', exact: true }).click();
  assert.deepEqual(await rows(), ['row-4', 'second-fail']);
  await page.click('#undoButton');
  assert.deepEqual(await rows(), ['row-1', 'row-4', 'second-fail']);
  // Empty selection is a zero-result filter; both reset paths restore the full model.
  await chooseFilter([]);
  assert.equal((await rows()).length, 0);
  assert.equal(await page.locator('.report-filter-empty').isVisible(), true);
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: 0 из 7');
  assert.equal(await page.locator('#summaryTotal').textContent(), '0');
  assert.equal(await page.locator('#selectionDelete').isDisabled(), true);
  // Clearing the preview filter restores every preview row without changing the editor filter.
  await page.click('#previewButton');
  const previewReset = preview.getByRole('button', { name: 'Показать все пункты' });
  assert.equal(await preview.getByText('Пунктов с выбранными статусами нет', { exact: true }).isVisible(), true);
  assert.match(await preview.locator('.counts').textContent(), /0 из 9/);
  await previewReset.click();
  assert.equal(await page.locator('#previewFilterValue').textContent(), '7 из 7');
  assert.equal(await page.locator('#previewFilter summary').evaluate(node => node === document.activeElement), true);
  assert.match(await preview.locator('.counts').textContent(), /9 из 9/);
  assert.equal(await previewReset.isHidden(), true);
  await page.keyboard.press('Escape');
  assert.equal((await rows()).length, 0);
  await page.click('#resetReportStatusFilter');
  assert.equal((await rows()).length, 10);
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: все');
  assert.equal(await page.locator('#reportStatusFilterBar').isVisible(), true);
  await page.click('#selectionFilterButton');
  await page.uncheck('#selectionFilterAll');
  await page.check('#selectionFilterOptions input[value="ТРЕБУЕТ УТОЧНЕНИЯ"]');
  await page.click('#selectionFilterApply');
  assert.deepEqual(await rows(), ['row-6']);
  await page.click('#selectionFilterButton');
  await page.click('#selectionFilterReset');
  assert.equal(await page.locator('#selectionFilterCount').textContent(), '7 из 7');
  assert.deepEqual(await rows(), ['row-6']);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#selectionFilterMenu').isHidden(), true);
  await page.click('#selectionFilterButton');
  assert.equal(await page.locator('#selectionFilterCount').textContent(), '1 из 7');
  await page.click('#selectionFilterReset');
  await page.click('#selectionFilterApply');
  assert.equal((await rows()).length, 10);
  // Change an active filter in the menu while keeping edits from rows that it hides.
  await chooseFilter(['НЕ ПРОВЕРЕНО', 'ЧАСТИЧНО ПРОВЕРЕНО']);
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: 2 из 7');
  await page.locator('[data-row-id="blank"] .cell-editor').fill('Pending edit before changing status filter');
  if (await page.locator('#selectionToolbar').isVisible()) await page.click('#selectionExit');
  await page.click('#selectionFilterButton');
  await page.uncheck('#selectionFilterOptions input[value="НЕ ПРОВЕРЕНО"]');
  await page.locator('#selectionFilterApply').press('Enter');
  assert.deepEqual(await rows(), ['row-5']);
  assert.equal(await page.locator('#selectionToolbar').isHidden(), true);
  assert.equal(await page.locator('#selectionFilterMenu').isHidden(), true);
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: 1 из 7');
  assert.equal(await page.locator('#selectionFilterButton.filter-active').count(), 1);
  await page.locator('#resetReportStatusFilter').press('Space');
  assert.equal((await rows()).length, 10);
  assert.equal(await page.locator('#reportStatusFilterBar').isVisible(), true);
  assert.equal(await page.locator('#selectionFilterButton').evaluate(n => n === document.activeElement), true);
  assert.equal(await page.locator('[data-row-id="blank"] .cell-editor').textContent(), 'Pending edit before changing status filter');
  assert.equal(await page.evaluate(() => draft.sections.flatMap(s => s.rows).length), 10);
  // Filters are available with selection mode closed, with one control per filter.
  if (await page.locator('#selectionToolbar').isVisible()) await page.click('#selectionExit');
  await chooseFilter(['OK']);
  assert.equal(await page.locator('#selectionToolbar').isHidden(), true);
  assert.equal(await page.locator('#selectionToolbar #selectionFilterButton, .editor-toolbar #tagFilterButton').count(), 0);
  assert.equal(await page.locator('#reportStatusFilterBar #selectionFilterButton, #reportStatusFilterBar #tagFilterButton').count(), 2);
  await page.click('#selectionFilterButton');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#selectionFilterMenu').isHidden(), true);
  assert.equal(await page.locator('#selectionFilterButton').evaluate(n => n === document.activeElement), true);
  // One visible reset clears both filters while preserving the column display preference.
  await page.evaluate(() => {
    QaReportTags.editorScope = QaReportTags.scope({ include: ['Frontend'], exclude: ['Skip'], untagged: false, showTags: false });
    renderSections(); renderSummary();
  });
  await page.locator('#summaryList').getByRole('button', { name: 'OK 0', exact: true }).press('Enter');
  assert.equal(await page.evaluate(() => reportStatusFilter), null);
  assert.deepEqual(await page.evaluate(() => QaReportTags.editorScope), { include: ['Frontend'], exclude: ['Skip'], untagged: false, showTags: false });
  assert.deepEqual(await rows(), []);
  assert.equal(await page.locator('#resetReportStatusFilter').isEnabled(), true);
  await page.click('#resetReportStatusFilter');
  assert.equal((await rows()).length, 10);
  assert.equal(await page.evaluate(() => reportStatusFilter), null);
  assert.deepEqual(await page.evaluate(() => QaReportTags.editorScope), { include: [], exclude: [], untagged: true, showTags: false });
  assert.equal(await page.locator('#resetReportStatusFilter').isDisabled(), true);
  assert.equal(await page.locator('#selectionToolbar').isHidden(), true);
  await page.click('#selectionToggle');
  // Inspect menu and banner across themes and narrow/wide viewports.
  await page.waitForFunction(() => !document.getElementById('toast').classList.contains('visible'));
  await chooseFilter(['НЕ ОК', 'ЗАБЛОКИРОВАНО']);
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['graphite', 1440], ['graphite', 1100], ['graphite', 820], ['graphite', 390]]) {
    await page.evaluate(theme => applyTheme(theme), theme);
    await page.setViewportSize({ width, height: 900 });
    const colors = popoverColors[theme];
    const filterButton = page.locator('#selectionFilterButton');
    await page.mouse.move(0, 0);
    const filterText = await filterButton.evaluate(button => getComputedStyle(button).color);
    assert.deepEqual(await filterButton.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.borderColor, style.backgroundColor];
    }), [colors.accent, colors.surface]);
    await filterButton.hover();
    assert.deepEqual(await filterButton.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.borderColor, style.backgroundColor, style.color];
    }), [colors.accent, colors.hover, filterText]);
    await filterButton.click();
    const apply = page.locator('#selectionFilterApply');
    const applyText = await apply.evaluate(button => getComputedStyle(button).color);
    assert.equal(await apply.evaluate(button => getComputedStyle(button).backgroundColor), colors.accent);
    await apply.hover();
    assert.deepEqual(await apply.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.color];
    }), [colors.accentHover, applyText]);
    await page.mouse.move(0, 0);
    assert.equal(await page.locator('#selectionFilterCount').textContent(), '2 из 7');
    await page.waitForFunction(() => {
      const r = document.getElementById('selectionFilterMenu').getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    });
    await page.screenshot({ path: path.join(temp, `${theme}-${width}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#reportStatusFilterBar').evaluate(n => n.getBoundingClientRect().right <= innerWidth));
    assert.ok(await page.locator('#selectionFilterButton, #resetReportStatusFilter, #selectionDelete').evaluateAll(nodes => nodes.every(node => {
      const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth;
    })));
    const deletion = await page.locator('#selectionDelete').boundingBox();
    const tags = await page.locator('#selectionTagsButton').boundingBox();
    assert.ok(deletion && tags && (deletion.y > tags.y || deletion.x >= tags.x + tags.width), 'Delete follows tags in the selection toolbar');
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Destructive bulk actions cannot include filtered-out rows.
  await page.check('#selectionAll');
  await page.click('#selectionDelete');
  await page.click('#acceptConfirmButton');
  assert.equal(await page.evaluate(() => draft.sections.flatMap(s => s.rows).length), 7);
  await page.click('#resetReportStatusFilter');
  assert.equal((await rows()).length, 7);
  assert.equal(await page.locator('[data-row-id="hidden-ok"] .cell-editor').textContent(), 'Hidden edited');
  // Switching documents resets transient filters, as does reload.
  await chooseFilter(['OK']);
  await page.evaluate(() => applyDraftLocally({ ...draft, draftId: crypto.randomUUID(), reportId: crypto.randomUUID() }));
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: все');
  assert.equal(await page.locator('#reportStatusFilterBar').isVisible(), true);
  assert.equal((await rows()).length, 7);
  await chooseFilter(['OK']);
  await page.evaluate(() => saveDraft());
  await page.reload();
  await page.waitForSelector('#sections tr[data-row-id]');
  assert.equal(await page.locator('#selectionFilterLabel').textContent(), 'Статусы: все');
  assert.equal(await page.locator('#reportStatusFilterBar').isVisible(), true);
  assert.equal((await rows()).length, 7);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ version: path.basename(root), filter: true, selection: true, persistence: true, publicationScope: true, htmlClipboard: true, preview: true, excel: true, fullBackup: true, undo: true, responsive: true, screenshots: temp }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); child?.kill();
});
