const assert = require("node:assert/strict");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGAAAAAwCAIAAABhdOiYAAAAv0lEQVR42u3bsQqCUACFYd9CHMIhEGxqanFsrN3HcO0Fau6RaxIRCaHrRb0f/IsgF/nhnHsWs7w44AcZBQQFElSdzughiKAIgi7NNQIEEZSsIB1EEEEBBcVpnK0wIag81j3fN4aPaybUp47O2bOg+7ubQ0hB3eMZB4J2KkjElDRB/wuyfewgEXPNE+Sat4OUtB0EOyjpiL1u7RzSveYJWp8gEVPSBNlBdpCI2UF2kB0kYkqaIDtooR0E/2oQtAAfsovV0JiwXRwAAAAASUVORK5CYII=", "base64");
const image = name => ({ name, mimeType: "image/png", buffer: png });
const textFile = name => ({ name, mimeType: "text/plain", buffer: Buffer.from("Результат проверки") });
const cleanup = [];
const sent = Promise.withResolvers();
const release = Promise.withResolvers();
let browser;

async function main() {
  const f = await fixture({ after: fn => cleanup.push(fn) });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    serviceWorkers: "block", viewport: { width: 1280, height: 900 }, colorScheme: "dark", reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "synthetic-fixture-csrf" } }));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const uploads = [];
  await context.route("**/answer-files", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const { id, name } = route.request().postDataJSON();
    uploads.push(name);
    if (name !== "отмена.png") return route.continue();
    try {
      const response = await route.fetch();
      sent.resolve({ id, status: response.status() });
      await release.promise;
      await route.fulfill({ response });
    } catch (error) {
      sent.reject(error);
      await route.abort().catch(() => {});
    }
  });
  await page.goto(f.url(f.publication.replyToken));
  const field = page.getByRole("textbox", { name: "Комментарий к пункту 1.1", exact: true });
  const resize = page.getByRole("separator", { name: "Изменить высоту комментария к пункту 1.1", exact: true });
  await chooseAnswerView(page, "table");
  await resize.waitFor();
  await resize.press("End");
  await chooseAnswerView(page, "side");
  await resize.waitFor({ state: "hidden" });
  const panel = page.locator("#answer-panel-comment");
  assert.ok((await field.boundingBox()).height < 200);

  const picker = page.locator('.answer-comment-editor input[type="file"]');
  const pending = panel.locator("[data-answer-upload]");
  const saved = field.locator("[data-answer-attachment]");
  const remove = name => field.getByRole("button", { name: `Удалить ${name}`, exact: true });
  await field.fill("Комментарий к проверке");
  const uploadStarted = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/answer-files"));
  await picker.setInputFiles([image("отмена.png"), textFile("очередь.txt")]);
  await uploadStarted;
  const first = await sent.promise;
  assert.equal(first.status, 200);
  const tile = pending.filter({ has: page.getByRole("button", { name: "Удалить отмена.png", exact: true }) }).locator(".answer-upload-preview");
  await tile.locator("img").waitFor();
  const bounds = await tile.boundingBox();
  const spinner = await tile.locator(".shared-spinner").boundingBox();
  const cross = await remove("отмена.png").boundingBox();
  assert.ok(bounds.width > 150 && bounds.width <= 520);
  assert.ok(Math.abs(spinner.x + spinner.width / 2 - bounds.x - bounds.width / 2) <= 1);
  assert.ok(Math.abs(spinner.y + spinner.height / 2 - bounds.y - bounds.height / 2) <= 1);
  assert.ok(cross.x > bounds.x + bounds.width / 2 && cross.y < bounds.y + 10);
  assert.equal(await pending.locator(".file-type-badge").textContent(), "TXT");
  await remove("очередь.txt").click();
  await remove("отмена.png").click();
  assert.equal(await pending.count(), 0);
  assert.equal(await saved.count(), 0);
  const discarded = page.waitForResponse(response =>
    response.request().method() === "DELETE" && response.url().endsWith("/" + first.id) && response.ok());
  release.resolve();
  await discarded;
  assert.deepEqual(uploads, ["отмена.png"]);
  assert.deepEqual((await f.read()).data.report.answerFiles, []);

  await chooseAnswerView(page, "table");
  await picker.setInputFiles([image("проверка.png"), textFile("результат.txt")]);
  const openImage = field.getByRole("button", { name: "Открыть проверка.png", exact: true });
  await openImage.locator("img").evaluate(img => img.decode());
  const { width, height } = await openImage.boundingBox();
  assert.ok(width > 150 && width <= 520);
  assert.ok(Math.abs(width / 2 - height) <= 1);
  const imageCard = saved.filter({ has: page.getByRole("button", { name: "Открыть проверка.png", exact: true }) });
  assert.equal(await imageCard.getByRole("button").count(), 4);
  assert.equal(await imageCard.getByRole("slider").count(), 1);
  await openImage.click();
  const viewer = page.getByRole("dialog", { name: "Просмотр изображения" });
  await viewer.waitFor();
  assert.equal((await viewer.boundingBox()).width, 1280);
  await viewer.locator("img").waitFor();
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "hidden" });
  await openImage.waitFor();
  assert.equal(await openImage.evaluate(node => document.activeElement === node), true);
  await imageCard.getByRole("button", { name: "Копировать изображение" }).click();
  await imageCard.getByText("Изображение скопировано.").waitFor();
  assert.ok(await page.evaluate(async () => (await navigator.clipboard.read())[0].types.includes("image/png")));
  const openFile = field.getByRole("button", { name: "Открыть результат.txt", exact: true });
  await openFile.waitFor();
  assert.equal(await openFile.locator(".file-type-badge").textContent(), "TXT");
  assert.equal((await openFile.boundingBox()).height, 58);
  assert.equal((await openFile.locator(".file-type-badge").boundingBox()).height, 40);
  if (process.env.QA_REPORT_ATTACHMENT_SCREENSHOT) {
    await chooseAnswerView(page, "side");
    await page.mouse.move(0, 0);
    await panel.screenshot({ path: process.env.QA_REPORT_ATTACHMENT_SCREENSHOT });
    await chooseAnswerView(page, "table");
  }
  await openFile.hover();
  const fileCard = saved.filter({ has: page.getByRole("button", { name: "Открыть результат.txt", exact: true }) });
  await fileCard.getByRole("button", { name: "Копировать файл" }).click();
  await fileCard.getByText("Файл скопирован.").waitFor();
  const clipboardFile = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const template = document.createElement("template");
    template.innerHTML = await (await item.getType("text/html")).text();
    const { fileName, dataUrl } = template.content.querySelector(".cell-file").dataset;
    return { fileName, dataUrl };
  });
  assert.equal(clipboardFile.fileName, "результат.txt");
  assert.equal(clipboardFile.dataUrl, `data:text/plain;base64,${Buffer.from("Результат проверки").toString("base64")}`);
  await fileCard.getByRole("button", { name: "Ещё действия" }).click();
  const actions = page.getByRole("group", { name: "Действия с вложением" });
  await actions.getByRole("button", { name: "Просмотреть файл" }).click();
  const fileViewer = page.getByRole("dialog", { name: "результат.txt" });
  await fileViewer.getByText("Результат проверки").waitFor();
  await page.keyboard.press("Escape");
  await fileCard.getByRole("button", { name: "Ещё действия" }).click();
  const download = page.waitForEvent("download");
  await actions.getByRole("button", { name: "Скачать файл" }).click();
  assert.equal((await download).suggestedFilename(), "результат.txt");
  const deleted = page.waitForResponse(response =>
    response.request().method() === "DELETE" && response.url().includes("/answer-files/") && response.ok());
  await remove("результат.txt").click();
  await deleted;
  await remove("результат.txt").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  const report = (await f.read()).data.report;
  assert.deepEqual(report.answerFiles.map(file => file.name), ["проверка.png"]);
  const [answer] = report.answers;
  const [attachment] = report.answerFiles;
  const updated = await f.json(`/${f.publication.id}/answers`, {
    method: "POST", token: f.publication.replyToken,
    body: {
      sectionId: answer.sectionId, rowId: answer.rowId, revision: answer.revision, status: answer.status,
      comment: "Комментарий к проверке",
      commentDocument: ["Комментарий к проверке", { tag: "attachment", id: attachment.id, align: "right", width: 25 }],
    },
  });
  assert.equal(updated.status, 200);
  await page.reload();
  await chooseAnswerView(page, "table");
  await openImage.locator("img").evaluate(img => img.decode());
  assert.equal(await imageCard.getAttribute("data-width"), "25");
  assert.ok((await openImage.boundingBox()).width < width / 2);
  await chooseAnswerView(page, "side");
  let side = await openImage.boundingBox();
  assert.ok(Math.abs(side.width / 2 - side.height) <= 1);
  await imageCard.locator(".image-object").hover();
  await imageCard.getByRole("button", { name: "Ещё действия" }).click();
  let savedLayout = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
  await actions.getByRole("button", { name: "Выровнять по центру" }).click();
  assert.equal((await (await savedLayout).json()).answer.commentDocument.at(-1).align, "center");
  await imageCard.getByRole("button", { name: "Ещё действия" }).click();
  savedLayout = page.waitForResponse(response => response.url().endsWith("/answers") && response.ok());
  await actions.getByRole("button", { name: "По ширине ячейки" }).click();
  assert.equal((await (await savedLayout).json()).answer.commentDocument.at(-1).width, 100);
  await page.reload();
  await chooseAnswerView(page, "side");
  await openImage.locator("img").evaluate(img => img.decode());
  assert.equal(await imageCard.getAttribute("data-width"), "100");
  assert.equal(await imageCard.getAttribute("data-align"), "center");
  side = await openImage.boundingBox();
  assert.ok(side.width > 150);
  assert.match(await field.textContent(), /Комментарий к проверке/);
  const history = page.getByRole("dialog", { name: "История ответа", exact: true });
  await page.getByRole("button", { name: "История ответа", exact: true }).click();
  const historyImage = history.getByRole("button", { name: "Открыть проверка.png", exact: true }).first();
  await historyImage.locator(".answer-image-expand").waitFor();
  const historySize = await historyImage.boundingBox();
  assert.deepEqual([historySize.width, historySize.height], [144, 80]);
  await history.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 850 });
  await openImage.scrollIntoViewIfNeeded();
  await remove("проверка.png").waitFor();
  assert.ok((await openImage.boundingBox()).width < 390);
  assert.deepEqual(errors, []);
  console.log("Answer attachments: editor cards, compact history, queued and in-flight removal, fullscreen viewing, download and reload passed.");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  release.resolve();
  await browser?.close();
  for (const fn of cleanup.reverse()) await fn();
});
