const assert = require("node:assert/strict");
const test = require("node:test");
const browsers = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

const png = "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAwCAIAAABhdOiYAAAAv0lEQVR42u3bsQqCUACFYd9CHMIhEGxqanFsrN3HcO0Fau6RaxIRCaHrRb0f/IsgF/nhnHsWs7w44AcZBQQFElSdzughiKAIgi7NNQIEEZSsIB1EEEEBBcVpnK0wIag81j3fN4aPaybUp47O2bOg+7ubQ0hB3eMZB4J2KkjElDRB/wuyfewgEXPNE+Sat4OUtB0EOyjpiL1u7RzSveYJWp8gEVPSBNlBdpCI2UF2kB0kYkqaIDtooR0E/2oQtAAfsovV0JiwXRwAAAAASUVORK5CYII=";

async function assertFillsCell(field) {
  const bounds = await field.boundingBox();
  const cell = await field.locator("xpath=ancestor::td[1]").boundingBox();
  assert.ok(Math.abs(bounds.width - cell.width) < 2, "The comment fills the column width");
  assert.ok(Math.abs(bounds.y + bounds.height - cell.y - cell.height) < 2, "The comment reaches the bottom of the cell");
}

async function assertResizableColumns(page, names) {
  for (const name of names) {
    const handle = page.getByRole("separator", { name: `Изменить ширину столбца «${name}»`, exact: true });
    const column = page.getByRole("columnheader").filter({ has: handle });
    const width = (await column.boundingBox()).width;
    const grip = await handle.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 65, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.ok((await column.boundingBox()).width >= width + 64, `Drag to widen ${name}`);
    await handle.press("ArrowRight");
    assert.ok((await column.boundingBox()).width <= width + 56, `Use the keyboard to narrow ${name}`);
  }
}

async function assertTimelineOrder(page) {
  const developer = page.locator(".retest-event-developer .retest-event-comment:visible");
  const tester = page.locator(".retest-event-tester .retest-event-comment:visible");
  for (const [entry, parts] of [
    [developer, [["text", "Разработчик до файла"], ["file", "Ответ.txt"], ["text", "Разработчик после файла"]]],
    [tester, [["text", "До скриншота"], ["file", "Скриншот.png"], ["text", "Между вложениями"],
      ["file", "Лог.txt"], ["text", "После лога"]]],
  ]) {
    let previousBottom = -Infinity;
    for (const [kind, name] of parts) {
      const part = kind === "file" ? entry.getByRole("button", { name: `Открыть ${name}`, exact: true })
        : entry.getByText(name, { exact: true });
      await part.waitFor();
      const bounds = await part.boundingBox();
      assert.ok(bounds.y >= previousBottom - 1, `${name} follows the previous part of the comment`);
      previousBottom = bounds.y + bounds.height;
    }
  }
}

test("the stage menu reopens the comment editor with its saved text", async t => {
  const f = await fixture(t, { publisherIdentity: () => ({ id: "author" }) });
  const post = (action, body = {}) => f.json(`/${f.publication.id}/${action}`,
    { method: "POST", body, token: f.publication.replyToken });
  const point = { sectionId: "section", rowId: "row" };
  assert.equal((await post("answers", { ...point, status: "fixed", comment: "Ответ разработчика", revision: 0 })).status, 200);
  assert.equal((await post("close-corrections")).status, 200);
  const browser = await browsers.chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block" });
  await context.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
  const page = await context.newPage();
  const url = f.url(f.publication.replyToken);
  await page.goto(url);
  await chooseAnswerView(page, "table");

  async function undo(label, stage) {
    await page.locator("#workflow > summary").click();
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.locator("#workflow-dialog").getByRole("button", { name: label, exact: true }).click();
    await page.locator("#workflow-stage").filter({ hasText: stage }).waitFor();
  }
  await undo("Вернуться к доработке 1", "Доработка · 1");
  const developer = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });
  assert.match(await developer.textContent(), /Ответ разработчика/);
  const answer = page.waitForResponse(response => response.ok() && response.request().method() === "POST" && response.url().endsWith("/answers"));
  await developer.fill("Уточнённый ответ разработчика");
  await answer;
  for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action)).status, 200);
  assert.equal((await post("retest-result", { ...point, status: "НЕ ОК", comment: "Комментарий тестировщика", revision: 0 })).status, 200);
  assert.equal((await post("return-to-corrections", { revision: 1 })).status, 200);
  await page.reload();

  const archived = await context.newPage();
  await archived.addInitScript(id => {
    if (!sessionStorage.getItem("fixture-archive-opened")) {
      sessionStorage.setItem("fixture-archive-opened", "1");
      sessionStorage.setItem("qa-retest-view:" + id, "1");
    }
  }, f.publication.id);
  await archived.goto(url);
  await archived.locator("#workflow-stage").filter({ hasText: "Ретест · 1 · архив" }).waitFor();
  assert.ok(await archived.locator("#workflow-action").isHidden());
  await undo("Вернуться к ретесту 1", "Ретест · 1");
  await archived.bringToFront();
  await archived.evaluate(() => window.dispatchEvent(new Event("focus")));
  await archived.getByRole("button", { name: "Завершить ретест по всему отчёту", exact: true }).waitFor();

  const tester = page.getByRole("textbox", { name: "Комментарий ретеста пункта 1.1", exact: true });
  assert.match(await tester.textContent(), /Комментарий тестировщика/);
  const result = page.waitForResponse(response => response.ok() && response.url().endsWith("/retest-result"));
  await tester.fill("Уточнённый комментарий тестировщика");
  await result;
  const { data: { report } } = await f.read();
  assert.equal(report.answers[0].comment, "Уточнённый ответ разработчика");
  assert.equal(report.workflow.results[0].comment, "Уточнённый комментарий тестировщика");
  await page.getByRole("button", { name: "Завершить ретест по всему отчёту", exact: true }).click();
  await page.locator("#decision").getByRole("button", { name: "Открыть доработку 2", exact: true }).click();
  await page.locator("#workflow-stage").filter({ hasText: "Доработка · 2" }).waitFor();
});

for (const engine of (process.env.QA_REPORT_SELECT_BROWSERS || "chromium").split(",")) {
  test("a shared retest comment with an image stays editable in " + engine, { timeout: 30000 }, async t => {
    const f = await fixture(t, { publisherIdentity: () => ({ id: "author" }) });
    const post = (action, body = {}) => f.json(`/${f.publication.id}/${action}`,
      { method: "POST", body, token: f.publication.replyToken });
    const developerComment = Array.from({ length: 21 }, (_, i) => `Шаг доработки ${i + 1}`).join("\n");
    assert.equal((await post("answers", {
      sectionId: "section", rowId: "row", status: "fixed", comment: developerComment, revision: 0,
    })).status, 200);
    for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action)).status, 200);
    const stale = { id: "unused", sectionId: "section", rowId: "row", name: "image.png", type: "image/png", data: png };
    assert.equal((await post("retest-files", stale)).status, 200);

    const browser = await browsers[engine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const field = page.getByRole("textbox", { name: "Комментарий ретеста пункта 1.1", exact: true });
    const status = page.getByRole("combobox", { name: "Результат ретеста пункта 1.1", exact: true });
    const toolbar = page.getByRole("toolbar", { name: "Форматирование комментария" });
    const attachment = field.locator("[data-answer-attachment]");
    const thumbnails = page.locator(".retest-attachment-thumb:visible");
    const save = () => page.waitForResponse(response => response.url().endsWith("/retest-result") && response.ok());

    await page.goto(f.url(f.publication.replyToken));
    await chooseAnswerView(page, "table");
    assert.ok((await field.boundingBox()).height > 250, "A short comment fills the extra space beside a long history");
    await assertFillsCell(field);
    await field.click({ position: { x: 4, y: 4 } });
    const imageSaved = save();
    await field.evaluate((node, data) => {
      const clipboardData = new DataTransfer();
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      clipboardData.items.add(new File([bytes], "image.png", { type: "image/png" }));
      node.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, png);
    const { result } = await (await imageSaved).json();
    const id = await attachment.getAttribute("data-answer-attachment");
    assert.deepEqual(result.commentDocument, [{ tag: "attachment", id }]);
    assert.equal(result.comment, "");
    await thumbnails.first().waitFor();
    assert.equal(await thumbnails.count(), 1);

    const image = attachment.getByRole("button", { name: "Открыть image.png" }).locator("img");
    await image.evaluate(node => node.decode());
    await image.hover();
    const resizeImage = attachment.getByRole("slider", { name: "Ширина изображения" });
    const startWidth = (await image.boundingBox()).width;
    const grip = await resizeImage.boundingBox();
    const resized = save();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x - 75, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.up();
    const { result: resizedResult } = await (await resized).json();
    assert.ok((await image.boundingBox()).width < startWidth - 30);
    const resizedWidth = resizedResult.commentDocument[0].width;
    assert.ok(resizedWidth >= 25 && resizedWidth < 100);

    await status.click();
    await status.press("Escape");
    await toolbar.waitFor({ state: "hidden" });
    await field.click({ position: { x: 4, y: 4 } });
    const textSaved = save();
    await page.keyboard.insertText("Комментарий после скриншота");
    assert.equal((await (await textSaved).json()).result.comment, "Комментарий после скриншота");
    assert.equal(await attachment.count(), 1);

    await page.reload();
    await chooseAnswerView(page, "side");
    await field.getByText("Комментарий после скриншота").waitFor();
    assert.equal(await attachment.count(), 1);
    assert.equal(await attachment.getAttribute("data-width"), String(resizedWidth));
    assert.equal(await thumbnails.count(), 1);

    await chooseAnswerView(page, "table");
    await assertResizableColumns(page, ["История проверки", "Текущий ретест"]);

    await page.setViewportSize({ width: 860, height: 560 });
    const resize = page.getByRole("separator", { name: "Изменить высоту комментария к пункту 1.1", exact: true });
    assert.equal(await resize.isVisible(), false);
    const before = (await field.boundingBox()).height;
    const longCommentSaved = save();
    await field.fill(Array.from({ length: 60 }, (_, i) => `Строка комментария ${i + 1}`).join("\n"));
    await longCommentSaved;
    await toolbar.waitFor();
    const scrollport = page.getByRole("region", { name: "Чек-лист" });
    assert.ok((await field.boundingBox()).height > before + 300, "A long comment expands the row");
    assert.equal(await field.evaluate(node => node.scrollHeight <= node.clientHeight), true);
    await scrollport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const fieldBounds = await field.boundingBox();
    assert.ok(fieldBounds.y + fieldBounds.height < (await toolbar.boundingBox()).y, "The bottom edge must clear the formatting toolbar");
    await assertFillsCell(field);
    if (process.env.QA_REPORT_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.QA_REPORT_SCREENSHOTS}/retest-comment-${engine}.png` });
    }
    assert.deepEqual(errors, []);
  });

  test("moving an attachment keeps it in the original point until the destination has saved in " + engine, { timeout: 30000 }, async t => {
    const f = await fixture(t, {
      publisherIdentity: () => ({ id: "author" }),
      additionalRows: [{ id: "other", number: "1.2", status: "NOT_OK", cells: { check: { text: "Вторая проверка" } } }],
    });
    const post = async (action, body = {}) => {
      const result = await f.json(`/${f.publication.id}/${action}`, { method: "POST", body, token: f.publication.replyToken });
      assert.equal(result.status, 200, JSON.stringify(result.data));
    };
    const browser = await browsers[engine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, serviceWorkers: "block" });
    page.setDefaultTimeout(6000);
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));

    for (const phase of ["corrections", "retest"]) {
      const retest = phase === "retest";
      const path = retest ? "retest-files" : "answer-files";
      const savePath = retest ? "retest-result" : "answers";
      const id = phase + "-image";
      const prefix = retest ? "Комментарий ретеста пункта" : "Комментарий к пункту";
      const source = page.getByRole("textbox", { name: `${prefix} 1.1`, exact: true });
      const destination = page.getByRole("textbox", { name: `${prefix} 1.2`, exact: true });
      const openImage = source.getByRole("button", { name: "Открыть пример.png", exact: true });
      const image = openImage.locator("img");
      await post(path, { id, sectionId: "section", rowId: "row", name: "пример.png", type: "image/png", data: png });
      await post(savePath, { sectionId: "section", rowId: "row", revision: 0, status: retest ? "НЕ ОК" : "not_fixed", comment: "",
        commentDocument: [{ tag: "attachment", id, align: "right", width: 50 }] });
      if (!retest) await post("answers", { sectionId: "section", rowId: "other", revision: 0, status: "not_fixed", comment: "Другой пункт" });
      if (retest) await page.reload();
      else await page.goto(f.url(f.publication.replyToken));
      await chooseAnswerView(page, "table");
      await openImage.scrollIntoViewIfNeeded();
      await image.evaluate(node => node.decode());

      const destinationSaved = Promise.withResolvers();
      const releaseSave = Promise.withResolvers();
      const interceptSave = async route => {
        if (route.request().method() !== "POST" || route.request().postDataJSON().rowId !== "other") return route.continue();
        destinationSaved.resolve(route.request().postDataJSON());
        await releaseSave.promise;
        await route.continue();
      };
      await page.route(`**/${savePath}`, interceptSave);
      const removed = page.waitForResponse(response => response.request().method() === "DELETE" &&
        response.url().endsWith(`/${path}/${id}`) && response.ok());
      try {
        const { width, height } = await image.boundingBox();
        await image.dragTo(destination, {
          sourcePosition: { x: width - 8, y: height - 5 },
          targetPosition: { x: 16, y: 16 },
        });
        const { commentDocument } = await Promise.race([
          removed.then(() => { throw new Error("Source was deleted before the destination was saved"); }),
          destinationSaved.promise,
        ]);
        assert.equal(await source.locator("[data-answer-attachment]").count(), 1);
        assert.deepEqual(commentDocument.find(node => node.tag === "attachment"), {
          tag: "attachment", id: await destination.locator("[data-answer-attachment]").getAttribute("data-answer-attachment"), align: "right", width: 50,
        });
      } finally {
        releaseSave.resolve();
      }
      await removed;
      await source.locator("[data-answer-attachment]").waitFor({ state: "detached" });
      await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
      await page.unroute(`**/${savePath}`, interceptSave);
      await page.reload();
      await chooseAnswerView(page, "table");
      await destination.getByRole("button", { name: "Открыть пример.png", exact: true }).waitFor();
      assert.equal(await source.locator("[data-answer-attachment]").count(), 0);
      if (!retest) for (const action of ["close-corrections", "start-retest"]) await post(action);
    }
  });

  test("the developer can edit across the current correction column in " + engine, { timeout: 30000 }, async t => {
    const f = await fixture(t, { publisherIdentity: () => ({ id: "author" }) });
    const post = (action, body = {}) => f.json(`/${f.publication.id}/${action}`,
      { method: "POST", body, token: f.publication.replyToken });
    const point = { sectionId: "section", rowId: "row" };
    const paragraph = text => ({ tag: "p", children: [text] });
    const attachment = id => ({ tag: "attachment", id });
    assert.equal((await post("answer-files", { ...point, id: "developer-log", name: "Ответ.txt", type: "text/plain", data: "eA==" })).status, 200);
    assert.equal((await post("answers", {
      ...point, status: "not_fixed", revision: 0, comment: "Разработчик до файла\nРазработчик после файла",
      commentDocument: [paragraph("Разработчик до файла"), attachment("developer-log"), paragraph("Разработчик после файла")],
    })).status, 200);
    for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action)).status, 200);
    assert.equal((await post("retest-files", { ...point, id: "screenshot", name: "Скриншот.png", type: "image/png", data: png })).status, 200);
    assert.equal((await post("retest-files", { ...point, id: "tester-log", name: "Лог.txt", type: "text/plain", data: "eA==" })).status, 200);
    const previousComment = Array.from({ length: 18 }, (_, i) => `Замечание ${i + 1}`).join("\n");
    const retest = await post("retest-result", {
      ...point, status: "НЕ ОК", revision: 0,
      comment: `До скриншота\nМежду вложениями\nПосле лога\n${previousComment}`,
      commentDocument: [paragraph("До скриншота"), attachment("screenshot"),
        paragraph({ tag: "b", children: ["Между вложениями"] }), attachment("tester-log"),
        paragraph("После лога"), paragraph(previousComment)],
    });
    assert.equal(retest.status, 200);

    const browser = await browsers[engine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
    await page.goto(f.url(f.publication.replyToken));
    await chooseAnswerView(page, "table");
    await assertTimelineOrder(page);
    assert.equal((await post("return-to-corrections", { revision: retest.data.result.revision })).status, 200);
    await page.reload();
    await chooseAnswerView(page, "table");
    await assertTimelineOrder(page);
    const field = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });
    const status = page.getByRole("combobox", { name: "Статус ответа пункта 1.1", exact: true });
    const toolbar = page.getByRole("toolbar", { name: "Форматирование комментария" });
    const resize = page.getByRole("separator", { name: "Изменить высоту комментария к пункту 1.1", exact: true });
    await field.waitFor();
    assert.equal(await resize.isVisible(), false);
    assert.ok((await field.boundingBox()).height > 250, "An empty comment fills the available height beside the timeline");
    await assertFillsCell(field);
    assert.ok((await status.boundingBox()).y < (await field.boundingBox()).y);
    await assertResizableColumns(page, ["История проверки", "Ответ на замечание"]);
    await assertFillsCell(field);

    await field.click({ position: { x: 20, y: 160 } });
    await page.keyboard.insertText("Исправление можно описать здесь");
    assert.equal(await field.innerText(), "Исправление можно описать здесь");
    if (process.env.QA_REPORT_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.QA_REPORT_SCREENSHOTS}/correction-timeline-${engine}.png` });
    }
    const before = (await field.boundingBox()).height;
    const comment = Array.from({ length: 65 }, (_, i) => `Строка ответа ${i + 1}`).join("\n");
    await field.fill(comment);
    await toolbar.waitFor();
    assert.ok((await field.boundingBox()).height > before + 300, "A long developer comment expands the row");
    assert.equal(await field.evaluate(node => node.scrollHeight <= node.clientHeight), true);
    const scrollport = page.getByRole("region", { name: "Чек-лист" });
    await scrollport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const bounds = await field.boundingBox();
    assert.ok(bounds.y + bounds.height < (await toolbar.boundingBox()).y, "The bottom edge must clear the formatting toolbar");
    if (process.env.QA_REPORT_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.QA_REPORT_SCREENSHOTS}/correction-comment-${engine}.png` });
    }
    const saved = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
    await page.locator(".toolbar-identity h1").click();
    await saved;
    await page.reload();
    await field.waitFor();
    assert.match(await field.innerText(), /Строка ответа 65/u);
  });
}
