const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture } = require("./helpers/shared-report-server.cjs");

test("copies the retest that was just returned to corrections", async t => {
  const row = (id, number, status) => ({ id, number, status, cells: { check: { text: "Проверка " + number } } });
  const f = await fixture(t, {
    publisherIdentity: () => ({ id: "author" }),
    additionalRows: [
      row("passed", "1.2", "OK"),
      row("pending", "1.3", "НЕ ОК"),
      row("untouched", "1.4", "OK"),
    ],
  });
  const { id, replyToken } = f.publication;
  f.db.prepare("UPDATE shared_publications SET snapshot_json=json_set(snapshot_json,'$.environment',?,'$.overallStatus',?) WHERE id=?")
    .run("STAGE", "OK", id);
  let round = 1;
  const post = async (action, body = {}) => {
    const response = await fetch(f.origin + "/api/shared-reports/" + id + "/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + replyToken, "X-QA-Report-Round": String(round) },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.text());
  };
  const result = (rowId, status) => post("retest-result", { sectionId: "section", rowId, status, comment: "", revision: 0 });
  const start = async () => { await post("close-corrections"); await post("start-retest"); };
  const url = f.url(replyToken);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 }, serviceWorkers: "block", permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "fixture" } }));
  const menu = page.locator("#workflow > summary");
  const copy = page.getByRole("button", { name: "Скопировать комментарий ретеста", exact: true });
  const stage = label => page.locator("#workflow-stage").filter({ hasText: label }).waitFor();

  await page.goto(url);
  await stage("Доработка · 1");
  await menu.click();
  assert.equal(await copy.count(), 0);
  await start();
  await result("row", "НЕ ОК");
  await result("passed", "OK");
  await page.reload();
  await stage("Ретест · 1");
  await page.getByRole("button", { name: "Завершить ретест по всему отчёту" }).click();
  await page.getByRole("button", { name: "Открыть доработку 2", exact: true }).click();
  await stage("Доработка · 2");
  assert.equal(await page.locator("#report-count").textContent(), "2 из 4");
  await menu.click();
  await copy.click();
  await page.getByText("Комментарий ретеста скопирован.", { exact: true }).waitFor();

  const readText = () => page.evaluate(() => navigator.clipboard.readText());
  const expected = summary => [
    "*Проверено на STAGE*\n{color:#de350b}*РЕ-ТЕСТ — НЕ ОК*{color}",
    summary, "Пункты, требующие внимания, доступны по ссылке:\n[Открыть отчёт|" + url + "]",
  ].join("\n\n");
  assert.equal(await readText(), expected("Пункты: OK — 1 · НЕ ОК — 1 · НЕ ПРОВЕРЕНО — 1\n\nС замечаниями: 1.1"));
  const rich = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const html = await (await item.getType("text/html")).text();
    const document = new DOMParser().parseFromString(html, "text/html");
    return { title: document.querySelector("span strong").textContent, url: document.querySelector("a").href };
  });
  assert.deepEqual(rich, { title: "РЕ-ТЕСТ — НЕ ОК", url });

  round = 2;
  await start();
  await result("row", "OK");
  await result("pending", "ПОЧТИ ОК");
  await post("return-to-corrections", { revision: 2 });
  await page.reload();
  await stage("Доработка · 3");
  await page.evaluate(() => { navigator.clipboard.write = async () => { throw new Error("HTML unavailable"); }; });
  await menu.click();
  await copy.click();
  await page.getByText("Комментарий ретеста скопирован.", { exact: true }).waitFor();
  assert.equal(await readText(), expected("Пункты: OK — 1 · ПОЧТИ ОК — 1\n\nС замечаниями: 1.3"));
});
