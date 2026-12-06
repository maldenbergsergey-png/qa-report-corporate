const assert = require("node:assert/strict");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR4sAAAAASUVORK5CYII=", "base64");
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

  const picker = panel.locator('input[type="file"]');
  const pending = panel.locator("[data-answer-upload]");
  const saved = panel.locator("[data-answer-attachment]");
  const remove = name => panel.getByRole("button", { name: `Удалить ${name}`, exact: true });
  await field.fill("Комментарий к проверке");
  const uploadStarted = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/answer-files"));
  await picker.setInputFiles([image("отмена.png"), textFile("очередь.txt")]);
  await uploadStarted;
  const first = await sent.promise;
  assert.equal(first.status, 200);
  const tile = pending.filter({ hasText: "отмена.png" }).locator(".answer-upload-preview");
  await tile.locator("img").waitFor();
  const bounds = await tile.boundingBox();
  const spinner = await tile.locator(".shared-spinner").boundingBox();
  const cross = await remove("отмена.png").boundingBox();
  assert.ok(bounds.width <= 150 && bounds.height <= 90);
  assert.ok(Math.abs(spinner.x + spinner.width / 2 - bounds.x - bounds.width / 2) <= 1);
  assert.ok(Math.abs(spinner.y + spinner.height / 2 - bounds.y - bounds.height / 2) <= 1);
  assert.ok(cross.x > bounds.x + bounds.width / 2 && cross.y < bounds.y + 10);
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

  await picker.setInputFiles([image("проверка.png"), textFile("результат.txt")]);
  const openImage = panel.getByRole("button", { name: "Открыть проверка.png", exact: true });
  await openImage.locator(".answer-image-expand").waitFor();
  assert.equal(await panel.locator(".answer-image-resize:visible").count(), 0);
  await openImage.click();
  const viewer = page.getByRole("dialog", { name: "Просмотр изображения" });
  await viewer.waitFor();
  assert.equal((await viewer.boundingBox()).width, 1280);
  await viewer.locator("img").waitFor();
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "hidden" });
  await openImage.waitFor();
  assert.equal(await openImage.evaluate(node => document.activeElement === node), true);
  await panel.getByRole("button", { name: "Скачать проверка.png", exact: true }).waitFor();
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать результат.txt", exact: true }).click();
  assert.equal((await download).suggestedFilename(), "результат.txt");
  const deleted = page.waitForResponse(response =>
    response.request().method() === "DELETE" && response.url().includes("/answer-files/") && response.ok());
  await remove("результат.txt").click();
  await deleted;
  await remove("результат.txt").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector("#saveState").dataset.state === "saved");
  await page.reload();
  await chooseAnswerView(page, "side");
  await openImage.locator(".answer-image-expand").waitFor();
  assert.match(await field.textContent(), /Комментарий к проверке/);
  assert.deepEqual((await f.read()).data.report.answerFiles.map(file => file.name), ["проверка.png"]);
  assert.deepEqual(errors, []);
  if (process.env.QA_REPORT_ATTACHMENT_SCREENSHOT) {
    await panel.screenshot({ path: process.env.QA_REPORT_ATTACHMENT_SCREENSHOT });
  }
  await page.setViewportSize({ width: 390, height: 850 });
  await openImage.scrollIntoViewIfNeeded();
  await remove("проверка.png").waitFor();
  assert.ok((await openImage.boundingBox()).width <= 150);
  console.log("Answer attachments: compact cards, queued and in-flight removal, fullscreen viewing, download and reload passed.");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  release.resolve();
  await browser?.close();
  for (const fn of cleanup.reverse()) await fn();
});
