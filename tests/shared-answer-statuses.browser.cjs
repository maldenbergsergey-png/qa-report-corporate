const browsers = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

const cleanup = [];
let browser;
async function main() {
  const f = await fixture({ after: fn => cleanup.push(fn) }, { publisherIdentity: () => ({ id: "author" }) });
  const directory = process.env.QA_REPORT_SCREENSHOT_DIR || await fs.mkdtemp(path.join(os.tmpdir(), "qa-answer-statuses-"));
  await fs.mkdir(directory, { recursive: true });
  browser = await browsers[process.env.QA_REPORT_BROWSER || "chromium"].launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  // The isolated sharing fixture has no session middleware; serve its synthetic CSRF token.
  await context.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "synthetic-fixture-csrf" } }));
  const url = f.url(f.publication.replyToken);
  await page.goto(url);
  await page.locator("#report[data-retest-table]").waitFor();
  await chooseAnswerView(page, "side");
  const select = page.getByRole("combobox", { name: "Статус ответа пункта 1.1", exact: true });
  const comment = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });
  const menu = page.locator("#answer-status-options");
  const chooseStatus = async label => {
    await select.click();
    await menu.getByRole("option", { name: label, exact: true }).click();
  };
  const activeOption = () => menu.locator("[data-active]");
  await select.press("Enter");
  await menu.waitFor();
  assert.equal(await select.getAttribute("aria-controls"), "answer-status-options");
  assert.deepEqual(await menu.getByRole("option").allTextContents(), [
    "Не рассмотрено", "Исправлено", "Частично исправлено", "Не исправлено", "Требует уточнения",
    "Уточнено", "Изменения не требуются", "Отложено",
  ]);
  assert.equal(await activeOption().textContent(), "Не рассмотрено");
  assert.equal(await activeOption().getAttribute("aria-selected"), "true");
  await select.press("End");
  assert.equal(await activeOption().textContent(), "Отложено");
  await select.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await select.textContent(), "Не рассмотрено");
  assert.equal(await select.evaluate(control => document.activeElement === control), true);

  const history = page.locator(".answer-history");
  const historySpinner = history.locator(".answer-history-spinner");
  const historyNotice = history.locator(".answer-history-notice");
  const refreshHistory = history.getByRole("button", { name: "Обновить историю" });
  const historyUrl = url => url.pathname.endsWith("/answer-history");
  let finishHistoryRequest;
  const blocked = new Promise(resolve => { finishHistoryRequest = resolve; });
  await context.route(historyUrl, async route => { await blocked; await route.continue(); }, { times: 1 });
  await page.getByRole("button", { name: "История ответа", exact: true }).click();
  await historySpinner.waitFor();
  assert.equal(await historyNotice.getAttribute("class"), "answer-history-notice visually-hidden");
  assert.equal(await refreshHistory.isDisabled(), true);
  await page.screenshot({ path: path.join(directory, "history-loading.png") });
  finishHistoryRequest();
  await historyNotice.filter({ hasText: "Версий пока нет." }).waitFor();
  await historySpinner.waitFor({ state: "hidden" });
  assert.equal(await historyNotice.getAttribute("data-empty"), "");
  assert.equal(await refreshHistory.isEnabled(), true);
  await page.screenshot({ path: path.join(directory, "history-empty.png") });
  await context.route(historyUrl, route => route.fulfill({ status: 503, json: { error: "История временно недоступна." } }), { times: 1 });
  await refreshHistory.click();
  await historyNotice.filter({ hasText: "История временно недоступна." }).waitFor();
  await historySpinner.waitFor({ state: "hidden" });
  assert.equal(await historyNotice.getAttribute("data-empty"), null);
  await refreshHistory.click();
  await historyNotice.filter({ hasText: "Версий пока нет." }).waitFor();
  await history.getByRole("button", { name: "Закрыть", exact: true }).click();

  const cases = [
    ["partially_fixed", "Частично исправлено", "warning"],
    ["not_fixed", "Не исправлено", "negative"],
    ["clarified", "Уточнено", "informative"],
    ["no_changes_needed", "Изменения не требуются", "positive"],
    ["deferred", "Отложено", "muted"],
  ];
  for (const [status, label, tone] of cases) {
    const explanation = "Решение по пункту: " + status;
    await comment.fill(explanation);
    const saved = page.waitForResponse(response => response.url().endsWith("/answers") && response.request().postDataJSON().status === status && response.ok());
    await chooseStatus(label);
    await saved;
    await page.reload();
    await chooseAnswerView(page, "side");
    await select.waitFor();
    assert.equal(await select.textContent(), label);
    assert.equal(await comment.textContent(), explanation);
    assert.equal(await page.locator("#answer-panel-status").getAttribute("data-tone"), tone);
    assert.equal((await f.read()).data.report.sections[0].rows[0].status, "NOT_OK");
    await chooseAnswerView(page, "table");
    assert.equal(await select.textContent(), label);
    assert.equal(await select.locator("..").getAttribute("data-tone"), tone);
    await chooseAnswerView(page, "side");
  }
  await select.press("Enter");
  await select.press("End");
  await select.press("ArrowUp");
  assert.equal(await activeOption().textContent(), "Изменения не требуются");
  await select.press("Enter");
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of ["side", "table"]) {
      await chooseAnswerView(page, view);
      const fits = await select.evaluate(element => {
        const label = element.querySelector(".ui-select-label");
        return { required: label.scrollWidth, available: label.clientWidth };
      });
      assert.ok(fits.required <= fits.available, JSON.stringify({ width, view, ...fits }));
      await select.click();
      await menu.waitFor();
      const bounds = await menu.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 900);
      await page.screenshot({ path: path.join(directory, view + "-" + width + ".png") });
      await select.press("Escape");
    }
  }
  for (const [, label] of cases) {
    await chooseStatus(label);
    await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
    await Promise.all([page.waitForEvent("domcontentloaded"), page.goto(f.url(f.publication.readToken))]);
    await page.locator("#report").waitFor();
    await chooseAnswerView(page, "table");
    assert.equal(await page.locator(".retest-current-column .correction-status").textContent(), label);
    assert.equal(await page.locator(".retest-current-column .correction-status :is(select, .ui-select-trigger)").count(), 0);
    await Promise.all([page.waitForEvent("domcontentloaded"), page.goto(url)]);
    await select.waitFor();
  }
  assert.deepEqual(errors, []);
  console.log("Answer statuses and history: pointer and keyboard, persistence, both layouts, read-only labels, QA result and desktop/mobile passed. Screenshots: " + directory);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  for (const fn of cleanup.reverse()) await fn();
});
