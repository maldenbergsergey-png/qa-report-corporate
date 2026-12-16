const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");
const { fixture, chooseAnswerView } = require("./helpers/shared-report-server.cjs");
const { assertRoundedReportCorners, assertGlassShowsContent, assertSoftDetailsEdges, assertOverviewBackground } = require('./helpers/report-corners.cjs');
const { assertHeaderGlass, assertSoftHeaderEdges } = require('./helpers/report-header-glass.cjs');

const cleanup = [];
let browser;
async function assertMenuAboveDetails(page, item, menu) {
  const result = await page.evaluate(({ item, menu }) => {
    const control = document.querySelector(item).getBoundingClientRect();
    const details = document.querySelector('#report-overview').getBoundingClientRect();
    const left = Math.max(control.left, details.left), right = Math.min(control.right, details.right);
    const top = Math.max(control.top, details.top), bottom = Math.min(control.bottom, details.bottom);
    if (right <= left || bottom <= top) return { intersects: false, control: control.toJSON(), details: details.toJSON() };
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return { intersects: true, front: Boolean(hit?.closest(menu)), hit: hit?.outerHTML.slice(0, 200) };
  }, { item, menu });
  assert.equal(result.intersects, true, JSON.stringify(result));
  assert.equal(result.front, true, JSON.stringify(result));
}
async function checkViewportScroll(page) {
  const content = page.locator(".report-content");
  const toolbar = page.locator("#report > .toolbar");
  const toolbarTop = (await toolbar.boundingBox()).y;
  assert.ok(toolbarTop >= 0);
  await content.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  const layout = await content.evaluate(el => {
    const page = document.scrollingElement;
    const panel = document.getElementById("answer-panel");
    const footer = document.querySelector(".policy-footer");
    return { contentScroll: el.scrollTop, contentBottom: el.getBoundingClientRect().bottom,
      panelBottom: panel.getBoundingClientRect().bottom,
      pageScroll: page.scrollTop, pageHeight: page.clientHeight, pageScrollHeight: page.scrollHeight,
      availableBottom: footer?.getBoundingClientRect().top ?? page.clientHeight };
  });
  assert.ok(layout.contentScroll > 0, JSON.stringify(layout));
  assert.equal(layout.pageScroll, 0, JSON.stringify(layout));
  assert.equal(layout.pageScrollHeight, layout.pageHeight, JSON.stringify(layout));
  assert.equal((await toolbar.boundingBox()).y, toolbarTop);
  assert.ok(Math.max(layout.contentBottom, layout.panelBottom) <= layout.availableBottom, JSON.stringify(layout));
}

async function checkFilteredLayout(page, f) {
  const columns = [{ id: "check", label: "Проверка" }];
  const { data: { publication } } = await f.json("", { method: "POST", body: {
    publishKey: randomBytes(32).toString("base64url"), files: [],
    snapshot: { title: "Скрытый первый раздел", issueUrl: "https://jira.example/browse/QA-123",
      environment: "DEV", overallStatus: "ТРЕБУЕТ УТОЧНЕНИЯ", defaultStatuses: ["ТРЕБУЕТ УТОЧНЕНИЯ"],
      sections: [
        { id: "first", title: "Скрытый раздел", columns,
          rows: [{ id: "ok", status: "OK", cells: { check: { text: "Проверено" } } }] },
        { id: "second", title: "Раздел с вопросом", columns,
          rows: [{ id: "query", status: "ТРЕБУЕТ УТОЧНЕНИЯ", cells: { check: { text: "Вопрос" } } }] },
      ] },
  } });
  f.db.prepare("UPDATE shared_publications SET author_id=? WHERE id=?").run("fixture-author", publication.id);
  await page.setViewportSize({ width: 1550, height: 900 });
  await page.goto(`${f.origin}/shared-report/${publication.id}#${publication.replyToken}`);
  await page.locator("#workflow-action").waitFor();
  await chooseAnswerView(page, "side");
  await page.locator("#answer-panel").waitFor();
  await page.locator("#report-overview").waitFor();
  assert.equal(await page.locator(".report-section").first().isVisible(), false);
  const layout = await page.evaluate(() => {
    const content = document.querySelector(".report-content");
    const heading = document.querySelector(".report-section:not([hidden]) > h2");
    const badge = document.querySelector(".metadata-result .report-tag");
    const range = document.createRange();
    range.selectNodeContents(badge);
    const lines = Array.from(range.getClientRects());
    const word = document.createRange();
    const text = badge.firstChild;
    word.setStart(text, text.length - "УТОЧНЕНИЯ".length);
    word.setEnd(text, text.length);
    return { gap: heading.getBoundingClientRect().top - content.getBoundingClientRect().top,
      alignment: getComputedStyle(badge).textAlign, lines: lines.length, wordLines: word.getClientRects().length,
      overflow: badge.scrollWidth - badge.clientWidth };
  });
  assert.ok(Math.abs(layout.gap) <= 1, JSON.stringify(layout));
  assert.equal(layout.alignment, "center");
  assert.ok(layout.lines <= 2 && layout.wordLines === 1 && layout.overflow === 0, JSON.stringify(layout));
}

async function main() {
  const f = await fixture({ after: fn => cleanup.push(fn) });
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: `row-${i}`, number: `1.${i + 1}`, status: i % 2 ? "OK" : "NOT_OK",
    cells: { check: { text: `Проверка ${i + 1}` } },
  }));
  const { data } = await f.json("", { method: "POST", body: {
    publishKey: randomBytes(32).toString("base64url"), files: [],
    snapshot: { title: "Полное название отчёта", issueUrl: "https://jira.example/browse/QA-123",
      environment: "DEV", intro: { text: "Описание проверки\nНесколько строк контекста\nДополнительные сведения\nУсловия проверки" },
      sections: [{ id: "section", title: "Проверки",
        columns: [{ id: "check", label: "Проверка" }], rows },
      { id: "section-2", title: "Следующий раздел с длинным названием для проверки переноса заголовка",
        columns: [{ id: "check", label: "Проверка" }], rows }] },
  } });
  f.db.prepare("UPDATE shared_publications SET ready_at = ?, author_id = ? WHERE id = ?")
    .run(new Date().toISOString(), "fixture-author", data.publication.id);
  const url = `${f.origin}/shared-report/${data.publication.id}#${data.publication.replyToken}`;
  browser = await chromium.launch({ headless: true });
  // Pixel probes need temporary styles and screenshot decoding; run again with the real corporate CSP.
  const visualProbes = !process.env.QA_REPORT_REAL_CSP;
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, serviceWorkers: "block", bypassCSP: visualProbes });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  await page.locator("#report").waitFor();
  assert.equal(await page.locator("#report-title").textContent(), "QA-123");
  assert.equal(await page.locator("#report-title").getAttribute("title"), "Полное название отчёта");
  assert.equal(await page.locator("#report-order-value").textContent(), "Как в отчёте");
  assert.equal(await page.locator("#workflow-stage").textContent(), "Доработка · 1");
  assert.equal(await page.locator("#workflow-action").textContent(), "Передать на проверку");
  const history = page.locator("#workflow");
  const historyTrigger = history.locator(":scope > summary");
  await historyTrigger.click();
  await page.locator("#workflow-info").click();
  assert.notEqual(await history.getAttribute("open"), null, "Clicking inside keeps history open");
  await page.locator("#report-title").click();
  assert.equal(await history.getAttribute("open"), null, "Clicking outside closes history");
  await historyTrigger.click();
  await historyTrigger.press("Escape");
  assert.equal(await history.getAttribute("open"), null, "Escape closes history");
  assert.equal(await historyTrigger.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator(".answer-view-control > span").textContent(), "Ответы:");
  const themeToggle = page.locator("#shared-theme-toggle");
  assert.equal(await themeToggle.evaluate(el => el.closest(".toolbar-brand")?.contains(document.getElementById("saveState"))), true);
  const alignment = await page.evaluate(() => {
    const toolbar = document.querySelector("#report > .toolbar").getBoundingClientRect();
    const overview = document.querySelector("#report-overview").getBoundingClientRect();
    const workflow = document.querySelector("#workflow-controls").getBoundingClientRect();
    const ai = document.querySelector("#shared-mcp-open").getBoundingClientRect();
    return { toolbarLeft: toolbar.left, overviewLeft: overview.left, toolbarRight: toolbar.right,
      overviewRight: overview.right, workflowRight: workflow.right, aiLeft: ai.left };
  });
  assert.ok(Math.abs(alignment.toolbarLeft - alignment.overviewLeft) < 1, JSON.stringify(alignment));
  assert.ok(Math.abs(alignment.toolbarRight - alignment.overviewRight) < 1, JSON.stringify(alignment));
  assert.ok(alignment.aiLeft >= alignment.workflowRight, JSON.stringify(alignment));
  await chooseAnswerView(page, 'table');
  await assertOverviewBackground(page.locator('#report-overview'));
  await page.locator('#report-overview-pin').click();
  await page.locator('#shared-theme-toggle').click();
  await assertMenuAboveDetails(page, '#shared-theme-menu [data-report-theme="light"]', '#shared-theme-menu');
  await page.locator('#shared-theme-menu [data-report-theme="light"]').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.locator('.report-content').evaluate(async frame => {
    frame.scrollTop = 400;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  if (visualProbes) {
    await assertRoundedReportCorners(page, '#report');
    await assertGlassShowsContent(page, '#report', '#report-overview');
    await assertSoftDetailsEdges(page, '#report', '#report-overview');
    await assertHeaderGlass(page, '#report');
    await assertSoftHeaderEdges(page, '#report');
  }
  if (process.env.QA_REPORT_DEBUG_SCROLL) await page.screenshot({ path: '/private/tmp/qa-shared-light.png' });
  await page.locator('#shared-theme-toggle').click();
  await page.locator('#shared-theme-menu [data-report-theme="graphite"]').click();
  await page.locator('#report-filter > summary').click();
  await assertMenuAboveDetails(page, '#report-filter-reset', '#report-filter');
  await page.locator('#report-filter > summary').click();
  await historyTrigger.click();
  await assertMenuAboveDetails(page, '#workflow-menu-title', '#workflow');
  await page.locator('#report-title').click();
  await page.locator('#report-overview-pin').click();
  await chooseAnswerView(page, "side");
  const sideAligned = await page.locator(".answer-view-options").evaluate(async strip => {
    await Promise.all(strip.getAnimations({ subtree: true }).map(animation => animation.finished));
    const selection = getComputedStyle(strip, "::before");
    const side = strip.querySelector('[data-answer-view="side"]');
    return Math.abs(parseFloat(selection.left) + 3 - side.offsetLeft) < 1 &&
      Math.abs(parseFloat(selection.width) - side.offsetWidth) < 1;
  });
  assert.ok(sideAligned);
  const spacing = await page.evaluate(() => {
    const bounds = selector => document.querySelector(selector).getBoundingClientRect();
    const toolbar = bounds('#report > .toolbar'), overview = bounds('#report-overview');
    const panel = bounds('#answer-panel'), table = bounds('.report-scroll-frame');
    return { top: overview.top - toolbar.bottom, vertical: table.top - overview.bottom,
      horizontal: panel.left - overview.right, panelTop: panel.top - overview.top };
  });
  assert.ok(Math.abs(spacing.panelTop) < 1, JSON.stringify(spacing));
  assert.ok(Math.abs(spacing.top - spacing.vertical) < 1 && Math.abs(spacing.top - spacing.horizontal) < 1, JSON.stringify(spacing));
  await page.locator("#report-overview-pin").click();
  await page.locator(".report-content").evaluate(el => { el.scrollTop = 400; });
  assert.equal(await page.locator("#report-overview").isVisible(), true);
  const pinned = await page.evaluate(() => {
    const overview = document.querySelector('#report-overview');
    const viewport = document.querySelector('.report-content').getBoundingClientRect();
    const details = overview.getBoundingClientRect();
    const titleNode = document.querySelector('.report-section > h2');
    const title = titleNode.getBoundingClientRect();
    const head = document.querySelector('.report-table thead').getBoundingClientRect();
    const panel = document.querySelector('#answer-panel').getBoundingClientRect();
    const documentArea = document.querySelector('#report .report-document');
    const gapMask = getComputedStyle(documentArea, '::before');
    return { viewportTop: viewport.top, detailsTop: details.top, detailsBottom: details.bottom,
      titleTop: title.top, titleBottom: title.bottom, headTop: head.top, panelTop: panel.top,
      blur: getComputedStyle(overview).backdropFilter,
      leftRadius: getComputedStyle(titleNode).borderTopLeftRadius, rightRadius: getComputedStyle(titleNode).borderTopRightRadius,
      maskBottom: documentArea.getBoundingClientRect().top + parseFloat(gapMask.top) + parseFloat(gapMask.height) };
  });
  assert.ok(pinned.viewportTop < pinned.detailsBottom, JSON.stringify(pinned));
  assert.ok(pinned.headTop >= pinned.detailsBottom, JSON.stringify(pinned));
  assert.ok(pinned.titleTop >= pinned.detailsBottom && Math.abs(pinned.headTop - pinned.titleBottom) < 2, JSON.stringify(pinned));
  assert.ok(pinned.maskBottom >= pinned.titleTop, JSON.stringify(pinned));
  assert.ok(Math.abs(pinned.panelTop - pinned.detailsTop) < 1, JSON.stringify(pinned));
  assert.match(pinned.blur, /blur\(/);
  assert.equal(pinned.leftRadius, '12px');
  assert.equal(pinned.rightRadius, '12px');
  if (visualProbes) {
    await assertRoundedReportCorners(page, '#report');
    await assertHeaderGlass(page, '#report');
    await assertGlassShowsContent(page, '#report', '#report-overview');
    await assertSoftDetailsEdges(page, '#report', '#report-overview');
  }
  if (process.env.QA_REPORT_DEBUG_SCROLL) await page.screenshot({ path: '/private/tmp/qa-shared-pinned.png' });
  await page.locator('.report-content').evaluate(async frame => {
    const section = frame.querySelector('.report-section');
    const title = section.querySelector('h2').getBoundingClientRect();
    const head = section.querySelector('thead').getBoundingClientRect();
    frame.scrollTop += section.getBoundingClientRect().bottom - (title.bottom + head.height / 2);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const boundary = await page.locator('.report-section').first().evaluate(section => ({
    titleBottom: section.querySelector('h2').getBoundingClientRect().bottom,
    headTop: section.querySelector('thead').getBoundingClientRect().top,
  }));
  assert.ok(boundary.headTop >= boundary.titleBottom - 2, JSON.stringify(boundary));
  await page.locator("#report-overview-pin").click();
  await page.locator(".report-content").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.locator("#report-overview").waitFor({ state: "hidden" });
  const positions = await page.evaluate(() => {
    const toolbar = document.querySelector("#report > .toolbar").getBoundingClientRect();
    const viewport = document.querySelector(".report-content").getBoundingClientRect();
    const panel = document.querySelector("#answer-panel").getBoundingClientRect();
    const section = [...document.querySelectorAll('.report-section')].at(-1);
    const title = section.querySelector('h2').getBoundingClientRect();
    const head = section.querySelector('thead').getBoundingClientRect();
    const root = document.querySelector('#report');
    const mask = getComputedStyle(root, '::before');
    const frame = document.querySelector('.report-scroll-frame').getBoundingClientRect();
    return { toolbarTop: toolbar.top, toolbarBottom: toolbar.bottom, viewportTop: viewport.top,
      panelTop: panel.top, titleTop: title.top, titleBottom: title.bottom, headTop: head.top,
      maskBottom: root.getBoundingClientRect().top + parseFloat(mask.height), frameRight: frame.right,
      toolbarRight: toolbar.right, titleRight: title.right,
      maskZ: Number(mask.zIndex),
      titleZ: Number(getComputedStyle(section.querySelector('h2')).zIndex) };
  });
  if (process.env.QA_REPORT_DEBUG_SCROLL) {
    console.log('Scroll geometry:', positions);
    await page.screenshot({ path: '/private/tmp/qa-shared-scroll.png' });
  }
  assert.ok(positions.viewportTop < positions.toolbarBottom, JSON.stringify(positions));
  assert.ok(positions.panelTop >= positions.toolbarBottom, JSON.stringify(positions));
  assert.ok(positions.headTop >= positions.toolbarBottom - 1, JSON.stringify(positions));
  assert.ok(positions.titleTop >= positions.toolbarBottom && Math.abs(positions.headTop - positions.titleBottom) < 2, JSON.stringify(positions));
  assert.ok(positions.maskBottom >= positions.titleTop, `The blur must cover the whole gap: ${JSON.stringify(positions)}`);
  assert.ok(positions.maskZ > positions.titleZ, JSON.stringify(positions));
  if (visualProbes) {
  const markerY = Math.ceil(positions.toolbarBottom + 1);
  const marker = await page.addStyleTag({ content: `#report .report-content::after { content: ''; position: fixed; top: ${markerY}px; left: 300px; width: 300px; height: 4px; background: white; z-index: 7; pointer-events: none; }` });
  const clip = { x: 300, y: markerY, width: 300, height: 4 };
  const masked = await page.screenshot({ clip });
  const disableMask = await page.addStyleTag({ content: '#report::before { visibility: hidden !important; }' });
  const exposed = await page.screenshot({ clip });
  assert.equal(masked.equals(exposed), false, 'The actual mask obscures high-contrast content in the gap');
  await marker.evaluate(el => el.remove());
  const emptyGap = await page.screenshot({ clip });
  assert.equal(exposed.equals(emptyGap), false, 'The marker is actually visible without the mask');
  await disableMask.evaluate(el => el.remove());
  }
  await chooseAnswerView(page, "table");
  assert.equal(await page.locator("button[data-answer-view=table]").getAttribute("aria-pressed"), "true");
  const answerSelection = await page.locator(".answer-view-options").evaluate(element => {
    const group = getComputedStyle(element);
    const selection = getComputedStyle(element, "::before");
    return {
      track: [group.borderTopWidth, group.borderTopLeftRadius],
      dialogRadius: group.getPropertyValue("--radius-dialog").trim(),
      selection: [selection.top, selection.bottom, group.paddingLeft, selection.borderTopWidth, selection.backgroundColor],
      buttonHeight: element.querySelector("button").offsetHeight,
    };
  });
  assert.deepEqual(answerSelection.track, ["1px", answerSelection.dialogRadius]);
  assert.deepEqual(answerSelection.selection, ["3px", "3px", "3px", "0px", "rgb(50, 56, 65)"]);
  assert.equal(answerSelection.buttonHeight, 34);
  if (process.env.QA_REPORT_SCREENSHOTS) await page.locator(".answer-view-control").screenshot({
    animations: "disabled", path: process.env.QA_REPORT_SCREENSHOTS + "/answer-layout.png",
  });
  const fullWidth = await page.evaluate(() => {
    const toolbar = document.querySelector('#report > .toolbar').getBoundingClientRect();
    const frame = document.querySelector('.report-scroll-frame').getBoundingClientRect();
    return { left: frame.left - toolbar.left, right: frame.right - toolbar.right,
      rightBorder: getComputedStyle(document.querySelector('.report-scroll-frame')).borderRightColor };
  });
  assert.ok(Math.abs(fullWidth.left) < 1 && Math.abs(fullWidth.right) < 1, JSON.stringify(fullWidth));
  if (visualProbes) {
  await assertRoundedReportCorners(page, '#report');
  const squareFrame = await page.addStyleTag({ content: '#report .report-scroll-frame { border-color: transparent var(--line) var(--line) !important; } #report .report-scroll-frame::before { display: none !important; }' });
  await assert.rejects(() => assertRoundedReportCorners(page, '#report'), /frame edge must not cross the rounded corner/);
  await squareFrame.evaluate(node => node.remove());
  }
  if (process.env.QA_REPORT_DEBUG_SCROLL) await page.screenshot({ path: '/private/tmp/qa-shared-full.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await themeToggle.press("Enter");
  const themeBounds = await page.evaluate(() => {
    const toggle = document.getElementById("shared-theme-toggle").getBoundingClientRect();
    const menu = document.getElementById("shared-theme-menu");
    return { offset: menu.offsetLeft, right: toggle.left + menu.offsetWidth };
  });
  assert.equal(themeBounds.offset, 0, JSON.stringify(themeBounds));
  assert.ok(themeBounds.right <= 390, JSON.stringify(themeBounds));
  await page.locator('#shared-theme-menu [aria-pressed="true"]').press("Escape");
  assert.equal(await themeToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await themeToggle.evaluate(el => el === document.activeElement), true);
  await page.locator("#report-toolbar-settings > summary").click();
  await historyTrigger.click();
  assert.notEqual(await history.getAttribute("open"), null);
  await page.locator("#report-title").click();
  assert.equal(await history.getAttribute("open"), null, "Clicking outside closes mobile history");
  await page.locator("#report-toolbar-settings > summary").click();
  await page.getByRole("button", { name: "Сортировка: Как в отчёте" }).click();
  await page.getByRole("menuitemradio", { name: "По статусу" }).click();
  assert.equal(await page.locator("#report-order-value").textContent(), "По статусу");
  await page.locator('#report-overview-toggle').click();
  await page.locator('#report-overview-pin').click();
  await page.locator('.report-content').evaluate(async frame => {
    frame.scrollTop = frame.scrollHeight - 400;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const narrow = await page.locator('.report-section').last().evaluate(section => {
    const title = section.querySelector('h2').getBoundingClientRect();
    const head = section.querySelector('thead').getBoundingClientRect();
    const details = document.querySelector('#report-overview').getBoundingClientRect();
    return { titleTop: title.top, titleHeight: title.height, titleBottom: title.bottom,
      headTop: head.top, detailsBottom: details.bottom };
  });
  assert.ok(narrow.titleHeight > 45, JSON.stringify(narrow));
  assert.ok(narrow.titleTop >= narrow.detailsBottom && Math.abs(narrow.headTop - narrow.titleBottom) < 2, JSON.stringify(narrow));
  if (visualProbes) await assertHeaderGlass(page, '#report');
  await checkViewportScroll(page);
  await chooseAnswerView(page, "side");
  await page.setViewportSize({ width: 700, height: 320 });
  await checkViewportScroll(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await checkViewportScroll(page);
  await checkFilteredLayout(page, f);
  assert.deepEqual(errors, []);
  console.log("Shared header: key, controls, pinning, scroll overlap and narrow layout passed.");
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  for (const fn of cleanup.reverse()) await fn();
});
