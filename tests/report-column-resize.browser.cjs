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
      await table.locator('button[data-pin-column="qa"]').click();
      assert.ok(Math.abs((await head.boundingBox()).width - (after - 10)) < 3, 'width survives pin changes');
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await verifyHeading(page.locator('#report'));
    const scrollport = page.locator('#report .report-content');
    assert.equal(await scrollport.evaluate(node => node.scrollWidth > node.clientWidth), true);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('Column resizing works in preview, shared report and retest.');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
