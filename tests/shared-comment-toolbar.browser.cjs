const browsers = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

for (const engine of (process.env.QA_REPORT_SELECT_BROWSERS || "chromium").split(",")) {
  test("shared comment toolbar in " + engine, { timeout: 45000 }, async t => {
    const f = await fixture(t, { publisherIdentity: () => ({ id: "author" }) });
    const browser = await browsers[engine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 }, serviceWorkers: "block", reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
    const toolbar = page.getByRole("toolbar", { name: "Форматирование комментария" });
    const style = toolbar.getByRole("combobox", { name: "Стиль текста" });
    const color = toolbar.getByRole("button", { name: "Цвет текста", exact: true });
    const palette = toolbar.getByRole("group", { name: "Палитра цветов текста" });
    const swatch = name => palette.getByRole("button", { name, exact: true });
    const menu = page.locator("#comment-format-options");
    const option = name => menu.getByRole("option", { name, exact: true });
    const button = name => toolbar.getByRole("button", { name, exact: true });
    const selection = () => page.evaluate(() => window.getSelection().toString());
    const selectText = locator => locator.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    const screenshot = async name => {
      const dir = process.env.QA_REPORT_SCREENSHOTS;
      if (!dir || engine !== "chromium") return;
      await fs.mkdir(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled" });
    };
    const url = f.url(f.publication.replyToken);
    await page.goto(url);
    const answer = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });
    await chooseAnswerView(page, "side");
    await answer.fill("Заголовок");
    await answer.press("End");
    await answer.press("Enter");
    await page.keyboard.insertText("Текст комментария");
    const body = answer.getByText("Текст комментария", { exact: true });
    await answer.press("ArrowUp");
    assert.equal(await toolbar.evaluate(node => getComputedStyle(node).position), "sticky");
    assert.equal(await color.locator("use").first().getAttribute("href"), "#shared-icon-format-baseline");

    for (const theme of ["light", "dark", "graphite"]) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await style.click();
      assert.equal(await style.getAttribute("aria-controls"), "comment-format-options");
      assert.equal(await style.locator(".ui-select-label").evaluate(node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await option("Обычный текст").getAttribute("aria-selected"), "true");
      assert.equal(await option("Обычный текст").evaluate(node => getComputedStyle(node.querySelector("svg")).visibility), "visible");
      assert.deepEqual(await menu.getByRole("option").allTextContents(), ["Обычный текст", "Заголовок 2", "Заголовок 3"]);
      await screenshot("style-" + theme);
      await style.press("Escape");
      await menu.waitFor({ state: "hidden" });
      assert.equal(await style.evaluate(node => node === document.activeElement), true);
    }

    await style.click();
    await option("Заголовок 2").click();
    assert.equal(await answer.locator("h2").textContent(), "Заголовок");
    assert.equal(await answer.evaluate(node => node === document.activeElement), true);
    await answer.press("Alt+F10");
    assert.equal(await style.evaluate(node => node === document.activeElement), true);
    await style.press("ArrowDown");
    assert.equal(await option("Заголовок 2").getAttribute("aria-selected"), "true");
    await style.press("End");
    await style.press("Enter");
    assert.equal(await answer.locator("h3").textContent(), "Заголовок");
    await button("Отменить").click();
    assert.equal(await answer.locator("h3").count(), 0, await answer.innerHTML());
    await button("Повторить").click();
    assert.equal(await answer.locator("h3").textContent(), "Заголовок");

    await body.click();
    await selectText(body);
    await color.click();
    assert.equal(await color.getAttribute("aria-expanded"), "true");
    assert.equal(await palette.getByRole("button").count(), 24);
    assert.equal(await palette.evaluate(node => getComputedStyle(node).display), "grid");
    const red = swatch("Красный");
    await red.hover();
    assert.deepEqual(await red.evaluate(node => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.outlineStyle];
    }), ["rgb(222, 53, 11)", "solid"]);
    await red.click();
    assert.equal(await selection(), "Текст комментария");
    assert.equal(await color.getAttribute("aria-expanded"), "false");
    await button("Жирный").click();
    await button("Курсив").click();
    await button("Подчёркнутый").click();
    await button("Зачёркнутый").click();
    assert.equal(await selection(), "Текст комментария");
    const savedAnswer = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
    await page.locator("#answer-panel-title").click();
    await savedAnswer;
    const { commentDocument } = (await f.read()).data.report.answers[0];
    for (const tag of ["h3", "b", "i", "u", "s"]) assert.match(JSON.stringify(commentDocument), new RegExp('"tag":"' + tag + '"'));
    assert.match(JSON.stringify(commentDocument), /"color":"#de350b"/);
    await page.reload();
    await chooseAnswerView(page, "table");
    assert.equal(await answer.locator("h3").textContent(), "Заголовок");
    await answer.locator("h3").click();
    assert.equal(await toolbar.evaluate(node => getComputedStyle(node).position), "absolute");
    await style.click();
    await screenshot("style-table");
    await option("Обычный текст").click();
    const paragraph = answer.locator("p").filter({ hasText: "Заголовок" });
    await paragraph.waitFor();
    await button("Маркированный список").click();
    assert.equal(await answer.locator("ul > li").textContent(), "Заголовок");
    await button("Нумерованный список").click();
    assert.equal(await answer.locator("ol > li").textContent(), "Заголовок");
    await button("Нумерованный список").click();
    await button("Вставить блок кода").click();
    assert.equal(await answer.locator("pre").textContent(), "Заголовок");
    await style.click();
    await option("Обычный текст").click();
    await selectText(paragraph);
    await button("Добавить или изменить ссылку").click();
    await toolbar.getByRole("textbox", { name: "Адрес ссылки" }).fill("https://example.test/");
    await button("Сохранить ссылку").click();
    assert.equal(await answer.getByRole("link", { name: "Заголовок" }).getAttribute("href"), "https://example.test/");
    const savedLink = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
    await chooseAnswerView(page, "side");
    await savedLink;

    for (const action of ["close-corrections", "start-retest"]) {
      const response = await f.json("/" + f.publication.id + "/" + action, { method: "POST", token: f.publication.replyToken, body: {} });
      assert.equal(response.status, 200, JSON.stringify(response.data));
    }
    await page.reload();
    const retest = page.getByRole("textbox", { name: "Комментарий ретеста пункта 1.1", exact: true });
    await chooseAnswerView(page, "table");
    await retest.fill("Повторная проверка");
    await style.click();
    await option("Заголовок 3").click();
    const savedRetest = page.waitForResponse(response => response.url().endsWith("/retest-result") && response.ok());
    await chooseAnswerView(page, "side");
    await savedRetest;
    await page.setViewportSize({ width: 390, height: 750 });
    await retest.locator("h3").click();
    await color.click();
    const bounds = await palette.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 750);
    assert.equal(await swatch("Белый").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)");
    await screenshot("color-narrow");
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden" });
    assert.equal(await color.evaluate(node => node === document.activeElement), true);
    await style.click();
    await option("Заголовок 2").click();
    await selectText(retest.locator("h2"));
    await color.press("Enter");
    await swatch("Белый").press("Enter");
    assert.equal(await selection(), "Повторная проверка");
    const savedNarrow = page.waitForResponse(response => response.url().endsWith("/retest-result") && response.ok());
    await page.locator("#answer-panel-title").click();
    await savedNarrow;
    await page.reload();
    await retest.locator("h2").waitFor();
    assert.equal(await retest.locator("h2").textContent(), "Повторная проверка");
    assert.equal(await retest.locator("h2 span").evaluate(node => getComputedStyle(node).color), "rgb(255, 255, 255)");
    assert.deepEqual(errors, []);
  });
}
