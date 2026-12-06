// Real label clicks are essential: checking the input directly misses the Chromium crash.
// All content and API responses are synthetic; no server or user history is used.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const origin = 'http://qa-report.test';
const reportId = 'a'.repeat(32);
const clarification = 'ТРЕБУЕТ УТОЧНЕНИЯ';
const longHeading = 'Ожидаемый результат проверки запроса';
const sections = [7, 5, 4].map((count, sectionIndex) => ({
  id: `section-${sectionIndex}`, title: `Раздел ${sectionIndex + 1}`,
  columns: Array.from({ length: count }, (_, index) => {
    const label = index === 2 ? longHeading : `Колонка ${index}`;
    return { id: `c${index}`, title: label, label };
  }),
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

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, serviceWorkers: 'block' });
    let workflow = false;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/preview-test') return route.fulfill({ contentType: 'text/html', body: previewHtml });
      if (url.pathname === `/api/shared-reports/${reportId}`) return route.fulfill({ json: { report: { ...published,
        ...(workflow ? { workflow: { round: 1, rounds: [1], phase: 'corrections', required: [], results: [], history: [] } } : {}) } } });
      if (url.pathname === `/api/shared-reports/${reportId}/attachment-status`) return route.fulfill({ json: { pending: [] } });
      const name = url.pathname.startsWith('/shared-report/') ? 'shared-report.html' : path.basename(url.pathname);
      if (!/\.(?:js|css|html|svg)$/.test(name) || !fs.existsSync(path.join(root, name))) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ path: path.join(root, name), contentType: name.endsWith('.js') ? 'text/javascript'
        : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : 'text/html' });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    async function verifyHeading(rootNode) {
      const heading = rootNode.locator('.report-table').first().getByRole('columnheader', { name: longHeading });
      await heading.waitFor();
      await page.waitForFunction(element => {
        const range = document.createRange();
        range.selectNode(element.firstChild);
        return range.getClientRects().length === 1;
      }, await heading.elementHandle());
    }
    async function verify(rootSelector) {
      const rootNode = page.locator(rootSelector);
      await verifyHeading(rootNode);
      const table = rootNode.locator('.report-table').first();
      const head = table.locator('thead th.report-cell').first();
      const cell = table.locator('tbody tr').first().locator('td.report-cell').first();
      const handle = head.locator('.report-column-resizer');
      await handle.waitFor();
      const before = (await head.boundingBox()).width;
      const otherBefore = (await table.locator('thead th.report-cell').nth(1).boundingBox()).width;
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      const after = (await head.boundingBox()).width;
      assert.ok(Math.abs(after - before - 90) < 3, `drag changes width: ${before} -> ${after}`);
      assert.ok(Math.abs((await cell.boundingBox()).width - after) < 2, 'header and cells stay aligned');
      assert.ok(Math.abs((await table.locator('thead th.report-cell').nth(1).boundingBox()).width - otherBefore) < 2, 'other column keeps its width');
      await handle.focus();
      await page.keyboard.press('ArrowLeft');
      assert.ok(Math.abs((await head.boundingBox()).width - (after - 10)) < 3, 'keyboard adjusts width');
      const viewport = rootNode.locator('.report-content');
      await viewport.evaluate(node => { node.scrollLeft = node.scrollWidth; });
      await page.waitForTimeout(100);
      assert.ok(Math.abs((await head.boundingBox()).width - (after - 10)) < 3, 'width survives scrolling');
      await viewport.evaluate(node => { node.scrollLeft = 0; });
      if (rootSelector === '#report') {
        const settings = rootNode.locator('#report-toolbar-settings');
        const trigger = settings.locator(':scope > summary');
        await trigger.click();
        await settings.locator('button[data-pin-column="qa"]').click();
        await trigger.click();
      } else await table.locator('button[data-pin-column="qa"]').click();
      assert.ok(Math.abs((await head.boundingBox()).width - (after - 10)) < 3, 'width survives pin changes');
    }
    async function verifyNarrowingWithoutGap(rootSelector) {
      const rootNode = page.locator(rootSelector);
      const table = rootNode.locator('.report-table').first();
      const handle = table.locator('thead .report-column-resizer').last();
      const header = handle.locator('..');
      await handle.waitFor();
      const before = await header.boundingBox();
      const other = table.locator('thead th.report-cell').first();
      const otherBefore = await other.boundingBox();
      const box = await handle.boundingBox();
      const x = box.x + 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 50, y, { steps: 5 });
      await page.mouse.up();
      const after = await header.boundingBox();
      assert.ok(Math.abs(after.width - before.width + 50) < 2, 'the dragged column becomes narrower');
      assert.ok(Math.abs((await other.boundingBox()).width - otherBefore.width) < 2, 'other columns keep their widths');
      const status = await table.locator('thead th.qa-status').boundingBox();
      assert.ok(Math.abs(status.x - after.x - after.width) < 2, 'status touches the last data header after narrowing');
      const bodyRow = table.locator('tbody tr').first();
      const index = await header.evaluate(node => node.cellIndex);
      const lastData = await bodyRow.locator(':scope > :is(th, td)').nth(index).boundingBox();
      const bodyStatus = await bodyRow.locator('td.qa-status').boundingBox();
      assert.ok(Math.abs(bodyStatus.x - lastData.x - lastData.width) < 2, 'there is no phantom column in the body');
    }
    await page.goto(`${origin}/preview-test`);
    await page.evaluate(report => QaReportView.createPreview(document.querySelector('#previewModal'), () => {}, node => node.textContent)(report), report);
    await verify('#previewModal');
    await page.goto(`${origin}/shared-report/${reportId}#${'A'.repeat(43)}`);
    await verify('#report');
    workflow = true;
    await page.reload();
    await page.locator('#report[data-retest-table]').waitFor();
    await verify('#report');

    const shortTable = page.locator('#report .report-table').nth(1);
    const shortHandle = shortTable.locator('thead .report-column-resizer').last();
    await shortHandle.press('ArrowLeft');
    await shortHandle.press('ArrowLeft');
    const viewport = page.locator('#report .report-content');
    await viewport.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    const lastData = await shortHandle.locator('..').boundingBox();
    const pinnedStatus = await shortTable.locator('thead th.qa-status').boundingBox();
    assert.ok(Math.abs(pinnedStatus.x - lastData.x - lastData.width) < 2, 'the narrower section stays contiguous at the shared scroll limit');
    const pinnedWork = await shortTable.locator('thead th.retest-current-column').boundingBox();
    const scrollEdge = await viewport.evaluate(node => node.getBoundingClientRect().left + node.clientWidth);
    assert.ok(Math.abs(pinnedWork.x + pinnedWork.width - scrollEdge) < 2, 'the shorter section remains aligned when it overflows');

    await page.setViewportSize({ width: 2200, height: 900 });
    await page.reload();
    await verifyNarrowingWithoutGap('#report');
    workflow = false;
    await page.reload();
    await verifyNarrowingWithoutGap('#report');
    await page.goto(`${origin}/preview-test`);
    await page.evaluate(report => QaReportView.createPreview(document.querySelector('#previewModal'), () => {}, node => node.textContent)(report), report);
    await verifyNarrowingWithoutGap('#previewModal');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/shared-report/${reportId}#${'A'.repeat(43)}`);
    await verifyHeading(page.locator('#report'));
    const scrollport = page.locator('#report .report-content');
    assert.equal(await scrollport.evaluate(node => node.scrollWidth > node.clientWidth), true);
    const issueUrl = 'https://jira.example.test/browse/QA-247';
    const details = {
      issueUrl, taskInfo: { issueUrl, summary: 'Повторная оплата заказа',
        parent: { issueUrl: 'https://jira.example.test/browse/QA-118', summary: 'Оформление заказа' } },
      environment: 'DEV', overallStatus: 'НЕ ОК', published: '1 дек. 2026 г., 15:36', updated: '3 дек. 2026 г., 11:05',
      sourceReportUrl: origin + '/report/abcd1234',
    };
    await page.locator('#answer-panel').evaluate(panel => { panel.hidden = true; });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const measurements = await page.evaluate(details => {
        const overview = document.querySelector('#report-overview');
        QaReportView.renderOverview(overview, details, () => false);
        const metadata = overview.querySelector('.metadata');
        const groups = [...metadata.children];
        const widths = groups.map(node => node.getBoundingClientRect().width);
        const rows = new Set(groups.map(node => node.offsetTop)).size;
        const height = metadata.offsetHeight;
        const overflow = metadata.scrollWidth > metadata.clientWidth;
        metadata.style.display = 'grid';
        const baseline = metadata.offsetHeight;
        metadata.style.removeProperty('display');
        return { widths, rows, height, baseline, overflow, labels: groups.map(node => node.querySelector('dt').textContent) };
      }, details);
      assert.ok(measurements.height <= measurements.baseline, 'details do not grow in height');
      assert.equal(measurements.overflow, false);
      assert.deepEqual(measurements.labels, ['Задача', 'Родительская задача', 'Окружение', 'Итог проверки', 'Опубликовано', 'Обновлено', 'Связанный отчёт']);
      if (width === 1440) {
        assert.equal(measurements.rows, 1);
        assert.ok(measurements.widths[0] > measurements.widths[4] && measurements.widths[1] > measurements.widths[6]);
        assert.ok(Math.abs(measurements.widths[4] - measurements.widths[5]) < 1, 'dates get equal space');
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log('Column resizing works in preview, shared report and retest.');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
