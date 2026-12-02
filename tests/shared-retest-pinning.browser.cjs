const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { fixture } = require("./helpers/shared-report-server.cjs");

async function main() {
  const cleanup = [];
  const f = await fixture({ after: fn => cleanup.push(fn) });
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await context.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "synthetic-fixture-csrf" } }));
    let round = 1;
    await context.route("**/api/shared-reports/" + f.publication.id, async route => {
      const response = await route.fetch();
      const data = await response.json();
      const { report } = data;
      const section = report.sections[0];
      for (const [index, label] of ["Шаги", "Ожидаемый результат", "Фактический результат", "Комментарий", "Данные", "Устройство"].entries()) {
        const id = "field-" + index;
        section.columns.push({ id, label });
        section.rows[0].cells[id] = { text: "Подробности проверки доступны при прокрутке." };
      }
      // Exercise horizontal pinning with a real vertical scrollbar in both rounds.
      for (let i = 2; i <= 8; i++) {
        section.rows.push({ ...section.rows[0], id: "row-" + i, number: "1." + i });
      }
      report.workflow = { round, rounds: round === 1 ? [1] : [1, 2], phase: "corrections", canClose: true,
        required: [], results: [], history: round === 1 ? [] : [{
          sectionId: section.id, rowId: section.rows[0].id,
          rounds: [{ round: 1, entries: [
            { role: "developer", status: "fixed", comment: "Исправили форму" },
            { role: "tester", status: "НЕ ОК", comment: "Ошибка осталась" },
          ] }],
        }] };
      await route.fulfill({ response, json: data });
    });
    await page.goto(f.url(f.publication.replyToken));
    const viewport = page.locator(".report-content");
    const table = page.locator(".report-table");
    await table.locator("th.retest-current-column[data-retest-pin-end]").waitFor();
    const pin = name => table.locator(`thead button[data-pin-column="${name}"]`);
    const editor = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });

    function geometry(position) {
      return viewport.evaluate(async (element, position) => {
        element.scrollLeft = (element.scrollWidth - element.clientWidth) * position;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const bounds = node => {
          const { left, right, width } = node.getBoundingClientRect();
          return { left, right, width };
        };
        const header = element.querySelector("thead tr");
        const row = element.querySelector("tbody tr");
        const range = node => [...node.children].filter(cell => cell.hasAttribute("data-retest-pin-end")).map(bounds);
        const shadowEdges = tr => [...tr.cells].flatMap((cell, index) =>
          getComputedStyle(cell, "::before").backgroundImage.startsWith("linear-gradient(") ? [index] : []);
        const leftShadow = getComputedStyle(element.querySelector(".table-frame"), "::after");
        return {
          max: element.scrollWidth - element.clientWidth,
          scroll: element.scrollLeft,
          edge: element.getBoundingClientRect().left + element.clientLeft + element.clientWidth,
          firstData: bounds(header.cells[1]),
          header: range(header),
          row: range(row),
          firstPinned: [...header.cells].findIndex(cell => cell.hasAttribute("data-retest-pin-end")),
          headerShadows: shadowEdges(header),
          rowShadows: shadowEdges(row),
          leftShadow: { visible: leftShadow.opacity === "1", offset: parseFloat(leftShadow.left) },
          pinnedPointWidth: header.cells[0].hasAttribute("data-retest-pin-start") ? bounds(header.cells[0]).width : 0,
          history: header.querySelector(".retest-history-column")
            ? bounds(header.querySelector(".retest-history-column")) : null,
        };
      }, position);
    }

    function near(a, b) { assert.ok(Math.abs(a - b) < 1.5, `${a} is not close to ${b}`); }
    function checkShadows(result) {
      const rightShadow = result.firstPinned !== -1 && result.max - result.scroll > 1.5 ? [result.firstPinned] : [];
      assert.deepEqual(result.headerShadows, rightShadow);
      assert.deepEqual(result.rowShadows, rightShadow);
      assert.equal(result.leftShadow.visible, result.scroll > 1.5);
      if (result.leftShadow.visible) near(result.leftShadow.offset, result.scroll + result.pinnedPointWidth);
    }
    async function checkPinned(expected) {
      await page.waitForFunction(count => document.querySelectorAll("thead [data-retest-pin-end]").length === count, expected);
      const start = await geometry(0);
      assert.ok(start.max > 100, "The fixture must overflow horizontally");
      for (const position of [0, 0.45, 1]) {
        const result = await geometry(position);
        checkShadows(result);
        assert.equal(result.header.length, expected);
        assert.equal(result.row.length, expected);
        near(start.firstData.left - result.firstData.left, result.scroll);
        near(result.header.at(-1).right, result.edge);
        result.header.forEach((cell, index) => {
          near(cell.left, start.header[index].left);
          near(cell.left, result.row[index].left);
          if (index) near(result.header[index - 1].right, cell.left);
        });
      }
    }

    assert.equal(await table.locator(".retest-history-column").count(), 0);
    assert.equal(await editor.isVisible(), true);
    await checkPinned(2);
    await page.locator('button[data-answer-view="side"]').click();
    assert.equal(await page.locator("#answer-panel-timeline").isVisible(), false);
    assert.equal(await editor.isVisible(), true);
    await page.locator('button[data-answer-view="table"]').click();
    await checkPinned(2);

    round = 2;
    f.db.prepare("UPDATE shared_publications SET round_no = ? WHERE id = ?").run(round, f.publication.id);
    await page.reload();
    await table.locator("th.retest-history-column").waitFor();
    assert.match(await table.locator("td.retest-history-column").first().innerText(), /Исправили форму[\s\S]*Ошибка осталась/);
    assert.equal(await pin("qa").getAttribute("aria-pressed"), "true");
    assert.equal(await pin("previousRetest").getAttribute("aria-pressed"), "true");
    assert.ok((await editor.boundingBox()).height >= 120);
    const editorWidth = (await editor.boundingBox()).width;
    assert.ok(editorWidth >= 215 && editorWidth <= 260, "Current work should leave room for checklist columns");
    const historyWidth = (await table.locator("th.retest-history-column").boundingBox()).width;
    assert.ok(historyWidth >= 240 && historyWidth <= 260);
    await checkPinned(3);

    await pin("previousRetest").click();
    assert.equal(await pin("previousRetest").getAttribute("aria-pressed"), "false");
    await checkPinned(2);
    assert.ok((await geometry(0)).history.left > (await geometry(1)).history.left + 100);
    await pin("previousRetest").click();
    await pin("qa").click();
    await checkPinned(2);
    await pin("previousRetest").click();
    await checkPinned(1);
    await pin("previousRetest").click();
    await pin("qa").click();
    await checkPinned(3);

    await pin("point").click();
    await checkPinned(3);
    await pin("point").click();

    await page.setViewportSize({ width: 2400, height: 900 });
    const fitting = await geometry(0);
    assert.equal(fitting.max, 0);
    checkShadows(fitting);
    await page.setViewportSize({ width: 1440, height: 900 });

    const note = "Увеличенное поле сохраняет обычные ответы.\n" + "Дополнительная строка проверки.\n".repeat(12);
    const saved = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
    await editor.fill(note);
    await saved;
    assert.match((await f.read()).data.report.answers[0].comment, /Дополнительная строка проверки/);
    assert.ok((await editor.boundingBox()).height > 120);
    if (process.env.QA_REPORT_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.QA_REPORT_SCREENSHOT_DIR, { recursive: true });
      await geometry(0.45);
      await page.screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOT_DIR, "pinned-columns.png") });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await checkPinned(1);
    assert.equal(await pin("previousRetest").isDisabled(), true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await checkPinned(3);

    await page.locator('button[data-answer-view="side"]').click();
    assert.equal(await table.locator("th.retest-current-column").isVisible(), false);
    assert.match(await editor.innerText(), /Дополнительная строка проверки/);
    await pin("qa").click();
    const sidebar = await geometry(0.45);
    assert.equal(sidebar.firstPinned, -1);
    assert.ok(sidebar.scroll > 1.5);
    checkShadows(sidebar);
    await pin("qa").click();
    await page.locator('button[data-answer-view="table"]').click();
    await checkPinned(3);
    assert.deepEqual(errors, []);
    console.log("Retest table: first-round visibility, history, pinning, scroll shadows and comment saving passed.");
  } finally {
    await browser.close();
    for (const close of cleanup.reverse()) await close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
