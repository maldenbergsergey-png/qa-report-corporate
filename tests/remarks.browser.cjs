// Remarks board regression with isolated history and synthetic attachments.
// QA_REPORT_PLAYWRIGHT may point at an existing Playwright installation.
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-remarks-'));
let child, browser;
async function main() {
  const listener = http.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const secret = crypto.randomBytes(32).toString('hex');
  child = spawn(process.execPath, ['server.js'], { cwd: root, env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'development',
    AUTH_SECRET: secret, AUTH_SECRET_FILE: '', DEV_LOGIN_EMAIL: 'qa@example.com',
    DEV_LOGIN_PASSWORD: crypto.randomBytes(24).toString('hex'),
    REPORTS_DB_PATH: path.join(temp, 'reports.sqlite'), QA_REPORT_PUBLIC_URL: origin,
    QA_STORAGE_ACCESS_KEY: '', QA_STORAGE_SECRET_KEY: '',
    QA_STORAGE_ACCESS_KEY_FILE: '', QA_STORAGE_SECRET_KEY_FILE: '',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; if (log.includes('QA Report:')) resolve(); });
    child.stderr.on('data', chunk => fs.appendFileSync(path.join(temp, 'server.log'), chunk));
    child.once('exit', code => reject(Error(`Server exited: ${code}`)));
    setTimeout(() => reject(Error('Server startup timeout')), 10000).unref();
  });
  browser = await chromium.launch({ headless: true, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  if (fs.existsSync(path.join(root, 'auth.js'))) {
    const { createSessionToken } = require(path.join(root, 'auth'));
    await context.addCookies([{ name: 'query-port-session', value: createSessionToken('qa@example.com', { env: { AUTH_SECRET: secret } }), url: origin, httpOnly: true, sameSite: 'Lax' }]);
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Never contact a real Jira or external attachment service.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      start() { queueMicrotask(() => this.onstart()); }
      stop() {
        const result = [{ transcript: 'Надиктованный текст' }];
        result.isFinal = true;
        this.onresult({ resultIndex: 0, results: [result] });
        this.onend();
      }
      abort() {}
    };
  });
  await page.route('**/api/ai/profiles', route => route.fulfill({ status: 202, json: { jobId: 'remarks-voice-fixture' } }));
  await page.route('**/api/agent/jobs/remarks-voice-fixture', route => route.fulfill({
    json: { job: { status: 'completed', result: { speech: { mode: 'browser', available: true, language: 'ru' } } } },
  }));
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page.waitForSelector('#settingsButton');
  const capture = async name => {
    if (process.env.QA_REPORT_REMARKS_SCREENSHOTS) {
      await page.screenshot({ animations: 'disabled', path: path.join(process.env.QA_REPORT_REMARKS_SCREENSHOTS, path.basename(root) + '-' + name + '.png') });
    }
  };
  const checkTimeAlignment = async () => {
    const aligned = await page.locator('#rmFeed .rm-entry-meta').evaluateAll(rows => rows.every(row => {
      const time = row.querySelector('time');
      return !time || Math.abs(time.getBoundingClientRect().right - row.getBoundingClientRect().right) <= 1;
    }));
    assert.equal(aligned, true, 'Remark dates align to the right edge');
  };
  const checkWidgetBelowSummary = async () => {
    await page.evaluate(() => scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await page.waitForFunction(() => {
      const widget = document.querySelector('#remarksWidget');
      const summary = document.querySelector('#remarksRail .summary-card').getBoundingClientRect();
      const { top, height } = widget.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(widget).marginTop);
      return height > 0 && Math.abs(top - summary.bottom - gap) <= 1;
    });
  };
  const checkWidgetAlignment = async () => {
    await page.evaluate(() => scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await page.waitForFunction(() => {
      const widget = document.querySelector('#remarksWidget').getBoundingClientRect();
      const addSection = document.querySelector('#addSectionButton').getBoundingClientRect();
      const footer = document.querySelector('.project-signature');
      return widget.height > 0 && Math.abs(widget.bottom - addSection.bottom) <= 1 &&
        (!footer || footer.getBoundingClientRect().top >= widget.bottom + 23);
    });
  };
  page.on('pageerror', error => console.error(error));
  try {
    await page.setViewportSize({ width: 1454, height: 746 });
    await page.getByRole('button', { name: 'Новый отчёт', exact: true }).click();
    await page.getByText('Создан новый отчёт', { exact: true }).waitFor();
    await checkWidgetBelowSummary();
    await page.setViewportSize({ width: 1380, height: 820 });
    const original = await page.evaluate(async () => {
      cloudHistoryEnabled = false;
      applyDraftLocally({ ...draft, numberingMode: 'hierarchical', environment: 'STAGE', intro: 'Служебный текст', sections: [
        { id: 'first', title: 'Авторизация', collapsed: false, columns: [{ id: 'check', title: 'Проверка' }], rows: [
          { id: 'one', status: 'OK', cells: { check: 'Вход по номеру телефона' } },
          { id: 'two', status: 'НЕ ОК', cells: { check: 'Вход по коду из SMS' } },
          { id: 'three', status: 'НЕ ПРОВЕРЕНО', cells: { check: 'Повторная отправка кода' } },
        ] },
      ] });
      await saveDraft();
      return draft.reportId;
    });
    assert.deepEqual(errors, []);
    if (process.env.QA_REPORT_REMARKS_SCREENSHOTS) await page.locator('#toast.visible').waitFor({ state: 'hidden' });
    const sectionBadge = page.locator('[data-rm-badge="section:first"]');
    assert.deepEqual(await sectionBadge.locator('.rm-badge-plus').evaluate(path => {
      const box = path.getBBox();
      return [box.x + box.width / 2, box.y + box.height / 2, getComputedStyle(path).display];
    }), [14, 11, 'inline']);
    if (process.env.QA_REPORT_REMARKS_SCREENSHOTS) {
      await sectionBadge.screenshot({ path: path.join(process.env.QA_REPORT_REMARKS_SCREENSHOTS, path.basename(root) + '-remark-add.png') });
    }
    await capture('widget');
    const pick = page.locator('#rmRefPicker');
    const find = pick.getByRole('combobox');
    const detail = page.locator('#rmDetails');
    const bind = page.locator('#rmEditRef');
    const value = () => bind.evaluate(button => button.value);
    const create = () => page.click('#remarksPanel .rm-head [data-rm="add"]');
    const saveNew = async text => {
      await detail.locator('[name="text"]').fill(text);
      await detail.getByRole('button', { name: 'Создать', exact: true }).click();
      await page.locator('#rmFeed .rm-revealed .rm-text').filter({ hasText: text }).waitFor();
      assert.equal(await detail.isHidden(), true);
    };
    const attachFile = (name, file) => detail.locator('[data-detail-field="' + name + '"] [data-remark-files]').setInputFiles(file);
    await page.click('#remarksWidget [data-rm="toggle"]');
    const baselineActions = await page.locator('tr[data-row-id="two"] .row-actions').boundingBox();
    await create();
    await bind.click();
    await find.waitFor();
    assert.equal(await find.evaluate(input => input === document.activeElement), true);
    await find.fill('1.2 смс');
    await pick.getByText('Пункты и разделы не найдены').waitFor();
    await find.fill('#1.2 sms');
    await find.press('Enter');
    assert.equal(await value(), 'row:two');
    await bind.click();
    await pick.getByRole('option', { name: 'Без привязки' }).click();
    assert.equal(await value(), '');
    await bind.click();
    await find.fill('авторизация');
    await pick.getByRole('option', { name: 'Весь раздел' }).click();
    assert.equal(await value(), 'section:first');
    await bind.click();
    await find.press('Escape');
    await pick.waitFor({ state: 'hidden' });
    assert.equal(await bind.evaluate(button => button === document.activeElement), true);
    await bind.click();
    await find.waitFor();
    await bind.click();
    await pick.waitFor({ state: 'hidden' });
    await bind.click();
    await detail.getByRole('heading', { name: 'Новое замечание' }).click();
    await pick.waitFor({ state: 'hidden' });
    await saveNew('Уточнить тексты ошибок для всех способов входа');
    assert.equal(await sectionBadge.locator('.rm-badge-plus').isHidden(), true);
    assert.equal(await sectionBadge.innerText(), '1');
    await page.click('#remarksPanel [data-rm="close"]');
    const fromPoint = async () => {
      await page.click('tr[data-row-id="two"] .row-menu-button');
      await page.getByText('Добавить замечание', { exact: true }).click();
      await bind.waitFor();
      assert.equal(await value(), 'row:two');
    };
    await fromPoint();
    await saveNew('На iPhone клавиатура перекрывает кнопку «Войти»');
    await fromPoint();
    await saveNew('Не приходит код после повторного запроса');
    const countedRow = page.locator('tr[data-row-id="two"]');
    const rowRemark = countedRow.locator('.rm-badge');
    assert.equal(await rowRemark.innerText(), '2');
    const [rowActions, rowMenu, countButton] = await Promise.all([
      countedRow.locator('.row-actions').boundingBox(), countedRow.locator('.row-menu-button').boundingBox(), rowRemark.boundingBox(),
    ]);
    assert.ok(Math.abs(rowActions.width - baselineActions.width) <= 1);
    assert.ok(Math.abs(rowMenu.x - countButton.x) <= 1 && countButton.y >= rowMenu.y + rowMenu.height);
    assert.equal(await page.locator('tr[data-row-id="one"] .rm-badge').isHidden(), true);
    await capture('action-column');

    await create();
    assert.equal(await value(), '');
    await detail.locator('[name="text"]').fill('На демо обрезался заголовок');
    await detail.locator('[name="details"]').fill('При увеличенном размере текста');
    const severityControl = detail.getByRole('combobox', { name: 'Уровень' });
    assert.match(await severityControl.innerText(), /Средний/);
    await severityControl.click();
    await page.locator('#rmChoiceList').getByRole('option', { name: 'Критический', exact: true }).click();
    assert.equal(await detail.locator('[name="Уровень"]').inputValue(), 'critical');
    assert.equal(await page.locator('#reportWorkspace').evaluate(node => getComputedStyle(node, '::before').backdropFilter), 'blur(4px)');
    const [expectedBounds, actualBounds] = await Promise.all([
      detail.locator('[name="expected"]').boundingBox(), detail.locator('[name="actual"]').boundingBox(),
    ]);
    const resultGap = actualBounds.x - expectedBounds.x - expectedBounds.width;
    assert.ok(Math.abs(resultGap - 24) <= 1, `New remark result gap ${resultGap}px`);
    assert.ok(Math.abs(expectedBounds.y - actualBounds.y) < 2);
    const formBounds = await detail.boundingBox();
    assert.ok(formBounds.width <= 1000 && formBounds.height < 580, `New remark form ${formBounds.width} × ${formBounds.height}`);
    assert.ok(expectedBounds.width >= 420 && actualBounds.height >= 144 && actualBounds.height <= 176);
    assert.equal(await detail.getByRole('textbox', { name: 'Описание', exact: true }).count(), 1);
    await capture('new-remark-form');
    const themeToggle = page.locator('#headerThemeToggle');
    const themeMenu = page.locator('#headerThemeMenu');
    const colors = new Set();
    for (const theme of ['light', 'dark', 'graphite']) {
      await themeToggle.click();
      await themeMenu.locator('[data-theme="' + theme + '"]').click({ timeout: 3000 });
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      const fieldColors = await detail.evaluate(card => {
        const fields = [...card.querySelectorAll('#rmRemarkTitle, .rm-rich-editor')];
        return [...new Set(fields.map(field => {
          const style = getComputedStyle(field);
          return style.backgroundColor + '/' + style.borderColor;
        }))];
      });
      assert.equal(fieldColors.length, 1, theme + ' consistent remark fields');
      colors.add(fieldColors[0]);
      const expected = detail.locator('#rmField-expected');
      await expected.focus();
      const palette = await rowRemark.evaluate(async node => {
        await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
        const sample = document.createElement('span');
        node.append(sample);
        sample.style.color = 'var(--button-secondary-text)';
        const secondaryColor = getComputedStyle(sample).color;
        sample.style.color = 'var(--ui-focus)';
        const focusColor = getComputedStyle(sample).color;
        sample.remove();
        return {
          badge: getComputedStyle(node).color, secondaryColor, focusColor,
          field: getComputedStyle(document.getElementById('rmField-expected')).outlineColor,
          tab: getComputedStyle(document.querySelector('.rm-context-tabs [aria-pressed="true"]')).borderBottomColor,
        };
      });
      assert.equal(palette.badge, palette.secondaryColor, theme + ' remark badge');
      assert.equal(palette.field, palette.focusColor, theme + ' editor focus');
      assert.equal(palette.tab, palette.focusColor, theme + ' active tab');
      if (theme !== 'graphite') await capture('new-remark-' + theme);
    }
    assert.equal(colors.size, 3);
    assert.equal(await detail.locator('[name="text"]').inputValue(), 'На демо обрезался заголовок');
    assert.equal(await detail.locator('[name="details"]').innerText(), 'При увеличенном размере текста');
    assert.equal(await detail.locator('[name="Статус"]').isHidden(), true);
    await detail.getByRole('button', { name: 'Шаги воспроизведения', exact: true }).click();
    await detail.locator('[name="steps"]').fill('Увеличить размер текста');
    await detail.locator('[name="actual"]').fill('Заголовок обрезан');
    await detail.locator('[name="expected"]').fill('Заголовок помещается');
    await attachFile('steps', { name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('evidence') });
    const file = detail.locator('[data-detail-field="steps"] .cell-file');
    await file.waitFor();
    await file.locator('.file-card-name').click();
    await page.locator('#fileViewerDialog[open]').waitFor();
    assert.equal(await page.inputValue('#fileViewerText'), 'evidence');
    await page.click('#closeFileViewerButton');
    await detail.locator('[name="actual"]').evaluate(async input => {
      const canvas = document.createElement('canvas');
      canvas.width = 360; canvas.height = 160;
      const context = canvas.getContext('2d');
      context.fillStyle = '#23324a'; context.fillRect(0, 0, 360, 160);
      context.fillStyle = '#e2e9f8'; context.font = '24px system-ui'; context.fillText('Оформление заказа', 22, 48);
      context.fillStyle = '#86afff'; context.fillRect(22, 77, 108, 34);
      const picture = await new Promise(resolve => canvas.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([picture], 'capture.png', { type: 'image/png' }));
      input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    });
    const image = detail.locator('[data-detail-field="actual"] .cell-image img');
    await image.waitFor();
    await image.click();
    await page.locator('#mediaViewerModal:not([hidden])').waitFor();
    await page.click('#closeMediaViewerButton');
    await detail.locator('[name="expected"]').evaluate(input => {
      const data = new DataTransfer();
      data.items.add(new File(['layout'], 'layout.txt', { type: 'text/plain' }));
      input.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await detail.locator('[data-detail-field="expected"] .cell-file').waitFor();
    const actualField = detail.locator('[data-detail-field="actual"]');
    await actualField.getByRole('button', { name: /Вставить сниппет/ }).click();
    await page.locator('#codeEditorModal:not([hidden])').waitFor();
    await page.fill('#codeEditorTextarea', 'const observed = 42;');
    await page.click('#saveCodeButton');
    const snippet = actualField.locator('pre.cell-code-block');
    assert.match(await snippet.textContent(), /const observed = 42/);
    await snippet.hover();
    await snippet.getByRole('button', { name: 'Удалить фрагмент кода' }).click();
    await snippet.waitFor({ state: 'hidden' });
    await actualField.locator('.rm-rich-editor').focus();
    await page.keyboard.press('Control+z');
    await snippet.waitFor();
    assert.match(await snippet.textContent(), /const observed = 42/);
    await detail.locator('.rm-detail-body').evaluate(node => { node.scrollTop = 0; });
    await capture('remark-attachments');
    await detail.getByRole('button', { name: 'Описание', exact: true }).click();
    await detail.getByRole('button', { name: 'Начать диктовку' }).click();
    await detail.locator('.rm-voice-meter:not([hidden])').waitFor();
    await page.waitForFunction(() => document.querySelector('.rm-voice-wave i').style.getPropertyValue('--level'));
    await page.waitForFunction(() => document.querySelector('.rm-voice-meter time').textContent !== '0:00');
    await detail.locator('.rm-detail-body').evaluate(node => { node.scrollTop = 0; });
    await capture('voice');
    await detail.getByRole('button', { name: 'Остановить диктовку' }).click();
    await page.waitForFunction(() => document.querySelector('#rmField-details').textContent.includes('Надиктованный текст'));
    assert.ok((await detail.locator('[name="steps"]').innerText()).startsWith('Увеличить размер текста'));
    await detail.getByRole('button', { name: 'Начать диктовку' }).click();
    await detail.locator('.rm-voice-meter:not([hidden])').waitFor();
    await detail.getByRole('button', { name: 'Отменить диктовку' }).click();
    assert.equal((await detail.locator('[name="details"]').innerText()).split('Надиктованный текст').length, 2);
    await saveNew('На демо обрезался заголовок');

    await page.waitForFunction(() => !document.querySelector('#remarksPanel').getAnimations().length);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(() => {
      const panel = document.querySelector('#remarksPanel').getBoundingClientRect();
      return Math.abs(innerHeight - panel.bottom - 12) <= 1;
    });
    const shortLayout = await page.evaluate(() => {
      const feed = document.querySelector('#rmFeed');
      const report = document.querySelector('#reportWorkspace > .report-card'), workspace = report.parentElement;
      const footer = document.querySelector('.project-signature');
      return {
        shortListFits: feed.scrollHeight <= feed.clientHeight + 1,
        bothColumnsFillWorkspace: workspace.offsetHeight === report.offsetHeight,
        footerBelowViewport: !footer || footer.getBoundingClientRect().top >= innerHeight };
    });
    assert.deepEqual(shortLayout, { shortListFits: true, bothColumnsFillWorkspace: true, footerBelowViewport: true });
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => {
      const panel = document.querySelector('#remarksPanel').getBoundingClientRect();
      const topbar = document.querySelector('.topbar').getBoundingClientRect();
      const toggle = document.querySelector('#reportHeaderToggle').getBoundingClientRect();
      const addSection = document.querySelector('#addSectionButton').getBoundingClientRect();
      const footer = document.querySelector('.project-signature');
      return panel.top >= Math.max(topbar.bottom, toggle.bottom) + 3 &&
        Math.abs(panel.bottom - addSection.bottom) <= 1 &&
        (!footer || footer.getBoundingClientRect().top >= panel.bottom + 23 && footer.getBoundingClientRect().bottom <= innerHeight + 1);
    });
    await capture('feed-at-page-bottom');
    await page.evaluate(() => scrollTo(0, 0));
    await capture('feed');

    const grip = page.getByRole('separator', { name: 'Ширина ленты замечаний' });
    const gripBox = await grip.boundingBox();
    const railWidth = Number(await grip.getAttribute('aria-valuenow'));
    assert.ok(railWidth >= 400);
    const gripX = gripBox.x + gripBox.width / 2, gripY = gripBox.y + gripBox.height / 2;
    await page.mouse.move(gripX, gripY);
    await page.mouse.down();
    await page.mouse.move(gripX + railWidth, gripY, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('#rmResize').getAttribute('aria-valuenow') === '240');
    assert.deepEqual(await page.locator('#remarksPanel .rm-head').first().evaluate(header => {
      const counter = header.querySelector('[data-rm-count]').getBoundingClientRect();
      const actions = header.querySelector(':scope > div').getBoundingClientRect();
      return {
        fits: header.scrollWidth <= header.clientWidth + 1,
        counterAtEdge: Math.abs(counter.right - actions.right) <= 1,
        actionsBelowCounter: actions.top >= counter.bottom,
      };
    }), { fits: true, counterAtEdge: true, actionsBelowCounter: true });
    assert.equal(await page.locator('.rm-tab-actions').evaluate(actions => {
      const [search, sort] = [...actions.children].map(button => button.getBoundingClientRect());
      return Math.abs(search.top - sort.top) <= 1;
    }), true);
    await checkTimeAlignment();
    await capture('feed-narrow-rail');
    await grip.press('Enter');
    await page.waitForFunction(width => Number(document.querySelector('#rmResize').getAttribute('aria-valuenow')) === width, railWidth);

    await page.click('#remarksPanel [data-rm="close"]');
    await page.locator('#remarksWidget').getByRole('button', { name: 'Новое замечание', exact: true }).waitFor();
    await checkWidgetBelowSummary();
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    const breakdown = page.locator('#rmSeverityMetrics');
    assert.equal(await breakdown.locator('button[data-severity="critical"] b').innerText(), '1');
    assert.equal(await breakdown.locator('button[data-severity="medium"] b').innerText(), '3');
    assert.equal(await breakdown.locator('button[data-severity="blocker"]').isHidden(), true);
    await capture('widget-severity');
    assert.deepEqual(await page.locator('#remarksRail').evaluate(rail => {
      const compare = (first, second, props) => {
        const a = getComputedStyle(rail.querySelector(first));
        const b = getComputedStyle(rail.querySelector(second));
        return props.every(prop => a[prop] === b[prop]);
      };
      const font = ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing'];
      return [
        compare('#reportSummaryHeading', '.rm-widget-title', font),
        compare('.summary-card .summary-label', '#remarksWidget .summary-label', font),
        compare('.summary-card .summary-count', '#remarksWidget .summary-count', font),
        compare('#summaryChart', '.rm-severity-chart', ['height', 'borderRadius', 'columnGap']),
      ];
    }), [true, true, true, true]);
    await breakdown.getByRole('button', { name: 'Критический 1' }).click();
    assert.match(await page.locator('#rmScope').innerText(), /Уровень · Критический/);
    assert.equal(await page.locator('.rm-entry').count(), 1);
    assert.equal(await page.locator('#reportWorkspace.rm-overlay').count(), 0);
    await page.getByRole('button', { name: 'Открыть окно замечаний' }).click();
    await page.locator('#reportWorkspace.rm-overlay #remarksPanel.rm-wide').waitFor();
    assert.match(await page.locator('#rmScope').innerText(), /Уровень · Критический/);
    assert.equal(await page.locator('.rm-entry').count(), 1);
    assert.equal(await page.locator('#rmFeed').evaluate(feed => document.activeElement === feed), true);
    const panel = page.locator('#remarksPanel');
    const openWindow = panel.getByRole('button', { name: 'Открыть ленту в широком окне' });
    const dockRight = panel.getByRole('button', { name: 'Вернуть в боковую панель' });
    assert.equal(await dockRight.locator('use').getAttribute('href'), '#icon-panel-right');
    await dockRight.click();
    assert.equal(await page.locator('#reportWorkspace.rm-overlay').count(), 0);
    assert.match(await page.locator('#rmScope').innerText(), /Уровень · Критический/);
    assert.equal(await openWindow.locator('use').getAttribute('href'), '#icon-layout-window');

    await openWindow.click();
    await page.locator('#rmScope').click();
    assert.equal(await page.locator('.rm-entry').count(), 4);
    const panelBounds = await panel.boundingBox();
    assert.equal(panelBounds.y + panelBounds.height, 820 - 12);
    await panel.getByRole('button', { name: 'Новые', exact: true }).click();
    assert.deepEqual(await panel.boundingBox(), panelBounds);
    const unlinkedTab = panel.getByRole('button', { name: 'Без привязки', exact: true });
    await unlinkedTab.click();
    assert.equal(await page.locator('.rm-entry').count(), 1);
    assert.deepEqual(await panel.boundingBox(), panelBounds);
    const searchButton = panel.getByRole('button', { name: 'Поиск замечаний' });
    const searchBox = panel.getByRole('searchbox');
    await searchButton.click();
    await searchBox.fill('Замечание, которого нет');
    await panel.getByText('Ничего не найдено').waitFor();
    assert.deepEqual(await panel.boundingBox(), panelBounds);
    await dockRight.click();
    assert.equal(await page.locator('#reportWorkspace.rm-overlay').count(), 0);
    assert.equal(await unlinkedTab.getAttribute('aria-pressed'), 'true');
    assert.equal(await searchBox.inputValue(), 'Замечание, которого нет');
    await searchButton.click();
    await openWindow.press('Enter');
    await dockRight.press('Escape');
    assert.equal(await page.locator('#reportWorkspace.rm-overlay').count(), 0);
    assert.equal(await panel.isVisible(), true);
    await panel.getByRole('button', { name: 'Все', exact: true }).click();
    await checkTimeAlignment();

    await page.evaluate(() => { draft.remarks[0].createdAt = '2020-01-02T12:34:00.000Z'; });
    await panel.getByRole('button', { name: 'Все', exact: true }).click();
    const oldRemark = page.locator('.rm-entry[data-ref="section:first"]');
    assert.equal(await oldRemark.locator('.rm-marker').innerText(), 'Весь раздел');
    assert.match(await oldRemark.locator('time').innerText(), /2020/);
    assert.match(await oldRemark.locator('time').getAttribute('datetime'), /^2020-01-02/);
    assert.match(await page.locator('.rm-entry[data-ref="row:two"] .rm-marker').first().innerText(), /Пункт 1\.2.*Вход по коду из SMS/);
    assert.ok(await page.locator('.rm-entry[data-ref="row:two"] [data-state]').first().isVisible());
    assert.ok(await page.locator('.rm-entry[data-ref="row:two"] .rm-severity-chip').first().isVisible());
    const sectionRemark = page.locator('.rm-entry[data-ref="section:first"]');
    await sectionRemark.click({ position: { x: 4, y: 35 } });
    assert.equal(await detail.locator('[name="text"]').inputValue(), 'Уточнить тексты ошибок для всех способов входа');
    await page.locator('#remarksPanel.rm-split').waitFor();
    const criticalRemark = page.locator('.rm-entry').filter({ hasText: 'На демо обрезался заголовок' });
    await criticalRemark.locator('[data-state]').click();
    assert.equal(await detail.locator('[name="text"]').inputValue(), 'На демо обрезался заголовок');
    await detail.getByRole('button', { name: 'Закрыть карточку' }).click();
    await criticalRemark.getByRole('button', { name: 'Уровень · Критический' }).click();
    assert.equal(await detail.isHidden(), true);
    assert.equal(await page.locator('.rm-entry').count(), 1);
    await page.locator('#rmScope').click();

    const portable = await page.evaluate(async () => {
      const packed = await QaReportFile.pack(draft);
      const restored = await QaReportFile.unpack(packed.blob);
      const cloud = await QaReportFile.pack(draft, { cloud: true });
      const snapshot = await QaReportFile.prepareSharedSnapshot(draft, {
        title: 'QA', toText: cellText, toCode: cellText, rowNumbers: ChecklistNumbering.rowNumbers(draft),
        sectionTitle: section => section.title, includeImages: true, includeFiles: true,
      });
      const note = restored.document.remarks[3];
      return [restored.count, restored.document.remarks.length, note.steps, note.severity, cloud.document.remarks[3].severity,
        note.evidence.includes('data-remark-field="steps"') && note.evidence.includes('const observed = 42;'),
        cloud.assets.size, cloud.document.remarks[3].evidence.includes('report-asset:'), snapshot.files.length,
        JSON.stringify(snapshot).includes('На демо обрезался заголовок')];
    });
    assert.deepEqual(portable, [3, 4, 'Увеличить размер текста', 'critical', 'critical', true, 3, true, 0, false]);
    const prepared = await page.evaluate(async () => {
      const note = draft.remarks[3];
      const scope = { includeImages: true, includeFiles: true,
        remarkScope: { mode: "remarks", ids: [note.id], files: true, context: false, assignee: "" } };
      const prepare = () => QaReportFile.prepareSharedSnapshot(draft, sharedSnapshotOptions(draft, scope));
      const only = await prepare();
      const copy = await buildSharedChecklist({ ...only.snapshot, files: [], createdAt: new Date().toISOString() }, {});
      const formats = typeof generateAdfDocument === "function" ? ["wiki", "adf"] : ["wiki"];
      const body = () => formats.map(format => trackerPublicationBody(format, scope));
      const single = body();
      scope.remarkScope.mode = "both";
      scope.remarkScope.ids.unshift(draft.remarks.find(item => item.ref === "row:two").id);
      scope.remarkScope.context = true;
      const both = await prepare();
      const combined = body();
      scope.remarkScope.files = false;
      const html = window.QaReportEva && trackerPublicationBody("html", scope);
      scope.excludedRows = [{ sectionId: "first", rowId: "two" }];
      const excluded = await prepare();
      return { only: only.snapshot, attachments: only.files.length, copy: [copy.remarks.length, copy.remarks[0].text],
        single, combined, html, both: both.snapshot, excluded: excluded.snapshot, excludedFiles: excluded.files.length };
    });
    assert.equal(prepared.only.publicationKind, "remarks");
    assert.equal(prepared.only.sections[0].rows.length, 1);
    assert.equal(prepared.copy[0], 1);
    assert.equal(prepared.copy[1], prepared.only.sections[0].rows[0].cells.check.text);
    assert.doesNotMatch(JSON.stringify([prepared.only, prepared.single]), /Служебный текст|Вход по коду из SMS|Повторная отправка кода/);
    assert.match(JSON.stringify(prepared.single), /Замечания/);
    assert.equal(prepared.attachments, 3);
    assert.equal(prepared.both.referenceSections[0].rows.length, 3);
    assert.equal(prepared.both.sections[0].rows[0].ref, "row:two");
    assert.equal(prepared.excludedFiles, 0);
    assert.doesNotMatch(JSON.stringify(prepared.excluded), /Вход по коду из SMS|row:two/);
    assert.match(prepared.combined[0], /h2.*Авторизация[\s\S]*h2. Замечания/);
    assert.match(prepared.combined[0], /Пункт чек-листа[\s\S]*1\.2 · Вход по коду из SMS[\s\S]*Без привязки/);
    if (prepared.html) {
      assert.equal(prepared.html.match(/<table\b/g).length, 2);
      assert.match(prepared.html, /Пункт чек-листа[\s\S]*1\.2 · Вход по коду из SMS/);
    }
    if (prepared.combined[1]) assert.equal(prepared.combined[1].content.filter(node => node.type === "table").length, 2);
    await page.evaluate(() => setReportStatusFilter(new Set(['OK'])));
    assert.equal(await page.locator('tr[data-row-id="two"]').count(), 0);
    await page.click('.rm-entry[data-ref="row:two"] .rm-marker');
    await page.waitForSelector('tr[data-row-id="two"].rm-linked .rm-badge:focus');
    const activeTab = page.locator('.rm-tabs button[aria-pressed="true"]');
    assert.equal(await activeTab.evaluate(tab => getComputedStyle(tab, '::after').backgroundColor), 'rgb(239, 68, 68)');
    const marker = page.locator('.rm-entry[data-ref="row:two"] .rm-marker').first();
    assert.equal(await marker.evaluate(node => getComputedStyle(node).color), 'rgb(255, 107, 107)');
    const sort = page.locator('[data-rm="sort"]');
    await sort.click();
    const menu = page.locator('.rm-sort-menu');
    const checked = menu.getByRole('button', { name: 'По чек-листу', exact: true });
    assert.equal(await checked.evaluate(button =>
      button.querySelector('.ui-icon').getBoundingClientRect().left > button.querySelector('span').getBoundingClientRect().right), true);
    await capture('sort-menu');
    await menu.getByRole('button', { name: 'Сначала новые', exact: true }).click();
    assert.match(await sectionRemark.locator('.rm-marker').innerText(), /Раздел 1.*Авторизация/);
    assert.equal(await page.locator('.rm-entry').first().getAttribute('data-ref'), '');
    await page.click('[data-rm="search"]');
    await page.fill('#rmSearch', 'повторного запроса');
    assert.equal(await page.locator('.rm-entry').count(), 1);
    await page.press('#rmSearch', 'Escape');
    await page.click('[data-rm-badge="row:two"]');
    assert.equal(await page.locator('.rm-entry').count(), 2);
    const pointScope = page.locator('#rmScope');
    assert.match(await pointScope.getAttribute('aria-label'), /Снять фильтр.*1\.2.*Вход по коду из SMS/);
    assert.ok((await pointScope.boundingBox()).width < (await panel.boundingBox()).width - 32);
    assert.deepEqual(await page.locator('.rm-entry .rm-marker').allInnerTexts(), ['К пункту', 'К пункту']);
    assert.match(await page.locator('.rm-entry .rm-marker').first().getAttribute('aria-label'), /Перейти к проверке.*Вход по коду из SMS/);
    await checkTimeAlignment();
    await capture('scoped-remarks');
    await pointScope.click();
    assert.equal(await pointScope.isHidden(), true);
    assert.equal(await page.locator('.rm-entry').count(), 4);
    await page.click('[data-rm="all"]');
    await page.locator('.rm-entry[data-ref=""] .rm-body').press('Enter');
    await detail.locator('.rm-secondary summary').click();
    const assignee = detail.getByRole('textbox', { name: 'Исполнитель' });
    await assignee.click();
    assert.deepEqual(await assignee.evaluate(input => {
      const style = getComputedStyle(input);
      return [input.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.borderWidth];
    }), [true, 'solid', '1px', '1px']);
    await assignee.fill('Алексей');
    await detail.getByRole('combobox', { name: 'Статус' }).click();
    await page.locator('#rmChoiceList').getByRole('option', { name: 'На доработке' }).click();
    assert.equal(await detail.locator('[name="Статус"]').inputValue(), 'sent');
    const [feedBox, detailsBox] = await Promise.all([page.locator('#rmFeed').boundingBox(), detail.boundingBox()]);
    assert.ok(feedBox.x + feedBox.width <= detailsBox.x + 1);
    const editResults = await detail.locator('.rm-results-grid').evaluate(grid => {
      const fields = [...grid.querySelectorAll('.rm-rich-editor')].map(field => field.getBoundingClientRect());
      return { gap: fields[1].left - fields[0].right, sameRow: Math.abs(fields[0].top - fields[1].top) <= 1 };
    });
    assert.ok(editResults.sameRow && editResults.gap >= 14 && editResults.gap <= 24);
    await themeToggle.click();
    await themeMenu.locator('[data-theme="graphite"]').click({ timeout: 3000 });
    assert.equal(await detail.locator('[name="assignee"]').inputValue(), 'Алексей');
    assert.equal(await page.locator('dialog.rm-dialog[open]').count(), 0);
    await capture('details');
    await detail.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await detail.getByRole('button', { name: 'Закрыть карточку' }).click();
    await page.click('#remarksPanel [data-rm="share"]');
    await page.locator('.rm-dialog').getByRole('combobox', { name: 'Способ передачи' }).click();
    await page.locator('#rmChoiceList').getByRole('option', { name: 'Баг или подзадача' }).waitFor();
    await capture('handoff-select');
    await page.locator('#rmChoiceList').getByRole('option', { name: 'QA Report · по ссылке' }).click();
    assert.equal(await page.innerText('#rmPicked'), 'Выбрано 3 из 4');
    await page.click('[data-rm="dismiss"]');
    for (let i = 0; i < 16; i++) {
      await create();
      await saveNew('Демо, запись №' + i);
    }
    await page.evaluate(() => { document.querySelector('#rmFeed').scrollTop = 0; });
    const before = await page.evaluate(() => scrollY);
    await create();
    await saveNew('Последнее без привязки');
    await page.waitForFunction(() => {
      const feed = document.querySelector('#rmFeed'), last = feed.lastElementChild;
      return last.classList.contains('rm-revealed') && feed.scrollTop > 0 &&
        last.getBoundingClientRect().bottom <= feed.getBoundingClientRect().bottom + 1;
    });
    assert.equal(await page.evaluate(() => scrollY), before);
    await capture('added');
    await openWindow.click();
    const wideBounds = await panel.boundingBox();
    const feedScroll = await page.locator('#rmFeed').evaluate(feed => {
      feed.scrollTop = feed.scrollHeight;
      return feed.scrollTop;
    });
    assert.ok(feedScroll > 0);
    assert.deepEqual(await panel.boundingBox(), wideBounds);
    await dockRight.click();
    await page.click('#remarksPanel [data-rm="free"]');
    assert.equal(await page.locator('.rm-entry').count(), 18);
    await page.click('.rm-entry:last-child .rm-body');
    await bind.click();
    await find.fill('телефона');
    await find.press('Enter');
    assert.equal(await value(), 'row:one');
    assert.equal(await detail.isVisible(), true);
    await detail.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await page.waitForSelector('.rm-entry.rm-revealed[data-ref="row:one"]');
    assert.equal(await page.innerText('[data-rm-badge="row:one"]'), '1');
    await page.click('[data-rm="close"]');
    await page.evaluate(() => saveDraft());
    await page.reload();
    await page.waitForFunction(() => draft.remarks?.length === 21);
    await page.setViewportSize({ width: 390, height: 844 });
    await capture('mobile');
    await page.click('#remarksShortcut');
    await page.locator('#reportWorkspace.rm-overlay #remarksPanel.rm-wide #rmFeed').waitFor();
    await page.waitForFunction(() => !document.querySelector('#remarksPanel').getAnimations().length);
    const narrowBounds = await panel.boundingBox();
    assert.equal(narrowBounds.y + narrowBounds.height, 844 - 8);
    assert.equal(await panel.locator('[data-rm="expand"]').isHidden(), true);
    await capture('narrow');
    await page.evaluate(() => {
      const section = { ...draft.sections[0], id: 'large-checklist', title: 'Оформление заказа' };
      const longText = 'Длинный заголовок для поиска по тексту. '.repeat(9);
      section.rows = Array.from({ length: 140 }, (_, index) => ({
        id: 'checkout-' + index,
        status: 'НЕ ПРОВЕРЕНО',
        cells: { check: longText + (index === 131 ? 'PO-77 Уведомление о заказе' : index + 1) },
      }));
      draft.sections.push(section);
      renderSections();
    });
    await create();
    await bind.click();
    await find.waitFor();
    assert.equal(await pick.locator('.rm-ref-results [role="option"]').count(), 50);
    await pick.getByRole('button', { name: 'Показать ещё 50' }).click();
    assert.equal(await pick.locator('.rm-ref-results [role="option"]').count(), 100);
    await find.fill('оформление po-77');
    const lateResult = pick.locator('.rm-ref-results [role="option"]');
    assert.equal(await lateResult.count(), 1);
    assert.match(await lateResult.textContent(), /^2\.132.*PO-77/);
    assert.equal(await lateResult.evaluate(option => {
      const number = option.querySelector('.rm-ref-number').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(option.querySelector('.rm-ref-name'));
      const lines = [...range.getClientRects()];
      return lines.length > 1 && lines[0].left >= number.right &&
        lines.every(line => Math.abs(line.left - lines[0].left) <= 1);
    }), true);
    assert.equal(await pick.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    }), true);
    await capture('reference-search-mobile');
    await find.press('Enter');
    assert.equal(await value(), 'row:checkout-131');
    await page.evaluate(() => { draft.sections.pop(); renderSections(); });
    assert.equal(await value(), '');
    assert.equal(await page.locator('#rmFeed').isHidden(), true);
    assert.equal(await detail.evaluate(node => node.getBoundingClientRect().top >= document.querySelector('.topbar').getBoundingClientRect().bottom + 4), true);
    const mobileExpected = await detail.locator('#rmField-expected').boundingBox();
    const mobileActual = await detail.locator('#rmField-actual').boundingBox();
    assert.ok(Math.abs(mobileExpected.x - mobileActual.x) < 2 && mobileActual.y > mobileExpected.y + mobileExpected.height);
    await capture('mobile-details');
    await themeToggle.click();
    await themeMenu.locator('[data-theme="graphite"]').click({ timeout: 3000 });
    assert.equal(await detail.isVisible(), true);
    await page.setViewportSize({ width: 320, height: 740 });
    assert.equal(await detail.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.setViewportSize({ width: 390, height: 844 });
    await detail.getByRole('button', { name: 'К ленте замечаний' }).click();
    await page.locator('#rmFeed').waitFor();
    await page.click('#remarksPanel [data-rm="share"]');
    await capture('narrow-transfer');
    await page.click('[data-rm="dismiss"]');
    await page.click('[data-rm="close"]');
    await page.setViewportSize({ width: 1380, height: 820 });
    await page.click('#remarksWidget [data-rm="toggle"]');
    await page.click('[data-rm="share"]');
    const transferPick = page.locator('.rm-pick').filter({ hasText: 'На демо обрезался заголовок' });
    assert.match(await transferPick.locator('.rm-pick-title').innerText(), /На демо обрезался заголовок/);
    assert.match(await transferPick.locator('.rm-pick-meta').innerText(), /Без привязки[\s\S]*На доработке[\s\S]*Критический/);
    assert.equal(await transferPick.locator('input').isChecked(), false);
    await page.click('[data-rm="select-none"]');
    await page.locator('.rm-pick').filter({ hasText: 'На демо обрезался заголовок' }).locator('input').check();
    await page.locator('.rm-dialog').getByRole('combobox', { name: 'Способ передачи' }).click();
    await page.locator('#rmChoiceList').getByRole('option', { name: 'Отдельная подборка в истории' }).click();
    const preview = await page.innerText('#rmPreview');
    assert.match(preview, /Шаги воспроизведения\nУвеличить размер текста\nlog.txt/);
    assert.match(preview, /Фактический результат[\s\S]*Заголовок обрезан[\s\S]*const observed = 42[\s\S]*capture.png/);
    assert.doesNotMatch(preview, /Служебный текст|клавиатура/);
    const download = page.waitForEvent('download');
    await page.click('[data-rm="download"]');
    const html = fs.readFileSync(await (await download).path(), 'utf8');
    assert.match(html, /log.txt/);
    assert.doesNotMatch(html, /Служебный текст|клавиатура/);
    await page.click('[data-rm="continue"]');
    await page.waitForFunction(() => draft.remarkSource || document.querySelector('.rm-error')?.textContent);
    assert.equal(await page.locator('.rm-error').allTextContents().then(a => a.join('')), '');
    const bundle = await page.evaluate(() => draft);
    assert.equal(bundle.remarkSource, original);
    assert.equal(bundle.sections[0].rows.length, 1);
    assert.match(bundle.sections[0].rows[0].cells.check, /log.txt/);
    assert.match(bundle.sections[0].rows[0].cells.check, /cell-code-block/);
    assert.doesNotMatch(JSON.stringify(bundle), /Служебный текст|клавиатура|Повторная отправка кода/);
    await capture('bundle');
    await page.click('#rmSource');
    await page.waitForFunction(id => draft.reportId === id && !document.querySelector('#remarksPanel').hidden, original);
    assert.equal(await page.evaluate(() => draft.remarks.filter(n => n.bundle).length), 1);
    await page.evaluate(() => applyTheme('light'));
    await page.click('[data-rm="expand"]');
    await capture('expanded');
    await page.click('[data-rm="expand"]');
    await capture('light');
    for (const width of [1024, 912, 768, 360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await page.waitForFunction(() => {
        const overlay = document.querySelector('#reportWorkspace').classList.contains('rm-overlay');
        if (overlay !== (innerWidth <= 900)) return false;
        if (overlay) return true;
        const panel = document.querySelector('#remarksPanel').getBoundingClientRect();
        const rail = document.querySelector('#remarksRail').getBoundingClientRect();
        return Math.abs(panel.left - rail.left) < 1 && Math.abs(panel.width - rail.width) < 1;
      });
      const fits = await page.locator('#remarksPanel').evaluate(panel => {
        const box = panel.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth + 1 &&
          [...panel.querySelectorAll('.rm-head, .rm-tabs, .rm-footer')].every(el => el.scrollWidth <= el.clientWidth + 1);
      });
      if (!fits || width === 912) await capture('width-' + width);
      assert.ok(fits, 'Panel at width ' + width);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => applyTheme('dark'));
    await page.click('.rm-entry[data-ref="row:two"] [data-rm="more"]');
    const remarkMenu = page.locator('.floating-context-menu');
    await remarkMenu.getByRole('button', { name: 'Удалить', exact: true }).waitFor();
    assert.equal(await remarkMenu.getByRole('button').count(), 2);
    assert.equal(await detail.isHidden(), true);
    await remarkMenu.getByRole('button', { name: 'На доработку', exact: true }).click();
    assert.equal(await page.innerText('#rmPicked'), 'Выбрано 1 из 1');
    await page.click('[data-rm="continue"]');
    await page.waitForSelector('#shareReportModal:not([hidden])');
    assert.deepEqual(await page.evaluate(() => [draft.reportId, draft.sections[0].rows.length,
      shareReportContext.readRemarks().mode, shareReportContext.readRemarks().ids.length]), [original, 3, 'remarks', 1]);
    await page.click('#shareReportClose');
    await page.click('#remarksWidget [data-rm="toggle"]');
    await page.waitForSelector('#rmFeed');
    await capture('dark');
    await page.click('[data-rm="close"]');
    await page.evaluate(() => setFocusMode(true));
    await page.click('#remarksShortcut');
    await page.locator('#reportWorkspace.rm-overlay #remarksPanel.rm-wide #rmFeed').waitFor();
    await page.evaluate(() => setFocusMode(false));
    // Stop at the real scope picker. Only fixture connections are available.
    await page.route(origin + '/api/jira/connections', route => route.fulfill({
      json: { instances: [{ baseUrl: 'https://jira.example.test', connected: true }] },
    }));
    for (const [provider, url] of [
      ['Jira', 'https://jira.example.test/browse/QA-12'],
    ]) {
      await page.evaluate(url => { document.getElementById('issueUrl').value = url; }, url);
      await page.click('[data-rm="share"]');
      const tracker = page.locator('[name="Способ передачи"]');
      assert.equal(await tracker.locator('[value="tracker"]').textContent(), provider + ' · QA-12');
      await page.locator('.rm-dialog').getByRole('combobox', { name: 'Способ передачи' }).click();
      await page.locator('#rmChoiceList').getByRole('option', { name: provider + ' · QA-12' }).click();
      await page.click('[data-rm="select-none"]');
      await page.locator('.rm-pick input').first().check();
      await page.click('[data-rm="continue"]');
      await page.waitForSelector('#publishScopeModal:not([hidden])').catch(async error => {
        console.error(await page.locator('#toast, #confirmModalMessage, .rm-error').allTextContents(), errors);
        throw error;
      });
      const pending = await page.evaluate(() => [draft.reportId, draft.sections[0].rows.length, readTrackerRemarks().mode, readTrackerRemarks().ids.length]);
      assert.deepEqual(pending, [original, 3, 'remarks', 1]);
      await page.click('#cancelPublishScopeButton');
      await page.click('#remarksWidget [data-rm="toggle"]');
      await page.waitForSelector('#rmFeed');
      assert.equal(await page.evaluate(() => draft.remarks[0].state), 'new');
    }
    await page.click('#remarksPanel [data-rm="close"]');
    await page.click('#settingsButton');
    const settings = page.locator('#jiraSettingsModal');
    await settings.locator('[data-settings-section="remarks"]').click();
    await settings.locator('[data-rm-setting="steps"]').uncheck();
    await settings.getByRole('button', { name: 'Добавить текстовое поле' }).click();
    await settings.locator('#rmCustomFields input').fill('Версия приложения');
    await capture('field-settings');
    await settings.locator('#saveJiraSettingsButton').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('qa-report:remark-fields-v1')).custom.length === 1);
    await page.click('#closeJiraSettingsButton');
    await page.click('#remarksWidget [data-rm="toggle"]');
    await create();
    assert.equal(await detail.locator('[name="steps"]').count(), 0);
    await detail.locator('.rm-secondary summary').click();
    await detail.getByRole('textbox', { name: 'Версия приложения' }).fill('2.8.1');
    const customFile = detail.locator('[data-detail-field^="custom-"] [data-remark-files]');
    await customFile.setInputFiles({ name: 'build.txt', mimeType: 'text/plain', buffer: Buffer.from('2.8.1') });
    await detail.locator('[data-detail-field^="custom-"] .cell-file').waitFor();
    await saveNew('Замечание с версией приложения');
    const custom = await page.evaluate(async () => {
      const { blob } = await QaReportFile.pack(draft);
      const { document } = await QaReportFile.unpack(blob);
      const copy = document.remarks.at(-1);
      return [copy.extra[0].title, copy.extra[0].text, copy.evidence.includes('data-remark-field="' + copy.extra[0].id + '"')];
    });
    assert.deepEqual(custom, ['Версия приложения', '2.8.1', true]);
    await page.getByRole('button', { name: 'На демо обрезался заголовок', exact: true }).click();
    await detail.getByRole('button', { name: 'Шаги воспроизведения', exact: true }).click();
    assert.ok((await detail.getByRole('textbox', { name: 'Шаги воспроизведения' }).innerText()).startsWith('Увеличить размер текста'));
    await detail.locator('[name="text"]').fill('Несохранённые правки');
    await detail.getByRole('button', { name: 'Закрыть карточку' }).click();
    await page.getByRole('button', { name: 'Выйти без сохранения' }).click();
    await detail.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => draft.remarks.some(item => item.text === 'Несохранённые правки')), false);
    await page.click('#remarksPanel [data-rm="close"]');
    await page.evaluate(() => applyDraftLocally({ ...draft, intro: 'Вводный текст длинного отчёта', sections: draft.sections.map(section => ({
      ...section,
      rows: [...section.rows, ...Array.from({ length: 14 }, (_, index) => ({
        ...section.rows[0], id: 'long-' + section.id + '-' + index,
      }))],
    })) }));
    await page.locator('#addSectionButton').scrollIntoViewIfNeeded();
    await checkWidgetAlignment();
    assert.equal(await page.locator('#introHome').evaluate(home => home.classList.contains('is-resize-covered')), true);
    await capture('widget-at-page-bottom');
    assert.deepEqual(errors, []);
    console.log(path.basename(root), 'Remarks OK');
  } catch (error) {
    await capture('error');
    console.error(errors, await page.locator('.rm-error').allTextContents());
    throw error;
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); child?.kill();
});
