// Real label clicks are essential: checking the input directly misses the Chromium crash.
// All content and API responses are synthetic; no server or user history is used.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { assertRoundedReportCorners, assertGlassShowsContent, assertSoftDetailsEdges } = require('./helpers/report-corners.cjs');
const { assertHeaderGlass, assertSoftHeaderEdges } = require('./helpers/report-header-glass.cjs');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const origin = 'http://qa-report.test';
const reportId = 'a'.repeat(32);
const clarification = 'ТРЕБУЕТ УТОЧНЕНИЯ';
const sections = [7, 5, 4].map((count, sectionIndex) => ({
  id: `section-${sectionIndex}`, title: `Раздел ${sectionIndex + 1}`,
  columns: Array.from({ length: count }, (_, index) => ({ id: `c${index}`, title: `Колонка ${index}`, label: `Колонка ${index}` })),
  rows: Array.from({ length: sectionIndex ? 1 : 7 }, (_, index) => ({
    id: `row-${index}`, number: `${index + 1}.`,
    status: sectionIndex === 2 ? 'НЕ ПРОВЕРЕНО' : sectionIndex === 1 ? 'НЕ ОК'
      : ['OK', clarification, 'OK', 'OK', 'OK', 'НЕ ОК', 'OK'][index],
    cells: Object.fromEntries(Array.from({ length: count }, (_, column) => [`c${column}`, `Пункт ${index + 1}, колонка ${column}`])),
  })),
}));
const report = { title: 'Проверка фильтра', issueUrl: 'https://jira.example/browse/QA-123', environment: 'STAGE', overallStatus: 'OK',
  intro: '<p>Описание проверки</p><p>Контекст и условия проверки</p><p>Дополнительные сведения</p>', sections };
const published = { ...report, intro: { text: 'Описание проверки' }, canReply: false,
  sections: sections.map(section => ({ ...section, rows: section.rows.map(row => ({ ...row,
    cells: Object.fromEntries(Object.entries(row.cells).map(([key, text]) => [key, { text }])),
  })) })) };
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const start = index.indexOf('<dialog class="qa-report-view report-preview"');
const end = index.indexOf('<div class="modal-backdrop publish-progress-backdrop"', start);
assert.ok(start >= 0 && end > start);
const previewHtml = '<!doctype html><html lang="ru" data-theme="graphite"><head><meta charset="utf-8">'
  + ['styles.css', 'report-view.css', 'status-palette.css', 'ui-radius.css'].map(file => `<link rel="stylesheet" href="/${file}">`).join('')
  + ['tracker-links.js', 'file-preview.js', 'shared-table-layout.js', 'report-text-format.js', 'report-view.js'].map(file => `<script defer src="/${file}"></script>`).join('')
  + '</head><body>' + index.slice(start, end) + '</body></html>';

async function verifyOrder(page, { viewId, orderId, compactId, headingId }) {
  const view = page.locator(viewId);
  const order = page.locator(orderId);
  const trigger = order.getByRole('button', { name: /^Сортировка:/ });
  const menu = order.getByRole('menu');
  const original = menu.getByRole('menuitemradio', { name: 'Как в отчёте' });
  const priority = menu.getByRole('menuitemradio', { name: 'По статусу' });
  const firstPoint = view.locator('.report-section tbody tr .point-index').first();
  const settings = compactId && page.locator(compactId);
  const openSettings = async () => {
    if (settings && await settings.isVisible() && await settings.getAttribute('open') === null)
      await settings.locator(':scope > summary').click();
  };
  await openSettings();
  const focused = locator => locator.evaluate(node => node === document.activeElement);
  const originalPoint = await firstPoint.textContent();

  await trigger.click();
  assert.equal(await original.getAttribute('aria-checked'), 'true');
  const themes = await order.evaluate(node => {
    const root = document.documentElement;
    const active = root.dataset.theme;
    const filter = node.closest('.toolbar').querySelector('.report-filter-panel, .preview-filter-panel');
    const menu = node.querySelector('[role="menu"]');
    const read = el => getComputedStyle(el).backgroundColor;
    const values = ['light', 'dark', 'graphite'].map(theme => {
      root.dataset.theme = theme;
      return [read(menu), read(filter)];
    });
    root.dataset.theme = active;
    return values;
  });
  assert.ok(themes.every(([menuSurface, filterSurface]) => menuSurface === filterSurface));
  assert.equal(new Set(themes.map(([surface]) => surface)).size, 3);
  if (process.env.QA_REPORT_SCREENSHOTS) {
    const folder = process.env.QA_REPORT_SCREENSHOTS;
    fs.mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: path.join(folder, `${orderId.slice(1)}-${page.viewportSize().width}.png`) });
  }

  await trigger.click();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false', 'Clicking the trigger again closes the menu');
  await trigger.press('Enter');
  assert.equal(await focused(original), true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(priority), true);
  await page.keyboard.press('Enter');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(await focused(trigger), true);
  assert.match(await trigger.textContent(), /По статусу/);
  assert.notEqual(await firstPoint.textContent(), originalPoint, 'Selecting priority reorders the report');

  await trigger.press('ArrowUp');
  assert.equal(await priority.getAttribute('aria-checked'), 'true');
  assert.equal(await focused(priority), true);
  const fits = await menu.evaluate(panel => {
    const bounds = panel.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= document.documentElement.clientWidth;
  });
  assert.equal(fits, true);
  await page.keyboard.press('Escape');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(await focused(trigger), true);
  await trigger.click();
  await page.keyboard.press('Shift+Tab');
  await page.waitForFunction(id => document.querySelector(id + ' button').getAttribute('aria-expanded') === 'false', orderId);
  await trigger.click();
  await page.locator(headingId).click();
  assert.equal(await order.locator('.toolbar-order-trigger').getAttribute('aria-expanded'), 'false');

  await openSettings();
  await trigger.click();
  await original.click();
  assert.equal(await firstPoint.textContent(), originalPoint);
  assert.match(await trigger.textContent(), /Как в отчёте/);
  if (settings && await settings.isVisible() && await settings.getAttribute('open') !== null)
    await settings.locator(':scope > summary').click();
}

async function verifyFilter(page, { filterId, countId, headingId, expectedTotal = 9 }) {
  const filter = page.locator(filterId);
  const summary = filter.locator('summary');
  const options = filter.locator('fieldset');
  const readSurface = () => summary.evaluate(node => {
    const { backgroundColor, borderColor } = getComputedStyle(node);
    return { backgroundColor, borderColor };
  });
  const settings = page.locator(filterId === '#previewFilter' ? '#previewModal .preview-toolbar-settings' : '#report-toolbar-settings');
  const ensureAvailable = async () => {
    if (await settings.isVisible() && await settings.getAttribute('open') === null)
      await settings.locator(':scope > summary').click();
  };
  await ensureAvailable();
  const expectCount = async count => {
    await page.waitForFunction(({ countId, count, expectedTotal }) => document.querySelector(countId).textContent === `${count} из ${expectedTotal}`,
      { countId, count, expectedTotal });
  };
  assert.match(await summary.textContent(), /Статусы:\s*4 из 4/);
  await page.mouse.move(0, 0);
  const defaultSurface = await readSurface();
  for (let iteration = 0; iteration < 6; iteration++) {
    await ensureAvailable();
    await summary.click();
    // Clicking the label blurs the summary before the browser focuses the input.
    await options.getByText(clarification, { exact: true }).click();
    await expectCount(1);
    assert.match(await summary.textContent(), /Статусы:\s*1 из 4/);
    assert.deepEqual(await readSurface(), defaultSurface);
    assert.notEqual(await filter.getAttribute('open'), null, 'Label activation keeps the menu open');
    assert.equal(await options.locator(`input[value="${clarification}"]`).isChecked(), true);
    await options.getByText('НЕ ОК', { exact: true }).click();
    await expectCount(3);
    assert.match(await summary.textContent(), /Статусы:\s*2 из 4/);
    await options.getByText(clarification, { exact: true }).click();
    await expectCount(2);
    await filter.getByRole('button', { name: 'Все пункты', exact: true }).click();
    await expectCount(expectedTotal);
    assert.match(await summary.textContent(), /Статусы:\s*4 из 4/);
    assert.equal(await filter.getAttribute('open'), null);
    assert.equal(await summary.evaluate(node => node === document.activeElement), true);
  }
  // Direct checkbox activation, Escape and outside clicks still behave normally.
  await ensureAvailable();
  await summary.click();
  await options.locator(`input[value="${clarification}"]`).check();
  await expectCount(1);
  await options.locator(`input[value="${clarification}"]`).press('Escape');
  assert.equal(await filter.getAttribute('open'), null);
  assert.equal(await summary.evaluate(node => node === document.activeElement), true);
  await summary.click();
  await page.locator(headingId).click();
  assert.equal(await filter.getAttribute('open'), null);
  await ensureAvailable();
  await summary.click();
  // Tab between controls must stay usable; leaving the menu closes it.
  await summary.press('Tab');
  assert.notEqual(await filter.getAttribute('open'), null);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await summary.evaluate(node => node === document.activeElement), true);
  await summary.press('Shift+Tab');
  await page.waitForFunction(filterId => !document.querySelector(filterId).open, filterId);
  await expectCount(1);
}

async function verifyHeader(page, root) {
  const layout = await page.locator(root).evaluate(node => {
    const header = node.querySelector('.toolbar');
    const h = header.getBoundingClientRect();
    const blocks = [...node.querySelectorAll('.report-overview, .report-scroll-frame, .answer-panel')]
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .map(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; });
    const controls = [...header.querySelectorAll('#previewFilter summary, #report-filter summary, .toolbar-select-order, .toolbar-info > *, .answer-view-control')]
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .map(el => { const r = el.getBoundingClientRect(); return { top: r.top - h.top, bottom: h.bottom - r.bottom, height: r.height }; });
    return { left: h.left, right: h.right, top: h.top, height: h.height, controls, radius: getComputedStyle(header).borderRadius,
      blocks, viewport: document.documentElement.clientWidth };
  });
  assert.equal(layout.radius, '14px', 'Reading header uses the editor radius');
  assert.equal(layout.top, 8, 'Reading header has the editor top inset');
  if (layout.viewport >= 1191) assert.equal(layout.height, 48, 'Reading header matches the editor height');
  if (layout.viewport >= 1191) assert.ok(layout.controls.every(control => Math.abs(control.top - control.bottom) <= 1), `Reading controls are vertically centered: ${JSON.stringify(layout.controls)}`);
  assert.ok(layout.left > 0 && layout.right < layout.viewport, 'Reading header is inset');
  assert.ok(layout.blocks.length && layout.blocks.every(block => block.left >= layout.left && block.right <= layout.right),
    'Report and answer blocks fit inside header width');
  if (root === '#previewModal') assert.ok(layout.blocks.every(block => Math.abs(block.left - layout.left) < 1 && Math.abs(block.right - layout.right) < 1),
    'Preview details and table have the same width as the header');
}

async function getThemeHeaderStyles(page, selector, includeEditor = false) {
  return page.evaluate(({ selector, includeEditor }) => {
    const toolbar = document.querySelector(selector);
    const originalTheme = document.documentElement.getAttribute('data-theme');
    const editor = includeEditor ? document.createElement('header') : null;
    if (editor) { editor.className = 'topbar'; document.body.append(editor); }
    const read = node => {
      const css = getComputedStyle(node);
      return Object.fromEntries(['backgroundColor', 'backgroundImage', 'borderTopColor', 'boxShadow', 'backdropFilter', 'borderRadius'].map(name => [name, css[name]]));
    };
    const result = {};
    for (const theme of ['light', 'dark', 'graphite']) {
      document.documentElement.setAttribute('data-theme', theme);
      result[theme] = { toolbar: read(toolbar), ...(editor ? { editor: read(editor) } : {}) };
    }
    editor?.remove();
    if (originalTheme === null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', originalTheme);
    return result;
  }, { selector, includeEditor });
}

async function main() {
  const browser = await chromium.launch({ headless: process.env.QA_REPORT_HEADED !== '1',
    channel: process.env.QA_REPORT_BROWSER || undefined, args: ['--force-renderer-accessibility'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1460, height: 900 }, serviceWorkers: 'block' });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/preview-test') return route.fulfill({ contentType: 'text/html', body: previewHtml });
      if (url.pathname === `/api/shared-reports/${reportId}`) return route.fulfill({ json: { report: published } });
      if (url.pathname === `/api/shared-reports/${reportId}/attachment-status`) return route.fulfill({ json: { pending: [] } });
      if (['/icons/brand-light.png', '/icons/brand-dark.png'].includes(url.pathname))
        return route.fulfill({ path: path.join(root, url.pathname.slice(1)), contentType: 'image/png' });
      const name = url.pathname.startsWith('/shared-report/') ? 'shared-report.html' : path.basename(url.pathname);
      if (!/\.(?:js|css|html|svg)$/.test(name) || !fs.existsSync(path.join(root, name))) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ path: path.join(root, name), contentType: name.endsWith('.js') ? 'text/javascript'
        : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : 'text/html' });
    });
    const page = await context.newPage();
    const failures = [];
    page.on('crash', () => failures.push('Renderer crashed'));
    page.on('pageerror', error => failures.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(`${origin}/preview-test`);
    await page.evaluate(report => QaReportView.createPreview(document.querySelector('#previewModal'), () => {}, node => node.textContent)(report), report);
    const headerStyles = await getThemeHeaderStyles(page, '#previewModal > .toolbar', true);
    for (const [theme, styles] of Object.entries(headerStyles)) assert.deepEqual(styles.toolbar, styles.editor, `Preview header must match editor in ${theme}`);
    assert.equal(await page.locator('#previewTitle').textContent(), 'QA-123');
    assert.equal(await page.locator('#previewTitle').getAttribute('title'), 'Проверка фильтра');
    assert.equal(await page.locator('#previewModal .report-scroll-frame').evaluate(el => getComputedStyle(el).borderRadius), '12px');
    assert.equal(await page.locator('#previewFilter summary').evaluate(el => getComputedStyle(el).borderRadius), '9px');
    for (const width of [1200, 1366, 1460, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await verifyHeader(page, '#previewModal');
    }
    await page.setViewportSize({ width: 1460, height: 900 });
    if (process.env.QA_REPORT_SCREENSHOTS) { fs.mkdirSync(process.env.QA_REPORT_SCREENSHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'preview-desktop.png') }); }
    await page.setViewportSize({ width: 1460, height: 450 });
    await page.locator('#previewOverview .overview-pin').click();
    await page.locator('#previewModal .report-content').evaluate(el => { el.scrollTop = 200; });
    const pinned = await page.evaluate(() => {
      const overview = document.querySelector('#previewOverview');
      const frame = document.querySelector('#previewModal .report-content');
      const head = frame.querySelector('thead');
      const title = frame.querySelector('.report-section > h2');
      const documentArea = document.querySelector('#previewModal .report-document');
      const gapMask = getComputedStyle(documentArea, '::before');
      return { detailsBottom: overview.getBoundingClientRect().bottom, frameTop: frame.getBoundingClientRect().top,
        titleTop: title.getBoundingClientRect().top, titleBottom: title.getBoundingClientRect().bottom,
        headTop: head.getBoundingClientRect().top, blur: getComputedStyle(overview).backdropFilter,
        leftRadius: getComputedStyle(title).borderTopLeftRadius, rightRadius: getComputedStyle(title).borderTopRightRadius,
        maskBottom: documentArea.getBoundingClientRect().top + parseFloat(gapMask.top) + parseFloat(gapMask.height) };
    });
    assert.ok(pinned.frameTop < pinned.detailsBottom && pinned.headTop >= pinned.detailsBottom, JSON.stringify(pinned));
    assert.ok(pinned.titleTop >= pinned.detailsBottom && Math.abs(pinned.headTop - pinned.titleBottom) < 2, JSON.stringify(pinned));
    assert.ok(pinned.maskBottom >= pinned.titleTop, JSON.stringify(pinned));
    await assertRoundedReportCorners(page, '#previewModal');
    await assertGlassShowsContent(page, '#previewModal', '#previewOverview');
    await assertSoftDetailsEdges(page, '#previewModal', '#previewOverview');
    await assertHeaderGlass(page, '#previewModal');
    await assertSoftHeaderEdges(page, '#previewModal');
    assert.match(pinned.blur, /blur\(/);
    assert.equal(pinned.leftRadius, '12px');
    assert.equal(pinned.rightRadius, '12px');
    if (process.env.QA_REPORT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'preview-pinned-scroll.png') });
    await page.locator('#previewModal .report-content').evaluate(async frame => {
      const section = frame.querySelector('.report-section');
      const title = section.querySelector('h2').getBoundingClientRect();
      const head = section.querySelector('thead').getBoundingClientRect();
      frame.scrollTop += section.getBoundingClientRect().bottom - (title.bottom + head.height / 2);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const transition = await page.locator('#previewModal .report-section').first().evaluate(section => ({
      titleBottom: section.querySelector('h2').getBoundingClientRect().bottom,
      headTop: section.querySelector('thead').getBoundingClientRect().top,
    }));
    assert.ok(transition.headTop >= transition.titleBottom - 2, JSON.stringify(transition));
    await page.locator('#previewOverview .overview-pin').click();
    await page.locator('#previewModal .overview-toggle').click();
    await page.locator('#previewModal .report-content').evaluate(async frame => {
      frame.scrollTop = 250;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const toolbarBottom = (await page.locator('#previewModal > .toolbar').boundingBox()).y + (await page.locator('#previewModal > .toolbar').boundingBox()).height;
    const coverage = await page.locator('#previewModal').evaluate(root => {
      const title = root.querySelector('.report-section > h2').getBoundingClientRect();
      const toolbar = root.querySelector(':scope > .toolbar').getBoundingClientRect();
      const frame = root.querySelector('.report-scroll-frame');
      const bounds = frame.getBoundingClientRect();
      return { titleTop: title.top, maskBottom: root.getBoundingClientRect().top + parseFloat(getComputedStyle(root, '::before').height),
        left: bounds.left - toolbar.left, right: bounds.right - toolbar.right,
        rightBorder: getComputedStyle(frame).borderRightColor };
    });
    assert.ok(coverage.maskBottom >= coverage.titleTop, JSON.stringify(coverage));
    assert.ok(Math.abs(coverage.left) < 1 && Math.abs(coverage.right) < 1, JSON.stringify(coverage));
    await assertRoundedReportCorners(page, '#previewModal');
    await assertHeaderGlass(page, '#previewModal');
    const markerY = Math.ceil(toolbarBottom + 1);
    const marker = await page.addStyleTag({ content: `#previewModal .report-content::after { content: ''; position: fixed; top: ${markerY}px; left: 300px; width: 300px; height: 4px; background: white; z-index: 7; pointer-events: none; }` });
    const clip = { x: 300, y: markerY, width: 300, height: 4 };
    const masked = await page.screenshot({ clip });
    const disableMask = await page.addStyleTag({ content: '#previewModal::before { visibility: hidden !important; }' });
    const exposed = await page.screenshot({ clip });
    assert.equal(masked.equals(exposed), false, 'Preview mask obscures high-contrast content in the gap');
    await marker.evaluate(el => el.remove());
    const emptyGap = await page.screenshot({ clip });
    assert.equal(exposed.equals(emptyGap), false, 'The marker is actually visible without the preview mask');
    await disableMask.evaluate(el => el.remove());
    await page.setViewportSize({ width: 1460, height: 900 });
    await verifyOrder(page, { viewId: '#previewModal', orderId: '#previewOrder', headingId: '#previewTitle',
      compactId: '#previewModal .preview-toolbar-settings' });
    await verifyFilter(page, { filterId: '#previewFilter', countId: '#previewModal .counts', headingId: '#previewTitle' });
    await page.locator('#previewFilter summary').click();
    await page.locator('#previewFilter .preview-filter-reset').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await verifyHeader(page, '#previewModal');
    await verifyOrder(page, { viewId: '#previewModal', orderId: '#previewOrder', headingId: '#previewTitle',
      compactId: '#previewModal .preview-toolbar-settings' });
    await verifyFilter(page, { filterId: '#previewFilter', countId: '#previewModal .counts', headingId: '#previewTitle' });
    await page.setViewportSize({ width: 1460, height: 900 });
    await page.goto(`${origin}/shared-report/${reportId}#${'A'.repeat(43)}`);
    await page.locator('#report').waitFor({ state: 'visible' });
    const sharedHeaderStyles = await getThemeHeaderStyles(page, '#report > .toolbar');
    for (const [theme, styles] of Object.entries(sharedHeaderStyles)) assert.deepEqual(styles.toolbar, headerStyles[theme].editor, `Shared header must match editor in ${theme}`);
    assert.equal(await page.locator('#report .report-scroll-frame').evaluate(el => getComputedStyle(el).borderRadius), '12px');
    assert.equal(await page.locator('#report-filter summary').evaluate(el => getComputedStyle(el).borderRadius), '9px');
    for (const width of [1200, 1366, 1460, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await verifyHeader(page, '#report');
    }
    await page.setViewportSize({ width: 1460, height: 900 });
    if (process.env.QA_REPORT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'shared-desktop.png') });
    const sharedSelectors = { filterId: '#report-filter', countId: '#report-count', headingId: '#report-title' };
    await verifyOrder(page, { viewId: '#report', orderId: '#report-order', headingId: '#report-title', compactId: '#report-toolbar-settings' });
    await verifyFilter(page, sharedSelectors);
    await page.locator('#report-filter summary').click();
    await page.locator('#report-filter-reset').click();
    await page.getByRole('button', { name: 'В таблице', exact: true }).click();
    await verifyFilter(page, sharedSelectors);
    await page.getByRole('button', { name: 'Справа', exact: true }).click();
    await verifyHeader(page, '#report');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('#report').waitFor({ state: 'visible' });
    await verifyHeader(page, '#report');
    if (process.env.QA_REPORT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'shared-mobile.png') });
    await verifyOrder(page, { viewId: '#report', orderId: '#report-order', headingId: '#report-title', compactId: '#report-toolbar-settings' });
    await verifyFilter(page, sharedSelectors);
    assert.deepEqual(failures, []);
    if (process.env.QA_REPORT_SCREENSHOTS) {
      fs.mkdirSync(process.env.QA_REPORT_SCREENSHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'report-filter.png') });
    }
    console.log('Report toolbar passed: status filter, sorting, mobile and keyboard');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
