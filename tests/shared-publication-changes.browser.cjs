const assert = require("node:assert/strict");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { start } = require("./fixtures/bug-wizard-preview.cjs");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

async function checkMoves(page, { section, row, excluded }) {
  const modal = page.locator("#confirmModal");
  const rowNode = id => page.locator(`tr[data-row-id="${id}"]`);
  const sectionNode = id => page.locator(`.check-section[data-section-id="${id}"]`);
  const rowOrder = id => sectionNode(id).locator("tr[data-row-id]").evaluateAll(rows => rows.map(row => row.dataset.rowId));
  const sectionOrder = () => page.locator(".check-section").evaluateAll(sections => sections.map(section => section.dataset.sectionId));
  const rowAction = async (id, name) => {
    await rowNode(id).locator(".row-menu-button").click();
    await page.locator(".floating-context-menu").getByRole("button", { name }).click();
  };
  const drop = (target, type, id) => target.evaluate((node, { type, id }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData(type, id);
    const rect = node.getBoundingClientRect();
    node.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer, clientY: rect.top + 1 }));
  }, { type, id });
  const cancelMove = async () => {
    await modal.waitFor();
    assert.equal(await modal.getByRole("heading").textContent(), "Изменить опубликованный чек-лист?");
    await modal.getByRole("button", { name: "Отмена", exact: true }).click();
  };

  await sectionNode(section).locator(".add-row-button").click();
  const newRow = (await rowOrder(section)).at(-1);
  await page.click("#addSectionButton");
  const newSection = (await sectionOrder()).at(-1);
  assert.ok(await modal.isHidden());

  await rowAction(newRow, "Поднять выше");
  await drop(rowNode(row), "text/row-id", newRow);
  assert.deepEqual(await rowOrder(section), [newRow, row, excluded]);
  assert.ok(await modal.isHidden());

  await rowAction(row, "Поднять выше");
  await page.evaluate(() => flushPendingDraftSave());
  await cancelMove();
  assert.deepEqual(await rowOrder(section), [newRow, row, excluded]);
  await drop(rowNode(newRow), "text/row-id", row);
  await cancelMove();
  assert.deepEqual(await rowOrder(section), [newRow, row, excluded]);

  await sectionNode(newSection).locator(".move-section-up").click();
  assert.ok(await modal.isHidden());
  assert.deepEqual(await sectionOrder(), [newSection, section]);
  await sectionNode(section).locator(".move-section-up").click();
  await cancelMove();
  await drop(sectionNode(newSection), "text/plain", section);
  await cancelMove();
  assert.deepEqual(await sectionOrder(), [newSection, section]);
  await drop(sectionNode(section), "text/plain", newSection);
  assert.ok(await modal.isHidden());
  assert.deepEqual(await sectionOrder(), [section, newSection]);

  await drop(sectionNode(newSection).locator("tbody"), "text/row-id", row);
  await cancelMove();
  assert.deepEqual(await rowOrder(section), [newRow, row, excluded]);
  await drop(sectionNode(newSection).locator("tbody"), "text/row-id", newRow);
  assert.ok(await modal.isHidden());
  assert.deepEqual(await rowOrder(section), [row, excluded]);
  assert.ok((await rowOrder(newSection)).includes(newRow));

  await page.evaluate(async ({ newSection, newRow, section }) => {
    const source = draft.sections.find(item => item.id === newSection);
    insertColumn(source, source.columns.length);
    await flushPendingDraftSave();
    setSelectionMode(true);
    selectedRowIds = new Set([newRow]);
    updateSelectionUi();
    void moveSelectedRows(section);
  }, { newSection, newRow, section });
  await modal.getByRole("button", { name: "Перенести", exact: true }).click();
  await page.waitForFunction(({ section, newRow }) =>
    draft.sections.find(item => item.id === section).rows.some(item => item.id === newRow), { section, newRow });
  assert.ok(await modal.isHidden());
  await page.evaluate(({ newSection, row, newRow }) => {
    selectedRowIds = new Set([row, newRow]);
    updateSelectionUi();
    void moveSelectedRows(newSection);
  }, { newSection, row, newRow });
  await modal.getByRole("button", { name: "Перенести", exact: true }).click();
  await cancelMove();
  assert.deepEqual(await rowOrder(section), [row, excluded, newRow]);

  await page.evaluate(() => setSelectionMode(false));
}

async function checkTabSwitch(page) {
  const { row, col } = await page.evaluate(() => {
    const doc = createBlankChecklist({ numberingMode: "manual", sectionNumberingMode: "manual" });
    const section = doc.sections[0], row = section.rows[0], col = section.columns[0].id;
    row.cells[col] = createFileCardHtml({ id: "file", name: "test.txt", type: "text/plain", size: 1,
      dataUrl: "data:text/plain;base64,YQ==" }) + codeSnippetHtml("json", '{"value":1}');
    applyDraftLocally(doc);
    rememberSharedPublication(doc.reportId, { id: "c".repeat(32), replyToken: "r".repeat(43),
      ownerToken: "o".repeat(43), createdAt: new Date().toISOString(), publishedPoints: [publishedPointId(section.id, row.id)] });
    return { row: row.id, col };
  });
  const editor = page.locator(`tr[data-row-id="${row}"] .cell-editor[data-column-id="${col}"]`);
  const modal = page.locator("#confirmModal");
  const switchTab = () => page.evaluate(async () => {
    window.dispatchEvent(new Event("blur"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await draftWriteQueue;
  });
  const before = await page.evaluate(() => serializeDraft());
  await switchTab();
  assert.ok(await modal.isHidden(), "Returning to the published checklist must not prompt for an edit");
  assert.equal(await page.evaluate(() => serializeDraft()), before);
  await editor.locator(".cell-file").click({ modifiers: ["Shift"] });
  await switchTab();
  assert.ok(await modal.isHidden(), "Selecting a file must not change the published point");
  assert.equal(await page.evaluate(() => serializeDraft()), before);
  await editor.fill("Первая правка после возврата");
  await modal.getByRole("heading", { name: "Изменить опубликованный чек-лист?" }).waitFor();
  await switchTab();
  assert.equal(await page.evaluate(() => serializeDraft()), before);
  await modal.getByRole("button", { name: "Отмена", exact: true }).click();
  await switchTab();
  assert.ok(await modal.isHidden());
  assert.equal(await page.evaluate(() => serializeDraft()), before);
}

async function checkEditor(page) {
  const { server, origin } = await start(path.resolve(__dirname, ".."));
  try {
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    await page.waitForSelector("#settingsButton");
    await checkTabSwitch(page);
    const setup = async legacy => page.evaluate(({ legacy }) => {
      const doc = createBlankChecklist();
      const section = doc.sections[0], [row, excluded] = section.rows, col = section.columns[0].id;
      row.cells[col] = "Исходная проверка";
      row.status = "OK";
      excluded.cells[col] = "Ещё не опубликован";
      applyDraftLocally(doc);
      const link = { id: legacy ? "b".repeat(32) : "a".repeat(32), replyToken: "r".repeat(43),
        ownerToken: "o".repeat(43), createdAt: new Date().toISOString() };
      if (!legacy) link.publishedPoints = [JSON.stringify([section.id, row.id])];
      rememberSharedPublication(doc.reportId, link);
      return { row: row.id, section: section.id, col, excluded: excluded.id, reportId: doc.reportId };
    }, { legacy });
    const source = await setup(false);
    const { row, col, excluded, reportId } = source;
    await checkMoves(page, source);
    const editor = (id, column = col) => page.locator(`tr[data-row-id="${id}"] .cell-editor[data-column-id="${column}"]`);
    const modal = page.locator("#confirmModal");
    await editor(excluded).fill("Локальная правка");
    assert.ok(await modal.isHidden());
    await editor(row).fill("Отменяемая правка");
    await modal.waitFor();
    const dialog = modal.getByRole("alertdialog");
    const cancel = modal.getByRole("button", { name: "Отмена", exact: true });
    const proceed = modal.getByRole("button", { name: "Продолжить", exact: true });
    assert.equal(await page.locator(":focus").getAttribute("id"), "confirmModalTitle");
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await dialog.evaluate(node =>
        node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth));
      // Measure both buttons in the same animation frame while the dialog opens.
      const [left, right] = await cancel.or(proceed).evaluateAll(buttons =>
        buttons.map(button => button.getBoundingClientRect().toJSON()));
      assert.equal(left.y, right.y);
      assert.ok(left.x + left.width < right.x);
      if (process.env.QA_REPORT_CONFIRM_SCREENSHOT) {
        await dialog.screenshot({ path: process.env.QA_REPORT_CONFIRM_SCREENSHOT + "-" + width + ".png" });
      }
    }
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator(":focus").getAttribute("id"), "acceptConfirmButton");
    assert.equal(await proceed.evaluate(node => getComputedStyle(node).outlineStyle), "solid");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(":focus").getAttribute("id"), "closeConfirmButton");
    await page.evaluate(() => flushPendingDraftSave());
    assert.equal(await editor(row).innerText(), "Исходная проверка");
    assert.ok(!(await page.evaluate(() => serializeDraft())).includes("Отменяемая правка"));
    await modal.getByRole("button", { name: "Отмена", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(await editor(excluded).innerText(), "Локальная правка");
    await editor(row).fill("Принятая правка");
    await modal.waitFor();
    await page.evaluate(() => flushPendingDraftSave());
    await modal.getByRole("button", { name: "Продолжить", exact: true }).click();
    await page.waitForFunction(() => serializeDraft().includes("Принятая правка"));
    await page.evaluate(() => flushPendingDraftSave());
    await page.reload();
    await editor(row).fill("После перезагрузки");
    assert.ok(await modal.isHidden());
    assert.equal(await page.evaluate(() => draft.reportId), reportId);

    let legacySection;
    await page.route("**/api/shared-reports/" + "b".repeat(32), async route => {
      await legacyReady;
      await route.fulfill({ json: { ok: true, report: { sections: [{ id: legacySection.section, rows: [{ id: legacySection.row }] }] } } });
    });
    let resolveLegacy;
    const legacyReady = new Promise(resolve => { resolveLegacy = resolve; });
    legacySection = await setup(true);
    const local = editor(legacySection.excluded, legacySection.col);
    await local.fill("Исключённый");
    await local.press("End");
    await page.keyboard.insertText(" пункт");
    assert.equal(await local.innerText(), "Исключённый пункт");
    resolveLegacy();
    await page.waitForFunction(() => !publishedEditGuard.unverified && serializeDraft().includes("Исключённый пункт"));
    assert.ok(await modal.isHidden());
    await editor(legacySection.row, legacySection.col).fill("Другая публикация");
    await modal.waitFor();
    await modal.getByRole("button", { name: "Отмена", exact: true }).click();
    const publishedRow = page.locator(`tr[data-row-id="${legacySection.row}"]`);
    await publishedRow.locator(".row-menu-button").click();
    await page.locator(".floating-context-menu").getByRole("button", { name: "Опустить ниже" }).click();
    await modal.getByRole("button", { name: "Продолжить", exact: true }).click();
    assert.equal(await page.locator("tr[data-row-id]").last().getAttribute("data-row-id"), legacySection.row);

    async function chooseMenuAction(trigger, name) {
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      await page.locator(".floating-context-menu").getByRole("button", { name, exact: true }).click();
    }

    async function checkDestructiveAction({ title, action, trigger, outcome }) {
      const current = await setup(false);
      const before = await page.evaluate(() => serializeDraft());
      const open = () => trigger(current);
      await open();
      await modal.waitFor();
      assert.equal(await modal.getByRole("heading").textContent(), title);
      assert.match(await modal.locator("#confirmModalMessage").textContent(), /после обновления отчёта по ссылке/);
      assert.equal(await page.evaluate(() => serializeDraft()), before);
      await cancel.click();
      assert.equal(await page.evaluate(() => serializeDraft()), before);
      await open();
      await modal.waitFor();
      await page.evaluate(() => flushPendingDraftSave());
      assert.equal(await page.evaluate(() => serializeDraft()), before);
      await modal.getByRole("button", { name: action, exact: true }).click();
      await outcome(current);
      assert.ok(await modal.isHidden());
      assert.equal(await page.evaluate(() => acceptedPublishedEdits.has(draft.reportId)), true);
    }

    const columnAction = label => ({ col }) =>
      chooseMenuAction(page.locator(`th[data-column-id="${col}"] .column-menu-button`), label);
    await checkDestructiveAction({
      title: "Очистить столбец?", action: "Очистить", trigger: columnAction("Очистить столбец"),
      outcome: async ({ row, col }) => assert.equal(await editor(row, col).innerText(), ""),
    });
    await checkDestructiveAction({
      title: "Очистить столбец?", action: "Очистить",
      trigger: () => chooseMenuAction(page.locator(".status-header .column-menu-button"), "Очистить столбец"),
      outcome: async ({ row }) => assert.equal(await page.locator(`tr[data-row-id="${row}"] .status-select`).inputValue(), "НЕ ПРОВЕРЕНО"),
    });
    await checkDestructiveAction({
      title: "Удалить столбец?", action: "Удалить", trigger: columnAction("Удалить столбец"),
      outcome: async ({ col }) => assert.equal(await page.locator(`th[data-column-id="${col}"]`).count(), 0),
    });
    await checkDestructiveAction({
      title: "Удалить пункт?", action: "Удалить",
      trigger: ({ row }) => chooseMenuAction(page.locator(`tr[data-row-id="${row}"] .row-menu-button`), "Удалить"),
      outcome: async ({ row }) => assert.equal(await page.locator(`tr[data-row-id="${row}"]`).count(), 0),
    });
    const openBulkDelete = async ({ row }) => {
      const toggle = page.locator("#selectionToggle");
      if (await toggle.getAttribute("aria-pressed") === "false") await toggle.click();
      await page.locator(`[data-selection-row="${row}"]`).check();
      await page.click("#selectionDelete");
    };
    await checkDestructiveAction({
      title: "Удалить выбранные пункты?", action: "Удалить", trigger: openBulkDelete,
      outcome: async ({ row }) => assert.equal(await page.locator(`tr[data-row-id="${row}"]`).count(), 0),
    });
    const remaining = await page.locator("tr[data-row-id]").getAttribute("data-row-id");
    await openBulkDelete({ row: remaining });
    assert.match(await modal.getByRole("heading").textContent(), /Удалить выбранные пункты/);
    assert.match(await modal.locator("#confirmModalMessage").textContent(), /Если пункты вошли в отчёт по ссылке/);
    await modal.getByRole("button", { name: "Удалить", exact: true }).click();
    assert.equal(await page.locator("tr[data-row-id]").count(), 2);
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function checkReader(page) {
  const cleanup = [];
  const f = await fixture({ after: fn => cleanup.push(fn) }, { publisherIdentity: () => ({ id: "author" }) });
  try {
    const snapshot = text => ({ title: "Чек-лист", defaultStatuses: ["НЕ ОК", "ТРЕБУЕТ УТОЧНЕНИЯ"],
      sections: [{ id: "s", title: "Заказ", columns: [{ id: "check", label: "Проверка" }],
      rows: [{ id: "r", number: "1.1", status: "НЕ ОК", cells: { check: { text } } }] }] });
    const initial = snapshot("Старый текст");
    initial.sections[0].rows.push({ id: "gone", number: "1.2", status: "OK", cells: { check: { text: "Удалённое содержимое" } } });
    const create = async (snapshot, update) => f.json(update ? "/prepare" : "", { method: "POST",
      body: { publishKey: randomBytes(32).toString("base64url"), files: [], snapshot, update } });
    const pub = (await create(initial)).data.publication;
    const update = { id: pub.id, ownerToken: pub.ownerToken, round: 1 };
    const get = () => f.json("/" + pub.id, { token: pub.readToken });
    const changes = (params, token = pub.readToken) => f.json("/" + pub.id + "/changes?" + params, { token });
    const base = (await get()).data.report.edition.version;
    assert.deepEqual((await changes("known=" + base)).data.edition, { version: base });
    assert.ok((await changes("", "wrong")).status >= 400);
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
    await page.goto(f.origin + "/shared-report/" + pub.id + "#" + pub.readToken);
    await page.waitForSelector("tbody tr");
    assert.ok(await page.locator("#publication-update").isHidden());
    const toolbar = page.locator("#report > .toolbar");
    const headerHeight = (await toolbar.boundingBox()).height;
    const changed = snapshot("Обновлённая проверка");
    changed.sections[0].columns.push({ id: "extra", label: "Новый столбец" });
    assert.equal((await create(changed, update)).status, 200);
    // The viewer missed an intermediate version.
    changed.sections[0].rows.push({ id: "added", number: "1.3", status: "OK", cells: { check: { text: "Добавленная проверка" } } });
    changed.sections[0].rows.push({ id: "clarify", number: "1.4", status: "ТРЕБУЕТ УТОЧНЕНИЯ", cells: { check: { text: "Нужно уточнить" } } });
    assert.equal((await create(changed, update)).status, 200);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const notice = page.locator("#publication-update");
    await notice.waitFor();
    assert.equal((await toolbar.boundingBox()).height, headerHeight);
    assert.ok((await notice.boundingBox()).y >= (await toolbar.boundingBox()).y + headerHeight);
    await page.click("#publication-changes-open");
    const dialog = page.locator("#publication-changes");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth));
    assert.deepEqual(await dialog.locator("h3").allTextContents(), ["Добавлено", "Изменено", "Удалено"]);
    assert.ok(await dialog.getByText("Столбец 2 «Новый столбец»").isVisible());
    const detail = await dialog.innerText();
    await dialog.screenshot({ path: require("node:path").join(require("node:os").tmpdir(), "qa-reader-checklist-changes.png") });
    for (const text of ["Чек-лист обновлён", "1.1", "Обновлённая проверка", "Убран пункт 1.2", "Добавленная проверка"]) assert.ok(detail.includes(text), text);
    for (const text of ["Старый текст", "Удалённое содержимое"]) assert.ok(!detail.includes(text));
    const next = (await changes("base=" + base)).data.edition;
    assert.ok(Date.parse(next.at));
    await dialog.getByRole("button", { name: "Открыть обновлённый отчёт" }).click();
    await page.waitForSelector("tbody tr:has-text('Обновлённая проверка')");
    const visible = () => page.locator("tbody tr:visible .point-index").allTextContents();
    assert.deepEqual(await visible(), ["1.1", "1.4"]);
    await page.click("#publication-changes-open");
    assert.ok(await page.locator("#publication-refresh").isHidden());
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    assert.ok(await notice.isVisible());
    await notice.screenshot({ path: require("node:path").join(require("node:os").tmpdir(), "qa-reader-update-notice.png") });
    await page.click("#publication-update-dismiss");
    await page.reload();
    await page.locator("#report").waitFor();
    assert.ok(await notice.isHidden());
    // An already open tab may have stored the previous publication defaults.
    await page.evaluate(id => sessionStorage.setItem(`qa-report:shared-view:${id}:1`, JSON.stringify({
      statuses: ["НЕ ОК", "ТРЕБУЕТ УТОЧНЕНИЯ"], usingDefaultStatuses: true,
    })), pub.id);
    changed.environment = "Android 15";
    changed.defaultStatuses = ["НЕ ОК"];
    assert.equal((await create(changed, update)).status, 200);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await notice.waitFor();
    await page.click("#publication-changes-open");
    await dialog.getByRole("button", { name: "Открыть обновлённый отчёт" }).click();
    await page.locator("#report").waitFor();
    assert.deepEqual(await visible(), ["1.1"]);
    await page.setViewportSize({ width: 1440, height: 900 });
    const filter = page.locator("#report-filter > summary");
    await filter.click();
    const option = status => page.locator(`#report-filter-options input[value="${status}"]`);
    await option("OK").check();
    await page.reload();
    await page.locator("#report").waitFor();
    assert.deepEqual(await visible(), ["1.1", "1.3"]);
    await filter.click();
    await page.click("#report-filter-reset");
    await page.reload();
    await page.locator("#report").waitFor();
    assert.deepEqual(await visible(), ["1.1", "1.3", "1.4"]);
    // An update affecting only a source fingerprint creates no visible diff.
    changed.sections[0].rows[0].sourceHash = "1:a:b:1";
    assert.equal((await create(changed, update)).status, 200);
    assert.equal((await get()).data.report.edition.items, undefined);

    const close = await f.json("/" + pub.id + "/close-corrections", { method: "POST", token: pub.replyToken, body: {} });
    assert.equal(close.status, 200);
    await page.reload();
    const stage = page.locator("#workflow-stage");
    await stage.filter({ hasText: "Готов к ретесту · 1" }).waitFor();
    await chooseAnswerView(page, "table");
    assert.ok(await page.locator("th.retest-current-column").isHidden());
    assert.match(await page.locator("th.retest-history-column").innerText(), /История проверки/);
    const history = page.locator("tbody .retest-history-column").first();
    assert.match(await history.innerText(), /Доработка 1/);
    assert.match(await history.innerText(), /Ответа нет/);
    await chooseAnswerView(page, "side");
    assert.ok(await page.locator("#answer-panel-fields").isHidden());
    assert.match(await page.locator("#answer-panel-timeline").innerText(), /Передано на проверку/);
    await page.getByRole("button", { name: "Начать ретест" }).click();
    await stage.filter({ hasText: "Ретест · 1" }).waitFor();
    assert.ok(await page.locator("#answer-panel-fields").isVisible());
    assert.match(await page.locator("#answer-panel-status-label").innerText(), /Результат ретеста/);
    await chooseAnswerView(page, "table");
    assert.match(await page.locator("th.retest-current-column").innerText(), /Текущий ретест/);
  } finally {
    await page.close();
    for (const close of cleanup.reverse()) await close();
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const check of [checkEditor, checkReader]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(7000);
      await check(page);
      assert.deepEqual(errors, []);
    }
    console.log("Passed published edits, destructive confirmations, reader updates, and explicit retest start.");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
