const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { start } = require("./fixtures/bug-wizard-preview.cjs");

async function main() {
  const browser = await chromium.launch();
  const { origin, server } = await start(path.resolve(__dirname, ".."));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());

    const publication = { id: "a".repeat(32), ownerToken: "o".repeat(43), replyToken: "r".repeat(43), createdAt: new Date().toISOString() };
    const destination = origin + "/shared-report/" + publication.id + "#" + publication.replyToken;
    let phase = "retest", author = false, outcome = "";
    const starts = [];
    let phaseResponse;
    const deferPhase = () => {
      let resolve;
      phaseResponse = new Promise(done => { resolve = done; });
      return resolve;
    };
    const failFirstLoad = deferPhase();
    await page.route("**/api/shared-reports/" + publication.id + "/author?*", async route => {
      const status = await phaseResponse;
      return route.fulfill({ status, json: status === 200
        ? { ok: true, phase, author, outcome, round: 3 } : { error: "Временная ошибка" } });
    });
    await page.route("**/api/shared-reports/" + publication.id + "/start-retest", route => {
      const request = route.request();
      starts.push([request.method(), request.headers()["x-qa-report-round"], request.headers().authorization]);
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/shared-report/" + publication.id, route => route.fulfill({ body: "Получен отчёт по ссылке" }));

    const trigger = page.locator("#editorRetestButton");
    const summary = page.locator(".retest-stage-summary");
    const menu = page.getByRole("menu", { name: "Действия текущего этапа" });
    const item = menu.getByRole("menuitem");
    const stage = label => page.getByRole("button", { name: "Этап " + label, exact: true }).waitFor();

    await page.goto(origin);
    await page.waitForSelector(".cell-editor");
    await summary.getByText("Тестирование").waitFor();
    await trigger.waitFor({ state: "hidden" });
    const installPublication = () => page.evaluate(link => {
      rememberSharedPublication(draft.reportId, link);
      refreshRetestEntries();
    }, publication);
    await installPublication();
    await summary.getByText("Загрузка…").waitFor();
    await trigger.waitFor({ state: "hidden" });
    failFirstLoad(503);
    await summary.getByText("Не удалось загрузить").waitFor();

    const finishRetry = deferPhase();
    await page.evaluate(() => refreshRetestEntries());
    await summary.getByText("Загрузка…").waitFor();
    finishRetry(200);
    await summary.getByText("На ретесте").waitFor();
    await trigger.waitFor({ state: "hidden" });
    const summaryBackground = await summary.evaluate(node => getComputedStyle(node).backgroundColor);
    await summary.hover();
    assert.equal(await summary.evaluate(node => getComputedStyle(node).backgroundColor), summaryBackground);
    assert.equal(await summary.evaluate(node => getComputedStyle(node).cursor), "auto");
    author = true;
    await page.evaluate(() => refreshRetestEntries());
    await stage("На ретесте");

    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await menu.waitFor({ state: "hidden" });
      await trigger.locator(".ui-icon").waitFor();
      await trigger.press("ArrowDown");
      await item.waitFor();
      assert.equal(await item.evaluate(node => node.textContent.replaceAll("\u00a0", " ")), "Продолжить ретест № 3");
      assert.equal(await item.evaluate(node => node === document.activeElement), true);
      assert.equal(await trigger.getAttribute("aria-expanded"), "true");
      assert.equal(await menu.evaluate(node => {
        const r = node.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }), true, "Menu fits at " + width + "px");
      await item.press("Escape");
      await menu.waitFor({ state: "hidden" });
      assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    for (const theme of ["light", "dark", "graphite"]) {
      await page.evaluate(value => applyTheme(value), theme);
      for (const id of ["editorRetestButton", "reportEnvironmentButton", "reportStatusButton", "checklistRunsButton"]) {
        const control = page.locator("#" + id);
        const background = () => control.evaluate(node => getComputedStyle(node).backgroundColor);
        await page.mouse.move(0, 0);
        const rest = await background();
        await control.hover();
        assert.notEqual(await background(), rest, theme + ": " + id + " responds to hover");
      }
      await page.mouse.move(0, 0);
      const colors = () => trigger.evaluate(button => [
        getComputedStyle(button).backgroundColor,
        getComputedStyle(button.querySelector(".retest-stage")).color,
      ]);
      const closed = await colors();
      await trigger.click();
      await item.waitFor();
      await page.mouse.move(0, 0);
      assert.deepEqual(await colors(), closed, theme + ": opening does not highlight the stage without hover");
      assert.equal(await trigger.locator(".ui-icon").evaluate(icon => getComputedStyle(icon).transform), "matrix(-1, 0, 0, -1, 0, 0)");
      await page.locator("#reportStatusButton").click();
      await menu.waitFor({ state: "hidden" });
      await page.getByRole("listbox", { name: "Итог проверки" }).waitFor();
    }

    await trigger.click();
    await page.locator("#publicationMenuButton").click();
    await menu.waitFor({ state: "hidden" });
    await trigger.click();
    await page.locator("#publicationMenu").waitFor({ state: "hidden" });
    await page.locator("#reportTitleButton").click();
    await menu.waitFor({ state: "hidden" });
    await page.locator("#reportTitleInput").press("Escape");

    for (const [nextPhase, label, action] of [
      ["retest", "На ретесте", "Продолжить ретест"],
      ["corrections", "На доработке", "Продолжить доработку"],
      ["ready", "Готов к ретесту", "Начать ретест"],
      ["finished", "Принято с замечаниями", "Открыть результаты ретеста"],
    ]) {
      phase = nextPhase;
      outcome = phase === "finished" ? "qualified" : "";
      await page.goto(origin);
      await page.waitForSelector(".cell-editor");
      await installPublication();
      await stage(label);
      await trigger.click();
      assert.equal(await item.evaluate(node => node.textContent.replaceAll("\u00a0", " ")), action + " № 3");
      await Promise.all([page.waitForURL(destination), item.click()]);
    }
    assert.deepEqual(starts, [["POST", "3", "Bearer " + publication.ownerToken]]);
    assert.deepEqual(errors, []);
    console.log("Checklist stage menu navigation, keyboard, compact layouts and author-only actions passed.");
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
