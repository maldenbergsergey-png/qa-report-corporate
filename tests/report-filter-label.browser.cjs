// Real label clicks are essential: checking the input directly misses the Chromium crash.
// All content and API responses are synthetic; no server or user history is used.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { assertOverviewBackground } = require('./helpers/report-corners.cjs');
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
const report = { title: 'Проверка фильтра', environment: 'STAGE', overallStatus: 'OK', sections };
const published = { ...report, intro: { text: 'Описание проверки' }, canReply: false,
  sections: sections.map(section => ({ ...section, rows: section.rows.map(row => ({ ...row,
    cells: Object.fromEntries(Object.entries(row.cells).map(([key, text]) => [key, { text }])),
  })) })) };
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const start = index.indexOf('<dialog class="qa-report-view report-preview"');
const end = index.indexOf('<div class="modal-backdrop publish-progress-backdrop"', start);
assert.ok(start >= 0 && end > start);
const previewHtml = '<!doctype html><html lang="ru" data-theme="graphite"><head><meta charset="utf-8">'
  + ['styles.css', 'report-view.css', 'status-palette.css'].map(file => `<link rel="stylesheet" href="/${file}">`).join('')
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
  await summary.click();
  await options.locator(`input[value="${clarification}"]`).check();
  await expectCount(1);
  await options.locator(`input[value="${clarification}"]`).press('Escape');
  assert.equal(await filter.getAttribute('open'), null);
  const focusTarget = await settings.isVisible() && await settings.getAttribute('open') === null
    ? settings.locator(':scope > summary') : summary;
  assert.equal(await focusTarget.evaluate(node => node === document.activeElement), true);
  await ensureAvailable();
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

async function verifyOverviewMotion(page, selector) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const tallRows = await page.addStyleTag({ content: `${selector} .report-table tbody td { height: 160px; }` });
  const view = page.locator(selector);
  const result = await view.evaluate(async root => {
    const overview = root.querySelector('.report-overview');
    const toggle = root.querySelector('.overview-toggle');
    const checklist = root.querySelector('.report-content');
    const firstSection = checklist.firstElementChild;
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const panelOpacity = () => Number(getComputedStyle(overview).opacity);
    const read = () => ({ frame: checklist.getBoundingClientRect().top, section: firstSection.getBoundingClientRect().top,
      opacity: panelOpacity(), scroll: checklist.scrollTop });

    root.querySelector('.preview-filter-reset, #report-filter-reset').click();
    if (overview.hidden) toggle.click();
    checklist.focus({ preventScroll: true });
    checklist.scrollTop = 0;
    await nextFrame();
    await nextFrame();

    checklist.scrollTop = checklist.scrollHeight;
    const expanded = read();
    const closing = [];
    for (let i = 0; i < 60 && !overview.hidden; i++) {
      await nextFrame();
      closing.push(read());
    }
    const closed = read();
    const collapsed = overview.hidden;

    checklist.scrollTop = 0;
    const opening = [];
    for (let i = 0; i < 60; i++) {
      await nextFrame();
      if (overview.hidden) continue;
      opening.push(read());
      if (!overview.getAnimations().length) break;
    }
    return { expanded, closing, closed, collapsed, opening, reopened: !overview.hidden && !overview.inert,
      disclosed: toggle.getAttribute('aria-expanded') };
  });
  const { expanded, closing, closed, opening } = result;
  const intermediate = frames => frames.some(frame => frame.opacity > 0 && frame.opacity < 1 &&
    frame.frame < expanded.frame && frame.frame > closed.frame);
  assert.equal(result.collapsed, true, `The panel finishes collapsing after scrolling to ${expanded.scroll}px`);
  assert.ok(intermediate(closing), 'The panel fades and the table moves through intermediate positions while collapsing');
  const drift = Math.max(...closing.map(frame => Math.abs(frame.section - expanded.section)));
  assert.ok(drift < 3, `The checklist stays anchored even at the bottom (shift: ${drift}px)`);
  assert.ok(intermediate(opening), 'The panel and table transition while returning to the top');
  assert.equal(result.reopened, true);
  assert.equal(result.disclosed, 'true');
  assert.equal(opening.at(-1).scroll, 0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await view.locator('.report-content').evaluate(async checklist => {
    checklist.scrollTop = checklist.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  assert.equal(await view.locator('.report-overview').evaluate(overview => overview.hidden && !overview.getAnimations().length), true);
  await page.emulateMedia({ reducedMotion: null });
  await tallRows.evaluate(node => node.remove());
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
    await assertOverviewBackground(page.locator('#previewOverview'));
    await verifyOrder(page, { viewId: '#previewModal', orderId: '#previewOrder', headingId: '#previewTitle', compactId: '#previewModal .preview-toolbar-settings' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => !document.querySelector('#previewModal .preview-toolbar-settings').hidden);
    await verifyOrder(page, { viewId: '#previewModal', orderId: '#previewOrder', headingId: '#previewTitle', compactId: '#previewModal .preview-toolbar-settings' });
    await page.setViewportSize({ width: 1460, height: 900 });
    await page.waitForFunction(() => document.querySelector('#previewModal .preview-toolbar-settings').hidden);
    await verifyFilter(page, { filterId: '#previewFilter', countId: '#previewModal .counts', headingId: '#previewTitle' });
    await verifyOverviewMotion(page, '#previewModal');
    await page.goto(`${origin}/shared-report/${reportId}#${'A'.repeat(43)}`);
    await page.locator('#report').waitFor({ state: 'visible' });
    const sharedSelectors = { filterId: '#report-filter', countId: '#report-count', headingId: '#report-title' };
    await verifyOrder(page, { viewId: '#report', orderId: '#report-order', headingId: '#report-title', compactId: '#report-toolbar-settings' });
    await verifyFilter(page, sharedSelectors);
    await page.locator('#report-filter summary').click();
    await page.locator('#report-filter-reset').click();
    await page.getByRole('button', { name: 'В таблице', exact: true }).click();
    await verifyFilter(page, sharedSelectors);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('#report').waitFor({ state: 'visible' });
    await verifyOrder(page, { viewId: '#report', orderId: '#report-order', headingId: '#report-title', compactId: '#report-toolbar-settings' });
    await verifyFilter(page, sharedSelectors);
    assert.deepEqual(failures, []);
    if (process.env.QA_REPORT_SCREENSHOTS) {
      fs.mkdirSync(process.env.QA_REPORT_SCREENSHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOTS, 'report-filter.png') });
    }
    await verifyOverviewMotion(page, '#report');
    console.log('Report toolbar passed: status filter, sorting, mobile, keyboard and overview motion');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
