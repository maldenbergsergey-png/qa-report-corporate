const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.QA_REPORT_PLAYWRIGHT || "playwright");

const root = path.resolve(__dirname, "..");
const origin = "http://qa-report.test";
const id = "a".repeat(32);
const sharedUrl = origin + "/shared-report/" + id + "#" + "A".repeat(43);
const mime = { ".css": "text/css", ".js": "text/javascript", ".html": "text/html" };
const columns = Array.from({ length: 6 }, (_, i) => ({ id: "c" + i, title: "Колонка " + i, label: "Колонка " + i }));
const sections = [0, 1, 2].map(i => ({
  id: "section-" + i,
  title: "Раздел " + (i + 1),
  columns,
  rows: Array.from({ length: 16 }, (_, row) => ({
    id: "row-" + row, number: `${i + 1}.${row + 1}`, status: "OK", cells: { c0: "Пункт " + (row + 1) },
  })),
}));
const report = { title: "Проверка разделов", environment: "STAGE", overallStatus: "OK", sections };
const published = { ...report, canReply: false, sections: sections.map(section => ({
  ...section,
  rows: section.rows.map(row => ({ ...row, cells: { c0: { text: row.cells.c0 } } })),
})) };
const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
const start = index.indexOf('<dialog class="qa-report-view report-preview"');
const end = index.indexOf('<div class="modal-backdrop publish-progress-backdrop"', start);
assert.ok(start >= 0 && end > start);
const preview = `<!doctype html><html data-theme="graphite"><meta charset="utf-8">
  ${["styles.css", "report-view.css", "status-palette.css", "ui-radius.css"].map(file => `<link rel="stylesheet" href="/${file}">`).join("")}
  ${["tracker-links.js", "file-preview.js", "shared-table-layout.js", "report-text-format.js", "report-view.js"].map(file => `<script defer src="/${file}"></script>`).join("")}
  <body>${index.slice(start, end)}</body></html>`;

async function verifySections(view) {
  const sections = view.locator(".report-section:not([hidden])");
  await sections.nth(2).waitFor();
  const boundaries = await sections.evaluateAll(nodes => nodes.map((section, index) => {
    const heading = section.querySelector("h2");
    return {
      gap: index > 0 ? heading.getBoundingClientRect().top - nodes[index - 1].getBoundingClientRect().bottom : null,
      radius: getComputedStyle(heading).borderTopLeftRadius,
      corner: getComputedStyle(heading, "::before").display,
    };
  }));
  assert.ok(parseFloat(boundaries[0].radius) > 0, "the first heading keeps its rounded corners");
  for (const { gap, radius, corner } of boundaries.slice(1)) {
    assert.ok(Math.abs(gap) < 1, `sections should meet without a gap, got ${gap}px`);
    assert.equal(radius, "0px");
    assert.equal(corner, "none");
  }

  await sections.nth(1).evaluate(section => {
    const scrollport = section.closest(".report-content");
    scrollport.scrollTop += section.getBoundingClientRect().top - scrollport.getBoundingClientRect().top + 24;
  });
  const sticky = sections.nth(1).locator("h2.is-stuck");
  await sticky.waitFor();
  assert.ok(await sticky.evaluate(heading => parseFloat(getComputedStyle(heading).borderTopLeftRadius) > 0),
    "the next heading regains its rounded corners when it becomes sticky");
}

async function main() {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 720 }, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    let workflow;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/preview-test") return route.fulfill({ contentType: "text/html", body: preview });
      if (url.pathname === "/api/shared-reports/" + id) return route.fulfill({ json: { report: { ...published, workflow } } });
      if (url.pathname === "/api/shared-reports/account") return route.fulfill({ json: {} });
      const file = url.pathname.startsWith("/shared-report/") ? "shared-report.html" : path.basename(url.pathname);
      const contentType = mime[path.extname(file)];
      const filename = path.join(root, file);
      if (contentType && fs.existsSync(filename)) return route.fulfill({ path: filename, contentType });
      return route.fulfill({ status: 404, body: "" });
    });

    await page.goto(origin + "/preview-test");
    await page.evaluate(report => QaReportView.createPreview(document.querySelector("#previewModal"), () => {}, node => node.textContent)(report), report);
    await verifySections(page.locator("#previewModal"));

    await page.goto(sharedUrl);
    await verifySections(page.locator("#report"));
    workflow = { round: 1, rounds: [1], phase: "corrections", required: [], results: [], history: [] };
    await page.reload();
    await verifySections(page.locator("#report[data-retest-table]"));
    console.log("Section boundaries and sticky headings passed in preview, shared report and retest.");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
