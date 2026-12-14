// Editor chrome regression: isolated local data and no external services.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-editor-top-'));
let child, browser;

async function main() {
  const listener = http.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const secret = crypto.randomBytes(32).toString("hex");
  child = spawn(process.execPath, ['server.js'], { cwd: root, env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'development',
    AUTH_SECRET: secret, REPORTS_DB_PATH: path.join(temp, 'reports.sqlite'),
    QA_REPORT_PUBLIC_URL: origin, QA_STORAGE_ACCESS_KEY: '', QA_STORAGE_SECRET_KEY: '',
    QA_STORAGE_ACCESS_KEY_FILE: '', QA_STORAGE_SECRET_KEY_FILE: '',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; if (output.includes('QA Report:')) resolve(); });
    child.stderr.on('data', chunk => fs.appendFileSync(path.join(temp, 'server.log'), chunk));
    child.once('exit', code => reject(Error(`Server exited: ${code}`)));
    setTimeout(() => reject(Error('Server startup timeout')), 15000).unref();
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const { createSessionToken } = require('../auth');
  await context.addCookies([{ name: 'query-port-session', value: createSessionToken('qa@example.com', { env: { AUTH_SECRET: secret } }), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.waitForSelector('.cell-editor');
  for (const width of [1600, 1440, 1366, 1321, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    const headerLayout = await page.locator('.topbar').evaluate(node => {
      const header = node.getBoundingClientRect();
      const buttons = [...node.querySelectorAll('button:not(#reportHeaderToggle)')].filter(button => button.getClientRects().length && getComputedStyle(button).visibility !== 'hidden');
      const brand = document.getElementById('reportMenuButton').getBoundingClientRect();
      const first = document.getElementById('clearButton').getBoundingClientRect();
      const last = document.getElementById('previewButton').getBoundingClientRect();
      const ai = document.getElementById('localImportButton').getBoundingClientRect();
      return { height: header.height, radius: getComputedStyle(node).borderRadius,
        groupsSeparate: first.left >= brand.right && last.right <= ai.left,
        controlsFit: buttons.every(button => { const r = button.getBoundingClientRect(); return r.top >= header.top && r.bottom <= header.bottom && r.left >= header.left && r.right <= header.right; }) };
    });
    assert.equal(headerLayout.height, 48);
    assert.equal(headerLayout.radius, '14px');
    assert.equal(headerLayout.controlsFit, true, 'Header controls fit within the compact header');
    assert.equal(headerLayout.groupsSeparate, true, 'Header action groups do not overlap');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const themeToggle = page.locator('#headerThemeToggle');
  const themeMenu = page.locator('#headerThemeMenu');
  for (const theme of ['light', 'dark', 'graphite']) {
    await themeToggle.click();
    assert.equal(await themeToggle.getAttribute('aria-expanded'), 'true');
    await themeMenu.locator(`[data-theme="${theme}"]`).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    assert.equal(await page.evaluate(() => localStorage.getItem('qa-report-theme')), theme);
    assert.equal(await themeMenu.locator(`[data-theme="${theme}"]`).getAttribute('aria-checked'), 'true');
    assert.equal(await themeToggle.evaluate(node => node === document.activeElement), true);
    assert.equal(await themeToggle.locator('use').getAttribute('href'), '#icon-sun');
    await page.locator('#textColorInput').click();
    const palette = page.getByRole('group', { name: 'Палитра цветов текста' });
    const mint = palette.getByRole('button', { name: 'Мятный', exact: true });
    const white = palette.getByRole('button', { name: 'Белый', exact: true });
    assert.equal(await palette.getByRole('button').count(), 24);
    assert.equal(await white.evaluate(button => getComputedStyle(button).backgroundColor), 'rgb(255, 255, 255)');
    await mint.hover();
    assert.deepEqual(await mint.evaluate(async button => {
      await Promise.all(button.getAnimations().map(animation => animation.finished));
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.outlineStyle];
    }), ['rgb(87, 217, 163)', 'solid'], theme + ' keeps the swatch color on hover');
    await page.keyboard.press('Escape');
    assert.equal(await palette.isHidden(), true);
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('headerThemeToggle')).backgroundColor === 'rgba(0, 0, 0, 0)');
    await page.locator('#reportTitleButton').press('Enter');
    const title = page.locator('#reportTitleInput');
    const titleStyle = await title.evaluate(node => {
      const style = getComputedStyle(node);
      const field = getComputedStyle(document.getElementById('reportRelease'));
      return {
        matchesField: ['borderColor', 'borderRadius', 'color', 'backgroundColor'].every(property => style[property] === field[property]),
        focus: [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.boxShadow],
      };
    });
    assert.equal(titleStyle.matchesField, true, `${theme}: the title matches standard field styles`);
    assert.deepEqual(titleStyle.focus, ['solid', '1px', '-1px', 'none'], `${theme}: the title uses the inset focus outline`);
    await title.press('Escape');
  }
  await themeToggle.click();
  await page.keyboard.press('ArrowDown');
  assert.equal(await themeMenu.locator('[data-theme="dark"]').evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Escape');
  assert.equal(await themeMenu.isHidden(), true);
  assert.equal(await themeToggle.evaluate(node => node === document.activeElement), true);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await themeToggle.click();
    assert.equal(await themeMenu.evaluate(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }), true, `${width}: theme menu fits on screen`);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.waitForSelector('.cell-editor');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'graphite', 'Header theme choice survives reload');
  assert.equal(await themeMenu.locator('[data-theme="graphite"]').getAttribute('aria-checked'), 'true');
  const divider = await page.locator('.report-context').evaluate(node => {
    const line = getComputedStyle(node, '::after');
    return { content: line.content, border: getComputedStyle(node).borderBottomWidth };
  });
  assert.deepEqual(divider, { content: 'none', border: '0px' });
  const headerToggle = page.locator('#reportHeaderToggle');
  const headerGeometry = () => page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const header = box('.topbar');
    const toggle = box('#reportHeaderToggle');
    const dock = box('.report-editor-dock');
    return {
      attachment: toggle.top - header.bottom, right: toggle.right - dock.right,
      heading: box('#reportHeadingArea').height, context: box('#reportContextArea').height,
      titleGap: box('#reportTitleButton').top - toggle.bottom,
      tabHeight: toggle.height,
      filterGap: box('#selectionFilterButton').top - toggle.bottom,
      filters: box('#reportStatusFilterBar').top,
    };
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForFunction(() => Math.abs(document.getElementById('reportHeaderToggle').getBoundingClientRect().right
      - document.querySelector('.report-editor-dock').getBoundingClientRect().right) <= 1);
    const bounds = await headerGeometry();
    assert.ok(Math.abs(bounds.attachment) <= 1 && Math.abs(bounds.right) <= 1 && bounds.titleGap > 0 && bounds.heading > 0,
      `${width}: the tab is attached to the header at the checklist edge and clears the title`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const expandedHeader = await headerGeometry();
  await headerToggle.click();
  assert.equal(await headerToggle.getAttribute('aria-expanded'), 'false');
  await page.waitForFunction(() => ['reportHeadingArea', 'reportContextArea'].every(id => document.getElementById(id).offsetHeight === 0));
  const collapsedHeader = await headerGeometry();
  assert.ok(collapsedHeader.filters < expandedHeader.filters, 'The filters move up when the report header is collapsed');
  assert.ok(collapsedHeader.tabHeight === 16 && collapsedHeader.filterGap >= 0 && collapsedHeader.filterGap <= 10,
    'The small tab leaves only a short gap above the filters');
  if (process.env.QA_REPORT_EDITOR_COLLAPSED_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_EDITOR_COLLAPSED_SCREENSHOT });
  assert.equal(await page.locator('#introEditor').isVisible(), true);
  await page.click('#selectionFilterButton');
  assert.equal(await page.locator('#selectionFilterMenu').isVisible(), true, 'Filters work with the report header collapsed');
  await page.keyboard.press('Escape');
  await page.click('#focusModeButton');
  await page.waitForFunction(() => {
    const tab = document.getElementById('reportHeaderToggle').getBoundingClientRect();
    const dock = document.querySelector('.report-editor-dock').getBoundingClientRect();
    return Math.abs(tab.right - dock.right) <= 1;
  });
  assert.equal(await headerToggle.getAttribute('aria-expanded'), 'false');
  await headerToggle.press('Enter');
  assert.equal(await headerToggle.getAttribute('aria-expanded'), 'true');
  assert.ok((await headerGeometry()).context > 0, 'Keyboard toggles the report header without waiting for motion');
  await page.click('#focusModeButton');
  assert.equal(await page.evaluate(async () => {
    const tab = document.getElementById('reportHeaderToggle');
    const context = document.getElementById('reportContextArea');
    const click = () => tab.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
    click();
    const closing = context.getAnimations()[0];
    closing.currentTime = 60;
    const height = context.getBoundingClientRect().height;
    click();
    const reopening = context.getAnimations()[0];
    return closing.playState === 'idle' && Math.abs(context.getBoundingClientRect().height - height) <= 1
      && await reopening.finished.then(() => tab.getAttribute('aria-expanded') === 'true');
  }), true, 'Repeated pointer clicks reverse the animation at its current height');
  const corners = await page.evaluate(() => Object.fromEntries([
    ['filter', '#selectionFilterButton'], ['tags', '#tagFilterButton'], ['summary', '.summary-card'],
    ['toolbar', '.editor-toolbar'], ['section', '.check-section'], ['help', '.floating-help-button'],
    ['heading', '.report-heading'],
  ].map(([key, selector]) => [key, { radius: getComputedStyle(document.querySelector(selector)).borderRadius,
    border: getComputedStyle(document.querySelector(selector)).borderTopWidth }])));
  assert.equal(corners.filter.radius, '9px');
  assert.equal(corners.tags.radius, '9px');
  assert.equal(corners.summary.radius, '12px');
  assert.equal(corners.toolbar.radius, '12px');
  assert.equal(corners.section.radius, '12px');
  assert.equal(corners.help.radius, '50%', 'Circular help button stays circular');
  assert.equal(corners.heading.border, '0px', 'No new card is added around the checklist heading');
  for (const theme of ['light', 'dark', 'graphite']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    for (const status of ['OK', 'НЕ ОК', 'ПОЧТИ ОК', 'НЕ ПРОВЕРЕНО', 'ЗАБЛОКИРОВАНО', 'ЧАСТИЧНО ПРОВЕРЕНО', 'ТРЕБУЕТ УТОЧНЕНИЯ']) {
      await page.locator('.status-select-trigger').first().click();
      await page.locator('#reportSelectList').getByRole('option', { name: status, exact: true }).click();
      const geometry = await page.locator('.status-select-control').first().evaluate(node => {
        const select = node.querySelector('.status-select-trigger'), arrow = node.querySelector('.ui-select-chevron');
        const s = select.getBoundingClientRect(), a = arrow.getBoundingClientRect();
        return { inset: s.right - a.right, middle: Math.abs((s.top + s.bottom - a.top - a.bottom) / 2),
          gap: a.left - select.querySelector('.ui-select-label').getBoundingClientRect().right,
          selectColor: getComputedStyle(select).color, arrowColor: getComputedStyle(arrow).color, title: select.title };
      });
      assert.equal(geometry.inset, 10, `${theme}: arrow keeps an inset`);
      assert.ok(geometry.middle < 0.5 && geometry.gap >= 8, `${theme}: arrow is centered and has text clearance`);
      assert.equal(geometry.arrowColor, geometry.selectColor);
      assert.equal(geometry.title, status);
      const colors = await page.evaluate(status => {
        const option = [...document.querySelectorAll('#overallStatusOptions [role="option"]')].find(el => el.dataset.value === status);
        const summary = [...document.querySelectorAll('.summary-row')].find(el => el.querySelector('.summary-label').textContent === status);
        return { option: getComputedStyle(option.querySelector('.overall-status-dot')).backgroundColor,
          summary: getComputedStyle(summary.querySelector('.summary-color')).backgroundColor };
      }, status);
      assert.equal(colors.option, geometry.selectColor, `${theme}: ${status} menu matches status`);
      assert.equal(colors.summary, geometry.selectColor, `${theme}: ${status} summary matches status`);
      if (status === 'НЕ ОК') {
        assert.equal(colors.summary, { light: 'rgb(174, 46, 36)', dark: 'rgb(255, 112, 115)', graphite: 'rgb(255, 90, 95)' }[theme], `${theme}: failed checks use red`);
      }

      const selectedColor = await page.evaluate(status => {
        const select = document.getElementById('overallStatus');
        select.value = status;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return getComputedStyle(document.getElementById('reportContextStatus')).color;
      }, status);
      assert.equal(selectedColor, colors.option, `${theme}: ${status} selected value matches menu`);
    }
  }
  await page.locator('.status-select-trigger').first().click();
  await page.locator('#reportSelectList').getByRole('option', { name: 'НЕ ПРОВЕРЕНО', exact: true }).click();

  // Publication validation must expose and focus a previously closed control.
  await headerToggle.press('Enter');
  assert.equal(await headerToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => validateReportMetadata()), false);
  assert.equal(await headerToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'environment');
  assert.equal(await page.locator('#environmentPanel').isVisible(), true);
  await page.click('#reportContextEdit');
  await page.fill('#issueUrl', 'QA-123');
  await page.fill('#reportRelease', '2.14.0');
  await page.click('[data-close-context]');
  assert.equal(await page.locator('#reportContextKey').textContent(), 'QA-123');
  await page.click('#reportEnvironmentButton');
  assert.equal(await page.locator('#environmentOptions [data-value="STAGE"]').isVisible(), true);
  if (process.env.QA_REPORT_ENV_MENU_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_ENV_MENU_SCREENSHOT });
  await page.locator('#environmentOptions [data-value="STAGE"]').click();
  assert.equal(await page.locator('#environmentPanel').isHidden(), true);
  assert.equal(await page.locator('#reportContextEnvironment').textContent(), 'STAGE');
  await page.click('#reportEnvironmentButton');
  await page.fill('#environment', 'Моё окружение');
  await page.press('#environment', 'Enter');
  assert.equal(await page.locator('#environmentPanel').isHidden(), true);
  assert.equal(await page.locator('#reportContextEnvironment').textContent(), 'Моё окружение');
  await page.click('#reportEnvironmentButton');
  await page.locator('#environmentOptions [data-value="STAGE"]').click();
  await page.click('#reportStatusButton');
  assert.equal(await page.locator('#overallStatusOptions [data-value="НЕ ОК"]').isVisible(), true);
  assert.equal(await page.locator('#overallStatus').isVisible(), false);
  assert.equal(await page.locator('#overallStatusPanel .overall-status-chevron').count(), 0);
  if (process.env.QA_REPORT_STATUS_MENU_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_STATUS_MENU_SCREENSHOT });
  await page.keyboard.press('End');
  assert.equal(await page.locator('#overallStatusOptions [data-value="ТРЕБУЕТ УТОЧНЕНИЯ"]').evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#overallStatusPanel').isHidden(), true);
  await page.click('#reportStatusButton');
  await page.locator('#overallStatusOptions [data-value="НЕ ОК"]').click();
  assert.equal(await page.locator('#overallStatusPanel').isHidden(), true);
  assert.equal(await page.locator('#reportContextStatus').textContent(), 'НЕ ОК');
  await page.click('#reportStatusButton');
  assert.equal(await page.locator('#overallStatusOptions [data-value="НЕ ОК"]').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  const reportTitle = 'Проверка входа, восстановления доступа и повторной авторизации после смены устройства';
  await page.click('#reportTitleButton');
  await page.fill('#reportTitleInput', reportTitle.replace('после', '\nпосле'));
  await page.press('#reportTitleInput', 'Enter');
  assert.equal(await page.locator('#reportTitleButton').textContent(), reportTitle);
  assert.equal(await page.locator('#reportContextTitle').isHidden(), true);
  await page.click('#reportTitleButton');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForFunction(() => {
      const title = document.getElementById('reportTitleInput');
      return title.scrollHeight <= title.clientHeight + 1;
    });
    const layout = await page.locator('#reportTitleInput').evaluate(node => ({
      fieldWidth: node.getBoundingClientRect().width,
      headingWidth: node.parentElement.getBoundingClientRect().width,
      lines: (node.clientHeight - 6) / parseFloat(getComputedStyle(node).lineHeight),
      fits: node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1,
      titleGap: node.getBoundingClientRect().top - document.getElementById('reportHeaderToggle').getBoundingClientRect().bottom,
    }));
    assert.ok(Math.abs(layout.fieldWidth - layout.headingWidth) < 1 && layout.fits && layout.titleGap > 0,
      `${width}: the full title fits the editor below the header tab`);
    if (width === 390) assert.ok(layout.lines > 2, 'The title editor grows on narrow screens');
  }
  await page.fill('#reportTitleInput', 'Черновик названия');
  await page.press('#reportTitleInput', 'Escape');
  assert.equal(await page.locator('#reportTitleButton').textContent(), reportTitle);
  assert.equal(await page.locator('#reportTitleButton').evaluate(node => node === document.activeElement), true);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.click('#selectionToggle');
  assert.equal(await page.locator('#selectionAll').getAttribute('aria-label'), 'Выделить все показанные строки');
  for (const width of [1920, 1600, 1500, 1440, 1366, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => {
      const filters = document.querySelector('.report-filter-controls').getBoundingClientRect();
      const metrics = ['selectionToolbar', 'selectionFilterButton', 'tagFilterButton'].map(id => {
        const element = document.getElementById(id);
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { top: bounds.top, bottom: bounds.bottom, left: bounds.left,
          radius: style.borderTopLeftRadius, inset: style.paddingInlineStart };
      });
      const [selection, statuses, tags] = metrics;
      const result = { filtersTop: filters.top, filtersBottom: filters.bottom, filtersRight: filters.right,
        selectionTop: selection.top, selectionBottom: selection.bottom, selectionLeft: selection.left,
        aligned: [statuses, tags].every(control => Math.abs(control.top - selection.top) < .5 &&
          Math.abs(control.bottom - selection.bottom) < .5 && control.radius === selection.radius && control.inset === selection.inset) };
      return result;
    });
    assert.ok(layout.filtersBottom > layout.selectionTop && layout.selectionBottom > layout.filtersTop &&
      layout.filtersRight <= layout.selectionLeft, `${width}: filters and selection share a row ${JSON.stringify(layout)}`);
    assert.ok(layout.aligned, `${width}: selection frame matches filter heights, radii and insets ${JSON.stringify(layout)}`);
  }
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const selected of [false, true]) {
      if (selected) await page.check('#selectionAll');
      const layout = await page.locator('#selectionMoveButton').evaluate(button => {
        const bounds = button.getBoundingClientRect();
        const label = button.querySelector('span');
        const range = document.createRange(); range.selectNodeContents(label);
        const icons = [...button.querySelectorAll('.ui-icon')].map(icon => icon.getBoundingClientRect());
        return { left: bounds.left, right: bounds.right, textLines: range.getClientRects().length,
          iconCenters: icons.map(icon => (icon.top + icon.bottom) / 2), buttonCenter: (bounds.top + bounds.bottom) / 2 };
      });
      assert.ok(layout.left >= 0 && layout.right <= width, `${width}: transfer button fits viewport`);
      assert.equal(layout.textLines, 1, `${width}: transfer label fits on one line`);
      assert.ok(layout.iconCenters.every(center => Math.abs(center - layout.buttonCenter) < 1), `${width}: icons are vertically centered`);
      assert.equal(await page.locator('#selectionTagsButton').isVisible(), true);
      assert.equal(await page.locator('#selectionDelete').isVisible(), true);
    }
    await page.uncheck('#selectionAll');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.check('#selectionAll');
  assert.match(await page.locator('#selectionCount').textContent(), /2/);
  await page.click('#selectionMoveButton');
  assert.equal(await page.locator('#selectionMoveMenu').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.click('#selectionExit');
  assert.equal(await page.locator('#selectionToolbar').isHidden(), true);
  await page.fill('#introEditor', 'Текст отчёта');
  const introGap = await page.evaluate(() => {
    const label = document.querySelector('#introPanel > .intro-heading span').getBoundingClientRect();
    const editor = document.getElementById('introEditor');
    const panel = document.getElementById('introPanel');
    const panelStyle = getComputedStyle(panel);
    return { gap: editor.getBoundingClientRect().top - label.bottom, focused: document.activeElement === editor,
      focusBorder: panelStyle.boxShadow, borderWidths: [panelStyle.borderTopWidth, panelStyle.borderRightWidth, panelStyle.borderBottomWidth, panelStyle.borderLeftWidth],
      editorBorder: getComputedStyle(editor).borderWidth };
  });
  assert.ok(introGap.focused && introGap.gap >= 6 && introGap.focusBorder !== 'none', `Intro focus indicator clears the label: ${JSON.stringify(introGap)}`);
  assert.ok(introGap.borderWidths.every(width => width === '1px') && introGap.editorBorder === '0px', 'The focused outline follows all four sides of the entire intro block');
  await page.fill('#introEditor', 'Первая строка\nВторая строка\nТретья строка');
  const bottomGap = await page.locator('#introEditor').evaluate(editor => {
    editor.scrollTop = editor.scrollHeight;
    const range = document.createRange();
    range.selectNodeContents(editor);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    return { gap: editor.getBoundingClientRect().bottom - rects.at(-1).bottom, padding: getComputedStyle(editor).paddingBottom,
      scrollHeight: editor.scrollHeight, clientHeight: editor.clientHeight };
  });
  assert.ok(bottomGap.gap >= 16, `Intro content keeps bottom space: ${JSON.stringify(bottomGap)}`);
  assert.ok(await page.evaluate(() => document.getElementById('introPanel').getBoundingClientRect().bottom - document.getElementById('introEditor').getBoundingClientRect().bottom >= 12), 'The text area always has a bottom inset even when scrolled');
  const introSectionGap = await page.evaluate(() => document.querySelector('.sections').getBoundingClientRect().top - document.getElementById('introPanel').getBoundingClientRect().bottom);
  assert.equal(introSectionGap, 20, 'The next section stays close to the resize handle');
  await page.fill('#introEditor', 'Текст отчёта');
  const originalHeight = await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height);
  assert.ok(originalHeight <= 96, 'Short introduction starts compact');
  const longIntro = Array.from({ length: 12 }, (_, i) => `Строка ${i + 1}`).join('\n');
  await page.fill('#introEditor', longIntro);
  assert.ok(await page.locator('#introEditor').evaluate(node => node.scrollHeight <= node.clientHeight + 1), 'Long introduction grows to show its contents');
  assert.equal(await page.locator('#introEditor').innerText(), longIntro);
  await page.fill('#introEditor', 'Текст отчёта');
  const handle = await page.locator('#introResize').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 80, { steps: 4 });
  await page.mouse.up();
  assert.ok(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height) >= originalHeight + 78);
  await page.locator('#introResize').focus();
  await page.keyboard.press('ArrowUp');
  assert.ok(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height) <= originalHeight + 65);
  const chosenIntroHeight = await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height);
  assert.equal(await page.locator('#introEditor').innerText(), 'Текст отчёта');
  await page.fill('#introEditor', Array.from({ length: 12 }, (_, i) => `Строка ${i + 1}`).join('\n'));
  const resizedBottomGap = await page.locator('#introEditor').evaluate(editor => {
    editor.scrollTop = editor.scrollHeight;
    const range = document.createRange(); range.selectNodeContents(editor);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    return editor.getBoundingClientRect().bottom - rects.at(-1).bottom;
  });
  assert.ok(resizedBottomGap >= 16, `Resized intro keeps bottom space: ${resizedBottomGap}`);
  await page.fill('#introEditor', 'Текст отчёта');
  if (process.env.QA_REPORT_EDITOR_TOP_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_EDITOR_TOP_SCREENSHOT });
  await page.evaluate(() => {
    flushDraftFromDom();
    for (let i = 0; i < 20; i++) draft.sections[0].rows.push(createRow(draft.sections[0].columns));
    renderSections();
  });
  await page.waitForTimeout(200); // renderSections restores the previous viewport on the next frame.
  // A small change in scroll position should stay small at both layout boundaries.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const { title, intro } = await page.evaluate(async () => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const scrollAt = async top => { window.scrollTo({ top, behavior: 'instant' }); await settle(); };
      const sample = async (boundary, selector, property) => {
        const positions = [];
        for (const delta of [-8, -4, 0, 4, 8, 4, 0, -4, -8]) {
          await scrollAt(boundary + delta);
          positions.push(rect(selector)[property]);
        }
        return positions;
      };
      const start = window.scrollY;
      await settle();
      const dock = getComputedStyle(document.querySelector('.report-editor-dock'));
      const pinAt = window.scrollY + rect('#reportHeadingArea').bottom - parseFloat(dock.top);
      const title = await sample(pinAt, '#reportContextTitle', 'height');
      await scrollAt(pinAt + 68);
      const handleCoversAt = window.scrollY + rect('#introResize').top - rect('.editor-toolbar').bottom
        - parseFloat(dock.getPropertyValue('--editor-dock-cover-overhang'));
      const intro = await sample(handleCoversAt, '.sections', 'top');
      await scrollAt(start);
      return { title, intro };
    });
    for (const [name, positions] of Object.entries({ title, intro })) {
      assert.ok(positions.slice(1).every((position, index) => Math.abs(position - positions[index]) <= 8),
        `${width}px: the ${name} moves gradually on scroll: ${positions}`);
      assert.deepEqual(positions.slice(5).reverse(), positions.slice(0, 4),
        `${width}px: the ${name} follows the same positions when scroll direction reverses`);
    }
    assert.ok(title[4] > title[0] && intro[4] < intro[0], `${width}px: both scroll boundaries were crossed`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await headerToggle.press('Enter');
  assert.equal(await headerToggle.getAttribute('aria-expanded'), 'false');
  await page.evaluate(() => {
    const home = document.getElementById('introHome').getBoundingClientRect();
    const dock = document.querySelector('.report-editor-dock').getBoundingClientRect();
    const stickyBottom = document.getElementById('reportHeaderToggle').getBoundingClientRect().bottom + 5 + dock.height;
    window.scrollTo(0, window.scrollY + home.top - stickyBottom - 6);
  });
  await page.waitForFunction(() => document.querySelector('.report-editor-dock').classList.contains('is-covering-intro'));
  assert.equal(await page.evaluate(() => {
    const home = document.getElementById('introHome').getBoundingClientRect();
    const bottom = document.querySelector('.editor-toolbar').getBoundingClientRect().bottom;
    return home.top > bottom;
  }), true, 'The intro starts below the toolbar but is already under the fade');
  const dockCoverMask = () => page.locator('.report-editor-dock').evaluate(node => getComputedStyle(node, '::before').maskImage);
  assert.match(await dockCoverMask(), /^linear-gradient\(/, 'The inline intro fades at the edge of the blurred cover');
  assert.equal(await page.locator('#introQuickToggle').isVisible(), true, 'The intro can be opened as soon as its top fades');
  const clickIntroToggle = async () => {
    await page.click('#introQuickToggle');
    await page.waitForFunction(() => document.getElementById('introQuickPanel').getAnimations().length === 0);
  };
  const partialScroll = await page.evaluate(() => window.scrollY);
  await clickIntroToggle();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#introQuickPanel').isVisible(), true, 'Clicking the tab keeps the partly covered intro open');
  assert.equal(await page.locator('#introQuickToggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => window.scrollY), partialScroll, 'Opening from partial coverage preserves scroll position');
  assert.equal(await page.locator('#introQuickPanel #introEditor').innerText(), 'Текст отчёта');
  assert.equal(await dockCoverMask(), 'none', 'The expanded intro has a clear edge');
  const partialOpenGap = await page.evaluate(() => {
    const intro = document.getElementById('introPanel').getBoundingClientRect();
    const table = document.querySelector('.section-sticky-block').getBoundingClientRect();
    return table.top - intro.bottom;
  });
  assert.ok(partialOpenGap >= 0 && partialOpenGap <= 24, `The table follows the opened intro with a compact gap: ${partialOpenGap}px`);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#introHome #introEditor').count(), 1);
  const introResize = page.locator('#introResize');
  await page.evaluate(() => {
    const toolbar = document.querySelector('.editor-toolbar').getBoundingClientRect();
    const dock = document.querySelector('.report-editor-dock');
    const coverBottom = toolbar.bottom + parseFloat(getComputedStyle(dock).getPropertyValue('--editor-dock-cover-overhang'));
    const handle = document.getElementById('introResize').getBoundingClientRect();
    window.scrollBy(0, handle.top - coverBottom - 5);
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await introResize.isVisible(), true, 'The inline resize handle stays visible while clear of the dock cover');
  await page.evaluate(() => window.scrollBy(0, 10));
  await introResize.waitFor({ state: 'hidden', timeout: 2000 });
  assert.equal(await dockCoverMask(), 'none', 'The fading intro cover clears the table once the resize handle is hidden');
  const coveredGap = await page.evaluate(() => {
    const tab = document.getElementById('introQuickToggle').getBoundingClientRect();
    const section = document.querySelector('.section-sticky-block').getBoundingClientRect();
    return section.top - tab.bottom;
  });
  assert.ok(coveredGap >= 4 && coveredGap <= 8, `The table stays close to the tab as soon as the resize handle is covered: ${coveredGap}px`);
  const coveredScroll = await page.evaluate(() => window.scrollY);
  assert.equal(await page.locator('#introQuickToggle').getAttribute('aria-expanded'), 'false');
  await clickIntroToggle();
  assert.equal(await introResize.isVisible(), true, 'The resize handle is available when the quick intro is opened');
  await clickIntroToggle();
  await introResize.waitFor({ state: 'hidden', timeout: 2000 });
  assert.equal(await page.evaluate(() => window.scrollY), coveredScroll, 'Closing the intro keeps the checklist in place');
  await page.evaluate(() => window.scrollBy(0, -10));
  await introResize.waitFor({ state: 'visible', timeout: 2000 });
  await headerToggle.press('Enter');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(() => !document.getElementById('introQuickToggle').hidden);
  assert.equal(await dockCoverMask(), 'none', 'The cover fades only over the inline intro');
  const layout = await page.evaluate(() => {
    const header = document.querySelector('.topbar').getBoundingClientRect();
    const dock = document.querySelector('.report-editor-dock').getBoundingClientRect();
    const title = document.getElementById('reportContextTitle').getBoundingClientRect();
    const task = document.getElementById('reportContextEdit').getBoundingClientRect();
    const stage = document.querySelector('.report-context-stage').getBoundingClientRect();
    const summary = document.querySelector('.summary-card').getBoundingClientRect();
    const workspace = document.querySelector('.workspace').getBoundingClientRect();
    const report = document.querySelector('.report-card').getBoundingClientRect();
    const toggleBottom = document.getElementById('reportHeaderToggle').getBoundingClientRect().bottom;
    return { toggleBottom, dockTop: dock.top, titleTop: title.top, titleBottom: title.bottom, titleLeft: title.left,
      taskTop: task.top, taskLeft: task.left, stageTop: stage.top, summaryTop: summary.top, columnGap: summary.left - report.right,
      leftInset: workspace.left - header.left, rightInset: header.right - workspace.right };
  });
  const stuckSection = page.locator('.section-sticky-block.is-stuck').first();
  await stuckSection.waitFor({ state: 'visible' });
  assert.equal(await stuckSection.count(), 1, 'Section header remains sticky');
  assert.equal(await stuckSection.evaluate(node => getComputedStyle(node.parentElement).borderLeftWidth), '0px', 'Section side borders do not protrude behind the rounded sticky header');
  assert.equal(await stuckSection.evaluate(node => getComputedStyle(node).borderLeftWidth), '1px', 'Sticky header retains its border');
  assert.ok(layout.dockTop - layout.toggleBottom >= 4 && layout.dockTop - layout.toggleBottom <= 6, 'Sticky controls clear the header tab');
  assert.ok(Math.abs(layout.titleTop - layout.summaryTop) <= 1, 'Summary aligns with the compact title when scrolling');
  assert.ok(layout.titleBottom <= Math.min(layout.taskTop, layout.stageTop) && Math.abs(layout.titleLeft - layout.taskLeft) <= 1, 'The compact title sits above the metadata and aligns with the task key');
  assert.equal(await page.locator('#reportContextTitle').getAttribute('title'), reportTitle);
  assert.equal(layout.columnGap, 12, 'The report keeps the compact gap to the summary');
  assert.ok(layout.leftInset >= 15 && Math.abs(layout.leftInset - layout.rightInset) <= 1, 'Workspace is inset evenly from the header');
  assert.equal(await page.locator('.report-editor-dock').evaluate(node => getComputedStyle(node, '::before').backdropFilter), 'blur(14px)');
  assert.ok(await page.locator('.report-editor-dock').evaluate(node => {
    const cover = getComputedStyle(node, '::after');
    const header = document.querySelector('.topbar').getBoundingClientRect();
    const dock = node.getBoundingClientRect();
    const top = dock.top + parseFloat(cover.top);
    return cover.content === '""' && top <= header.bottom &&
      top + parseFloat(cover.height) >= dock.top - 1 &&
      cover.backgroundColor === getComputedStyle(document.documentElement).backgroundColor &&
      cover.pointerEvents === 'none';
  }), 'The opaque editor background covers the entire gap beneath the topbar');
  if (process.env.QA_REPORT_EDITOR_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_EDITOR_SCREENSHOT });
  const scrollBeforeIntro = await page.evaluate(() => window.scrollY);
  const toggleGeometry = await page.evaluate(() => {
    const toolbar = document.querySelector('.editor-toolbar').getBoundingClientRect();
    const toggle = document.getElementById('introQuickToggle').getBoundingClientRect();
    return { offset: Math.abs((toolbar.left + toolbar.right - toggle.left - toggle.right) / 2),
      mic: document.getElementById('dictationButton').getBoundingClientRect().right, toolbarRight: toolbar.right };
  });
  assert.ok(toggleGeometry.offset < 1 && toggleGeometry.toolbarRight - toggleGeometry.mic < 20, 'Intro tab is centered and the microphone is at the right');
  const collapsedGap = await page.evaluate(() => {
    const tab = document.getElementById('introQuickToggle').getBoundingClientRect();
    const section = document.querySelector('.section-sticky-block.is-stuck').getBoundingClientRect();
    return section.top - tab.bottom;
  });
  assert.ok(collapsedGap >= 4 && collapsedGap <= 8, `The collapsed tab keeps a compact gap to the table: ${collapsedGap}px`);
  assert.ok(await page.locator('.report-editor-dock').evaluate(node => {
    const glass = getComputedStyle(node, '::before');
    const dock = node.getBoundingClientRect();
    const section = document.querySelector('.section-sticky-block.is-stuck').getBoundingClientRect();
    return dock.bottom - parseFloat(glass.bottom) >= section.top;
  }), 'The glass backdrop covers the gap above the table');
  await clickIntroToggle();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'introEditor');
  assert.equal(await page.locator('#introQuickPanel #introEditor').count(), 1);
  assert.equal(await page.locator('#introQuickToggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight);
  assert.equal(await page.evaluate(() => window.scrollY), scrollBeforeIntro, 'Opening the intro keeps the checklist in place');
  await page.waitForFunction(() => {
    const panel = document.getElementById('introQuickPanel').getBoundingClientRect();
    const section = document.querySelector('.section-sticky-block.is-stuck');
    return section && section.getBoundingClientRect().top >= panel.bottom + 3;
  });
  const expandedLayout = await page.evaluate(() => {
    const panel = document.getElementById('introQuickPanel').getBoundingClientRect();
    const tab = document.getElementById('introQuickToggle').getBoundingClientRect();
    const section = document.querySelector('.section-sticky-block.is-stuck').getBoundingClientRect();
    return { tabGap: panel.top - tab.bottom, tableGap: section.top - panel.bottom };
  });
  assert.ok(expandedLayout.tabGap >= 6 && expandedLayout.tableGap >= 3 && expandedLayout.tableGap <= 6, 'The panel has a compact gap and pushes the table below it');
  assert.ok(await page.locator('.report-editor-dock').evaluate(node => {
    const glassBottom = node.getBoundingClientRect().bottom - parseFloat(getComputedStyle(node, '::before').bottom);
    return glassBottom <= document.querySelector('.section-sticky-block.is-stuck').getBoundingClientRect().top + 1;
  }), 'The glass backdrop does not cover the section heading when the intro is open');
  await page.locator('.cell-editor').first().dispatchEvent('pointerdown', { bubbles: true });
  assert.equal(await page.locator('#introQuickPanel').isVisible(), true, 'Working in the table does not dismiss the expanded editor');
  await page.fill('#introEditor', 'Текст в открытой панели');
  await page.evaluate(() => {
    const range = document.createRange(); range.selectNodeContents(document.getElementById('introEditor'));
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await page.locator('[data-command="bold"]').click();
  assert.equal(await page.locator('#introQuickPanel').isVisible(), true, 'Formatting does not close the intro');
  assert.match(await page.locator('#introEditor').innerHTML(), /<(?:b|strong)>/i);
  if (process.env.QA_REPORT_QUICK_INTRO_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_QUICK_INTRO_SCREENSHOT });
  await clickIntroToggle();
  assert.equal(await page.locator('#introQuickPanel').isHidden(), true);
  assert.equal(await page.locator('#introHome #introEditor').count(), 1);
  assert.equal(await page.locator('#introEditor').innerText(), 'Текст в открытой панели');
  await clickIntroToggle();
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight);
  await page.locator('#introResize').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight + 16);
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#introQuickPanel').isHidden(), true);
  assert.equal(await page.locator('#introQuickToggle').evaluate(node => node === document.activeElement), true);
  await clickIntroToggle();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => document.getElementById('introQuickPanel').hidden);
  assert.equal(await page.locator('#reportContextTitle').isHidden(), true);
  assert.equal(await page.locator('#introHome #introEditor').count(), 1, 'Scrolling back restores the original editor');
  assert.equal(await page.locator('#introEditor').innerText(), 'Текст в открытой панели');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(() => !document.getElementById('introQuickToggle').hidden
    && document.querySelector('.report-editor-dock').classList.contains('is-stuck'));
  const compactTitle = await page.locator('#reportContextTitle').evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const task = document.getElementById('reportContextEdit').getBoundingClientRect();
    return { width: bounds.width, right: bounds.right, bottom: bounds.bottom, taskTop: task.top,
      scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, viewport: innerWidth, overflow: getComputedStyle(node).textOverflow };
  });
  assert.ok(compactTitle.width > 0 && compactTitle.right <= compactTitle.viewport && compactTitle.bottom <= compactTitle.taskTop
    && compactTitle.scrollWidth > compactTitle.clientWidth && compactTitle.overflow === 'ellipsis',
  `The compact title is truncated within its own row on mobile: ${JSON.stringify(compactTitle)}`);
  await clickIntroToggle();
  assert.equal(await page.locator('#introQuickPanel').evaluate(node => {
    const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }), true, 'The quick intro fits a mobile viewport');
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight);
  if (process.env.QA_REPORT_QUICK_INTRO_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_QUICK_INTRO_MOBILE_SCREENSHOT });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
  const projected = await page.evaluate(() => QaReportFile.documentFields(draft));
  assert.equal(projected.reportTitle, reportTitle);
  assert.equal(projected.releaseVersion, '2.14.0');
  await page.evaluate(() => saveDraft());
  await page.reload();
  await page.waitForSelector('.cell-editor');
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight, 'The chosen height survives reload');
  assert.equal(await page.locator('#introEditor').innerText(), 'Текст в открытой панели');
  assert.equal(await page.locator('#reportTitleButton').textContent(), reportTitle);
  await page.click('#reportContextEdit');
  assert.equal(await page.inputValue('#reportRelease'), '2.14.0');
  await page.click('[data-close-context]');
  await page.click('#historyButton');
  await page.waitForSelector('#historyList .history-item');
  await page.fill('#historySearch', '2.14.0');
  await page.waitForFunction(() => document.querySelectorAll('#historyList .history-item').length === 1);
  await page.fill('#historySearch', 'Проверка входа');
  await page.waitForFunction(() => document.querySelectorAll('#historyList .history-item').length === 1);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('#focusModeButton');
  await page.locator('#introQuickToggle').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#introResize').isVisible(), false);
  assert.equal(await page.locator('#introHome').isHidden(), true);
  await clickIntroToggle();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'introEditor');
  assert.equal(await page.locator('#introQuickToggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#introQuickPanel #introEditor').innerText(), 'Текст в открытой панели');
  assert.equal(await page.locator('#introResize').isVisible(), true);
  assert.equal(await page.locator('#introEditor').evaluate(node => node.getBoundingClientRect().height), chosenIntroHeight);
  assert.ok(await page.locator('#introQuickPanel').evaluate(node =>
    node.getBoundingClientRect().bottom <= document.getElementById('sections').getBoundingClientRect().top));
  await page.fill('#introEditor', 'Текст из режима фокуса');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#introQuickPanel').isHidden(), true);
  assert.equal(await page.locator('#introQuickToggle').evaluate(node => node === document.activeElement), true);
  assert.equal(await page.locator('.app-shell').evaluate(node => node.classList.contains('focus-mode')), true);
  await clickIntroToggle();
  await page.click('#focusModeButton');
  await page.locator('#introHome #introEditor').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#introEditor').innerText(), 'Текст из режима фокуса');
  await page.click('#focusModeButton');
  assert.equal(await page.evaluate(() => { const h = document.querySelector('.topbar').getBoundingClientRect(); const w = document.querySelector('.workspace').getBoundingClientRect(); return w.left > h.left && w.right < h.right && Math.abs((w.left - h.left) - (h.right - w.right)) <= 1; }), true);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.locator('#introQuickToggle').waitFor({ state: 'visible' });
  // A temporary strip behind the top glass proves that content remains visible through it.
  await page.evaluate(() => {
    const probe = document.createElement('div'); probe.id = 'header-glass-test-probe';
    Object.assign(probe.style, { position: 'fixed', top: '0', left: '100px', width: '400px', height: '8px', background: 'rgb(240, 20, 30)', zIndex: '1', pointerEvents: 'none' });
    document.body.append(probe);
  });
  const screenshot = await page.screenshot();
  const probePixel = await page.evaluate(async data => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
    return [...context.getImageData(200, 4, 1, 1).data];
  }, screenshot.toString('base64'));
  await page.evaluate(() => document.getElementById('header-glass-test-probe').remove());
  assert.ok(probePixel[0] > probePixel[1] + 12 && probePixel[0] < 100, `Top glass softly reveals content: ${probePixel}`);
  for (const theme of ['light', 'dark', 'graphite']) {
    const header = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      const node = document.querySelector('.topbar');
      const before = getComputedStyle(node, '::before'), after = getComputedStyle(node, '::after');
      const cover = document.querySelector('.topbar-top-cover');
      const coverRect = cover.getBoundingClientRect();
      const button = document.getElementById('whatsNewButton');
      const point = button.getBoundingClientRect();
      return {
        backdrop: getComputedStyle(node).backdropFilter,
        canvas: getComputedStyle(document.documentElement).backgroundColor,
        left: { width: parseFloat(before.width), color: before.backgroundColor, top: parseFloat(before.top), bottom: parseFloat(before.bottom), edge: node.getBoundingClientRect().left + node.clientLeft + node.clientWidth - parseFloat(before.right) },
        right: { width: parseFloat(after.width), color: after.backgroundColor, top: parseFloat(after.top), bottom: parseFloat(after.bottom), edge: node.getBoundingClientRect().left + node.clientLeft + parseFloat(after.left) },
        gap: node.getBoundingClientRect().left,
        headerRight: node.getBoundingClientRect().right,
        headerTop: node.getBoundingClientRect().top,
        topCover: { color: getComputedStyle(cover).backgroundColor, blur: getComputedStyle(cover).backdropFilter, left: coverRect.left, right: coverRect.right, top: coverRect.top, bottom: coverRect.bottom },
        border: getComputedStyle(button).borderTopColor,
        background: getComputedStyle(button).backgroundColor,
        buttonReachable: !!document.elementFromPoint(point.left + point.width / 2, point.top + point.height / 2)?.closest('#whatsNewButton'),
      };
    }, theme);
    for (const side of [header.left, header.right]) {
      assert.ok(side.width >= header.gap && side.top <= 0 && side.bottom <= 0);
      assert.equal(side.color, header.canvas);
    }
    assert.notEqual(header.backdrop, 'none');
    assert.ok(header.left.edge <= header.gap && header.right.edge >= header.headerRight, 'Side masks do not cut into header corners');
    assert.equal(header.headerTop, 8);
    assert.notEqual(header.topCover.color, header.canvas);
    assert.equal(header.topCover.blur, 'blur(14px)');
    assert.ok(header.topCover.left <= 1 && header.topCover.right >= 1439 && header.topCover.top <= 0 && header.topCover.bottom >= 8, JSON.stringify(header.topCover));
    assert.equal(header.border, 'rgba(0, 0, 0, 0)');
    assert.equal(header.background, 'rgba(0, 0, 0, 0)');
    assert.equal(header.buttonReachable, true);
  }
  if (process.env.QA_REPORT_HEADER_SCREENSHOT) await page.screenshot({ path: process.env.QA_REPORT_HEADER_SCREENSHOT });
  await page.click('#focusModeButton');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#reportEnvironmentButton');
  assert.equal(await page.locator('#environment').isVisible(), true);
  await page.locator('#environmentOptions [data-value="PROD"]').click();
  await page.click('#reportStatusButton');
  const mobileStatus = page.locator('#overallStatusOptions [data-value="ЧАСТИЧНО ПРОВЕРЕНО"]');
  assert.equal(await mobileStatus.evaluate(node => { const r = node.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[role=option]'); }), true);
  await mobileStatus.click();
  assert.equal(await page.locator('#reportContextStatus').textContent(), 'ЧАСТИЧНО ПРОВЕРЕНО');
  assert.equal(await page.locator('.status-select-control').first().evaluate(node => {
    const control = node.querySelector('.status-select-trigger').getBoundingClientRect();
    const arrow = node.querySelector('.ui-select-chevron').getBoundingClientRect();
    return Math.abs(control.right - arrow.right - 10) < .5 && Math.abs((control.top + control.bottom - arrow.top - arrow.bottom) / 2) < .5;
  }), true, 'Status arrow stays inset and centered on mobile');
  assert.deepEqual(errors, []);
  console.log('Editor context, selection, scroll and persistence checks passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  child?.kill('SIGTERM');
  fs.rmSync(temp, { recursive: true, force: true });
});
