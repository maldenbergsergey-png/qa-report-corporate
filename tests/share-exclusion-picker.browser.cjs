const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start } = require('./fixtures/bug-wizard-preview.cjs');
const root = path.resolve(__dirname, '..');
const artifacts = path.resolve(root, '../artifacts/share-exclusion-picker', path.basename(root));
let server, browser;
async function main() {
  fs.mkdirSync(artifacts, { recursive: true });
  const fixture = await start(root); server = fixture.server;
  browser = await chromium.launch({ headless: true, ...(process.env.QA_REPORT_CHROMIUM && { executablePath: process.env.QA_REPORT_CHROMIUM }) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
  const availability = Promise.withResolvers();
  await page.route('**/api/shared-reports/availability', async route => {
    await availability.promise;
    await route.fulfill({ json: { ok: true, enabled: true, requiresPublishToken: false } });
  });
  await page.goto(fixture.origin); await page.waitForSelector('#settingsButton');
  await page.evaluate(() => {
    cloudHistoryEnabled = false;
    const sections = Array.from({ length: 60 }, (_, s) => ({ id: `section-${s}`, title: `Каталог — группа ${s + 1}`, collapsed: true,
      columns: [{ id: 'check', title: 'Проверка' }, { id: 'comment', title: 'Комментарий' }, { id: 'tags', title: 'Метки', type: 'tags' }],
      rows: Array.from({ length: 50 }, (_, r) => ({ id: `row-${s}-${r}`, status: r % 3 ? 'OK' : 'НЕ ОК', cells: {
        check: `Проверка ${s + 1}.${r + 1} оформления и сохранения заказа`,
        comment: s === 59 && r === 49 ? 'Уникальный хвост в комментарии, далеко за первой страницей' : 'Результат сохраняется после обновления страницы',
        tags: QaReportTags.html([r % 3 ? 'Frontend' : 'Backend']),
      } })),
    }));
    applyDraftLocally(normalizeDraft({ ...clone(DEFAULT_DRAFT), draftId: crypto.randomUUID(), reportId: crypto.randomUUID(), issueUrl: '', environment: 'STAGE', overallStatus: 'НЕ ОК', numberingMode: 'hierarchical', sections }));
  });
  await page.evaluate(() => { void openShareReport({ currentTarget: document.getElementById('shareReportButton') }); });
  const shareDialog = page.locator('#shareReportModal > .share-report-dialog');
  const publish = shareDialog.locator('#shareReportPublish');
  await publish.locator('.share-report-publish-spinner').waitFor();
  assert.equal(await publish.isDisabled(), true);
  assert.equal(await shareDialog.locator('#shareReportState').isHidden(), true);
  assert.equal(await shareDialog.locator('#shareReportOptions').evaluate(node => node.inert), true);
  const desktopViewport = page.viewportSize();
  const desktopBounds = await shareDialog.boundingBox();
  const desktopButton = await publish.boundingBox();
  await page.setViewportSize({ width: 390, height: 600 });
  const mobileBounds = await shareDialog.boundingBox();
  const mobileButton = await publish.boundingBox();
  availability.resolve();
  await publish.locator('.share-report-publish-spinner').waitFor({ state: 'hidden' });
  assert.deepEqual(await shareDialog.boundingBox(), mobileBounds);
  assert.deepEqual(await publish.boundingBox(), mobileButton);
  await page.setViewportSize(desktopViewport);
  assert.deepEqual(await shareDialog.boundingBox(), desktopBounds);
  assert.deepEqual(await publish.boundingBox(), desktopButton);
  assert.equal(await publish.isEnabled(), true);
  assert.equal(await shareDialog.locator('#shareReportOptions').evaluate(node => node.inert), false);
  assert.equal(await page.locator('#shareReportExclusionList input').count(), 0);
  const picker = page.locator('#shareExclusionPicker');
  const open = async () => { await page.click('#shareReportExclusionSummary'); await page.waitForFunction(() => document.getElementById('applyShareExclusions')?.disabled === false); };
  const apply = async () => { await page.click('#applyShareExclusions'); await picker.waitFor({ state: 'hidden' }); };
  const check = (s, r) => picker.locator(`input[data-section-id="section-${s}"][data-row-id="row-${s}-${r}"]`);
  const search = picker.getByRole('searchbox', { name: 'Найти пункт или раздел' });
  const backdropColor = await page.locator('#shareReportModal').evaluate(node => getComputedStyle(node).backgroundColor);
  await open();
  assert.equal(await picker.evaluate(node => getComputedStyle(node, '::backdrop').backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.equal(await shareDialog.evaluate(node => getComputedStyle(node).visibility), 'hidden');
  assert.equal(await page.locator('#shareReportModal').evaluate(node => getComputedStyle(node).backgroundColor), backdropColor);
  const activeMode = picker.locator('.exclusion-picker-modes button[aria-pressed="true"]');
  await activeMode.hover();
  assert.ok(await activeMode.evaluate(tab => {
    const control = getComputedStyle(tab);
    const indicator = getComputedStyle(tab, '::after');
    return control.borderBottomColor === 'rgba(0, 0, 0, 0)' &&
      indicator.insetInlineStart === control.borderBottomLeftRadius &&
      indicator.insetInlineEnd === control.borderBottomRightRadius &&
      indicator.height === '2px';
  }));
  const inactiveMode = picker.locator('.exclusion-picker-modes button[aria-pressed="false"]');
  await inactiveMode.hover();
  assert.ok(await inactiveMode.evaluate(tab => getComputedStyle(tab).borderBottomColor === 'rgba(0, 0, 0, 0)' &&
    getComputedStyle(tab, '::after').content === 'none'));
  assert.equal(await activeMode.evaluate(tab => getComputedStyle(tab, '::after').height), '2px');
  assert.equal(await picker.locator('.exclusion-picker-row').count(), 30);
  assert.match(await picker.locator('.exclusion-picker-pager').textContent(), /1–30 из 3000/);
  const previous = picker.getByRole('button', { name: 'Предыдущая страница пунктов' });
  const next = picker.getByRole('button', { name: 'Следующая страница пунктов' });
  assert.equal(await previous.isDisabled(), true);
  assert.equal(await next.isEnabled(), true);
  for (const button of [previous, next]) {
    assert.equal(await button.locator('svg use').getAttribute('href'), '#icon-chevron-down');
  }
  const sectionSelect = picker.getByRole('combobox', { name: 'Раздел чек-листа' });
  const sectionOptions = picker.getByRole('listbox', { name: 'Раздел чек-листа' });
  await sectionSelect.press('Enter');
  await sectionOptions.waitFor();
  const allSections = sectionOptions.getByRole('option', { name: 'Все разделы', exact: true });
  assert.equal(await allSections.getAttribute('aria-selected'), 'true');
  assert.equal(await sectionSelect.getAttribute('aria-activedescendant'), await allSections.getAttribute('id'));
  await sectionSelect.press('Escape');
  await sectionOptions.waitFor({ state: 'hidden' });
  assert.equal(await picker.isVisible(), true);
  assert.equal(await sectionSelect.evaluate(node => node === document.activeElement), true);
  assert.equal(await page.locator('#reportSelectList').evaluate(node => node.parentElement === document.body), true);
  await check(0, 0).check();
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 0);
  await search.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#shareReportModal').isVisible(), true);
  assert.equal(await page.locator('#shareReportExclusionSummary').evaluate(node => node === document.activeElement), true);
  await open(); assert.equal(await check(0, 0).isChecked(), false);
  await picker.locator('.exclusion-picker-group-heading input').first().check();
  assert.match(await picker.locator('.exclusion-picker-total').textContent(), /50 из 3000/);
  await picker.getByRole('button', { name: 'Следующая страница пунктов' }).click();
  assert.equal(await picker.locator('input[data-section-id="section-0"]:checked').count(), 20);
  assert.match(await picker.locator('.exclusion-picker-pager').textContent(), /31–60 из 3000/);
  await search.fill('уникальный хвост');
  assert.equal(await picker.locator('.exclusion-picker-row').count(), 1);
  assert.match(await picker.locator('.exclusion-picker-snippet').textContent(), /Уникальный хвост/);
  await check(59, 49).check();
  await search.fill('');
  await picker.getByRole('button', { name: /^Исключённые/ }).click();
  await sectionSelect.press('ArrowDown');
  await sectionSelect.press('End');
  await sectionSelect.press('Enter');
  assert.match(await sectionSelect.textContent(), /Каталог — группа 60/);
  assert.equal(await picker.locator('.exclusion-picker-row').count(), 1);
  await picker.getByRole('button', { name: 'Вернуть найденные', exact: true }).click();
  assert.equal(await picker.locator('.exclusion-picker-row').count(), 0);
  assert.match(await picker.locator('.exclusion-picker-total').textContent(), /50 из 3000/);
  await apply();
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 50);
  assert.equal(await page.locator('#shareReportExclusionBadge').textContent(), 'Исключено: 50');
  assert.match(await page.locator('#sharedTagCount').textContent(), /2950 из 3000/);
  await open();
  await sectionSelect.click();
  await sectionOptions.getByRole('option', { name: /^2\. Каталог — группа 2 · 50$/ }).click();
  assert.match(await sectionSelect.textContent(), /Каталог — группа 2 · 50/);
  await picker.getByRole('button', { name: 'Исключить найденные', exact: true }).click();
  assert.match(await picker.locator('.exclusion-picker-total').textContent(), /100 из 3000/);
  assert.equal(await picker.locator('.exclusion-picker-row').count(), 30);
  for (const theme of ['graphite', 'light', 'dark']) {
    await page.evaluate(theme => applyTheme(theme), theme);
    await picker.screenshot({ path: path.join(artifacts, `${theme}-desktop.png`) });
  }
  await apply();
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 100);
  await open();
  await picker.getByRole('button', { name: /^Исключённые/ }).click();
  assert.equal(await picker.locator('.exclusion-picker-row').count(), 30);
  await page.setViewportSize({ width: 390, height: 844 });
  await sectionSelect.click();
  const [panelBounds, triggerBounds, menuBounds] = await Promise.all(
    [picker.boundingBox(), sectionSelect.boundingBox(), sectionOptions.boundingBox()]);
  assert.ok(menuBounds.y >= panelBounds.y && menuBounds.y + menuBounds.height <= panelBounds.y + panelBounds.height);
  assert.ok(Math.abs(menuBounds.width - triggerBounds.width) <= 1);
  await search.click();
  await sectionOptions.waitFor({ state: 'hidden' });
  assert.ok(await picker.evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && node.scrollWidth <= node.clientWidth; }));
  await picker.screenshot({ path: path.join(artifacts, 'mobile.png') });
  await picker.getByRole('button', { name: 'Отмена', exact: true }).click();
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 100);
  await page.click('#shareReportExclusionReset');
  assert.equal(await page.evaluate(() => selectedSharedExclusions().length), 0);
  assert.match(await page.locator('#sharedTagCount').textContent(), /3000 из 3000/);
  assert.equal(await page.evaluate(() => draft.sections.reduce((count, section) => count + section.rows.length, 0)), 3000);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 600 });
  await page.route('**/api/shared-reports/availability', route => route.fulfill({
    json: { ok: true, enabled: true, requiresPublishToken: false, publicationDenied: true },
  }));
  await page.evaluate(() => openShareReport({ currentTarget: document.getElementById('shareReportButton') }));
  const error = shareDialog.getByRole('alert');
  await error.waitFor();
  assert.equal(await error.textContent(), 'У вашего аккаунта нет доступа к публикации по ссылке. Обратитесь к администратору.');
  assert.deepEqual(await shareDialog.boundingBox(), mobileBounds);
  assert.equal(await publish.isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ version: path.basename(root), rows: 3000, sections: 60, renderedRows: 30, stagedSelection: true, sectionBatch: true, crossPage: true, fullSearch: true, selectedOnly: true, mobile: true, screenshots: artifacts }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await browser?.close(); server?.close(); });
