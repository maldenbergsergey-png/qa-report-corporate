// Use QA_REPORT_SELECT_BROWSERS=chromium,firefox,webkit for the browser matrix.
const browsers = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { start } = require('./fixtures/bug-wizard-preview.cjs');

const root = path.resolve(__dirname, '..');
const screenshots = process.env.QA_REPORT_SCREENSHOTS;

for (const engine of (process.env.QA_REPORT_SELECT_BROWSERS || 'chromium').split(',')) {
  test(`editor selects in ${engine}`, { timeout: 30000 }, async t => {
    const { server, origin } = await start(root);
    t.after(() => server.close());
    const browser = await browsers[engine].launch({ timeout: 12000 });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1180, height: 800 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(4500);
    await page.goto(origin);
    const status = page.getByRole('combobox', { name: 'Статус проверки' }).first();
    const format = page.getByRole('combobox', { name: 'Стиль текста' });
    const list = page.locator('#reportSelectList');
    const option = name => list.getByRole('option', { name, exact: true });
    await status.waitFor();
    await page.evaluate(() => {
      cloudHistoryEnabled = false;
      applyDraftLocally(normalizeDraft({ ...clone(DEFAULT_DRAFT),
        intro: '<p>Первый абзац</p><p>Проверка нового списка</p>', sections: [{ id: 'section', title: 'Основные проверки',
          columns: [{ id: 'check', title: 'Проверка', width: 250 }],
          rows: [{ id: 'row', status: 'OK', cells: { check: '<p>Текст в строке</p>' } }],
        }],
      }));
    });
    const snapshot = async (name, trigger) => {
      if (engine !== 'chromium' || !screenshots) return;
      mkdirSync(screenshots, { recursive: true });
      const anchor = await trigger.boundingBox();
      const menu = await list.boundingBox();
      const x = Math.min(anchor.x, menu.x) - 8;
      const y = Math.min(anchor.y, menu.y) - 8;
      const width = Math.max(anchor.x + anchor.width, menu.x + menu.width) - x + 8;
      const height = Math.max(anchor.y + anchor.height, menu.y + menu.height) - y + 8;
      await page.screenshot({ path: path.join(screenshots, `${name}.png`), clip: { x, y, width, height } });
    };

    for (const [theme, tint] of Object.entries({ light: 'rgb(234, 242, 255)', dark: 'rgb(35, 53, 77)', graphite: 'rgb(50, 38, 42)' })) {
      await page.evaluate(theme => applyTheme(theme), theme);
      await status.click();
      assert.equal(await status.getAttribute('aria-expanded'), 'true');
      assert.equal(await list.getByRole('option').count(), 7);
      assert.equal(await option('OK').getAttribute('aria-selected'), 'true');
      assert.equal(await option('OK').evaluate(node => getComputedStyle(node).backgroundColor), tint);
      assert.equal(await option('OK').evaluate(node => {
        const dot = getComputedStyle(node.querySelector('.overall-status-dot'));
        const trigger = getComputedStyle(document.querySelector('.status-select-trigger'));
        return dot.backgroundColor === trigger.color;
      }), true);
      if (theme === 'graphite') await snapshot('status-graphite', status);
      await status.press('End');
      assert.equal(await status.getAttribute('aria-activedescendant'), await option('ТРЕБУЕТ УТОЧНЕНИЯ').getAttribute('id'));
      assert.equal(await option('OK').getAttribute('aria-selected'), 'true');
      await status.press('Escape');
      assert.equal(await status.getAttribute('aria-expanded'), 'false');
      assert.equal(await status.evaluate(node => document.activeElement === node), true);
    }

    await status.press('End');
    await status.press('o');
    assert.equal(await status.getAttribute('aria-activedescendant'), await option('OK').getAttribute('id'));
    await status.press('ArrowDown');
    await status.press('Enter');
    assert.equal(await status.textContent(), 'НЕ ОК');
    assert.equal(await page.evaluate(() => draft.sections[0].rows[0].status), 'НЕ ОК');
    await status.click();
    await option('ЧАСТИЧНО ПРОВЕРЕНО').click();
    assert.equal(await status.textContent(), 'ЧАСТИЧНО ПРОВЕРЕНО');
    assert.equal(await page.locator('select.status-select').inputValue(), 'ЧАСТИЧНО ПРОВЕРЕНО');
    await status.click();
    await status.press('Tab');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await status.evaluate(node => document.activeElement === node), false);

    const intro = page.locator('#introEditor');
    await intro.locator('p').last().click();
    await format.click();
    assert.equal(await list.getByRole('option').count(), 3);
    assert.equal(await option('Обычный текст').getAttribute('aria-selected'), 'true');
    await snapshot('format-graphite', format);
    await option('Заголовок 2').click();
    assert.equal(await intro.locator('h2').textContent(), 'Проверка нового списка');
    assert.equal(await intro.evaluate(node => document.activeElement === node), true);
    await format.press('End');
    await format.press('Enter');
    assert.equal(await intro.locator('h3').textContent(), 'Проверка нового списка');
    assert.equal(await intro.locator('p').textContent(), 'Первый абзац');

    const cell = page.locator('[data-row-id="row"] .cell-editor');
    await cell.locator('p').click();
    await format.click();
    assert.equal(await option('Обычный текст').getAttribute('aria-selected'), 'true');
    await option('Заголовок 2').click();
    assert.equal(await cell.locator('h2').textContent(), 'Текст в строке');
    assert.equal(await intro.locator('h3').textContent(), 'Проверка нового списка');
    await format.click();
    await status.click();
    assert.equal(await format.getAttribute('aria-expanded'), 'false');
    assert.equal(await status.getAttribute('aria-expanded'), 'true');

    await status.press('Escape');
    await page.setViewportSize({ width: 360, height: 640 });
    await status.evaluate(node => {
      const scroll = node.closest('.table-scroll');
      scroll.scrollLeft = scroll.scrollWidth;
      window.scrollBy(0, node.getBoundingClientRect().bottom - (innerHeight - 22));
    });
    await status.click();
    assert.equal(await status.getAttribute('aria-expanded'), 'true');
    const bounds = await list.boundingBox();
    const anchor = await status.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360 && bounds.y >= 0 && bounds.y + bounds.height <= 640);
    assert.ok(bounds.y >= anchor.y + anchor.height || bounds.y + bounds.height <= anchor.y);
    await status.press('End');
    await status.press('Enter');
    assert.equal(await status.textContent(), 'ТРЕБУЕТ УТОЧНЕНИЯ');

    if (engine === 'chromium') {
      await page.emulateMedia({ forcedColors: 'active' });
      await status.press('Home');
      const contrast = await option('OK').evaluate(node => ({
        width: getComputedStyle(node).outlineWidth,
        fill: getComputedStyle(node).outlineColor,
        color: getComputedStyle(node).color,
      }));
      assert.equal(contrast.width, '2px');
      assert.notEqual(contrast.fill, contrast.color);
      await status.press('Escape');
    }
    assert.deepEqual(errors, []);
  });
}
