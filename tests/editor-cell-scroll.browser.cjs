// Exercise native focus and caret placement with synthetic checklist data.
const browsers = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { start } = require('./fixtures/bug-wizard-preview.cjs');

const root = path.resolve(__dirname, '..');
const columns = Array.from({ length: 6 }, (_, i) => ({
  id: 'column-' + i, title: 'Колонка ' + (i + 1), width: i === 5 ? 1200 : 240,
}));
const sections = ['first', 'second'].map(id => ({
  id, title: id, columns, rows: [{ id: id + '-row', status: 'OK', cells: {} }],
}));

for (const engine of (process.env.QA_REPORT_SCROLL_BROWSERS || 'chromium').split(',')) {
  test('checklist cell auto-scroll in ' + engine, { timeout: 30000 }, async t => {
    const { server, origin } = await start(root);
    t.after(() => server.close());
    const browser = await browsers[engine].launch({ timeout: 10000 });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1120, height: 900 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(origin);
    const first = page.locator('[data-section-id="first"]');
    const scroll = first.locator('.table-scroll');
    const otherScroll = page.locator('[data-section-id="second"] .table-scroll');
    const editor = index => first.locator('.cell-editor').nth(index);
    await page.locator('.check-section').first().waitFor();
    await page.evaluate(sections => {
      cloudHistoryEnabled = false;
      applyDraftLocally(normalizeDraft({
        ...clone(DEFAULT_DRAFT), sections, pinnedColumns: { number: true, status: true },
      }));
    }, sections);
    await scroll.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await otherScroll.evaluate(node => { node.scrollLeft = 75; });

    const geometry = index => editor(index).evaluate(node => {
      const row = node.closest('tr');
      const scroll = node.closest('.table-scroll');
      const cell = node.closest('td').getBoundingClientRect();
      const left = document.body.classList.contains('pin-number-columns')
        ? row.querySelector('.row-number').getBoundingClientRect().right : scroll.getBoundingClientRect().left;
      const rightSelector = document.body.classList.contains('pin-status-columns') ? '.status-cell' : '.row-actions';
      return {
        left, right: row.querySelector(rightSelector).getBoundingClientRect().left,
        cellLeft: cell.left, cellRight: cell.right, y: cell.top + 24,
        scrollLeft: scroll.scrollLeft, pageY: window.scrollY, focused: document.activeElement === node,
      };
    });
    const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const assertVisible = async index => {
      await paint();
      const state = await geometry(index);
      assert.ok(state.focused);
      assert.ok(state.cellLeft >= state.left - 1 && state.cellRight <= state.right + 1, JSON.stringify(state));
      assert.ok(Math.abs(await first.locator('.section-header-scroll').evaluate(node => node.scrollLeft) - state.scrollLeft) < 1);
      return state;
    };
    const clickClippedFromLeft = async () => {
      await scroll.evaluate(node => { node.scrollLeft = 75; });
      const before = await geometry(0);
      assert.ok(before.cellLeft < before.left - 50 && before.cellRight > before.left + 25);
      await page.mouse.click(before.left + 25, before.y);
      const after = await assertVisible(0);
      assert.equal(after.pageY, before.pageY);
      assert.equal(await otherScroll.evaluate(node => node.scrollLeft), 75);
    };

    await clickClippedFromLeft();
    await page.keyboard.insertText('Текст в ячейке');
    assert.equal(await editor(0).innerText(), 'Текст в ячейке');
    // A manual scroll can clip a cell that already owns focus.
    await clickClippedFromLeft();

    await editor(3).focus();
    await paint();
    const beforeTab = await geometry(4);
    assert.ok(beforeTab.cellRight > beforeTab.right + 30, JSON.stringify(beforeTab));
    await page.keyboard.press('Tab');
    const afterTab = await assertVisible(4);
    assert.ok(afterTab.scrollLeft > beforeTab.scrollLeft);

    // A visible cell leaves the scroll position as is.
    await page.mouse.click(afterTab.cellLeft + 25, afterTab.y);
    assert.equal((await assertVisible(4)).scrollLeft, afterTab.scrollLeft);

    await page.keyboard.press('Tab');
    await paint();
    const wide = await geometry(5);
    assert.ok(wide.focused);
    assert.ok(Math.abs(wide.cellLeft - wide.left) <= 1 && wide.cellRight > wide.right, JSON.stringify(wide));

    // Row actions still cover the right edge when status and number are unpinned.
    await page.evaluate(() => {
      draft.pinnedColumns = { number: false, status: false };
      applyPinnedColumns();
    });
    const unpinned = await geometry(4);
    await scroll.evaluate((node, offset) => { node.scrollLeft += offset; }, unpinned.cellRight - unpinned.right - 75);
    const clipped = await geometry(4);
    assert.ok(clipped.cellLeft < clipped.right - 25 && clipped.cellRight > clipped.right + 50);
    await page.mouse.click(clipped.right - 25, clipped.y);
    await assertVisible(4);
  });
}
