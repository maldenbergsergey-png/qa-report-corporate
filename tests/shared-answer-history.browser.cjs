const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

const cleanup = [];
let browser;
async function main() {
  const f = await fixture({ after: fn => cleanup.push(fn) });
  const directory = process.env.QA_REPORT_SCREENSHOT_DIR || await fs.mkdtemp(path.join(os.tmpdir(), "qa-answer-history-"));
  await fs.mkdir(directory, { recursive: true });
  const suffix = "/" + f.publication.id;
  const point = { sectionId: "section", rowId: "row" };
  const original = "Сетка слотов исключает перерыв";
  const save = (revision, comment) => f.json(suffix + "/answers", { method: "POST", token: f.publication.replyToken,
    body: { ...point, revision, status: "clarified", comment } });
  assert.equal((await save(0, original)).status, 200);
  assert.equal((await save(1, "")).status, 200);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
  const errors = [];
  await context.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "synthetic-fixture-csrf" } }));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.clock.install();
  let historyRequests = 0;
  page.on("request", request => { if (new URL(request.url()).pathname.endsWith("/answer-history")) historyRequests++; });
  page.on("pageerror", error => errors.push(error.message));
  const url = f.url(f.publication.replyToken);
  await page.goto(url);
  const comment = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });
  const openHistory = page.getByRole("button", { name: "История ответа", exact: true });
  const history = page.getByRole("dialog", { name: "История ответа", exact: true });
  await comment.waitFor();
  assert.equal(await history.count(), 0);
  assert.equal(historyRequests, 0);
  assert.equal(await openHistory.evaluate(node => node.closest(".answer-comment-editor") === null), true);
  assert.equal(await openHistory.evaluate(node => getComputedStyle(node).opacity), "0");
  await openHistory.press("Enter");
  await history.waitFor();
  assert.equal(await history.evaluate(node => node.parentElement === document.body), true);
  await page.locator(".answer-version").filter({ hasText: original }).waitFor();
  assert.equal(await page.locator(".answer-version").count(), 2);
  const restore = page.getByRole("button", { name: "Восстановить версию 1 ответа пункта 1.1", exact: true });
  await restore.click();
  await page.waitForFunction(text => document.querySelector(".answer-comment-input").textContent === text &&
    document.querySelector("#saveState").dataset.state === "saved", original);
  assert.equal((await f.read()).data.report.answers[0].revision, 3);
  assert.equal((await f.read()).data.report.answers[0].comment, original);
  await page.waitForFunction(() => document.querySelectorAll(".answer-version").length === 3);
  assert.equal(await page.locator(".answer-version").count(), 3);
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "detached" });
  assert.equal(await openHistory.evaluate(node => document.activeElement === node), true);
  await page.reload();
  await comment.waitFor();
  assert.equal(await comment.textContent(), original);

  await comment.fill("Проверил");
  await page.clock.fastForward(1000);
  await comment.press("End");
  await comment.press(" ");
  await page.keyboard.insertText("на стенде");
  await page.getByRole("button", { name: "Добавить или изменить ссылку", exact: true }).click();
  await page.getByRole("textbox", { name: "Адрес ссылки", exact: true }).waitFor();
  await page.clock.fastForward(1000);
  assert.equal(await page.locator("#saveState").getAttribute("data-state"), "dirty");
  assert.equal((await f.read()).data.report.answers[0].revision, 3);
  await page.keyboard.press("Escape");
  const edited = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
  await comment.press("Tab");
  await edited;
  const saved = (await f.read()).data.report.answers[0];
  assert.equal(saved.comment, "Проверил на стенде");
  assert.equal(saved.revision, 4);

  const cleared = page.waitForResponse(response => response.url().endsWith("/answers") && response.request().postDataJSON().comment === "" && response.ok());
  await comment.fill("");
  await comment.blur();
  await cleared;
  await chooseAnswerView(page, "table");
  assert.equal(await openHistory.evaluate(node => node.closest(".answer-comment-editor") === null), true);
  await openHistory.click();
  await restore.waitFor();
  let race = true;
  await context.route("**/restore-answer", async route => {
    if (race) {
      race = false;
      const latest = (await f.read()).data.report.answers[0];
      assert.equal((await save(latest.revision, "Ответ другого участника")).status, 200);
    }
    await route.continue();
  });
  await restore.click();
  await history.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Загрузить сохранённый ответ", exact: true }).waitFor();
  assert.equal((await f.read()).data.report.answers[0].comment, "Ответ другого участника");
  await page.getByRole("button", { name: "Загрузить сохранённый ответ", exact: true }).click();
  assert.equal(await comment.textContent(), "Ответ другого участника");
  await openHistory.click();
  await page.locator(".answer-version").filter({ hasText: "Ответ другого участника" }).waitFor();
  await history.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 850 });
  await chooseAnswerView(page, "side");
  await openHistory.click();
  await restore.click();
  await page.waitForFunction(text => document.querySelector(".answer-comment-input").textContent === text &&
    document.querySelector("#saveState").dataset.state === "saved", original);
  await page.screenshot({ path: path.join(directory, "history-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: path.join(directory, "history-desktop.png") });
  await history.getByRole("button", { name: "Закрыть", exact: true }).click();

  await comment.click();
  const fileSaved = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
  await page.locator('.answer-comment-editor input[type="file"]').setInputFiles({
    name: "result.txt", mimeType: "text/plain", buffer: Buffer.from("Результат проверки"),
  });
  await fileSaved;
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  const reportWithFile = (await f.read()).data.report;
  const attachment = reportWithFile.answerFiles[0];
  assert.equal(attachment.name, "result.txt");
  assert.match(JSON.stringify(reportWithFile.answers[0].commentDocument), new RegExp(attachment.id));
  await comment.locator("[data-answer-attachment]").hover();
  const fileRemoved = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
  await page.getByRole("button", { name: "Удалить result.txt", exact: true }).click();
  await fileRemoved;
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  assert.equal((await f.read()).data.report.answerFiles.length, 0);

  await comment.fill("Ответ с автосохранением");
  const idleSave = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
  await page.clock.fastForward(10_001);
  await idleSave;
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  assert.equal((await f.read()).data.report.answers[0].comment, "Ответ с автосохранением");
  assert.equal(await comment.evaluate(editor => editor === document.activeElement), true);

  await comment.click();
  await comment.fill("Ответ перед закрытием вкладки");
  const closing = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const warning = await closing;
  assert.equal(warning.type(), "beforeunload");
  await warning.dismiss();
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  assert.equal((await f.read()).data.report.answers[0].comment, "Ответ перед закрытием вкладки");

  await page.goto(f.url(f.publication.readToken));
  await page.locator("#report").waitFor();
  assert.equal(await page.locator(".answer-history").count(), 0);
  assert.equal(await openHistory.count(), 0);
  assert.deepEqual(errors, []);
  console.log("Answer history: grouped edits, close protection, attachments, clearing, restore, reload, conflict, both layouts, mobile and read-only passed. Screenshots: " + directory);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  for (const fn of cleanup.reverse()) await fn();
});
