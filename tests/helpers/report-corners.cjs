const assert = require('node:assert/strict');

// Inspect rendered pixels: a radius property alone does not prove that the
// scroll frame, its border and the scrollbar leave the corners visible.
async function assertRoundedReportCorners(page, rootSelector) {
  await page.locator(`${rootSelector} .report-section > h2.is-stuck`).first().waitFor({ state: 'attached' });
  const geometry = await page.locator(rootSelector).evaluate(root => {
    const frame = root.querySelector('.report-scroll-frame').getBoundingClientRect();
    const title = root.querySelector('.report-section > h2.is-stuck')?.getBoundingClientRect();
    return title && { left: frame.left, right: frame.right, top: title.top };
  });
  assert.ok(geometry, 'A section title must be stuck while testing its corners');
  const png = await page.screenshot();
  const pixels = await page.evaluate(async ({ encoded, geometry }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${encoded}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    const context = canvas.getContext('2d'); context.drawImage(img, 0, 0);
    const pixel = (x, y) => [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3);
    const { left, right, top } = geometry;
    return {
      outsideLeft: pixel(left - 5, top + 4), outsideRight: pixel(right + 5, top + 4),
      edgeLeft: pixel(left, top + 2), edgeRight: pixel(right - 1, top + 2),
      cornerLeft: pixel(left + 2, top + 2), insideLeft: pixel(left + 2, top + 13),
      cornerRight: pixel(right - 3, top + 2), insideRight: pixel(right - 3, top + 13),
    };
  }, { encoded: png.toString('base64'), geometry });
  const distance = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0);
  for (const side of ['Left', 'Right']) {
    const outside = pixels[`outside${side}`], corner = pixels[`corner${side}`], inside = pixels[`inside${side}`];
    assert.ok(distance(corner, outside) + 3 < distance(inside, outside),
      `The ${side.toLowerCase()} corner must reveal the background: ${JSON.stringify({ geometry, pixels })}`);
    assert.ok(distance(pixels[`edge${side}`], outside) < 8,
      `The ${side.toLowerCase()} frame edge must not cross the rounded corner: ${JSON.stringify({ geometry, pixels })}`);
  }
}

async function assertGlassShowsContent(page, rootSelector, overviewSelector) {
  const details = await page.locator(overviewSelector).boundingBox();
  const clip = { x: Math.floor(details.x + details.width - 100), y: Math.floor(details.y + details.height - 35), width: 50, height: 20 };
  const before = await page.screenshot({ clip });
  const marker = await page.addStyleTag({ content: `${rootSelector} .report-content::after {
    content: ''; position: fixed; z-index: 7; pointer-events: none;
    left: ${clip.x}px; top: ${clip.y}px; width: ${clip.width}px; height: ${clip.height}px; background: rgb(255, 0, 180);
  }` });
  const throughGlass = await page.screenshot({ clip });
  await marker.evaluate(node => node.remove());
  assert.equal(before.equals(throughGlass), false, 'Pinned task details must show content passing behind the glass');
}

async function assertSoftDetailsEdges(page, rootSelector, overviewSelector) {
  const geometry = await page.locator(rootSelector).evaluate((root, overviewSelector) => {
    const area = root.querySelector('.report-document').getBoundingClientRect();
    const overview = root.querySelector(overviewSelector).getBoundingClientRect();
    const title = root.querySelector('.report-section > h2.is-stuck').getBoundingClientRect();
    return { left: area.left, right: area.right, top: area.top, y: Math.floor((overview.bottom + title.top) / 2) };
  }, overviewSelector);
  const marker = await page.addStyleTag({ content: `${rootSelector} .report-document::after {
    content: ''; position: absolute; z-index: 7; pointer-events: none; inset-inline: -12px;
    top: ${geometry.y - geometry.top}px; height: 2px; background: #ff00b4;
  }` });
  const png = await page.screenshot();
  await marker.evaluate(node => node.remove());
  const colors = await page.evaluate(async ({ encoded, geometry }) => {
    const img = new Image(); img.src = `data:image/png;base64,${encoded}`; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
    const context = canvas.getContext('2d'); context.drawImage(img, 0, 0);
    const pixel = x => [...context.getImageData(Math.round(x), geometry.y, 1, 1).data].slice(0, 3);
    return { outerLeft: pixel(geometry.left - 10), innerLeft: pixel(geometry.left + 5),
      center: pixel((geometry.left + geometry.right) / 2), innerRight: pixel(geometry.right - 5), outerRight: pixel(geometry.right + 10) };
  }, { encoded: png.toString('base64'), geometry });
  const distance = color => Math.abs(color[0] - 255) + color[1] + Math.abs(color[2] - 180);
  assert.ok(distance(colors.outerLeft) + 5 < distance(colors.innerLeft), `Left blur edge must fade: ${JSON.stringify(colors)}`);
  assert.ok(distance(colors.outerRight) + 5 < distance(colors.innerRight), `Right blur edge must fade: ${JSON.stringify(colors)}`);
  assert.ok(Math.abs(distance(colors.innerLeft) - distance(colors.center)) < 12, `Blur must stay full-strength over the table: ${JSON.stringify(colors)}`);
  assert.ok(Math.abs(distance(colors.innerRight) - distance(colors.center)) < 12, `Blur must stay full-strength over the table: ${JSON.stringify(colors)}`);
}

async function assertOverviewBackground(overview) {
  const pin = overview.locator('.overview-pin');
  const readThemeBackgrounds = () => overview.evaluate(node => {
    const root = document.documentElement;
    const currentTheme = root.dataset.theme;
    const backgrounds = ['light', 'dark', 'graphite'].map(theme => {
      root.dataset.theme = theme;
      return getComputedStyle(node).backgroundColor;
    });
    if (currentTheme === undefined) delete root.dataset.theme;
    else root.dataset.theme = currentTheme;
    return backgrounds;
  });
  assert.equal(await pin.getAttribute('aria-pressed'), 'false');
  const unpinned = await readThemeBackgrounds();
  for (const background of unpinned) assert.match(background, /\/ 0\.5\)$/);
  await pin.click();
  assert.equal(await pin.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await readThemeBackgrounds(), unpinned);
  await pin.click();
  assert.equal(await pin.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await readThemeBackgrounds(), unpinned);
}

module.exports = { assertRoundedReportCorners, assertGlassShowsContent, assertSoftDetailsEdges, assertOverviewBackground };
