const assert = require('node:assert/strict');

async function assertHeaderGlass(page, rootSelector) {
  const bounds = await page.locator(rootSelector).evaluate(root => {
    const toolbar = root.querySelector(':scope > .toolbar').getBoundingClientRect();
    return { rootTop: root.getBoundingClientRect().top, left: toolbar.left, right: toolbar.right, top: toolbar.top,
      x: Math.round(toolbar.left + toolbar.width * .5 - 60), bottom: toolbar.bottom };
  });
  const clip = { x: bounds.x, y: Math.round(bounds.bottom - 5), width: 120, height: 3 };
  const topClip = { x: bounds.x, y: Math.round(bounds.rootTop + 2), width: 120, height: 4 };
  const cornerClip = { x: Math.round(bounds.left + 1), y: Math.round(bounds.top + 1), width: 3, height: 3 };
  const marker = await page.addStyleTag({ content: `${rootSelector} .report-content::after {
    content: ''; position: fixed; z-index: 7; pointer-events: none;
    left: ${bounds.left + 1}px; top: ${topClip.y}px; width: ${bounds.right - bounds.left - 2}px; height: ${Math.ceil(bounds.bottom - topClip.y)}px;
    background: repeating-linear-gradient(to right, #ff00b4 0 4px, #00e7ff 4px 8px);
  }` });
  const headerWithMask = await page.screenshot({ clip });
  const protectedCorner = await page.screenshot({ clip: cornerClip });
  const coverOff = await page.addStyleTag({ content: `${rootSelector}::before { visibility: hidden !important; }` });
  const headerWithoutMask = await page.screenshot({ clip });
  const exposedCorner = await page.screenshot({ clip: cornerClip });
  assert.equal(headerWithMask.equals(headerWithoutMask), true, 'The gap cover must not make the header opaque');
  assert.equal(protectedCorner.equals(exposedCorner), false, 'The cover must protect the rounded header corner');
  await coverOff.evaluate(node => node.remove());
  const blurredTop = await page.screenshot({ clip: topClip });
  const blurOff = await page.addStyleTag({ content: `${rootSelector}::before { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }` });
  const sharpTop = await page.screenshot({ clip: topClip });
  assert.equal(blurredTop.equals(sharpTop), false, 'The strip above the header must blur content passing beneath');
  await blurOff.evaluate(node => node.remove());
  await marker.evaluate(node => node.remove());
  const emptyTop = await page.screenshot({ clip: topClip });
  assert.equal(blurredTop.equals(emptyTop), false, 'Content must remain visible through the strip above the header');
  const emptyHeader = await page.screenshot({ clip });
  assert.equal(headerWithMask.equals(emptyHeader), false, 'Content must remain visible through the header');
}

async function assertSoftHeaderEdges(page, rootSelector) {
  const geometry = await page.locator(rootSelector).evaluate(root => {
    const r = root.getBoundingClientRect();
    const marker = document.createElement('div'); marker.dataset.headerEdgeProbe = '';
    marker.style.cssText = 'position:absolute;z-index:7;inset:0 0 auto;height:8px;background:#ff00b4;pointer-events:none';
    root.append(marker);
    return { left: r.left, right: r.right, top: r.top };
  });
  const png = await page.screenshot();
  await page.locator(`${rootSelector} [data-header-edge-probe]`).evaluate(node => node.remove());
  const colors = await page.evaluate(async ({ encoded, geometry }) => {
    const img = new Image(); img.src = `data:image/png;base64,${encoded}`; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
    const context = canvas.getContext('2d'); context.drawImage(img, 0, 0);
    const pixel = x => [...context.getImageData(Math.round(x), Math.round(geometry.top + 3), 1, 1).data].slice(0, 3);
    return { outerLeft: pixel(geometry.left + 2), innerLeft: pixel(geometry.left + 20),
      innerRight: pixel(geometry.right - 20), outerRight: pixel(geometry.right - 2) };
  }, { encoded: png.toString('base64'), geometry });
  const distance = color => Math.abs(color[0] - 255) + color[1] + Math.abs(color[2] - 180);
  assert.ok(distance(colors.outerLeft) + 15 < distance(colors.innerLeft), `Left header blur must fade: ${JSON.stringify(colors)}`);
  assert.ok(distance(colors.outerRight) + 15 < distance(colors.innerRight), `Right header blur must fade: ${JSON.stringify(colors)}`);
}

module.exports = { assertHeaderGlass, assertSoftHeaderEdges };
