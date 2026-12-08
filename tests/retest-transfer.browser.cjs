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
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.route(`**/shared-report/${id}`, route => route.fulfill({ path: path.join(root, "shared-report.html") }));
    await page.route("**/api/shared-reports/account", route => route.fulfill({ json: {} }));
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
    await page.goto(`${origin}/shared-report/${id}#${token}`);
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
    report.workflow.results[0].status = "ПОЧТИ ОК";
    report.workflow.results[0].comment = "Повторная проверка";
    report.workflow.results[0].commentDocument = [{ tag: "attachment", id: "proof" }, "Повторная проверка"];
    report.workflow.files = [{ id: "proof", sectionId: report.sections[0].id, rowId: verified.id, name: "Скриншот.png" }];
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    const skipped = page.getByText(/Нет пунктов для переноса.*пункт изменился после публикации/u);
    await accept.or(skipped).first().waitFor();
    assert.equal(await skipped.isVisible(), false, "A previous transfer does not invalidate the unchanged checklist point");
    await accept.click();
    const rowHistory = page.locator(`tr[data-row-id="${verified.id}"] .retest-history-cell`);
    const secondEntry = rowHistory.locator(".retest-event-comment").filter({ hasText: "Повторная проверка" });
    await secondEntry.waitFor();
    assert.match(await secondEntry.innerText(), /Повторная проверка\s+Скриншот\.png/u);
    assert.equal(await status(verified).inputValue(), "ПОЧТИ ОК");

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
    report.workflow.results[0].status = "ЗАБЛОКИРОВАНО";
    await page.goto(`${origin}/shared-report/${id}#${token}`);
    await page.getByRole("button", { name: "Перенести результаты", exact: true }).click();
    await skipped.waitFor();
    assert.equal(await status(verified).inputValue(), "ПОЧТИ ОК");
    assert.equal(await sourceCell.innerText(), "Ручная правка");
    assert.deepEqual(errors, []);
    console.log("Retest transfers successive statuses after one confirmation and preserves the published-edit guard.");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { process.exitCode = 1; console.error(error); });
