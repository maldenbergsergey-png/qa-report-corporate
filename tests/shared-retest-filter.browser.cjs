const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

async function checkNewPoints(browser, f) {
  const row = (id, index, status = "НЕ ПРОВЕРЕНО") => ({
    id, number: "1." + index, status, cells: { check: { text: id } },
  });
  const snapshot = { defaultStatuses: ["НЕ ОК"], sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }],
    rows: [row("old-issue", 1, "НЕ ОК"), row("old-unchecked", 2)] }] };
  const send = (suffix, body, token) => f.json(suffix, { method: "POST", body, token });
  const nextKey = () => randomBytes(32).toString("base64url");
  const { data: { publication } } = await send("", { publishKey: nextKey(), snapshot, files: [] });
  let round = 1;
  const post = async (action, body = {}) => {
    const result = await fetch(`${f.origin}/api/shared-reports/${publication.id}/${action}`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json",
        Authorization: "Bearer " + publication.replyToken, "X-QA-Report-Round": String(round) },
    });
    assert.equal(result.status, 200, await result.text());
  };
  const append = async (id, position, additionsOnly) => {
    snapshot.sections[0].rows.push(row(id, position));
    const response = await send("/prepare", { publishKey: nextKey(), snapshot, files: [],
      update: { id: publication.id, ownerToken: publication.ownerToken, round, additionsOnly } });
    assert.equal(response.status, 200, JSON.stringify(response.data));
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  try {
    const stage = text => page.locator("#workflow-stage").filter({ hasText: text }).waitFor();
    const filter = page.locator("#report-filter");
    const openFilter = async () => {
      if (await filter.getAttribute("open") === null) await filter.locator("summary").click();
    };
    const chooseSource = value => page.locator(`#report-filter-source button[value="${value}"]`).click();
    const option = status => page.locator(`#report-filter-options input[value="${status}"]`);
    const visible = () => page.locator("tbody tr:visible .point-index").allTextContents();
    const reload = async label => {
      await page.reload();
      await stage(label);
      await chooseAnswerView(page, "side");
    };
    await post("answers", { sectionId: "s", rowId: "old-issue", status: "unreviewed", revision: 0, comment: "Проверь повторное открытие формы" });
    f.db.prepare(`INSERT INTO shared_report_answer_authors (publication_id,section_id,row_id,revision,name)
      VALUES (?,?,?,?,?)`).run(publication.id, "s", "old-issue", 1, "Анна Иванова");
    await post("close-corrections");
    await post("start-retest");
    await post("retest-result", { sectionId: "s", rowId: "old-issue", status: "НЕ ОК", revision: 0, comment: "" });
    await page.goto(`${f.origin}/shared-report/${publication.id}#${publication.replyToken}`);
    await stage("Ретест · 1");
    await chooseAnswerView(page, "side");
    const panel = page.locator("#answer-panel");
    const retestSummary = panel.locator("#answer-panel-retest");
    await retestSummary.waitFor();
    assert.equal(await retestSummary.locator(".report-tag").textContent(), "НЕ ОК");
    const withoutStatus = page.locator(".retest-event-incoming", { hasText: "Проверь повторное открытие формы" });
    await withoutStatus.waitFor();
    assert.equal(await withoutStatus.locator(".retest-status-chip").count(), 0);
    assert.equal(await withoutStatus.locator(".retest-event-meta strong").textContent(), "Ответ участника · Анна Иванова");
    assert.equal(await withoutStatus.locator(".retest-message").evaluate(node => getComputedStyle(node).borderInlineStartWidth), "3px");
    await openFilter();
    await chooseSource("retest");
    await option("НЕ ОК").check();
    assert.deepEqual(await visible(), ["1.1"]);
    await append("added-in-first-retest", 3, true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator("#publication-changes-open").click();
    await page.locator("#publication-refresh").click();
    await stage("Ретест · 1");
    assert.deepEqual(await visible(), ["1.1", "1.3"]);
    assert.equal(await page.locator("tbody tr").nth(2).locator(".retest-empty").textContent(), "Пока нет записей");
    await openFilter();
    await chooseSource("original");
    await option("НЕ ОК").uncheck();
    await option("НЕ ПРОВЕРЕНО").check();
    assert.deepEqual(await visible(), ["1.2", "1.3"]);

    await post("return-to-corrections", { revision: 1 });
    round = 2;
    await append("added-in-second-corrections", 4, false);
    await reload("Доработка · 2");
    const archivedAnswer = panel.locator(".retest-event-developer", { hasText: "Анна Иванова" });
    assert.equal(await archivedAnswer.locator(".retest-event-meta strong").textContent(), "Ответ участника · Анна Иванова");
    assert.equal(await archivedAnswer.locator(".retest-message").evaluate(node => getComputedStyle(node).borderInlineStartWidth), "3px");
    assert.deepEqual(await visible(), ["1.1", "1.3", "1.4"]);
    assert.equal(await page.locator("#report-count").textContent(), "3 из 4");
    await panel.waitFor();
    assert.match(await panel.locator("h2").textContent(), /Пункт 1\.1$/);
    assert.equal(await retestSummary.isVisible(), false);
    assert.equal(await panel.locator("#answer-panel-qa-status").textContent(), "НЕ ОК");
    await openFilter();
    await option("НЕ ПРОВЕРЕНО").uncheck();
    assert.deepEqual(await visible(), ["1.1", "1.4"]);
    await chooseSource("original");
    await option("НЕ ПРОВЕРЕНО").check();
    assert.deepEqual(await visible(), ["1.3", "1.4"]);

    const roundFilter = page.locator("#report-round-filter");
    await roundFilter.click();
    assert.deepEqual(await visible(), ["1.1", "1.2", "1.3", "1.4"]);
    assert.equal(await page.locator("#report-count").textContent(), "4 из 4");
    await page.locator(".point-index", { hasText: /^1\.2$/ }).click();
    assert.match(await panel.locator("h2").textContent(), /Пункт 1\.2$/);
    assert.equal(await panel.locator('[contenteditable="true"]').count(), 0);
    await page.locator(".point-index", { hasText: /^1\.1$/ }).click();
    await panel.locator('.answer-comment-input[contenteditable="true"]').waitFor();

    await reload("Доработка · 2");
    assert.deepEqual(await visible(), ["1.1", "1.2", "1.3", "1.4"]);
    await openFilter();
    await roundFilter.click();
    assert.deepEqual(await visible(), ["1.1", "1.3", "1.4"]);
    await openFilter();
    await page.locator("#report-filter-reset").click();
    assert.deepEqual(await visible(), ["1.1", "1.2", "1.3", "1.4"]);
    await openFilter();
    await roundFilter.click();
    await openFilter();
    await option("НЕ ПРОВЕРЕНО").check();

    await post("close-corrections");
    await post("start-retest");
    await append("added-in-second-retest", 5, true);
    await reload("Ретест · 2");
    await panel.waitFor();
    assert.equal(await retestSummary.isVisible(), false);
    await openFilter();
    await chooseSource("retest");
    await option("НЕ ПРОВЕРЕНО").check();
    assert.deepEqual(await visible(), ["1.1", "1.3", "1.4", "1.5"]);
    await roundFilter.click();
    assert.deepEqual(await visible(), ["1.1", "1.2", "1.3", "1.4", "1.5"]);
    await page.locator(".point-index", { hasText: /^1\.2$/ }).click();
    assert.equal(await panel.locator('[contenteditable="true"]').count(), 0);
    await page.locator(".point-index", { hasText: /^1\.1$/ }).click();
    await panel.locator('.retest-comment[contenteditable="true"]').waitFor();
    await openFilter();
    await roundFilter.click();
    await post("retest-result", { sectionId: "s", rowId: "old-issue", status: "НЕ ПРОВЕРЕНО", revision: 0, comment: "" });
    await post("finish-retest", { revision: 1 });
    await reload("Ретест пройден · 2");
    await retestSummary.waitFor();
    assert.equal(await retestSummary.locator(".report-tag").textContent(), "НЕ ПРОВЕРЕНО");
    await page.locator("tbody .point-index").filter({ hasText: /^1\.3$/ }).click();
    assert.equal(await retestSummary.isVisible(), false);
  } finally {
    await page.close();
  }
}

async function checkExpandCorrections(browser, cleanup) {
  const f = await fixture({ after: fn => cleanup.push(fn) }, {
    publisherIdentity: request => ({ id: request.headers["x-fixture-reader"] ? "reader" : "author" }),
    additionalRows: [{ id: "outside", number: "1.2", status: "OK", cells: { check: { text: "Дополнительная проверка" } } }],
  });
  const { publication } = f;
  let round = 1;
  const post = async (action, body = {}, { reader = false, token = publication.replyToken } = {}) => {
    const response = await fetch(f.origin + "/api/shared-reports/" + publication.id + "/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token,
        "X-QA-Report-Round": String(round), ...(reader && { "X-Fixture-Reader": "1" }) },
      body: JSON.stringify(body),
    });
    return response.status;
  };
  const readReport = async () => (await f.read()).data.report;
  assert.equal(await post("close-corrections"), 200);
  assert.equal(await post("start-retest"), 200);
  assert.equal(await post("retest-result", { sectionId: "section", rowId: "row", status: "НЕ ОК", comment: "", revision: 0 }), 200);
  assert.equal(await post("retest-result", { sectionId: "section", rowId: "outside", status: "OK", comment: "", revision: 0 }), 200);
  assert.equal(await post("return-to-corrections", { revision: 2 }), 200);
  round = 2;
  assert.deepEqual((await readReport()).workflow.handoff.corrections, [["section", "row"]]);

  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block" });
  try {
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
    await page.goto(f.url(publication.replyToken));
    const scope = page.locator("#workflow-include-all-corrections");
    const menu = page.locator("#workflow > summary");
    await menu.click();
    await scope.click();
    const confirmation = page.locator("#workflow-dialog");
    await confirmation.getByRole("button", { name: "Отмена" }).click();
    assert.deepEqual((await readReport()).workflow.handoff.corrections, [["section", "row"]]);
    await menu.click();
    await scope.click();
    await Promise.all([
      page.waitForEvent("domcontentloaded"),
      confirmation.getByRole("button", { name: "Добавить все пункты в доработку", exact: true }).click(),
    ]);
    await page.locator("#workflow-stage").filter({ hasText: "Доработка · 2" }).waitFor();
    assert.equal(await page.locator("#report-count").textContent(), "2 из 2");
    assert.deepEqual((await readReport()).workflow.handoff.corrections, [["section", "row"], ["section", "outside"]]);

    await page.setExtraHTTPHeaders({ "X-Fixture-Reader": "1" });
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await chooseAnswerView(page, "side");
    await page.locator(".point-index", { hasText: /^1\.2$/ }).click();
    const comment = page.getByRole("textbox", { name: "Комментарий к пункту 1.2", exact: true });
    const save = page.waitForResponse(response => response.ok() && response.request().method() === "POST" && response.url().endsWith("/answers"));
    await comment.fill("Ответ по добавленному пункту");
    await save;
    const upload = page.waitForResponse(response => response.ok() && response.request().method() === "POST" && response.url().endsWith("/answer-files"));
    await page.locator('#answer-panel-comment input[type="file"]').setInputFiles({
      name: "результат.txt", mimeType: "text/plain", buffer: Buffer.from("Данные проверки"),
    });
    await upload;
    await page.locator('#answer-panel-comment [data-answer-attachment]').waitFor();
    await page.reload();
    await chooseAnswerView(page, "side");
    await page.locator(".point-index", { hasText: /^1\.2$/ }).click();
    assert.match(await comment.textContent(), /Ответ по добавленному пункту/);
    assert.equal((await readReport()).answerFiles.some(file => file.rowId === "outside" && file.name === "результат.txt"), true);

    assert.equal(await post("include-all-corrections", {}, { reader: true }), 403);
    assert.equal(await post("answers", { sectionId: "section", rowId: "outside", revision: 0, status: "fixed", comment: "" },
      { reader: true, token: publication.readToken }), 403);
    assert.equal(await post("include-all-corrections"), 200);
    assert.equal(await post("close-corrections"), 200);
    assert.deepEqual((await readReport()).workflow.required, [["section", "row"], ["section", "outside"]]);
    assert.equal(await post("include-all-corrections"), 409);
  } finally {
    await page.close();
  }
}

async function main() {
  const cleanup = [];
  const f = await fixture({ after: fn => cleanup.push(fn) }, { publisherIdentity: () => ({ id: "author" }) });
  const browser = await chromium.launch({ headless: true });
  try {
    const rows = ["passed", "pending", "explicit-pending", "new-issue"].map((id, i) => ({
      id, number: "1." + (i + 1), status: id === "new-issue" ? "OK" : "НЕ ОК", cells: { check: { text: id } },
    }));
    const { data: { publication } } = await f.json("", { method: "POST", body: {
      publishKey: randomBytes(32).toString("base64url"), files: [],
      snapshot: { defaultStatuses: ["НЕ ОК"], sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }], rows }] },
    } });
    const path = "/" + publication.id;
    const post = (action, body = {}) => f.json(path + "/" + action, { method: "POST", token: publication.replyToken, body });
    const read = async () => (await f.json(path, { token: publication.replyToken })).data.report;
    const developerFile = { id: "developer-log", sectionId: "s", rowId: "new-issue", name: "Ответ.txt", type: "text/plain", data: "eA==" };
    assert.equal((await post("answer-files", developerFile)).status, 200);
    assert.equal((await post("answers", { sectionId: "s", rowId: "new-issue", revision: 0, status: "fixed",
      comment: "Обновил форму", commentDocument: ["Обновил форму", { tag: "attachment", id: developerFile.id }] })).status, 200);
    assert.equal((await post("answers", { sectionId: "s", rowId: "explicit-pending", revision: 0, status: "fixed", comment: "" })).status, 200);
    for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action)).status, 200);
    for (const [rowId, status] of [["explicit-pending", "НЕ ПРОВЕРЕНО"], ["new-issue", "НЕ ОК"]]) {
      assert.equal((await post("retest-result", { sectionId: "s", rowId, status, revision: 0,
        comment: rowId === "new-issue" ? "После обновления поле снова пустое" : "" })).status, 200);
    }

    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block" });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
    await page.goto(`${f.origin}/shared-report/${publication.id}#${publication.replyToken}`);
    const waitStage = text => page.waitForFunction(expected => document.getElementById("workflow-stage")?.textContent === expected, text);
    const filter = page.locator("#report-filter");
    const source = page.locator("#report-filter-source");
    const option = status => page.locator(`#report-filter-options input[value="${status}"]`);
    const visible = () => page.locator("tbody tr:visible .point-index").allTextContents();
    const action = page.locator("#workflow-action");
    const openFilter = async () => {
      if (await filter.getAttribute("open") === null) await filter.locator("summary").click();
    };
    await waitStage("Ретест · 1");
    assert.deepEqual(await visible(), ["1.1", "1.2", "1.3"]);
    await chooseAnswerView(page, "table");
    const histories = page.locator("tbody tr");
    const noReply = histories.nth(1).locator(".retest-timeline");
    assert.equal(await noReply.locator(".retest-event").count(), 1);
    assert.match(await noReply.innerText(), /Ответа нет/);
    const statusOnly = histories.nth(2).locator(".retest-event-developer");
    assert.equal(await statusOnly.locator(".retest-status-chip").textContent(), "Исправлено");
    assert.equal(await statusOnly.locator(".retest-event-comment").count(), 0);
    assert.doesNotMatch(await statusOnly.getAttribute("class"), /retest-event-(incoming|with-message)/);
    const incoming = histories.nth(3).locator(".retest-event-incoming");
    assert.match(await incoming.innerText(), /Ответ участника.*Исправлено.*Обновил форму.*Ответ\.txt/s);
    const headerLines = await page.locator("thead").first().evaluate(thead =>
      [...thead.querySelectorAll("th:is(.report-cell, .qa-status):not([hidden]) .report-column-heading")].map(heading => {
        const label = [...heading.childNodes].find(node => node.textContent.trim() && node.nodeName !== "BUTTON");
        if (!label) return null;
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getBoundingClientRect().top;
      }).filter(top => top !== null));
    assert.ok(headerLines.length >= 4 && Math.max(...headerLines) - Math.min(...headerLines) <= 1,
      "Header label positions: " + headerLines.join(", "));
    const result = page.getByRole("combobox", { name: "Результат ретеста пункта 1.1", exact: true });
    const comment = page.getByRole("textbox", { name: "Комментарий ретеста пункта 1.1", exact: true });
    const menu = page.locator("#answer-status-options");
    const resize = page.getByRole("separator", { name: "Изменить высоту комментария к пункту 1.1", exact: true });
    assert.equal(await comment.evaluate(node => getComputedStyle(node).resize), "none");
    await result.click();
    await menu.waitFor();
    assert.equal(await result.getAttribute("aria-controls"), "answer-status-options");
    assert.deepEqual(await menu.getByRole("option").allTextContents(), [
      "OK", "НЕ ОК", "ПОЧТИ ОК", "ТРЕБУЕТ УТОЧНЕНИЯ", "ЗАБЛОКИРОВАНО", "ЧАСТИЧНО ПРОВЕРЕНО", "НЕ ПРОВЕРЕНО",
    ]);
    assert.equal(await menu.locator(".retest-status-marker").count(), 7);
    await result.press("Escape");
    await menu.waitFor({ state: "hidden" });
    const tableHistory = page.locator("tbody tr").nth(2).locator(".retest-event-tester");
    await tableHistory.waitFor();
    assert.match(await tableHistory.innerText(), /Тестировщик.*НЕ ПРОВЕРЕНО/s);
    const size = () => comment.evaluate(node => node.getBoundingClientRect().height);
    const before = Math.round(await size());
    assert.ok(before >= 128);
    assert.equal(await resize.isVisible(), false);
    await comment.fill(Array.from({ length: 60 }, (_, index) => "Строка " + index).join("\n"));
    assert.ok(await size() > before + 100);
    assert.equal(await comment.evaluate(node => node.scrollHeight <= node.clientHeight), true);
    await comment.fill("");
    await openFilter();
    await page.getByRole("checkbox", { name: "Скрыть прошедшие ретест", exact: true }).check();
    assert.match(await page.locator("#retest-filter-feedback").innerText(), /Скрыто по ретесту: 0/);
    await page.locator("#hide-retest-ok").uncheck();
    await filter.locator("summary").click();
    await chooseAnswerView(page, "side");
    const sideHeight = await size();
    assert.equal(await resize.getAttribute("aria-controls"), await comment.getAttribute("id"));
    await resize.press("ArrowDown");
    assert.equal(await size(), sideHeight + 16);
    const save = () => page.waitForResponse(res => res.url().endsWith("/retest-result") && res.ok());
    const liveHistory = page.locator("#answer-panel-timeline .retest-current-round");
    const tester = liveHistory.locator(".retest-event-tester");
    const firstSave = save();
    await comment.fill("Первый комментарий");
    await firstSave;
    await tester.getByText("Первый комментарий", { exact: true }).waitFor();
    assert.equal(await tester.locator(".retest-status-chip").count(), 0);
    const retestSummary = page.locator("#answer-panel-retest");
    assert.equal(await retestSummary.isVisible(), false);
    const savedPoint = async () => (await read()).workflow.results.find(item => item.rowId === "passed");
    assert.equal((await savedPoint()).status, "");
    await page.reload();
    await waitStage("Ретест · 1");
    await chooseAnswerView(page, "side");
    await comment.waitFor();
    assert.equal(await comment.textContent(), "Первый комментарий");
    assert.equal(await result.textContent(), "Выбрать…");

    const writeRemote = async text => {
      const { sectionId, rowId, status, revision } = await savedPoint();
      assert.equal((await post("retest-result", { sectionId, rowId, status, revision, comment: text })).status, 200);
    };
    await writeRemote("Комментарий из другой вкладки");
    const statusSave = save();
    await result.press("Enter");
    await result.press("Home");
    await result.press("Enter");
    await comment.focus();
    await statusSave;
    await tester.getByText("Комментарий из другой вкладки", { exact: true }).waitFor();
    await retestSummary.waitFor();
    assert.equal(await retestSummary.locator(".report-tag").textContent(), "OK");
    assert.equal(await page.locator("#answer-panel-qa-status").textContent(), "НЕ ОК");
    assert.match(await liveHistory.innerText(), /Тестировщик.*OK.*Передано на проверку/s);
    assert.equal(await result.getAttribute("data-tone"), "positive");
    assert.equal(await result.locator(".report-tag").count(), 0);
    const originalTheme = await page.locator("html").getAttribute("data-theme");
    for (const theme of ["light", "dark", "graphite"]) {
      await page.locator("html").evaluate((node, value) => { node.dataset.theme = value; }, theme);
      const fill = await result.evaluate(node => {
        const reference = document.createElement("span");
        reference.style.backgroundColor = "var(--qa-positive-bg)";
        node.append(reference);
        const colors = [getComputedStyle(node).backgroundColor, getComputedStyle(reference).backgroundColor];
        reference.remove();
        return colors;
      });
      assert.equal(fill[0], fill[1], theme + ": the entire status field uses the status palette");
    }
    await page.locator("html").evaluate((node, value) => { node.dataset.theme = value; }, originalTheme);
    const sortHistory = page.getByRole("combobox", { name: /^Сортировка истории проверки/ });
    const sortOptions = page.locator("#retest-sort-options");
    await sortHistory.click();
    assert.deepEqual(await sortOptions.getByRole("option").allTextContents(), ["Новые сверху", "Новые снизу"]);
    assert.equal(await sortOptions.getByRole("option", { name: "Новые сверху" }).getAttribute("aria-selected"), "true");
    assert.equal(await sortOptions.locator(".retest-sort-direction").count(), 2);
    await sortHistory.press("End");
    await sortHistory.press("Enter");
    assert.match(await sortHistory.getAttribute("aria-label"), /Новые снизу$/);
    assert.match(await liveHistory.innerText(), /Передано на проверку.*Тестировщик.*OK/s);
    await sortHistory.click();
    assert.equal(await sortOptions.getByRole("option", { name: "Новые снизу" }).getAttribute("aria-selected"), "true");
    await sortOptions.getByRole("option", { name: "Новые сверху" }).click();
    assert.match(await sortHistory.getAttribute("aria-label"), /Новые сверху$/);
    await comment.focus();
    assert.notEqual(await tester.locator(".retest-event-date").textContent(), "");

    await writeRemote("Сохранённый текст из другой вкладки");
    await comment.fill("Уточнение к тому же ретесту");
    const conflict = page.locator("#answer-panel-comment .conflict");
    await conflict.getByText(/Сохранённый текст из другой вкладки/).waitFor();
    assert.equal(await comment.textContent(), "Уточнение к тому же ретесту");
    const nextSave = save();
    await conflict.getByRole("button", { name: "Сохранить мои правки" }).click();
    await comment.focus();
    await nextSave;
    await tester.getByText("Уточнение к тому же ретесту", { exact: true }).waitFor();
    assert.equal(await tester.count(), 1);
    const savedReport = await read();
    assert.equal(savedReport.workflow.round, 1);
    assert.equal(savedReport.workflow.results.find(item => item.rowId === "passed").comment, "Уточнение к тому же ретесту");
    const attachmentSave = save();
    await comment.evaluate(async node => {
      const data = new DataTransfer();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 12;
      canvas.getContext("2d").fillRect(0, 0, 12, 12);
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      data.items.add(new File([png], "Ретест.png", { type: "image/png" }));
      data.items.add(new File(["Test output"], "Лог.txt", { type: "text/plain" }));
      for (const name of ["Сборка.txt", "Ввод.txt", "Вывод.txt"])
        data.items.add(new File([name], name, { type: "text/plain" }));
      node.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await attachmentSave;
    await tester.getByRole("button", { name: "Скачать Ретест.png" }).scrollIntoViewIfNeeded();
    const lastFile = tester.getByRole("button", { name: "Скачать Вывод.txt" });
    await lastFile.waitFor();
    assert.equal(await tester.locator(".retest-attachment-thumb").count(), 5);
    assert.equal(await lastFile.locator("..").locator(".retest-attachment-name").textContent(), "Вывод.txt");
    assert.equal(await tester.locator(".retest-attachments").evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await tester.locator("img").waitFor();
    const downloadWait = page.waitForEvent("download");
    await lastFile.click();
    assert.equal((await downloadWait).suggestedFilename(), "Вывод.txt");
    const viewer = page.getByRole("dialog", { name: "Ретест.png" });
    await tester.getByRole("button", { name: "Открыть Ретест.png" }).click();
    await viewer.locator("#shared-viewer-image").waitFor();
    const viewerDownload = page.waitForEvent("download");
    await viewer.getByRole("button", { name: "Скачать", exact: true }).click();
    assert.equal((await viewerDownload).suggestedFilename(), "Ретест.png");
    await viewer.getByRole("button", { name: "Закрыть просмотр" }).click();
    await tester.getByRole("button", { name: "Открыть Сборка.txt" }).click();
    const removeViewer = page.getByRole("dialog", { name: "Сборка.txt" });
    const deletion = page.waitForResponse(response => response.request().method() === "DELETE" && response.ok());
    await removeViewer.getByRole("button", { name: "Удалить", exact: true }).click();
    await deletion;
    await tester.getByRole("button", { name: "Открыть Сборка.txt" }).waitFor({ state: "detached" });
    const retested = await savedPoint();
    assert.equal(retested.comment, "Уточнение к тому же ретесту");
    assert.deepEqual(retested.commentDocument.filter(item => item.tag === "attachment").map(item => item.id).sort(),
      (await read()).workflow.files.map(file => file.id).sort());
    await openFilter();
    await page.locator("#hide-retest-ok").check();
    await page.locator("tbody tr").first().waitFor({ state: "hidden" });
    assert.match(await page.locator("#retest-filter-feedback").innerText(), /Скрыто по ретесту: 1/);
    await page.locator("#hide-retest-ok").uncheck();
    assert.deepEqual(await visible(), ["1.1", "1.2", "1.3"]);
    await source.locator('[value="retest"]').click();
    await option("OK").check();
    assert.deepEqual(await visible(), ["1.1"]);
    await page.locator("#hide-retest-ok").check();
    assert.deepEqual(await visible(), []);
    await page.locator("#hide-retest-ok").uncheck();
    assert.deepEqual(await visible(), ["1.1"]);
    await option("OK").uncheck();
    await source.locator('[value="original"]').click();
    await page.locator("#hide-retest-ok").check();
    await filter.locator(".report-filter-panel").screenshot({ path: require("node:path").join(require("node:os").tmpdir(), "qa-reader-retest-filter.png") });
    assert.deepEqual(await visible(), ["1.2", "1.3"]);
    await source.locator('[value="retest"]').click();
    await option("НЕ ОК").check();
    assert.deepEqual(await visible(), ["1.4"]);
    await option("НЕ ПРОВЕРЕНО").check();
    assert.deepEqual(await visible(), ["1.2", "1.3", "1.4"]);
    await option("НЕ ОК").uncheck();
    assert.deepEqual(await visible(), ["1.2", "1.3"]);
    await page.reload();
    await waitStage("Ретест · 1");
    assert.deepEqual(await visible(), ["1.2", "1.3"]);
    await openFilter();
    await source.locator('[value="original"]').click();
    assert.equal(await option("НЕ ОК").isChecked(), true);
    await filter.locator("summary").click();
    await action.click();
    const decision = page.locator("#decision");
    assert.equal(await decision.locator(".decision-stats").textContent(), "1 без замечаний · 1 с замечаниями · 2 без результата");
    await decision.getByRole("button", { name: "Открыть доработку 2" }).click();
    await waitStage("Доработка · 2");
    assert.deepEqual(await visible(), ["1.2", "1.3", "1.4"]);
    assert.equal((await post("return-to-corrections", { revision: 4 })).status, 409);
    assert.deepEqual((await read()).workflow.rounds, [1, 2]);
    await openFilter();
    assert.equal(await source.locator('[aria-pressed="true"]').textContent(), "Ретест 1");
    assert.equal(await option("НЕ ОК").isChecked(), true);
    assert.equal(await option("НЕ ПРОВЕРЕНО").isChecked(), true);
    assert.equal(await option("OK").isChecked(), false);
    await option("НЕ ПРОВЕРЕНО").uncheck();
    assert.deepEqual(await visible(), ["1.4"]);
    const returnedMessage = page.locator(".retest-timeline .retest-event-incoming", { hasText: "После обновления поле снова пустое" });
    assert.match(await returnedMessage.innerText(), /Тестировщик.*После обновления поле снова пустое/s);
    const archiveDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать Ответ.txt", exact: true }).click();
    assert.equal((await archiveDownload).suggestedFilename(), "Ответ.txt");
    await page.getByRole("button", { name: "Открыть Ответ.txt", exact: true }).click();
    const archiveViewer = page.getByRole("dialog", { name: "Ответ.txt" });
    assert.equal(await archiveViewer.locator("#shared-viewer-text").textContent(), "x");
    assert.equal(await archiveViewer.getByRole("button", { name: "Удалить", exact: true }).count(), 0);
    await archiveViewer.getByRole("button", { name: "Закрыть просмотр" }).click();
    await action.click();
    await page.locator("#workflow-dialog [value=accept]").click();
    await waitStage("Готов к ретесту · 2");
    const ready = await read();
    const prior = ready.workflow.history.find(point => point.rowId === "pending");
    assert.deepEqual(prior.rounds.map(round => [round.round, round.entries.map(entry => entry.role)]), [[1, ["stage"]]]);
    const currentHistory = page.locator(".retest-current-round:visible").first();
    assert.match(await currentHistory.innerText(), /Доработка 2/);
    const roundLabels = page.locator("tbody tr:visible").first().locator(".retest-round-label");
    assert.deepEqual(await roundLabels.allTextContents(), ["Доработка 2", "Доработка 1"]);
    assert.equal(await page.locator("th.retest-current-column:visible").count(), 0);
    const required = [["s", "pending"], ["s", "explicit-pending"], ["s", "new-issue"]];
    const stored = f.db.prepare("SELECT retest_required FROM shared_publications WHERE id=?").get(publication.id);
    assert.deepEqual(JSON.parse(stored.retest_required), required);
    // A retest already opened by an older build may have lost the originally OK point.
    f.db.prepare("UPDATE shared_publications SET retest_required=? WHERE id=?").run(JSON.stringify(required.slice(0, 2)), publication.id);
    assert.deepEqual((await read()).workflow.required, required);
    await action.click();
    await waitStage("Ретест · 2");
    assert.deepEqual(await visible(), ["1.2", "1.3", "1.4"]);
    await openFilter();
    await source.locator('[value="retest"]').click();
    assert.equal(await option("НЕ ОК").isDisabled(), true);
    await option("НЕ ПРОВЕРЕНО").check();
    assert.deepEqual(await visible(), ["1.2", "1.3", "1.4"]);
    await filter.locator("summary").click();
    const history = page.locator("#workflow");
    await history.locator("summary").click();
    const round = page.getByRole("combobox", { name: "Архив этапов" });
    const rounds = page.getByRole("listbox", { name: "Архив этапов" });
    await round.click();
    assert.equal(await rounds.getByRole("option", { name: "Доработка 2 · сейчас" }).getAttribute("aria-selected"), "true");
    await round.press("Escape");
    assert.equal(await history.getAttribute("open"), "");
    assert.equal(await rounds.isVisible(), false);
    await round.click();
    await rounds.getByRole("option", { name: "Доработка 1 · архив" }).click();
    await waitStage("Ретест · 1 · архив");
    await page.setViewportSize({ width: 390, height: 700 });
    await page.locator("#report-toolbar-settings > summary").click();
    await history.locator("summary").click();
    await round.press("End");
    assert.equal(await rounds.getByRole("option", { name: "Доработка 1 · архив" }).getAttribute("aria-selected"), "true");
    await round.press("Enter");
    await waitStage("Ретест · 2");
    assert.deepEqual(errors, []);
    await checkNewPoints(browser, f);
    await checkExpandCorrections(browser, cleanup);
    console.log("Retest filtering, comments, return, archive, new points and expanded corrections passed.");
  } finally {
    await browser.close();
    for (const close of cleanup.reverse()) await close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
