// Synthetic, isolated UI/export coverage; no real tracker, account or upload service.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start } = require('./fixtures/bug-wizard-preview.cjs');
const root = path.resolve(__dirname, '..');
const artifacts = process.env.QA_REPORT_SCREENSHOTS || path.resolve(root, '../artifacts/checklist-tags', path.basename(root));
let server, browser;
async function main() {
  fs.mkdirSync(artifacts, { recursive: true });
  const fixture = await start(root); server = fixture.server;
  browser = await chromium.launch({ headless: true, ...(process.env.QA_REPORT_CHROMIUM && { executablePath: process.env.QA_REPORT_CHROMIUM }) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
  await page.goto(fixture.origin); await page.waitForSelector('.check-section');
  await page.waitForFunction(() => document.getElementById('saveState')?.getAttribute('aria-label') === 'Сохранено');
  await page.evaluate(() => {
    cloudHistoryEnabled = false;
    applyDraftLocally(normalizeDraft({ ...clone(DEFAULT_DRAFT), draftId: crypto.randomUUID(), reportId: crypto.randomUUID(),
      issueUrl: 'https://jira.example.test/browse/QA-1', environment: 'STAGE', overallStatus: 'НЕ ОК',
      sections: [{ id: 'test-section', title: 'Заказ', columns: [{ id: 'check', title: 'Проверка', width: 500 }], rows: [
        { id: 'api', status: 'НЕ ОК', cells: { check: 'Ошибка API при создании заказа' } },
        { id: 'form', status: 'НЕ ОК', cells: { check: 'Ошибка в форме заказа' } },
        { id: 'mixed', status: 'НЕ ОК', cells: { check: 'Ошибка интеграции формы и API' } },
        { id: 'plain', status: 'OK', cells: { check: 'Проверка без меток' } },
      ] }, { id: 'hidden-tags', title: 'Скрытый раздел', columns: [{ id: 'check', title: 'Проверка' }], rows: [
        { id: 'hidden-tag-row', status: 'ПОЧТИ ОК', cells: { check: 'Скрытый пункт' } },
      ] }],
    }));
  });
  assert.ok(await page.evaluate(() => {
    const tag = document.getElementById('tagFilterButton').getBoundingClientRect();
    const selection = document.getElementById('selectionToggle').getBoundingClientRect();
    const format = document.querySelector('.toolbar-format-trigger').getBoundingClientRect();
    const mic = document.getElementById('dictationButton').getBoundingClientRect();
    const filters = document.getElementById('reportStatusFilterBar');
    return tag.width >= 86 && filters.contains(document.getElementById('tagFilterButton'))
      && !document.querySelector('.editor-toolbar').contains(document.getElementById('tagFilterButton'))
      && tag.bottom <= format.top && selection.left > tag.right && mic.left > format.right;
  }));
  assert.equal(await page.locator('#tagFilterButton use').getAttribute('href'), '#icon-chevron-down');
  await page.locator('#tagFilterButton').click();
  assert.equal(await page.getByText('Меток пока нет', { exact: true }).isVisible(), true);
  const tagColumns = page.locator('#tagFilterPanel .qa-editor-tag-column input');
  assert.equal(await page.getByRole('checkbox', { name: 'Добавить столбец с метками', exact: true }).count(), 1);
  assert.equal(await tagColumns.isVisible(), true);
  assert.equal(await tagColumns.isChecked(), false);
  assert.equal(await page.locator('#tagFilterPanel input:visible').count(), 1);
  assert.equal(await page.locator('#tagFilterPanel .qa-tags-reset').isVisible(), false);
  assert.ok(await page.locator('#tagFilterPanel > details').evaluate(n => n.getBoundingClientRect().height < 180));
  await page.screenshot({ path: path.join(artifacts, 'empty-editor-filter.png'), fullPage: false });
  const closeTagMenu = page.getByRole('button', { name: 'Закрыть фильтр меток', exact: true });
  await closeTagMenu.click();
  await page.locator('.column-menu-button').first().click();
  assert.equal(await page.getByRole('button', { name: 'Добавить столбец меток', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '+ Столбец меток', exact: true }).count(), 0);
  await page.evaluate(() => closeFloatingMenu());

  // The report-level switch also updates tables hidden by a status filter.
  // A wide table with pinned columns needs to reveal Tags inside the unobscured area.
  const pinning = await page.evaluate(() => {
    const previous = draft.pinnedColumns;
    draft.pinnedColumns = { number: true, status: true };
    draft.sections[0].columns[0].width = 1320;
    renderSections();
    return previous;
  });
  await page.click('#selectionFilterButton');
  await page.uncheck('#selectionFilterAll');
  await page.check('#selectionFilterOptions input[value="НЕ ОК"]');
  await page.click('#selectionFilterApply');
  assert.equal(await page.locator('[data-section-id="hidden-tags"]').count(), 0);
  await page.click('#tagFilterButton');
  const pageTop = await page.evaluate(() => window.scrollY);
  await tagColumns.check();
  const waitForTagColumn = () => page.waitForFunction(() => {
    const section = document.querySelector('[data-section-id="test-section"]');
    const table = section.querySelector('.table-scroll');
    const header = section.querySelector('.section-header-scroll');
    const tags = header.querySelector('.qa-tags-column-header').getBoundingClientRect();
    const number = header.querySelector('.number-header').getBoundingClientRect();
    const rightColumn = document.body.classList.contains('pin-status-columns') ? '.status-header' : '.actions-header';
    const right = header.querySelector(rightColumn).getBoundingClientRect();
    return table.scrollLeft > 0 && Math.abs(table.scrollLeft - header.scrollLeft) <= 1 &&
      tags.left >= number.right - 1 && tags.right <= right.left + 1;
  });
  await waitForTagColumn();
  assert.equal(await page.evaluate(() => window.scrollY), pageTop);
  const highlight = page.locator('#sections .qa-tags-column-highlight');
  assert.equal(await highlight.count(), 4);
  assert.ok(await page.locator('[data-row-id="api"]').evaluate(row =>
    getComputedStyle(row.querySelector('.qa-tags-column')).backgroundColor !==
    getComputedStyle(row.querySelector('[data-column-id="check"]')).backgroundColor));
  await page.screenshot({ path: path.join(artifacts, 'revealed-tag-column.png') });
  await highlight.filter({ has: page.locator('.qa-tags-cell') }).first().hover();
  assert.equal(await highlight.count(), 0);
  await tagColumns.uncheck();
  await page.evaluate(async () => {
    draft.pinnedColumns.status = false;
    renderSections();
    await new Promise(requestAnimationFrame);
    const section = document.querySelector('[data-section-id="test-section"]');
    section.querySelector('.table-scroll').scrollLeft = 0;
    section.querySelector('.section-header-scroll').scrollLeft = 0;
  });
  await tagColumns.check();
  await waitForTagColumn();
  await page.evaluate(previous => {
    draft.pinnedColumns = previous;
    draft.sections[0].columns[0].width = 500;
    renderSections();
  }, pinning);
  assert.deepEqual(await page.evaluate(() => draft.sections.map(section => {
    const tags = section.columns.filter(QaReportTags.isColumn);
    return [tags.length, section.rows.every(row => row.cells[tags[0].id] === '')];
  })), [[1, true], [1, true]]);
  assert.equal(await page.locator('.qa-tags-cell').count(), 3);
  assert.equal(await page.getByRole('checkbox', { name: 'Показывать столбец меток', exact: true }).isChecked(), true);
  await tagColumns.uncheck();
  assert.equal(await page.locator('.qa-tags-cell').count(), 0);
  await tagColumns.check();
  await closeTagMenu.click();
  await page.click('#resetReportStatusFilter');
  assert.equal(await page.locator('[data-row-id="hidden-tag-row"] .qa-tags-cell').count(), 1);
  await page.click('#addSectionButton');
  assert.equal(await page.locator('.check-section').last().locator('.qa-tags-cell').count(), 1);
  await page.evaluate(() => {
    deleteSection(draft.sections.at(-1).id);
    deleteSection('hidden-tags');
  });

  await page.locator('[data-row-id="api"] .qa-tags-cell').click();
  const input = page.getByRole('textbox', { name: 'Название метки или поиск' });
  const picker = page.locator('.qa-tags-picker:popover-open');
  const colorPicker = page.getByRole('dialog', { name: 'Цвет метки', exact: true });
  const colorCode = colorPicker.getByRole('textbox', { name: 'Код цвета' });
  const changeColor = async (label, hex) => {
    await picker.getByRole('button', { name: `Редактировать метку «${label}»`, exact: true }).click();
    await picker.getByRole('button', { name: 'Изменить цвет', exact: true }).click();
    await colorCode.fill(hex);
    await colorPicker.getByRole('button', { name: 'Сохранить', exact: true }).click();
  };
  await input.fill('Backend');
  await picker.getByRole('button', { name: '+ Создать локальную метку' }).click();
  await changeColor('Backend', '#B87878');
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').evaluate(node => node.style.getPropertyValue('--tag-color')), '#B87878');
  await input.fill('BACKEND');
  assert.equal(await picker.getByRole('checkbox', { name: 'Backend (локальная)' }).isChecked(), true);
  assert.equal(await picker.getByRole('button', { name: '+ Создать локальную метку' }).isVisible(), false);
  await input.fill('Нужна аналитика'); await input.press('Enter');
  await page.screenshot({ path: path.join(artifacts, 'graphite-picker.png'), fullPage: false });
  await input.press('Escape');
  await page.locator('[data-row-id="form"] .qa-tags-cell').click();
  await input.fill('Frontend'); await input.press('Enter'); await input.press('Escape');
  await page.locator('[data-row-id="mixed"] .qa-tags-cell').click();
  await picker.getByRole('checkbox', { name: 'Backend (локальная)' }).check();
  await picker.getByRole('checkbox', { name: 'Frontend (локальная)' }).check();
  await input.press('Escape');
  // An older report may already have a custom tag column in only one table.
  const existingColumn = await page.evaluate(() => {
    const column = draft.sections[0].columns.find(QaReportTags.isColumn);
    column.title = 'Метки проекта';
    draft.sections.push(createSection('Раздел из старого отчёта'));
    renderSections();
    return { ...column };
  });
  await page.click('#tagFilterButton');
  assert.equal(await tagColumns.evaluate(input => input.indeterminate), true);
  await closeTagMenu.click();
  await page.locator('[data-row-id="api"] .row-menu-button').click();
  const rowTags = page.getByRole('button', { name: 'Метки пункта', exact: true });
  assert.equal(await rowTags.locator('use').getAttribute('href'), '#icon-tag');
  await page.screenshot({ path: path.join(artifacts, 'row-menu.png'), fullPage: false });
  await rowTags.click();
  assert.equal(await input.isVisible(), true);
  assert.equal(await page.locator('.check-section').last().locator('.qa-tags-cell').count(), 1);
  assert.deepEqual(await page.evaluate(() => draft.sections[0].columns.filter(QaReportTags.isColumn)), [existingColumn]);
  await input.press('Escape');
  await page.click('#tagFilterButton');
  await tagColumns.uncheck();
  assert.equal(await page.locator('.qa-tags-cell').count(), 0);
  await tagColumns.check();
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').first().textContent(), 'Backend');
  await closeTagMenu.click();
  await page.evaluate(() => {
    deleteSection(draft.sections.at(-1).id);
    draft.sections[0].columns.find(QaReportTags.isColumn).title = 'Метки';
    renderSections();
  });
  const exports = await page.evaluate(async () => {
    flushDraftFromDom(); await saveDraft();
    const packed = await QaReportFile.pack(draft), restored = await QaReportFile.unpack(packed.blob);
    const markup = generateMarkup(), imported = parseJiraMarkup(markup);
    const importedTags = imported.sections[0].columns.find(QaReportTags.isColumn);
    const scope = { include: ['Frontend'], exclude: ['Backend'], untagged: false, showTags: true };
    const selected = generateMarkup({ tagFilter: scope });
    const html = generateVisualPreview(draft, null, { tagFilter: scope });
    const xlsx = buildXlsxWorksheet({ tagFilter: scope }).sharedStringsXml;
    const shared = await QaReportFile.prepareSharedSnapshot(draft, sharedSnapshotOptions(draft, { tagFilter: scope }));
    const hidden = await QaReportFile.prepareSharedSnapshot(draft, sharedSnapshotOptions(draft, { tagFilter: { ...scope, showTags: false } }));
    const adf = typeof generateAdfDocument === 'function' ? generateAdfDocument() : null;
    return { restored: restored.document, imported: imported.sections[0].rows.map(row => QaReportTags.read(row.cells[importedTags.id])),
      selected, html, xlsx, shared: shared.snapshot, hidden: hidden.snapshot, adf };
  });
  assert.equal(exports.restored.sections[0].rows.length, 4);
  assert.equal(exports.restored.sections[0].columns[1].type, 'tags');
  const restoredTagId = exports.restored.sections[0].columns[1].id;
  assert.match(exports.restored.sections[0].rows[0].cells[restoredTagId], /Backend/);
  assert.match(exports.restored.sections[0].rows[0].cells[restoredTagId], /qa-tag-color-B87878/);
  assert.deepEqual(exports.imported[0], ['Backend', 'Нужна аналитика']);
  for (const output of [exports.selected, exports.html, exports.xlsx]) {
    assert.match(output, /Ошибка в форме заказа/);
    assert.doesNotMatch(output, /Ошибка API при создании заказа|Ошибка интеграции формы и API|Проверка без меток/);
  }
  assert.equal(exports.shared.sections[0].rows.length, 1);
  assert.equal(exports.shared.sections[0].columns[1].type, 'tags');
  assert.equal(exports.hidden.sections[0].columns.length, 1);
  if (exports.adf) { assert.match(JSON.stringify(exports.adf), /"type":"status"/); assert.equal(await page.evaluate(() => JSON.stringify(generateAdfDocument()) === JSON.stringify(generateAdfDocument())), true); }
  await page.getByRole('button', { name: 'Отбор пунктов по меткам', exact: true }).click();
  const tagBackground = locator => locator.evaluate(element => getComputedStyle(element).backgroundColor);
  const mixedTags = page.locator('[data-row-id="mixed"] .qa-tag');
  const frontendChoice = page.getByRole('button', { name: 'Показать: Frontend', exact: true });
  for (const theme of ['light', 'dark', 'graphite']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const frontend = await tagBackground(mixedTags.filter({ hasText: 'Frontend' }));
    assert.notEqual(frontend, await tagBackground(mixedTags.filter({ hasText: 'Backend' })));
    assert.equal(frontend, await tagBackground(frontendChoice));
    assert.equal(frontend, await tagBackground(page.locator('[data-row-id="form"] .qa-tag')));
  }
  await page.getByRole('button', { name: 'Показать: Frontend', exact: true }).click();
  await page.getByRole('button', { name: 'Скрыть метки', exact: true }).click();
  await page.getByRole('button', { name: 'Скрыть: Backend', exact: true }).click();
  assert.equal(await page.locator('#tagFilterPanel [data-selection="include"]').textContent(), 'Frontend');
  assert.equal(await page.locator('#tagFilterPanel [data-selection="exclude"]').textContent(), 'Backend');
  assert.equal(await page.locator('#tagFilterPanel [data-selection="exclude"]').evaluate(n => getComputedStyle(n).borderTopStyle), 'solid');
  assert.equal(await page.locator('#tagFilterPanel .qa-tags-editor-mode-row .qa-tags-reset').isVisible(), true);
  assert.equal(await page.locator('#sections tr[data-row-id]').count(), 1);
  assert.ok(await page.locator('#tagFilterPanel > details').evaluate(node => {
    const r = node.getBoundingClientRect();
    return r.top >= 12 && r.bottom <= innerHeight - 11 && node.contains(document.elementFromPoint(r.left + 12, r.top + 12));
  }));
  await page.screenshot({ path: path.join(artifacts, 'graphite-filter.png'), fullPage: true });
  await page.getByRole('button', { name: 'Просмотр', exact: true }).click();
  assert.equal(await page.locator('#previewModal .qa-tag').count(), 1);
  assert.equal(await page.locator('#previewModal .qa-tag').textContent(), 'Frontend');
  await page.screenshot({ path: path.join(artifacts, 'graphite-preview.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await page.click('#resetReportStatusFilter');
  assert.equal(await page.locator('#sections tr[data-row-id]').count(), 4);
  assert.equal(await page.locator('#resetReportStatusFilter').isDisabled(), true);
  // Adding tags in bulk populates the remaining tables and preserves other tags.
  await page.evaluate(() => {
    draft.sections.push(createSection('Раздел без меток'));
    renderSections();
  });
  await page.locator('#selectionToggle').click();
  await page.locator('[data-selection-row="api"]').check();
  await page.locator('[data-selection-row="form"]').check();
  await page.locator('#selectionTagsButton').click();
  const bulkPicker = page.locator('.qa-tags-picker:popover-open');
  assert.equal(await page.locator('#selectionTagsButton').getAttribute('aria-expanded'), 'true');
  assert.equal(await bulkPicker.getByRole('button', { name: 'Добавить метки', exact: true }).isDisabled(), true);
  assert.equal(await bulkPicker.getByRole('button', { name: 'Снять метки', exact: true }).isDisabled(), true);
  assert.equal(await bulkPicker.evaluate(panel => {
    const tab = panel.querySelector('.qa-tag-tabs button[aria-pressed="true"]');
    const marker = getComputedStyle(tab, '::after');
    const focus = getComputedStyle(panel.querySelector('.qa-tags-search'));
    return marker.height === '2px' && marker.backgroundColor === focus.outlineColor && focus.outlineWidth === '2px';
  }), true);
  if (process.env.QA_REPORT_TAGS_SELECTION_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_TAGS_SELECTION_SCREENSHOT });
  await input.fill('Проверить повторно');
  await input.press('Enter');
  await changeColor('Проверить повторно', '#4589D2');
  await page.getByRole('button', { name: 'Добавить метки', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('selectionTagsButton').getAttribute('aria-expanded') === 'false');
  assert.deepEqual(await page.evaluate(() => draft.sections[0].rows.slice(0, 2).map(QaReportTags.rowNames)), [
    ['Backend', 'Нужна аналитика', 'Проверить повторно'], ['Frontend', 'Проверить повторно'],
  ]);
  assert.deepEqual(await page.locator('.qa-tags-cell .qa-tag').filter({ hasText: 'Проверить повторно' }).evaluateAll(chips => chips.map(chip => chip.style.getPropertyValue('--tag-color'))), ['#4589D2', '#4589D2']);
  assert.equal(await page.locator('.check-section').last().locator('.qa-tags-cell').count(), 1);
  await page.locator('#selectionExit').click();
  await page.evaluate(() => {
    deleteSection(draft.sections.at(-1).id);
    window.tagScopeResult = askPublishScope();
  });
  const publishTags = page.locator('#tagScope-publish');
  assert.equal(await publishTags.isVisible(), false);
  await page.locator('#publishTagSettings > summary').click();
  assert.equal(await publishTags.isVisible(), true);
  await publishTags.getByRole('button', { name: 'Исключить метки', exact: true }).click();
  await publishTags.getByRole('button', { name: 'Исключить: Backend', exact: true }).click();
  assert.match(await page.locator('#publishScopeSummary').textContent(), /строк — 2/);
  await publishTags.getByRole('button', { name: 'Включить метки', exact: true }).click();
  await publishTags.getByRole('button', { name: 'Включить: Frontend', exact: true }).click();
  assert.match(await page.locator('#publishScopeSummary').textContent(), /строк — 1/);
  assert.equal(await publishTags.locator('[data-selection="include"]').count(), 1);
  assert.equal(await publishTags.locator('[data-selection="exclude"]').count(), 1);
  assert.equal(await publishTags.getByLabel('Включать пункты без меток').isChecked(), false);
  assert.equal(await publishTags.locator('.qa-tag-choice-mark:not([hidden])').count(), 2);
  await publishTags.getByLabel('Показывать метки получателю').uncheck();
  await publishTags.scrollIntoViewIfNeeded();
  await page.locator('#publishScopeModal .modal').screenshot({ path: path.join(artifacts, 'publish-tags.png') });
  await page.click('#acceptPublishScopeButton');
  const accepted = await page.evaluate(async () => { const result = await window.tagScopeResult; return { filter: result.tagFilter, body: generateMarkup(result) }; });
  assert.deepEqual(accepted.filter, { include: ['Frontend'], exclude: ['Backend'], untagged: false, showTags: false });
  assert.match(accepted.body, /Ошибка в форме заказа/);
  assert.doesNotMatch(accepted.body, /Метки|Backend|Frontend|Ошибка интеграции/);
  // Shared-link composition uses the same colored controls and actually removes matching rows.
  await page.route(fixture.origin + '/api/shared-reports/availability', route => route.fulfill({ json: { ok: true, enabled: true, requiresPublishToken: false } }));
  await page.evaluate(() => openShareReport({ currentTarget: document.getElementById('shareReportButton') }));
  await page.waitForSelector('#shareReportOptions:not([hidden])');
  const sharedTags = page.locator('#tagScope-share');
  const tagSummary = page.locator('#shareReportTagSettings > summary');
  const attachmentSummary = page.locator('#shareReportAttachmentSettings > summary');
  const sharedStatuses = page.locator('#shareReportStatuses input');
  assert.equal(await sharedStatuses.count(), 7);
  assert.equal(await sharedTags.isVisible(), false);
  assert.equal(await page.locator('#shareReportFiles').isVisible(), false);
  const shareDialog = page.locator('#shareReportModal > .modal');
  const shareFooter = page.locator('#shareReportFooter');
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 600 }]) {
    await page.setViewportSize(viewport);
    assert.ok(await shareDialog.locator('.share-report-body').evaluate(body =>
      body.scrollHeight === body.clientHeight && body.scrollWidth === body.clientWidth));
    const dialogBounds = await shareDialog.boundingBox(), footerBounds = await shareFooter.boundingBox();
    for (const summary of [tagSummary, attachmentSummary]) {
      await summary.click();
      assert.deepEqual(await shareDialog.boundingBox(), dialogBounds);
      assert.deepEqual(await shareFooter.boundingBox(), footerBounds);
      await summary.click();
      assert.deepEqual(await shareDialog.boundingBox(), dialogBounds);
    }
  }
  await page.screenshot({ path: path.join(artifacts, 'share-compact-mobile.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await sharedStatuses.first().check();
  await tagSummary.focus();
  await page.keyboard.press('Enter');
  assert.equal(await sharedTags.isVisible(), true);
  await attachmentSummary.focus();
  await page.keyboard.press('Space');
  assert.equal(await sharedTags.isVisible(), false);
  assert.equal(await sharedStatuses.first().isChecked(), true);
  const files = page.locator('#shareReportFiles');
  const dialogBounds = await shareDialog.boundingBox(), footerBounds = await shareFooter.boundingBox();
  assert.equal(await files.evaluate(input => getComputedStyle(input.closest('label')).backgroundColor), 'rgba(0, 0, 0, 0)');
  await files.uncheck();
  assert.equal(await page.locator('#shareReportAttachmentSummary').textContent(), 'Только изображения');
  assert.deepEqual(await shareDialog.boundingBox(), dialogBounds);
  assert.deepEqual(await shareFooter.boundingBox(), footerBounds);
  await tagSummary.click();
  assert.equal(await files.isVisible(), false);
  assert.equal(await files.isChecked(), false);
  await sharedTags.getByRole('button', { name: 'Исключить метки', exact: true }).click();
  await sharedTags.getByRole('button', { name: 'Исключить: Backend', exact: true }).click();
  assert.match(await page.locator('#sharedTagCount').textContent(), /2 из 4/);
  assert.equal(await page.locator('#shareReportTagSummary').textContent(), 'Есть отбор');
  await sharedTags.getByRole('button', { name: 'Включить метки', exact: true }).click();
  await sharedTags.getByRole('button', { name: 'Включить: Frontend', exact: true }).click();
  assert.match(await page.locator('#sharedTagCount').textContent(), /1 из 4/);
  assert.equal(await sharedTags.locator('.qa-tag-choice-mark:not([hidden])').count(), 2);
  await page.locator('#shareReportModal .modal').screenshot({ path: path.join(artifacts, 'share-tags.png') });
  const sharedFiltered = await page.evaluate(async () => (await QaReportFile.prepareSharedSnapshot(draft, sharedSnapshotOptions(draft, { tagFilter: tagScopes.share }))).snapshot);
  assert.deepEqual(sharedFiltered.sections[0].rows.map(row => row.id), ['form']);
  await sharedTags.getByRole('button', { name: 'Исключить метки', exact: true }).click();
  await sharedTags.getByRole('button', { name: 'Исключить: Frontend', exact: true }).click();
  assert.match(await page.locator('#sharedTagCount').textContent(), /0 из 4/);
  assert.equal(await page.locator('#shareReportPublish').isEnabled(), false);
  await sharedTags.getByRole('button', { name: 'Сбросить', exact: true }).click();
  assert.equal(await page.locator('#shareReportPublish').isEnabled(), true);
  assert.match(await page.locator('#sharedTagCount').textContent(), /4 из 4/);
  await tagSummary.click();
  assert.equal(await page.locator('#sharedTagCount').isVisible(), true);
  await tagSummary.click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await sharedTags.evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  await page.screenshot({ path: path.join(artifacts, 'share-tags-mobile.png'), fullPage: false });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.click('#shareReportClose');
  // HTML copy has its own visible tag selection, independent of the other channels.
  await page.evaluate(() => openHtmlCopyScope());
  const htmlTags = page.locator('#tagScope-html');
  assert.equal(await htmlTags.getByRole('heading', { name: 'Метки пунктов', exact: true }).isVisible(), true);
  await htmlTags.getByRole('button', { name: 'Исключить метки', exact: true }).click();
  await htmlTags.getByRole('button', { name: 'Исключить: Backend', exact: true }).click();
  assert.match(await page.locator('#htmlCopyScopeSummary').textContent(), /пунктов — 2/);
  await page.evaluate(() => closeHtmlCopyScope());
  for (const theme of ['light', 'dark', 'graphite']) {
    await page.evaluate(theme => applyTheme(theme), theme);
    await page.locator('[data-row-id="api"] .qa-tags-cell').click();
    assert.ok(await page.locator('.qa-tags-picker').evaluate(node => { const r = node.getBoundingClientRect(); return r.width <= 430 && r.height <= 490 && r.bottom <= innerHeight; }));
    await page.screenshot({ path: path.join(artifacts, `${theme}-compact.png`), fullPage: false });
    await input.press('Escape');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-row-id="api"] .qa-tags-cell').click();
  assert.ok(await page.locator('.qa-tags-picker').evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
  await page.screenshot({ path: path.join(artifacts, 'mobile-picker.png'), fullPage: false });
  await input.press('Escape');
  await page.locator('#tagFilterButton').click();
  assert.ok(await page.locator('#tagFilterPanel > details').evaluate(node => {
    const r = node.getBoundingClientRect(); return r.left >= 12 && r.right <= innerWidth - 11 && r.top >= 12 && r.bottom <= innerHeight - 11;
  }));
  await page.screenshot({ path: path.join(artifacts, 'mobile-filter.png'), fullPage: false });
  await page.locator('#tagFilterButton').click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => storeTagLibrary([{ id: crypto.randomUUID(), name: 'Платформа', color: '#5379DD' }]));
  await page.locator('[data-row-id="api"] .qa-tags-cell').click();
  const chipBounds = await picker.locator('.qa-tag-item-row .qa-tag').filter({ hasText: /^Backend$/ }).boundingBox();
  await picker.getByRole('button', { name: 'Редактировать метку «Backend»', exact: true }).click();
  const nameField = picker.getByRole('textbox', { name: 'Название метки', exact: true });
  assert.equal(await nameField.evaluate(node => node.previousElementSibling.type), 'checkbox');
  const inputBounds = await nameField.boundingBox();
  assert.equal(inputBounds.x, chipBounds.x);
  assert.ok(Math.abs(inputBounds.width - chipBounds.width) < 5);
  assert.deepEqual(await nameField.evaluate(node => [...node.parentElement.children].slice(-3).map(item =>
    item.getAttribute("aria-label")?.split(" «")[0] || item.textContent)), ['Сохранить название метки', 'Удалить метку', 'Локальная']);
  const typeAlignment = await picker.locator('.qa-tag-type').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().right));
  assert.equal(new Set(typeAlignment).size, 1);
  const saveName = picker.getByRole('button', { name: 'Сохранить название метки «Backend»', exact: true });
  assert.equal(await saveName.locator('use').getAttribute('href'), '#icon-check');
  await nameField.fill('API');
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').filter({ hasText: /^Backend$/ }).count(), 1);
  await picker.getByRole('button', { name: 'Изменить цвет', exact: true }).click();
  const colorTrigger = picker.getByRole('button', { name: 'Изменить цвет', exact: true });
  assert.equal(await colorTrigger.getAttribute('aria-expanded'), 'true');
  assert.ok(await colorPicker.evaluate(popup => {
    const trigger = popup.previousElementSibling.getBoundingClientRect();
    const bounds = popup.getBoundingClientRect();
    return popup.dataset.side === 'right' &&
      Math.abs(bounds.top + parseFloat(popup.style.getPropertyValue('--color-pointer-offset')) - (trigger.top + trigger.height / 2)) <= 1 &&
      getComputedStyle(popup, '::before').content !== 'none';
  }));
  const saveColor = colorPicker.getByRole('button', { name: 'Сохранить', exact: true });
  const cancelColor = colorPicker.getByRole('button', { name: 'Отмена', exact: true });
  assert.equal(await saveColor.evaluate(button => getComputedStyle(button).backgroundColor), 'rgb(62, 143, 248)');
  assert.equal(await cancelColor.evaluate(button => getComputedStyle(button).borderTopColor), 'rgb(66, 70, 80)');
  const [saveBounds, cancelBounds] = await Promise.all([saveColor.boundingBox(), cancelColor.boundingBox()]);
  assert.equal(saveBounds.height, 42);
  assert.equal(cancelBounds.height, saveBounds.height);
  assert.ok(saveBounds.width > cancelBounds.width && saveBounds.x - cancelBounds.x - cancelBounds.width === 12);
  assert.equal(await saveColor.evaluate(button => getComputedStyle(button).borderTopLeftRadius), '10px');
  await colorCode.fill('#AB68E7');
  assert.equal(await colorPicker.locator('.qa-tag').count(), 0);
  assert.ok(await colorCode.evaluate(node => {
    const field = node.getBoundingClientRect(), popup = node.closest('.qa-tag-color-popover').getBoundingClientRect();
    return Math.abs((field.left + field.right) - (popup.left + popup.right)) < 2;
  }));
  assert.equal(await nameField.inputValue(), 'API');
  assert.equal(await nameField.evaluate(node => node.style.getPropertyValue('--tag-color')), '#AB68E7');
  await page.screenshot({ path: path.join(artifacts, 'edit-color.png'), fullPage: false });
  const [pickerBounds, paletteBounds] = await Promise.all([picker.boundingBox(), colorPicker.boundingBox()]);
  const x = Math.floor(pickerBounds.x) - 6, y = Math.floor(pickerBounds.y) - 6;
  const right = Math.ceil(paletteBounds.x + paletteBounds.width) + 6;
  const bottom = Math.ceil(Math.max(pickerBounds.y + pickerBounds.height, paletteBounds.y + paletteBounds.height)) + 6;
  await page.screenshot({ path: path.join(artifacts, 'edit-tag-detail.png'), clip: { x, y, width: right - x, height: bottom - y } });
  await colorPicker.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.qa-tag-name-input')?.style.getPropertyValue('--tag-color') === '#B87878');
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').filter({ hasText: /^Backend$/ }).count(), 1);
  await saveName.click();
  assert.equal(await nameField.count(), 0);
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').filter({ hasText: /^API$/ }).evaluate(node => node.style.getPropertyValue('--tag-color')), '#B87878');
  await picker.getByRole('button', { name: 'Редактировать метку «API»', exact: true }).click();
  await picker.getByRole('button', { name: 'Сделать глобальной' }).click();
  assert.equal(await picker.getByRole('checkbox', { name: 'API (глобальная)' }).isChecked(), true);
  const snapshot = await page.evaluate(async () => {
    const packed = await QaReportFile.pack(draft);
    const restored = await QaReportFile.unpack(packed.blob);
    const tagColumn = restored.document.sections[0].columns.find(QaReportTags.isColumn);
    return QaReportTags.entries(restored.document.sections[0].rows[0].cells[tagColumn.id]).find(entry => entry.name === 'API');
  });
  assert.equal(snapshot.color, '#B87878');
  assert.ok(snapshot.id);
  await picker.getByRole('button', { name: 'Управление глобальными метками' }).click();
  const tagSettings = page.locator('[data-settings-panel="tags"]');
  await tagSettings.getByRole('button', { name: '+ Добавить метку' }).click();
  await tagSettings.getByRole('textbox', { name: 'Название', exact: true }).fill('Дымовое');
  await tagSettings.getByRole('textbox', { name: 'Код цвета' }).fill('#669D66');
  await page.screenshot({ path: path.join(artifacts, 'tag-settings.png'), fullPage: true });
  await page.locator('#saveJiraSettingsButton').click();
  await page.locator('#closeJiraSettingsButton').click();
  await page.evaluate(() => {
    window.reportBeforeTagTest = JSON.parse(JSON.stringify(draft));
    applyDraftLocally(normalizeDraft({ ...clone(DEFAULT_DRAFT), draftId: crypto.randomUUID(), reportId: crypto.randomUUID() }));
    showTagColumns();
  });
  await page.locator('.qa-tags-cell').first().click();
  await picker.getByRole('button', { name: 'Глобальные', exact: true }).click();
  assert.equal(await picker.getByRole('checkbox', { name: 'Дымовое (глобальная)' }).isVisible(), true);
  assert.equal(await picker.getByRole('checkbox', { name: 'Нужна аналитика (локальная)' }).count(), 0);
  await picker.getByRole('checkbox', { name: 'API (глобальная)' }).check();
  await picker.getByRole('button', { name: 'Редактировать метку «API»', exact: true }).click();
  await nameField.fill('API v2');
  // Saving colour preserves the pending name. Enter saves that name separately.
  await picker.getByRole('button', { name: 'Изменить цвет', exact: true }).click();
  await colorCode.fill('#AB68E7');
  await colorPicker.getByRole('button', { name: 'Сохранить', exact: true }).click();
  assert.equal(await nameField.inputValue(), 'API v2');
  assert.equal(await page.locator('.qa-tags-cell .qa-tag').first().textContent(), 'API');
  await nameField.press('Enter');
  await input.press('Escape');
  await page.evaluate(() => applyDraftLocally(window.reportBeforeTagTest));
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').filter({ hasText: /^API v2$/ }).evaluate(node => node.style.getPropertyValue('--tag-color')), '#AB68E7');
  await page.locator('[data-row-id="api"] .qa-tags-cell').click();
  await picker.getByRole('button', { name: 'Удалить метку «Нужна аналитика» из чек-листа', exact: true }).click();
  await picker.getByRole('button', { name: 'Удалить', exact: true }).click();
  assert.equal(await page.locator('[data-row-id="api"] .qa-tag').filter({ hasText: 'Нужна аналитика' }).count(), 0);
  await input.press('Escape');
  await page.click('#tagFilterButton');
  const globals = page.locator('#tagFilterPanel .qa-tag-filter-group').filter({ hasText: 'Глобальные' });
  await globals.getByRole('button', { name: 'Показать: API v2' }).click();
  assert.deepEqual(await page.locator('#sections tr[data-row-id]').evaluateAll(rows => rows.map(row => row.dataset.rowId)), ['api', 'mixed']);
  await page.getByRole('button', { name: 'Скрыть метки', exact: true }).click();
  await globals.getByRole('button', { name: 'Скрыть: API v2' }).click();
  assert.equal(await page.locator('[data-row-id="api"]').count(), 0);
  await page.click('#resetReportStatusFilter');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-row-id="api"] .qa-tags-cell').click();
  await picker.getByRole('button', { name: 'Редактировать метку «API v2»', exact: true }).click();
  await picker.getByRole('button', { name: 'Изменить цвет', exact: true }).click();
  assert.ok(await colorPicker.evaluate(popup => {
    const bounds = popup.getBoundingClientRect();
    return ['above', 'below'].includes(popup.dataset.side) && bounds.left >= 12 && bounds.right <= innerWidth - 11 &&
      bounds.top >= 12 && bounds.bottom <= innerHeight - 11;
  }));
  await colorPicker.getByRole('button', { name: 'Отмена', exact: true }).click();
  await input.press('Escape');
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.evaluate(() => {
    const library = loadTagLibrary();
    for (let i = 1; i <= 16; i++) library.push({ id: crypto.randomUUID(), name: `Метка ${i}`, color: null });
    storeTagLibrary(library);
    const section = draft.sections[0];
    for (let i = 0; i < 8; i++) section.rows.push(createRow(section.columns));
    renderSections();
    window.scrollTo(0, 0);
  });
  const rowAnchor = page.locator('[data-row-id="api"] .qa-tags-cell');
  await rowAnchor.click();
  const fixedBounds = await picker.boundingBox();
  const anchorBounds = await rowAnchor.boundingBox();
  assert.ok(Math.min(Math.abs(fixedBounds.y - anchorBounds.y - anchorBounds.height),
    Math.abs(anchorBounds.y - fixedBounds.y - fixedBounds.height)) <= 11);
  await picker.getByRole('button', { name: 'Глобальные', exact: true }).click();
  assert.deepEqual(await picker.boundingBox(), fixedBounds);
  await picker.getByRole('button', { name: 'В этом чек-листе', exact: true }).click();
  assert.deepEqual(await picker.boundingBox(), fixedBounds);
  await picker.getByRole('button', { name: 'Глобальные', exact: true }).click();
  const list = picker.locator('.qa-tag-list');
  const scrollStyle = await list.evaluate(node => {
    const css = getComputedStyle(node);
    const popup = getComputedStyle(node.closest('.qa-tags-picker'));
    return { overflow: node.scrollHeight > node.clientHeight, width: css.scrollbarWidth,
      themed: css.scrollbarColor !== 'auto' && css.scrollbarColor === popup.scrollbarColor,
      edges: [css.borderTopWidth, css.borderBottomWidth] };
  });
  assert.deepEqual(scrollStyle, { overflow: true, width: 'thin', themed: true, edges: ['1px', '1px'] });
  const bottomItem = list.locator('.qa-tag-item').last();
  const editLast = bottomItem.getByRole('button', { name: 'Редактировать метку «Метка 16»' });
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  assert.equal(await picker.isVisible(), true);
  await editLast.click();
  await page.waitForFunction(() => {
    const list = document.querySelector('.qa-tag-list');
    const bounds = list.getBoundingClientRect();
    const row = list.querySelector('.is-editing').getBoundingClientRect();
    return row.top >= bounds.top && row.bottom <= bounds.bottom + 1;
  });
  await nameField.press('Escape');
  await bottomItem.getByRole('button', { name: 'Удалить метку «Метка 16» из чек-листа', exact: true }).click();
  await page.waitForFunction(() => {
    const list = document.querySelector('.qa-tag-list');
    const bounds = list.getBoundingClientRect();
    const row = list.querySelector('.qa-tag-confirm').closest('.qa-tag-item').getBoundingClientRect();
    return row.top >= bounds.top && row.bottom <= bounds.bottom + 1;
  });
  assert.ok(await page.evaluate(() => {
    const before = window.scrollY;
    window.scrollBy(0, before > 60 ? -60 : 110);
    return window.scrollY !== before;
  }));
  await picker.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 820, height: 860 });
  await rowAnchor.click();
  const tableScroll = page.locator('[data-section-id="test-section"] .table-scroll');
  assert.ok(await tableScroll.evaluate(node => node.scrollWidth > node.clientWidth));
  await tableScroll.evaluate(node => { node.scrollLeft = node.scrollLeft ? 0 : node.scrollWidth; });
  await picker.waitFor({ state: 'hidden' });

  // The real shared reader consumes a safe, structured snapshot, with no HTML injection.
  const id = 'a'.repeat(32);
  await page.route(fixture.origin + '/shared-report/' + id, route => route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'shared-report.html'), 'utf8') }));
  await page.route(fixture.origin + '/api/shared-reports/' + id + '**', route => route.fulfill({ json: { ok: true, report: { ...exports.shared, id, createdAt: new Date().toISOString(), files: [], answers: [], answerFiles: [], canReply: false } } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(fixture.origin + '/shared-report/' + id + '#' + 'b'.repeat(43));
  await page.waitForSelector('#report:not([hidden]) .qa-tag');
  assert.equal(await page.locator('#report .qa-tag').textContent(), 'Frontend');
  await page.screenshot({ path: path.join(artifacts, 'shared-view.png'), fullPage: true });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ version: path.basename(root), tags: true, compact: true, filters: true, import: true, exports: true, portable: true, bulk: true, sharedView: true, screenshots: artifacts }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { await browser?.close(); server?.close(); });
