// Real sharing service, in-memory history and a disposable Chromium profile.
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");

const snapshot = {
  title: "Демо · Корзина", publicationKind: "remarks",
  sections: [{ id: "qa-remarks", title: "Замечания",
    columns: ["check", "details", "severity", "assignee", "context"].map(id => ({ id, label: id })),
    rows: ["Итог не учитывает доставку", "Сумма обновляется дважды", "Подсказка не видна"].map((text, i) => ({
      id: "rm-" + i, number: String(i + 1), status: i ? "Новое" : "На доработке",
      ...(i < 2 && { ref: "row:total" }),
      cells: { check: { text }, details: { text: "На экране подтверждения заказа проверьте стоимость доставки." },
        severity: { text: "Высокий" }, assignee: { text: "Команда оформления" },
        context: { text: i < 2 ? "Корзина / 1.1 · Итог заказа" : "" } },
    })),
  }],
  referenceSections: [{ id: "cart", title: "1. Корзина", columns: [{ id: "check", label: "Проверка" }],
    rows: [{ id: "total", number: "1.1", status: "НЕ ОК", cells: { check: { text: "Итог заказа" } } }] }],
};
async function main() {
  const cleanup = [];
  const f = await fixture({ after: fn => cleanup.push(fn) }, { publisherIdentity: () => ({ id: "author" }) });
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 820 } });
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    const publish = async snapshot => {
      const result = await f.json("", { method: "POST", body: { publishKey: randomBytes(32).toString("base64url"),
        reportId: "abcdef12", snapshot, files: [] } });
      assert.equal(result.status, 201, result.data.error || "Create shared report");
      return result.data.publication;
    };
    const open = async pub => {
      await page.goto(f.origin + "/shared-report/" + pub.id + "#" + pub.replyToken);
      await page.locator(".published-remark").first().waitFor();
    };
    const { referenceSections, ...only } = snapshot;
    await open(await publish(only));
    assert.equal(await page.locator(".publication-tabs").count(), 0);
    const pub = await publish(snapshot);
    await open(pub);
    const send = (action, body = {}) => f.json("/" + pub.id + "/" + action, { method: "POST", token: pub.replyToken, body });
    const read = async () => (await f.json("/" + pub.id, { token: pub.replyToken })).data.report;
    assert.equal(await page.locator(".published-remark").count(), 3);
    assert.equal(await page.locator(".retest-current-column .correction-status:visible").count(), 3);
    await page.locator(".published-remark .publication-jump").first().click();
    await page.locator(".reference-checklist").waitFor();
    assert.equal(await page.locator(".reference-checklist [contenteditable], .reference-checklist select").count(), 0);
    assert.equal(await page.locator(".published-remark:visible").count(), 0);
    await page.locator(".reference-checklist .publication-jump").click();
    await chooseAnswerView(page, "side");
    await page.locator(".published-remark h3").nth(1).click();
    assert.equal(await page.locator("#answer-panel-title").textContent(), "Замечание 2");
    for (const width of [375, 1300]) {
      await page.setViewportSize({ width, height: 820 });
      await chooseAnswerView(page, "table");
      await page.locator(".published-remark").first().waitFor();
      assert.ok(await page.locator(".report-content").evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector(".report-content").scrollTop = 0; });
      assert.ok((await page.locator(".publication-tabs").boundingBox()).y >= (await page.locator(".toolbar").boundingBox()).height);
      if (process.env.QA_REPORT_SCREENSHOTS) await page.screenshot({ path: process.env.QA_REPORT_SCREENSHOTS + "/remarks-" + width + ".png", animations: "disabled" });
    }
    const answer = { sectionId: "qa-remarks", rowId: "rm-1", status: "fixed", comment: "Исправлено", revision: 0 };
    assert.equal((await send("answers", { ...answer, sectionId: "cart", rowId: "total" })).status, 404);
    assert.equal((await send("answers", answer)).status, 200);
    const update = await f.json("/prepare", { method: "POST", body: { publishKey: randomBytes(32).toString("base64url"),
      reportId: "abcdef12", snapshot: { ...snapshot, sections: [{ ...snapshot.sections[0], rows: [...snapshot.sections[0].rows].reverse() }] },
      files: [], update: { id: pub.id, ownerToken: pub.ownerToken, round: 1 } } });
    assert.equal(update.status, 200);
    assert.equal((await read()).answers[0].rowId, "rm-1");
    for (const action of ["close-corrections", "start-retest"]) assert.equal((await send(action)).status, 200);
    const report = await read();
    assert.equal(report.workflow.editorPath, "/report/abcdef12");
    assert.equal(report.workflow.required.length, 3);
    assert.ok(report.workflow.required.every(([id]) => id === "qa-remarks"));
    assert.equal((await send("retest-result", { ...answer, sectionId: "cart", rowId: "total", status: "OK" })).status, 404);
    assert.equal((await send("retest-result", { ...answer, status: "OK" })).status, 200);
    await open(pub);
    assert.equal((await send("finish-retest", { revision: 1, outcome: "passed" })).status, 200);
    await open(pub);
    assert.deepEqual(errors, []);
    console.log("Remark list, reference checks, reply identity and retest OK");
  } catch (error) {
    console.error(errors);
    throw error;
  } finally {
    await browser.close();
    for (const fn of cleanup) await fn();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
