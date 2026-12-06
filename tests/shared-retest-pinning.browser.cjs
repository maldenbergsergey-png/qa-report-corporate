const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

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
    await page.locator("#report-toolbar-settings").waitFor({ state: "hidden" });
    const pin = name => table.locator(`thead button[data-pin-column="${name}"]`);
    const togglePin = async name => {
      if (!await pin(name).evaluate(button => {
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })) {
        await viewport.evaluate(node => { node.scrollLeft = node.scrollWidth; });
      }
      await pin(name).click();
    };
    const editor = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });

    function geometry(position) {
      return viewport.evaluate(async (element, position) => {
        element.scrollLeft = (element.scrollWidth - element.clientWidth) * position;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const bounds = node => {
          const { left, right, top, bottom, width } = node.getBoundingClientRect();
          return { left, right, top, bottom, width };
        };
        const header = element.querySelector("thead tr");
        const row = element.querySelector("tbody tr");
        const range = node => [...node.children].filter(cell => cell.hasAttribute("data-retest-pin-end")).map(bounds);
        const frame = element.querySelector(".table-frame");
        const shadow = side => {
          const node = frame.querySelector(".retest-scroll-shadow-" + side);
          const style = getComputedStyle(node);
          return {
            ...bounds(node),
            visible: style.backgroundImage.startsWith("linear-gradient(") && style.opacity === "1",
            gradient: style.backgroundImage,
          };
        };
        return {
          max: element.scrollWidth - element.clientWidth,
          scroll: element.scrollLeft,
          leftEdge: element.getBoundingClientRect().left + element.clientLeft,
          edge: element.getBoundingClientRect().left + element.clientLeft + element.clientWidth,
          firstData: bounds(header.cells[1]),
          header: range(header),
          row: range(row),
          firstPinned: [...header.cells].findIndex(cell => cell.hasAttribute("data-retest-pin-end")),
          leftShadow: shadow("start"),
          rightShadow: shadow("end"),
          frame: bounds(frame),
          pinnedPointWidth: header.cells[0].hasAttribute("data-retest-pin-start") ? bounds(header.cells[0]).width : 0,
          history: header.querySelector(".retest-history-column")
            ? bounds(header.querySelector(".retest-history-column")) : null,
        };
      }, position);
    }

    function near(a, b) { assert.ok(Math.abs(a - b) < 1.5, `${a} is not close to ${b}`); }
    function checkShadows(result) {
      assert.equal(result.rightShadow.visible, result.firstPinned !== -1 && result.max - result.scroll > 1.5);
      assert.equal(result.leftShadow.visible, result.scroll > 1.5);
      if (result.leftShadow.visible) near(result.leftShadow.left, result.leftEdge + result.pinnedPointWidth);
      if (result.rightShadow.visible) near(result.rightShadow.right, result.header[0].left);
      for (const shadow of [result.leftShadow, result.rightShadow].filter(shadow => shadow.visible)) {
        near(shadow.top, result.frame.top);
        near(shadow.bottom, result.frame.bottom);
        assert.equal(shadow.width, 8);
      }
      if (result.leftShadow.visible && result.rightShadow.visible) {
        assert.equal(result.leftShadow.gradient.replace("to right", "to left"), result.rightShadow.gradient);
      }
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
    const resize = page.getByRole("separator", { name: "Изменить высоту комментария к пункту 1.1", exact: true });
    const editorHeight = async () => (await editor.boundingBox()).height;
    const otherEditor = page.getByRole("textbox", { name: "Комментарий к пункту 1.2", exact: true });
    const initialHeight = await editorHeight();
    const otherHeight = (await otherEditor.boundingBox()).height;
    near(initialHeight, 80);
    assert.equal(await resize.getAttribute("aria-controls"), await editor.getAttribute("id"));

    await editor.focus();
    const grip = await resize.boundingBox();
    const field = await editor.boundingBox();
    near(grip.x + grip.width / 2, field.x + field.width / 2);
    near(grip.y + grip.height / 2, field.y + field.height);
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 72, { steps: 6 });
    await page.mouse.up();
    near(await editorHeight(), initialHeight + 72);
    const movedGrip = await resize.boundingBox();
    near(movedGrip.y, grip.y + 72);
    near((await otherEditor.boundingBox()).height, otherHeight);
    assert.equal(await editor.evaluate(node => node === document.activeElement), true);
    if (process.env.QA_REPORT_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.QA_REPORT_SCREENSHOT_DIR, { recursive: true });
      await table.locator("td.retest-current-column").first().screenshot({ path: path.join(process.env.QA_REPORT_SCREENSHOT_DIR, "comment-resized.png") });
    }
    await resize.press("ArrowUp");
    near(await editorHeight(), initialHeight + 56);
    assert.equal(await resize.getAttribute("aria-valuenow"), String(initialHeight + 56));

    await chooseAnswerView(page, "side");
    assert.equal(await page.locator("#answer-panel-timeline").isVisible(), false);
    assert.equal(await editor.isVisible(), true);
    assert.equal(await resize.isVisible(), false);
    await chooseAnswerView(page, "table");
    near(await editorHeight(), initialHeight + 56);
    await resize.press("Home");
    near(await editorHeight(), initialHeight);
    assert.equal((await f.read()).data.report.answers.length, 0, "Resizing does not save an answer");
    await checkPinned(2);

    round = 2;
    f.db.prepare("UPDATE shared_publications SET round_no = ? WHERE id = ?").run(round, f.publication.id);
    await page.reload();
    await table.locator("th.retest-history-column").waitFor();
    const history = table.locator("td.retest-history-column").first();
    assert.match(await history.innerText(), /Ошибка осталась[\s\S]*Исправили форму/);
    const sort = table.locator("th.retest-history-column .retest-history-sort");
    const sortOptions = page.locator("#retest-sort-options");
    await sort.click();
    await sortOptions.getByRole("option", { name: "Новые снизу" }).click();
    assert.match(await history.innerText(), /Исправили форму[\s\S]*Ошибка осталась/);
    await sort.click();
    await sortOptions.getByRole("option", { name: "Новые сверху" }).click();
    assert.equal(await pin("qa").getAttribute("aria-pressed"), "true");
    assert.equal(await pin("previousRetest").getAttribute("aria-pressed"), "true");
    assert.ok((await editor.boundingBox()).height >= 52);
    const editorWidth = (await editor.boundingBox()).width;
    assert.ok(editorWidth >= 215 && editorWidth <= 260, "Current work should leave room for checklist columns");
    const historyWidth = (await table.locator("th.retest-history-column").boundingBox()).width;
    assert.ok(historyWidth >= 240 && historyWidth <= 260);
    await checkPinned(3);

    for (const zoom of [1.1, 0.9, 1]) {
      const seam = await viewport.evaluate(async (element, zoom) => {
        document.documentElement.style.zoom = zoom === 1 ? "" : String(zoom);
        element.scrollLeft = (element.scrollWidth - element.clientWidth) * 0.45;
        element.scrollTop = 250;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const heading = element.querySelector(".report-section > h2");
        const header = element.querySelector("thead .retest-history-column");
        return { stuck: heading.classList.contains("is-stuck"), gap: header.getBoundingClientRect().top - heading.getBoundingClientRect().bottom };
      }, zoom);
      assert.ok(seam.stuck);
      assert.ok(Math.abs(seam.gap) < 0.5, `Zoom ${zoom}: ${seam.gap}px between the section title and the pinned header`);
    }
    await viewport.evaluate(element => { element.scrollTop = 0; });

    await togglePin("previousRetest");
    assert.equal(await pin("previousRetest").getAttribute("aria-pressed"), "false");
    await checkPinned(2);
    assert.ok((await geometry(0)).history.left > (await geometry(1)).history.left + 100);
    await togglePin("previousRetest");
    await togglePin("qa");
    await checkPinned(2);
    await togglePin("previousRetest");
    await checkPinned(1);
    await togglePin("previousRetest");
    await togglePin("qa");
    await checkPinned(3);

    await togglePin("point");
    await checkPinned(3);

    await geometry(0.45);
    // Sample before any scroll handler can run, while changing direction.
    const shadowOffsets = await viewport.evaluate(element => {
      const point = element.querySelector("thead [data-retest-pin-start]");
      const firstPinned = element.querySelector("thead [data-retest-pin-end]");
      const start = element.querySelector(".retest-scroll-shadow-start");
      const end = element.querySelector(".retest-scroll-shadow-end");
      return [0.7, 0.15, 0.8].map(position => {
        element.scrollLeft = (element.scrollWidth - element.clientWidth) * position;
        return [start.getBoundingClientRect().left - point.getBoundingClientRect().right,
          end.getBoundingClientRect().right - firstPinned.getBoundingClientRect().left];
      });
    });
    for (const offsets of shadowOffsets) offsets.forEach(offset => near(offset, 0));
    await togglePin("point");

    await page.setViewportSize({ width: 2400, height: 900 });
    const fitting = await geometry(0);
    assert.ok(fitting.max <= 1, `Expected the table to fit, but it overflows by ${fitting.max}px`);
    checkShadows(fitting);
    await page.setViewportSize({ width: 1440, height: 900 });

    const note = "Увеличенное поле сохраняет обычные ответы.\n" + "Дополнительная строка проверки.\n".repeat(12);
    const saved = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
    await editor.fill(note);
    assert.ok(await editorHeight() > 120, "A long comment grows naturally before resizing");
    await resize.press("Home");
    await saved;
    assert.ok(await editor.evaluate(node => node.scrollHeight > node.clientHeight), "A shortened field can scroll through the full comment");
    assert.match((await f.read()).data.report.answers[0].comment, /Дополнительная строка проверки/);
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

    await chooseAnswerView(page, "side");
    assert.equal(await table.locator("th.retest-current-column").isVisible(), false);
    assert.match(await editor.innerText(), /Дополнительная строка проверки/);
    await togglePin("qa");
    const sidebar = await geometry(0.45);
    assert.equal(sidebar.firstPinned, -1);
    assert.ok(sidebar.scroll > 1.5);
    checkShadows(sidebar);
    await togglePin("qa");
    await chooseAnswerView(page, "table");
    await checkPinned(3);
    assert.deepEqual(errors, []);
    console.log("Retest table: first-round visibility, history, pinning, scroll shadows, comment resizing and saving passed.");
  } finally {
    await browser.close();
    for (const close of cleanup.reverse()) await close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
