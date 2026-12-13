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
  test('checklist field auto-scroll in ' + engine, { timeout: 30000 }, async t => {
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
    const headerScroll = first.locator('.section-header-scroll');
    const otherScroll = page.locator('[data-section-id="second"] .table-scroll');
    const editor = index => first.locator('.cell-editor').nth(index);
    const columnName = index => first.locator('.editable-column-header > input').nth(index);
    await page.locator('.check-section').first().waitFor();
    await page.evaluate(sections => {
      cloudHistoryEnabled = false;
      applyDraftLocally(normalizeDraft({
        ...clone(DEFAULT_DRAFT), sections, pinnedColumns: { number: true, status: true },
      }));
      applyTheme('graphite');
    }, sections);
    await page.evaluate(() => window.scrollTo(0, 0));
    await otherScroll.evaluate(node => { node.scrollLeft = 75; });

    const geometry = field => field.evaluate(node => {
      const row = node.closest('tr');
      const scroll = node.closest('.table-scroll, .section-header-scroll');
      const viewport = scroll.getBoundingClientRect();
      const cell = node.closest('td, th').getBoundingClientRect();
      const field = node.getBoundingClientRect();
      const left = document.body.classList.contains('pin-number-columns')
        ? row.querySelector('.row-number, .number-header').getBoundingClientRect().right : viewport.left;
      const rightSelector = document.body.classList.contains('pin-status-columns')
        ? '.status-cell, .status-header' : '.row-actions, .actions-header';
      return {
        left, right: row.querySelector(rightSelector).getBoundingClientRect().left,
        cellLeft: cell.left, cellRight: cell.right, viewportRight: viewport.right,
        fieldLeft: field.left, y: field.top + field.height / 2,
        scrollLeft: scroll.scrollLeft, pageY: window.scrollY, focused: document.activeElement === node,
      };
    });
    const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const assertVisible = async field => {
      await paint();
      const state = await geometry(field);
      assert.ok(state.focused);
      assert.ok(state.cellLeft >= state.left - 1 && state.cellRight <= state.right + 1, JSON.stringify(state));
      const [headerLeft, bodyLeft] = await Promise.all(
        [headerScroll, scroll].map(locator => locator.evaluate(node => node.scrollLeft)),
      );
      assert.ok(Math.abs(headerLeft - bodyLeft) < 1);
      return state;
    };
    const clickClippedFromLeft = async () => {
      await scroll.evaluate(node => { node.scrollLeft = 75; });
      const before = await geometry(editor(0));
      assert.ok(before.cellLeft < before.left - 50 && before.cellRight > before.left + 25);
      await page.mouse.click(before.left + 25, before.y);
      const after = await assertVisible(editor(0));
      assert.equal(after.pageY, before.pageY);
      assert.equal(await otherScroll.evaluate(node => node.scrollLeft), 75);
    };

    await clickClippedFromLeft();
    const focusedCell = editor(0).locator('..');
    const cellBox = await focusedCell.boundingBox();
    const sampleX = Math.floor(cellBox.x + cellBox.width / 2);
    const sampleY = Math.floor(cellBox.y);
    const screenshot = await page.screenshot({ scale: 'css' });
    const topEdgeRows = await page.evaluate(async ({ png, x, y }) => {
      const bytes = Uint8Array.from(atob(png), byte => byte.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(1, 4);
      const context = canvas.getContext('2d');
      context.drawImage(image, x, y, 1, 4, 0, 0, 1, 4);
      image.close();
      const pixels = context.getImageData(0, 0, 1, 4).data;
      let accentRows = 0;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        const [red, green, blue] = pixels.subarray(offset, offset + 3);
        if (red > green + 100 && red > blue + 100) accentRows++;
      }
      return accentRows;
    }, { png: screenshot.toString('base64'), x: sampleX, y: sampleY });
    assert.equal(topEdgeRows, 1, 'The first row paints its 1px focus outline below the sticky header');
    await page.keyboard.insertText('Текст в ячейке');
    assert.equal(await editor(0).innerText(), 'Текст в ячейке');
    // A manual scroll can clip a cell that already owns focus.
    await clickClippedFromLeft();

    await editor(3).focus();
    await paint();
    const beforeTab = await geometry(editor(4));
    assert.ok(beforeTab.cellRight > beforeTab.right + 30, JSON.stringify(beforeTab));
    await page.keyboard.press('Tab');
    const afterTab = await assertVisible(editor(4));
    assert.ok(afterTab.scrollLeft > beforeTab.scrollLeft);

    // A visible cell leaves the scroll position as is.
    await page.mouse.click(afterTab.cellLeft + 25, afterTab.y);
    assert.equal((await assertVisible(editor(4))).scrollLeft, afterTab.scrollLeft);

    await page.keyboard.press('Tab');
    await paint();
    const wide = await geometry(editor(5));
    assert.ok(wide.focused);
    assert.ok(Math.abs(wide.cellLeft - wide.left) <= 1 && wide.cellRight > wide.right, JSON.stringify(wide));

    // Click a title partially covered by the pinned status, then rename it.
    const title = columnName(4);
    const fromTitle = await geometry(title);
    await scroll.evaluate((node, offset) => { node.scrollLeft += offset; }, fromTitle.cellRight - fromTitle.right - 75);
    await paint();
    const clippedTitle = await geometry(title);
    assert.ok(clippedTitle.fieldLeft < clippedTitle.right - 25 && clippedTitle.cellRight > clippedTitle.right + 50);
    await page.mouse.click(clippedTitle.right - 25, clippedTitle.y);
    const shownTitle = await assertVisible(title);
    assert.equal(shownTitle.pageY, clippedTitle.pageY);
    assert.equal(await otherScroll.evaluate(node => node.scrollLeft), 75);
    await page.keyboard.press('End');
    await page.keyboard.insertText(' — обновлено');
    assert.equal(await title.inputValue(), 'Колонка 5 — обновлено');

    // Native keyboard focus can move the header scroller independently.
    await first.locator('.editable-column-header > .column-menu-button').nth(3)
      .evaluate(node => node.focus({ preventScroll: true }));
    await scroll.evaluate(node => { node.scrollLeft = 0; });
    await paint();
    const hiddenTitle = await geometry(title);
    assert.ok(hiddenTitle.cellLeft > hiddenTitle.viewportRight, JSON.stringify(hiddenTitle));
    await page.keyboard.press('Tab');
    await assertVisible(title);

    // A wide title exposes the start of the input, including on narrow screens.
    await first.locator('.editable-column-header > .column-menu-button').nth(4)
      .evaluate(node => node.focus({ preventScroll: true }));
    await page.keyboard.press('Tab');
    await paint();
    const wideTitle = await geometry(columnName(5));
    assert.ok(wideTitle.focused && Math.abs(wideTitle.fieldLeft - wideTitle.left) <= 1, JSON.stringify(wideTitle));

    // Row actions still cover the right edge when status and number are unpinned.
    await page.evaluate(() => {
      draft.pinnedColumns = { number: false, status: false };
      applyPinnedColumns();
    });
    const unpinned = await geometry(editor(4));
    await scroll.evaluate((node, offset) => { node.scrollLeft += offset; }, unpinned.cellRight - unpinned.right - 75);
    const clipped = await geometry(editor(4));
    assert.ok(clipped.cellLeft < clipped.right - 25 && clipped.cellRight > clipped.right + 50);
    await page.mouse.click(clipped.right - 25, clipped.y);
    await assertVisible(editor(4));
  });
}
