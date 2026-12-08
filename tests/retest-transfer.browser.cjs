const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { start } = require("./fixtures/bug-wizard-preview.cjs");

async function main() {
  const root = path.resolve(__dirname, "..");
  const { server, origin } = await start(root);
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 780 }, serviceWorkers: "block" });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const id = "a".repeat(32), token = "b".repeat(43);
    const png = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 600;
      canvas.getContext("2d").fillRect(0, 0, 960, 600);
      return canvas.toDataURL().split(",")[1];
    }), "base64");
    const log = Buffer.from("developer log");
    let unavailable = false;
    const downloads = [];
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.route(`**/shared-report/${id}`, route => route.fulfill({ path: path.join(root, "shared-report.html") }));
    await page.route("**/api/shared-reports/account", route => route.fulfill({ json: {} }));
    await page.route(`**/api/shared-reports/${id}/retest-files/proof*`, route => {
      downloads.push(route.request().headers().authorization);
      return unavailable ? route.fulfill({ status: 502 }) : route.fulfill({ body: png, contentType: "application/octet-stream" });
    });
    await page.route(`**/api/shared-reports/${id}/answer-files/log?round=2`, route => {
      downloads.push(route.request().headers().authorization);
      return route.fulfill({ body: log, contentType: "application/octet-stream" });
    });
    await page.goto(origin);
    await page.waitForFunction(() => editorReadyForPwaUpdate);
    const report = await page.evaluate(async ({ id, token }) => {
      const source = createBlankChecklist();
      const section = source.sections[0];
      const [verified, pending] = section.rows;
      verified.status = pending.status = "НЕ ОК";
      verified.cells[section.columns[0].id] = "Проверить вход";
      pending.cells[section.columns[0].id] = "Проверить выход";
      applyDraftLocally(source);
      rememberSharedPublication(source.reportId, {
        id, replyToken: token, ownerToken: "c".repeat(43), createdAt: new Date().toISOString(),
        publishedPoints: section.rows.map(row => JSON.stringify([section.id, row.id])),
      });
      await saveDraft();
      return {
        id, title: "Проверка входа", answers: [], canReply: false,
        sections: [{ id: section.id, title: section.title,
          columns: section.columns.map(({ id, title }) => ({ id, label: title })),
          rows: section.rows.map((row, i) => ({ id: row.id, status: row.status, number: `1.${i + 1}`, sourceHash: retestFingerprint(row, section.columns),
            cells: Object.fromEntries(Object.entries(row.cells).map(([id, text]) => [id, { text }])) })),
        }],
        workflow: { phase: "retest", author: true, round: 1, rounds: [1], editorPath: "/report/" + source.publicId,
          publicId: source.publicId, required: section.rows.map(row => [section.id, row.id]),
          results: [{ sectionId: section.id, rowId: verified.id, status: "OK", revision: 1, comment: "Исправление проверено" }],
        },
      };
    }, { id, token });
    await page.route(`**/api/shared-reports/${id}`, route => route.fulfill({ json: { ok: true, report } }));
    await page.route(`**/api/shared-reports/${id}/finish-retest`, route => {
      report.workflow.phase = "finished";
      return route.fulfill({ json: { ok: true } });
    });
    const editorMenu = page.getByRole("button", { name: "В редактор", exact: true });
    const openChecklistItem = page.getByRole("button", { name: "Открыть чек-лист", exact: true });
    const copyButton = page.getByRole("button", { name: "Скопировать в редактор", exact: true });
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await editorMenu.press("Enter");
    await openChecklistItem.waitFor();
    assert.equal(await editorMenu.getAttribute("aria-expanded"), "true");
    assert.ok(await copyButton.isVisible());
    await page.keyboard.press("Escape");
    assert.equal(await editorMenu.getAttribute("aria-expanded"), "false");
    assert.equal(await editorMenu.evaluate(trigger => trigger === document.activeElement), true);
    await page.locator("#workflow-action").click();
    await page.locator('#decision input[value="success"]').check();
    await page.locator('#decision button[value="accept"]').click();
    const openChecklist = page.getByRole("dialog", { name: "Ретест завершён" });
    await openChecklist.waitFor();
    assert.ok(await openChecklist.getByRole("button", { name: "Позже" }).isVisible());
    if (process.env.QA_REPORT_TRANSFER_SCREENSHOT) {
      await openChecklist.screenshot({ path: process.env.QA_REPORT_TRANSFER_SCREENSHOT + "-report.png" });
    }
    await openChecklist.getByRole("button", { name: "Перенести результаты" }).click();

    const confirmation = page.locator("#confirmModal");
    const [verified, pending] = report.sections[0].rows;
    const status = row => page.locator(`tr[data-row-id="${row.id}"] .status-select`);
    const accept = confirmation.getByRole("button", { name: "Обновить статусы" });
    await accept.waitFor();
    assert.match(await confirmation.textContent(), /Пунктов с новым статусом: 1\./);
    assert.equal(await page.locator(":focus").getAttribute("id"), "confirmModalTitle");
    if (process.env.QA_REPORT_TRANSFER_SCREENSHOT) {
      await confirmation.getByRole("alertdialog").screenshot({ path: process.env.QA_REPORT_TRANSFER_SCREENSHOT + "-editor.png" });
    }
    await page.keyboard.press("Escape");
    assert.ok(await confirmation.isHidden());
    assert.equal(await status(verified).inputValue(), "НЕ ОК");
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await accept.click();
    await page.waitForFunction(rowId => !document.getElementById("confirmModal").hidden ||
      document.querySelector(`tr[data-row-id="${rowId}"] .status-select`)?.value === "OK", verified.id);
    assert.ok(await confirmation.isHidden(), `Unexpected second confirmation: ${await confirmation.locator("h2").textContent()}`);
    assert.equal(await status(verified).inputValue(), "OK");
    assert.equal(await status(pending).inputValue(), "НЕ ОК");
    await page.getByText("Чек-лист обновлён. Можно переходить к публикации.", { exact: true }).waitFor();
    await page.reload();
    assert.equal(await status(verified).inputValue(), "OK");
    assert.equal(await status(pending).inputValue(), "НЕ ОК");
    assert.equal(await page.locator(`tr[data-row-id="${verified.id}"] .retest-history-cell`).getByText("Исправление проверено").count(), 1);

    report.workflow.round = 2;
    report.workflow.rounds = [1, 2];
    const point = { sectionId: report.sections[0].id, rowId: verified.id };
    const screenshot = { ...point, id: "proof", name: "Скриншот.png", type: "image/png", size: png.length, retestRound: 2 };
    const developerFile = { ...point, id: "log", name: "Лог.txt", type: "text/plain", size: log.length };
    report.answers = [{ ...point, status: "fixed", comment: "Ответ разработчика" }];
    report.answerFiles = [developerFile];
    report.workflow.closedAt = new Date().toISOString();
    report.workflow.results[0].status = "ПОЧТИ ОК";
    report.workflow.results[0].comment = "Повторная проверка";
    report.workflow.results[0].commentDocument = [{ tag: "p", children: [
      { tag: "attachment", id: screenshot.id, align: "right", width: 50 }, { tag: "b", children: ["Повторная проверка"] },
    ] }];
    report.workflow.files = [screenshot];
    unavailable = true;
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await accept.click();
    await page.getByText(/Не удалось загрузить «Скриншот\.png»/u).waitFor();
    assert.equal(await status(verified).inputValue(), "OK");

    unavailable = false;
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await accept.waitFor();
    assert.doesNotMatch(await confirmation.textContent(), /Изменены после публикации/u);
    await accept.click();
    const rowHistory = page.locator(`tr[data-row-id="${verified.id}"] .retest-history-cell`);
    const secondEntry = rowHistory.locator(".retest-event-comment").filter({ hasText: "Повторная проверка" });
    const proof = secondEntry.locator('img[data-file-name="Скриншот.png"]');
    await proof.waitFor();
    assert.equal(await proof.getAttribute("src"), "data:image/png;base64," + png.toString("base64"));
    assert.ok(await proof.evaluate(img => img.naturalWidth > 0 &&
      img.closest("figure").dataset.align === "right" && img.closest("figure").style.width === "50%"));
    assert.ok(await secondEntry.evaluate(node =>
      node.querySelector("figure").compareDocumentPosition(node.querySelector("b")) & Node.DOCUMENT_POSITION_FOLLOWING));
    const devLog = rowHistory.locator('.cell-file[data-file-name="Лог.txt"]');
    assert.equal(await devLog.getAttribute("data-data-url"), "data:text/plain;base64," + log.toString("base64"));
    assert.ok(downloads.length > 0 && downloads.every(value => value === "Bearer " + token));
    assert.equal(await status(verified).inputValue(), "ПОЧТИ ОК");
    await page.getByText("Чек-лист обновлён. Можно переходить к публикации.", { exact: true }).waitFor();
    await page.reload();
    assert.equal(await proof.count(), 1);
    assert.equal(await devLog.count(), 1);

    await page.setViewportSize({ width: 1280, height: 800 });
    const editorSort = page.getByRole("combobox", { name: /Сортировка истории проверки/ });
    const sortOptions = page.locator("#reportSelectList");
    const roundLabels = rowHistory.locator(".retest-round-label");
    assert.deepEqual(await roundLabels.allTextContents(), ["Доработка 2", "Доработка 1"]);
    assert.match(await roundLabels.first().locator("..").innerText(), /Повторная проверка[\s\S]*Ответ разработчика/);
    await editorSort.click();
    await sortOptions.getByRole("option", { name: "Новые снизу" }).click();
    assert.deepEqual(await roundLabels.allTextContents(), ["Доработка 1", "Доработка 2"]);
    assert.match(await roundLabels.last().locator("..").innerText(), /Ответ разработчика[\s\S]*Повторная проверка/);

    const header = page.locator(".retest-history-header");
    const resize = header.getByRole("separator", { name: "Изменить ширину столбца «История проверки»" });
    const previousWidth = (await header.boundingBox()).width;
    const previousImage = await proof.boundingBox();
    assert.ok(previousImage.height <= 160);
    await resize.scrollIntoViewIfNeeded();
    const handle = await resize.boundingBox();
    const x = handle.x + handle.width / 2 - 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 200, y, { steps: 5 });
    await page.mouse.up();
    const resizedWidth = (await header.boundingBox()).width;
    const resizedImage = await proof.boundingBox();
    assert.ok(resizedWidth < previousWidth - 180);
    assert.ok(resizedImage.width < previousImage.width - 75);
    assert.ok(Math.abs(resizedImage.width / resizedImage.height - 960 / 600) < 0.05);
    await resize.press("ArrowRight");
    assert.ok((await header.boundingBox()).width > resizedWidth + 8);
    await page.waitForFunction(() => !hasUnsavedLocalChanges);
    await page.reload();
    assert.deepEqual(await roundLabels.allTextContents(), ["Доработка 1", "Доработка 2"]);
    assert.ok((await header.boundingBox()).width < previousWidth - 170);
    await editorSort.click();
    await sortOptions.getByRole("option", { name: "Новые сверху" }).click();
    assert.deepEqual(await roundLabels.allTextContents(), ["Доработка 2", "Доработка 1"]);
    await proof.evaluate(image => image.scrollIntoView({ block: "center", inline: "center" }));
    await proof.click();
    const viewer = page.getByRole("dialog", { name: "Просмотр изображения" });
    await viewer.waitFor();
    assert.equal(await viewer.getByRole("img").getAttribute("src"), "data:image/png;base64," + png.toString("base64"));
    await viewer.getByRole("button", { name: "Закрыть просмотр" }).click();
    await page.setViewportSize({ width: 390, height: 780 });

    // Simulate an existing transfer from an editor that saved only attachment names.
    const archived = await page.evaluate(async ({ report, point }) => {
      const section = draft.sections.find(item => item.id === point.sectionId);
      const row = section.rows.find(item => item.id === point.rowId);
      const retest = window.QaReportRetest;
      const entries = retest.roundEntries(report.answers, report.workflow.results,
        { ...report.workflow, answerFiles: report.answerFiles }).get(retest.key(point.sectionId, point.rowId));
      const round = { round: 2, entries };
      const template = document.createElement("template");
      template.innerHTML = row.cells[retest.historyColumn];
      template.content.querySelector(`.retest-round-${report.id}-2`).outerHTML =
        retest.timelineHtml([round], report.id, textToEditorHtml, sharedPublicationDate);
      row.cells[retest.historyColumn] = template.innerHTML;
      renderSections();
      await saveDraft();
      return { ...point, rounds: [round] };
    }, { report, point });
    assert.equal(await proof.count(), 0);
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await confirmation.getByRole("button", { name: "Сохранить историю" }).click();
    await proof.waitFor();
    assert.equal(await status(verified).inputValue(), "ПОЧТИ ОК");
    await page.getByText("Чек-лист обновлён. Можно переходить к публикации.", { exact: true }).waitFor();

    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await page.getByText("Результаты уже внесены.", { exact: true }).waitFor();
    assert.equal(await secondEntry.count(), 1);

    const sourceCell = page.locator(`tr[data-row-id="${verified.id}"] .cell-editor`).first();
    await sourceCell.fill("Ручная правка");
    await confirmation.getByRole("heading", { name: "Изменить опубликованный чек-лист?" }).waitFor();
    await confirmation.getByRole("button", { name: "Отмена", exact: true }).click();
    assert.equal(await sourceCell.innerText(), "Проверить вход");
    await sourceCell.fill("Ручная правка");
    await confirmation.getByRole("button", { name: "Продолжить", exact: true }).click();
    await page.waitForFunction(() => !hasUnsavedLocalChanges);
    report.workflow.round = 3;
    report.workflow.rounds = [1, 2, 3];
    report.workflow.history = [archived];
    report.workflow.results = [{ ...point, status: "OK", comment: "Поздняя доработка",
      commentDocument: ["Поздняя доработка", { tag: "attachment", id: "proof-3" }] }];
    report.workflow.files = [{ ...screenshot, id: "proof-3", name: "Новый скриншот.png", retestRound: 3 }];
    report.answers = report.answerFiles = [];
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await accept.waitFor();
    assert.ok(await confirmation.getByRole("heading", { name: "Изменены после публикации" }).isVisible());
    const pointNumbers = confirmation.locator(".retest-transfer-point-numbers");
    assert.deepEqual(await pointNumbers.getByRole("listitem").allTextContents(), ["1.1"]);
    assert.equal(await status(verified).inputValue(), "ПОЧТИ ОК");
    await accept.click();
    await page.getByText("Чек-лист обновлён. Можно переходить к публикации.", { exact: true }).waitFor();
    assert.equal(await status(verified).inputValue(), "OK");
    assert.equal(await sourceCell.innerText(), "Ручная правка");
    assert.equal(await rowHistory.getByText("Поздняя доработка").count(), 1);
    assert.equal(await rowHistory.locator('img[data-file-name="Новый скриншот.png"]').count(), 1);
    assert.equal(await proof.count(), 1);
    const multiple = await page.evaluate(async () => {
      const section = draft.sections[0];
      const column = section.columns[0];
      const published = Array.from({ length: 56 }, (_, index) => {
        const row = createRow(section.columns);
        row.status = "OK";
        row.cells[column.id] = "Проверка до публикации";
        const original = {
          id: row.id, status: row.status, number: `1.${index + 3}`,
          sourceHash: retestFingerprint(row, section.columns),
          cells: { [column.id]: { text: row.cells[column.id] } },
        };
        row.cells[column.id] = "Проверка с правками";
        if (index < 55) section.rows.push(row);
        return original;
      });
      renderSections();
      await saveDraft();
      return published;
    });
    report.sections[0].rows.push(...multiple);
    report.workflow.round = 4;
    report.workflow.rounds = [1, 2, 3, 4];
    report.workflow.required = [];
    report.workflow.history = [];
    report.workflow.files = [];
    const resultsFor = rows => rows.map(row => ({
      sectionId: point.sectionId, rowId: row.id, status: "OK", comment: "Проверено повторно",
    }));

    const historyOnly = confirmation.getByRole("button", { name: "Сохранить историю" });
    const firstSeven = multiple.slice(0, 7);
    report.workflow.results = resultsFor(firstSeven);
    await page.setViewportSize({ width: 880, height: 592 });
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await historyOnly.waitFor();
    assert.deepEqual(await pointNumbers.getByRole("listitem").allTextContents(), firstSeven.map(row => row.number));
    assert.ok(await pointNumbers.getByRole("listitem").last().evaluate(item =>
      item.offsetTop > item.parentElement.firstElementChild.offsetTop));
    assert.equal(await confirmation.locator(".retest-transfer-status-count").count(), 0);
    assert.ok(await confirmation.getByText("Правки в ячейках сохранятся.").isVisible());
    if (process.env.QA_REPORT_TRANSFER_SCREENSHOT) {
      await confirmation.getByRole("alertdialog").screenshot({ path: process.env.QA_REPORT_TRANSFER_SCREENSHOT + "-multiple.png" });
    }
    await page.keyboard.press("Escape");

    report.workflow.results = resultsFor(multiple);
    await page.setViewportSize({ width: 360, height: 380 });
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await historyOnly.waitFor();
    assert.deepEqual(await pointNumbers.getByRole("listitem").allTextContents(), multiple.slice(0, -1).map(row => row.number));
    const body = confirmation.locator("#confirmModalMessage");
    assert.ok(await body.evaluate(node => node.scrollHeight > node.clientHeight && node.scrollWidth === node.clientWidth));
    await body.press("End");
    const skippedPoint = confirmation.getByText(`${multiple.at(-1).number} — пункт удалён или перемещён`, { exact: true });
    await page.waitForFunction(() => {
      const body = document.getElementById("confirmModalMessage");
      return body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
    });
    assert.ok(await skippedPoint.evaluate(item =>
      item.getBoundingClientRect().bottom <= item.closest(".confirm-modal-body").getBoundingClientRect().bottom));
    const footerButton = await historyOnly.boundingBox();
    assert.ok(footerButton.y + footerButton.height <= 380);
    await confirmation.getByRole("button", { name: "Отмена", exact: true }).click();
    assert.ok(await confirmation.isHidden());
    assert.equal(await page.locator(".retest-round-label").getByText("Доработка 4", { exact: true }).count(), 0);

    const unrelated = await page.evaluate(async () => {
      const originalId = draft.reportId;
      const next = createBlankChecklist({ reportTitle: "Другой локальный чек-лист" });
      applyDraftLocally(next);
      await saveDraft();
      await deleteReportRecord(originalId);
      return next.reportId;
    });
    const section = report.sections[0];
    const column = section.columns[0].id;
    section.title = "3. Авторизация";
    section.rows = [verified, pending];
    section.columns.push({ id: "tags", label: "Метки", type: "tags" });
    verified.cells.tags = { text: "Смоук\nUI" };
    report.issueUrl = "https://jira.example.test/browse/APP-42";
    report.environment = "Стенд";
    report.intro = { text: "Описание", attachments: ["snapshot-log"] };
    report.files = [{ id: "snapshot-log", name: "Опубликованный лог.txt", size: log.length, type: "text/plain" }];
    verified.cells[column] = {
      text: "Проверить вход",
      fragments: [{ type: "rich-text", children: [
        { type: "element", tag: "strong", children: [{ type: "text", text: "Проверить вход" }] },
        { type: "element", tag: "a", href: "https://example.test/details", children: [{ type: "text", text: "Инструкция" }] },
      ] }, { type: "code", language: "js", text: "check();" }],
    };
    report.workflow.results = [{ ...point, status: "OK", comment: "Восстановленный ретест" }];
    let missingFile = true;
    await page.route(`**/api/shared-reports/${id}/files/snapshot-log`, route => {
      downloads.push(route.request().headers().authorization);
      return missingFile ? route.fulfill({ status: 502 }) : route.fulfill({ body: log, contentType: "application/octet-stream" });
    });

    const sharedUrl = `${origin}/shared-report/${id}#${token}`;
    const transfer = page.getByRole("button", { name: "Перенести результаты", exact: true });
    const restore = confirmation.getByRole("button", { name: "Восстановить и перенести" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(sharedUrl);
    await editorMenu.waitFor();
    assert.equal(await copyButton.count(), 0);
    await editorMenu.click();
    await copyButton.waitFor();
    assert.equal(await openChecklistItem.count(), 0);
    assert.ok(await copyButton.evaluate(node => {
      const item = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2));
    }), "The dropdown must be visible outside the overview's scroll frame");
    await editorMenu.click();
    await copyButton.waitFor({ state: "hidden" });
    await editorMenu.click();
    await copyButton.click();
    await confirmation.getByRole("heading", { name: "Восстановить чек-лист?" }).waitFor();
    await confirmation.getByRole("button", { name: "Отмена", exact: true }).click();
    await transfer.click();
    await restore.waitFor();
    await confirmation.getByRole("button", { name: "Отмена", exact: true }).click();
    await transfer.waitFor();

    await transfer.click();
    await restore.click();
    await confirmation.getByRole("heading", { name: "Не удалось перенести чек-лист" }).waitFor();
    assert.match(await confirmation.textContent(), /Опубликованный лог\.txt/);
    assert.deepEqual(await page.evaluate(async () => (await getAllReports()).map(record => record.id)), [unrelated]);
    await confirmation.getByRole("button", { name: "Вернуться к отчёту" }).click();

    missingFile = false;
    await transfer.click();
    await restore.click();
    await page.getByText("Чек-лист восстановлен. Результаты ретеста перенесены.", { exact: true }).waitFor();
    const recoveredUrl = page.url();
    assert.match(recoveredUrl, /\/report\/[a-f0-9]{8}$/);
    assert.ok(!recoveredUrl.endsWith(report.workflow.editorPath));
    assert.equal(await status(verified).inputValue(), "OK");
    assert.equal(await rowHistory.getByText("Восстановленный ретест").count(), 1);
    assert.equal(await sourceCell.locator("strong").innerText(), "Проверить вход");
    assert.equal(await sourceCell.getByRole("link", { name: "Инструкция" }).getAttribute("href"), "https://example.test/details");
    assert.equal(await sourceCell.locator("pre").getAttribute("data-language"), "js");
    assert.ok(await page.evaluate(() => draft.sections[0].manualNumber === "3" && draft.sections[0].rows[0].manualNumber === "1.1"));
    assert.ok(await page.evaluate(() => draft.sections[0].rows[0].cells.tags.includes("Смоук") && draft.intro.includes("data:text/plain;base64,")));
    assert.ok(await page.evaluate(({ id, token }) => !JSON.stringify(draft).includes(token) &&
      !sharedPublications(draft.reportId).some(publication => publication.id === id), { id, token }));
    await page.reload();
    assert.equal(await status(verified).inputValue(), "OK");
    await page.goto(sharedUrl);
    await transfer.click();
    await page.getByText("Результаты уже внесены.", { exact: true }).waitFor();
    assert.equal(page.url(), recoveredUrl);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(sharedUrl);
    await editorMenu.click();
    await openChecklistItem.click();
    await page.waitForURL(recoveredUrl);

    // Both a linked report and an older report without an editor path can create independent copies.
    const openedUrls = new Set([recoveredUrl]);
    for (const linked of [true, false]) {
      if (!linked) report.workflow = undefined;
      await page.goto(sharedUrl);
      await editorMenu.click();
      await copyButton.waitFor();
      assert.equal(await openChecklistItem.count(), Number(linked));
      const openingCopy = page.waitForRequest(request => new URL(request.url()).pathname === "/report/from-link");
      await copyButton.click();
      assert.equal((await openingCopy).url(), `${origin}/report/from-link?sharedCopy=${id}`);
      await confirmation.getByRole("button", { name: "Создать копию" }).click();
      await page.getByText("Копия чек-листа открыта в редакторе.", { exact: true }).waitFor();
      assert.ok(!openedUrls.has(page.url()));
      openedUrls.add(page.url());
      assert.equal(await status(verified).inputValue(), verified.status);
      assert.equal(await rowHistory.count(), 0);
    }
    assert.equal(await page.evaluate(async () => (await getAllReports()).length), 4);
    await page.goto(recoveredUrl);
    const historyComment = rowHistory.getByText("Восстановленный ретест");
    await historyComment.waitFor();
    assert.equal(await status(verified).inputValue(), "OK");
    assert.ok(downloads.every(value => value === "Bearer " + token));

    assert.deepEqual(errors, []);
    console.log("Retest merges into existing and recovered checklists. Shared copies preserve published content and retry failed attachment downloads without partial saves.");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { process.exitCode = 1; console.error(error); });
