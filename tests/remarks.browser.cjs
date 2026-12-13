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
  browser = await chromium.launch({ headless: true });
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
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page.waitForSelector('#settingsButton');
  const capture = async name => {
    if (process.env.QA_REPORT_REMARKS_SCREENSHOTS) {
      await page.screenshot({ animations: 'disabled', path: path.join(process.env.QA_REPORT_REMARKS_SCREENSHOTS, path.basename(root) + '-' + name + '.png') });
    }
  };
  page.on('pageerror', error => console.error(error));
  await page.setViewportSize({ width: 1380, height: 820 });
  try {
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
    await capture('widget');
    const add = async text => {
      await page.fill('#rmInput', text);
      await page.press('#rmInput', 'Enter');
      await page.locator('#rmFeed .rm-revealed .rm-text').filter({ hasText: text }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'rmInput');
    };
    await page.click('#remarksWidget [data-rm="toggle"]');
    const pick = page.locator('#rmRefPicker');
    const selectedRef = selector => page.locator(selector).evaluate(button => button.value);
    const find = pick.getByRole('combobox');
    const composerRef = page.locator('#rmRef');
    await composerRef.click();
    await find.waitFor();
    assert.equal(await find.evaluate(input => input === document.activeElement), true);
    await find.fill('1.2 смс');
    await pick.getByText('Пункты и разделы не найдены').waitFor();
    await find.fill('#1.2 sms');
    await find.press('Enter');
    assert.equal(await selectedRef('#rmRef'), 'row:two');
    await pick.waitFor({ state: 'hidden' });
    await composerRef.click();
    await pick.getByRole('option', { name: 'Без привязки' }).click();
    assert.equal(await selectedRef('#rmRef'), '');
    await composerRef.click();
    await find.fill('авторизация');
    await pick.getByRole('option', { name: 'Весь раздел' }).click();
    assert.equal(await selectedRef('#rmRef'), 'section:first');
    await composerRef.click();
    await find.press('Escape');
    await pick.waitFor({ state: 'hidden' });
    assert.equal(await composerRef.evaluate(button => button === document.activeElement), true);
    await composerRef.click();
    await find.waitFor();
    await composerRef.click();
    await pick.waitFor({ state: 'hidden' });
    await composerRef.click();
    await page.click('#rmInput');
    await pick.waitFor({ state: 'hidden' });
    await page.click('#remarksPanel [data-rm="close"]');
    const fromPoint = async () => {
      await page.click('tr[data-row-id="two"] .row-menu-button');
      await page.getByText('Добавить замечание', { exact: true }).click();
      assert.equal(await selectedRef('#rmRef'), 'row:two');
    };
    await fromPoint();
    await add('На iPhone клавиатура перекрывает кнопку «Войти»');
    await fromPoint();
    await add('Не приходит код после повторного запроса');
    assert.equal(await page.innerText('[data-rm-badge="row:two"]'), '2');
    await page.click('[data-rm-badge="section:first"]');
    await add('Уточнить тексты ошибок для всех способов входа');
    await page.setInputFiles('#remarksPanel [data-remark-files]', {
      name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('evidence'),
    });
    await page.locator('#remarksPanel .rm-file').waitFor();
    await add('На демо обрезался заголовок');
    await capture('feed');
    const portable = await page.evaluate(async () => {
      const packed = await QaReportFile.pack(draft);
      const restored = await QaReportFile.unpack(packed.blob);
      const cloud = await QaReportFile.pack(draft, { cloud: true });
      const snapshot = await QaReportFile.prepareSharedSnapshot(draft, {
        title: 'QA', toText: cellText, toCode: cellText, rowNumbers: ChecklistNumbering.rowNumbers(draft),
        sectionTitle: section => section.title, includeImages: true, includeFiles: true,
      });
      return [restored.count, restored.document.remarks.length, restored.document.remarks[3].evidence.includes('log.txt'),
        cloud.assets.size, cloud.document.remarks[3].evidence.includes('report-asset:'), snapshot.files.length,
        JSON.stringify(snapshot).includes('На демо обрезался заголовок')];
    });
    assert.deepEqual(portable, [1, 4, true, 1, true, 0, false]);
    await page.evaluate(() => setReportStatusFilter(new Set(['OK'])));
    assert.equal(await page.locator('tr[data-row-id="two"]').count(), 0);
    await page.click('.rm-entry[data-ref="row:two"] .rm-marker');
    await page.waitForSelector('tr[data-row-id="two"].rm-linked .rm-badge:focus');
    await page.click('[data-rm="sort"]');
    await page.getByText('Сначала новые', { exact: true }).last().click();
    assert.equal(await page.locator('.rm-entry').first().getAttribute('data-ref'), '');
    await page.click('[data-rm="search"]');
    await page.fill('#rmSearch', 'повторного запроса');
    assert.equal(await page.locator('.rm-entry').count(), 1);
    await page.press('#rmSearch', 'Escape');
    await page.click('[data-rm-badge="row:two"]');
    assert.equal(await page.locator('.rm-entry').count(), 2);
    await page.click('[data-rm="all"]');
    await page.click('.rm-entry[data-ref=""] .rm-body');
    await page.fill('.rm-dialog [name="details"]', 'При увеличенном размере текста');
    await page.fill('.rm-dialog [name="assignee"]', 'Алексей');
    await page.selectOption('.rm-dialog [name="Статус"]', 'sent');
    await capture('details');
    await page.click('[data-rm="save"]');
    await page.click('[data-rm="share"]');
    await capture('handoff');
    assert.equal(await page.innerText('#rmPicked'), 'Выбрано 3 из 4');
    await page.click('[data-rm="dismiss"]');
    for (let i = 0; i < 16; i++) await add('Демо, запись №' + i);
    await page.evaluate(() => { document.querySelector('#rmFeed').scrollTop = 0; });
    const before = await page.evaluate(() => scrollY);
    await add('Последнее без привязки');
    await page.waitForFunction(() => {
      const feed = document.querySelector('#rmFeed'), last = feed.lastElementChild;
      return last.classList.contains('rm-revealed') && feed.scrollTop > 0 &&
        last.getBoundingClientRect().bottom <= feed.getBoundingClientRect().bottom + 1;
    });
    assert.equal(await page.evaluate(() => scrollY), before);
    await capture('added');
    await page.click('#remarksPanel [data-rm="free"]');
    assert.equal(await page.locator('.rm-entry').count(), 18);
    await page.click('.rm-entry:last-child .rm-body');
    const editRef = page.locator('#rmEditRef');
    await editRef.click();
    await find.fill('телефона');
    await find.press('Enter');
    assert.equal(await selectedRef('#rmEditRef'), 'row:one');
    assert.equal(await page.locator('.rm-dialog').evaluate(dialog => dialog.open), true);
    await page.click('[data-rm="save"]');
    await page.waitForSelector('.rm-entry.rm-revealed[data-ref="row:one"]');
    assert.equal(await page.innerText('[data-rm-badge="row:one"]'), '1');
    await page.click('[data-rm="close"]');
    await page.evaluate(() => saveDraft());
    await page.reload();
    await page.waitForFunction(() => draft.remarks?.length === 21);
    await page.setViewportSize({ width: 390, height: 844 });
    await capture('mobile');
    await page.click('#remarksShortcut');
    await page.locator('#rmInput').waitFor();
    await page.waitForFunction(() => !document.querySelector('#remarksPanel').getAnimations().length);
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
    await composerRef.click();
    await find.waitFor();
    assert.equal(await pick.locator('.rm-ref-results [role="option"]').count(), 50);
    await pick.getByRole('button', { name: 'Показать ещё 50' }).click();
    assert.equal(await pick.locator('.rm-ref-results [role="option"]').count(), 100);
    await find.fill('оформление po-77');
    const lateResult = pick.locator('.rm-ref-results [role="option"]');
    assert.equal(await lateResult.count(), 1);
    assert.match(await lateResult.textContent(), /^2\.132.*PO-77/);
    assert.equal(await pick.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    }), true);
    await capture('reference-search-mobile');
    await find.press('Enter');
    assert.equal(await selectedRef('#rmRef'), 'row:checkout-131');
    await page.evaluate(() => { draft.sections.pop(); renderSections(); });
    assert.equal(await selectedRef('#rmRef'), '');
    await page.click('[data-rm="share"]');
    await capture('narrow-transfer');
    await page.click('[data-rm="dismiss"]');
    await page.click('[data-rm="close"]');
    await page.setViewportSize({ width: 1380, height: 820 });
    await page.click('#remarksWidget [data-rm="toggle"]');
    await page.click('[data-rm="share"]');
    await page.click('[data-rm="select-none"]');
    await page.locator('.rm-pick').filter({ hasText: 'На демо обрезался заголовок' }).locator('input').check();
    await page.selectOption('[name="Способ передачи"]', 'local');
    const preview = await page.innerText('#rmPreview');
    assert.match(preview, /log.txt/);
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
      await page.waitForFunction(() => document.querySelector('#reportWorkspace').classList.contains('rm-overlay') === (innerWidth <= 900));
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
    await page.locator('.floating-context-menu').getByText('На доработку').click();
    assert.equal(await page.innerText('#rmPicked'), 'Выбрано 1 из 1');
    await page.click('[data-rm="continue"]');
    await page.waitForSelector('#shareReportModal:not([hidden])');
    assert.equal(await page.evaluate(() => draft.sections[0].rows.length), 1);
    await page.click('#shareReportClose');
    await page.click('#rmSource');
    await page.waitForSelector('#rmFeed');
    await capture('dark');
    await page.click('[data-rm="close"]');
    await page.evaluate(() => setFocusMode(true));
    await page.click('#remarksShortcut');
    await page.waitForSelector('#rmFeed');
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
      await tracker.selectOption('tracker');
      await page.click('[data-rm="select-none"]');
      await page.locator('.rm-pick input').first().check();
      await page.click('[data-rm="continue"]');
      await page.waitForSelector('#publishScopeModal:not([hidden])');
      const pending = await page.evaluate(() => [draft.issueUrl, draft.sections.length, draft.sections[0].rows.length, draft.intro]);
      assert.deepEqual(pending, [url, 1, 1, '']);
      await page.click('#cancelPublishScopeButton');
      await page.click('#rmSource');
      await page.waitForSelector('#rmFeed');
      assert.equal(await page.evaluate(() => draft.remarks[0].state), 'new');
    }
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
