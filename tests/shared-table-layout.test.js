const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, scrollOffset, scrollState } = require('../shared-table-layout');

const layout = (overrides = {}) => plan({ viewportWidth: 1200, pointWidth: 42, dataMinWidth: 190,
  pinnedWidths: [125, 180, 280], pinColumns: true,
  sections: [{ columnCount: 8 }, { columnCount: 2 }, { columnCount: 0 }], ...overrides });

test('mixed column counts share a right edge while narrow sections retain their visible data', () => {
  const { canvasWidth, sections } = layout();
  assert.equal(canvasWidth, 2147);
  assert.ok(sections.every(section => section.width === canvasWidth));
  assert.equal(sections[0].overflow, 947);
  assert.equal(sections[1].overflow, 0);
  for (const scroll of [0, 250, 946.5, 947]) {
    const narrow = sections[1];
    assert.equal(narrow.dataWidth - scroll + scrollOffset(narrow, scroll), 615);
    assert.equal(scrollOffset(sections[0], scroll), 0);
  }
});

test('each section stops scrolling at its own last column rather than following a wider section', () => {
  const { sections } = layout({ sections: [{ columnCount: 12 }, { columnCount: 5 }] });
  const shorter = sections[1];
  const scroll = shorter.overflow + 300;
  assert.equal(scrollOffset(shorter, scroll), 300);
  assert.equal(shorter.dataWidth - scroll + scrollOffset(shorter, scroll), 615);
});

test('hidden wide sections no longer impose their width and empty filter results remain finite', () => {
  const result = layout({ sections: [{ columnCount: 20, hidden: true }, { columnCount: 2 }] });
  assert.equal(result.canvasWidth, 1200);
  assert.equal(result.sections[1].spacerWidth, 0);
  assert.equal(layout({ sections: [] }).canvasWidth, 1200);
  assert.equal(layout({ sections: [{ columnCount: 20, hidden: true }] }).canvasWidth, 1200);
});

test('column widths fit their table, preserve a readable minimum and handle zero columns', () => {
  for (const viewportWidth of [700, 1200, 1920]) {
    const result = layout({ viewportWidth, sections: Array.from({ length: 33 }, (_, columnCount) => ({ columnCount })) });
    for (const section of result.sections) {
      assert.ok(Math.abs(section.dataWidth + section.spacerWidth + 585 - section.width) < 0.001);
      assert.ok(section.spacerWidth >= 0);
      if (section.columnCount) assert.ok(section.columnWidth >= 190);
      assert.equal(scrollOffset(section, -1), 0);
    }
  }
});

test('side view reserves only the QA status and mobile tables stop at their own right edge', () => {
  const side = layout({ pinnedWidths: [125] });
  assert.equal(side.canvasWidth, 1687);
  assert.equal(side.sections[1].dataWidth, 1075);
  const mobile = layout({ viewportWidth: 366, pinnedWidths: [125, 160, 220], pinColumns: false });
  assert.ok(mobile.sections[0].width > mobile.sections[1].width);
  const scroll = mobile.canvasWidth - 366;
  for (const section of mobile.sections) {
    assert.ok(Math.abs(section.width - scroll + scrollOffset(section, scroll) - 366) < 0.001);
  }
});

test('initial widths fit the headings and keep manually resized widths', () => {
  const options = { viewportWidth: 700, pointWidth: 40, dataMinWidth: 140, pinnedWidths: [120] };
  const sections = [{ columnCount: 3, headingWidths: [220, 140, 95] }];
  const fitted = layout({ ...options, sections });
  assert.equal(fitted.canvasWidth, 700);
  assert.deepEqual(fitted.sections[0].columnWidths, [220, 160, 160]);
  const overflow = layout({ ...options, viewportWidth: 500, sections });
  assert.equal(overflow.canvasWidth, 660);
  assert.deepEqual(overflow.sections[0].columnWidths, [220, 140, 140]);
  const resized = [{ ...sections[0], columnWidths: [150, 175, 165] }];
  const custom = layout({ ...options, sections: [{ columnCount: 5 }, ...resized] });
  assert.deepEqual(custom.sections[1].columnWidths, [150, 175, 165]);
  assert.equal(custom.canvasWidth, 860);
  assert.equal(custom.sections[1].width, 650);
  assert.equal(custom.sections[1].spacerWidth, 0);
});


test('shadows describe hidden columns of each section, including scroll boundaries', () => {
  const { sections } = layout();
  const [wide, narrow, empty] = sections;
  assert.deepEqual(scrollState(wide, 0), { offset: 0, hiddenLeft: false, hiddenRight: true });
  assert.deepEqual(scrollState(wide, 400), { offset: 0, hiddenLeft: true, hiddenRight: true });
  assert.deepEqual(scrollState(wide, wide.overflow), { offset: 0, hiddenLeft: true, hiddenRight: false });
  for (const section of [narrow, empty]) {
    for (const scroll of [0, 400, wide.overflow]) {
      const state = scrollState(section, scroll);
      assert.equal(state.hiddenLeft, false); assert.equal(state.hiddenRight, false);
    }
  }
  assert.equal(scrollState(wide, 0.5).hiddenLeft, false);
  assert.equal(scrollState(wide, wide.overflow - 0.5).hiddenRight, false);
});

test('independent QA pinning keeps every column width and places the spacer at the fixed boundary', () => {
  const { columns } = require('../shared-table-layout');
  for (const viewportWidth of [366, 1200, 1920]) {
    for (const qaPinned of [false, true]) for (const pinAnswers of [false, true]) {
      const answerWidths = [180, 280];
      const result = layout({ viewportWidth, pointWidth: 64, pinColumns: qaPinned || pinAnswers });
      for (const section of result.sections) {
        const cols = columns({ pointWidth: 64, columnCount: section.columnCount,
          columnWidth: section.columnWidth, spacerWidth: section.spacerWidth,
          qaWidth: 125, answerWidths, qaPinned, pinAnswers });
        assert.ok(Math.abs(cols.widths.reduce((sum, width) => sum + width, 0) - section.width) < .001);
        assert.equal(cols.widths.length, section.columnCount + 5);
        if (qaPinned) {
          assert.equal(cols.order.indexOf('qa'), cols.order.indexOf('spacer') + 1);
          if (!pinAnswers) assert.equal(cols.order.at(-1), 'qa');
          else assert.ok(cols.order.indexOf('answers') > cols.order.indexOf('qa'));
        } else assert.ok(cols.order.indexOf('qa') < cols.order.indexOf('spacer'));
      }
    }
  }
});

test('preview without a fixed QA column clamps each section and removes only fixed-column shadows', () => {
  const { columns } = require('../shared-table-layout');
  const result = layout({ pointWidth: 64, pinnedWidths: [125], pinColumns: false });
  const scroll = result.canvasWidth - 1200;
  for (const section of result.sections) {
    const cols = columns({ pointWidth: 64, columnCount: section.columnCount,
      columnWidth: section.columnWidth, spacerWidth: section.spacerWidth,
      qaWidth: 125, answerWidths: [], qaPinned: false, pinAnswers: false });
    assert.equal(cols.order.indexOf('qa') + 1, cols.order.indexOf('spacer'));
    assert.ok(Math.abs(section.width - scroll + scrollOffset(section, scroll) - 1200) < .001);
    assert.equal(scrollState(section, scroll).hiddenRight, false);
  }
});

test('previous retest stays after the QA status with either or both columns pinned', () => {
  const { columns } = require('../shared-table-layout');
  for (const [viewportWidth, retestResultWidth] of [[366, 170], [1200, 300]]) {
    const sections = [2, 0].map(columnCount => ({ columnCount, retestResultWidth }));
    for (const qaPinned of [false, true]) for (const retestPinned of [false, true]) {
      for (const pinAnswers of [false, true]) {
        const answerWidths = [180, 280];
        const result = layout({ viewportWidth, pointWidth: 64, sections,
          pinColumns: qaPinned || retestPinned || pinAnswers });
        for (const section of result.sections) {
          const cols = columns({ pointWidth: 64, ...section, qaWidth: 125, answerWidths, qaPinned, retestPinned, pinAnswers });
          const status = cols.order.indexOf('qa');
          const retest = cols.order.indexOf('previousRetest');
          const spacer = cols.order.indexOf('spacer');
          assert.ok(status < retest);
          assert.equal(spacer + 1, qaPinned ? status : retestPinned ? retest : cols.order.indexOf('answers'));
          const answersBeforeRetest = cols.order.indexOf('answers') < retest;
          const retestIndex = 2 + section.columnCount + Number(spacer < retest) + (answersBeforeRetest ? answerWidths.length : 0);
          assert.equal(cols.widths[retestIndex], retestResultWidth);
          assert.equal(cols.widths.length, section.columnCount + 6);
          assert.ok(Math.abs(cols.widths.reduce((sum, width) => sum + width, 0) - section.width) < .001);
        }
      }
    }
  }
});

test('current work stays fixed and is adjacent to each enabled pin', () => {
  const { retestColumns } = require('../shared-table-layout');
  const choices = { viewportWidth: 1400, pointPinned: false, showHistory: true, showCurrent: true };
  for (const qaPinned of [false, true]) for (const historyPinned of [false, true]) {
    const { trailing } = retestColumns({ ...choices, qaPinned, historyPinned });
    assert.equal(trailing.at(-1).key, 'current');
    assert.equal(trailing.at(-1).offset, 0);
    assert.equal(trailing.at(-1).width, 266);
    assert.equal(trailing.find(column => column.key === 'previousRetest').width, 252);
    let right = 0;
    let sawUnpinned = false;
    for (const column of trailing.slice().reverse()) {
      if (!column.pinned) sawUnpinned = true;
      else {
        assert.equal(sawUnpinned, false);
        assert.equal(column.offset, right);
        right += column.width;
      }
    }
    assert.ok(right <= 1400 - 170);
  }
  const narrow = retestColumns({ ...choices, viewportWidth: 360, qaPinned: true, historyPinned: true });
  assert.deepEqual(narrow.trailing.filter(column => column.pinned).map(column => column.key), ['current']);
  assert.ok(narrow.trailing.at(-1).width <= 360 - 108);
  const side = retestColumns({ ...choices, showCurrent: false, showHistory: false, qaPinned: true, historyPinned: true });
  assert.deepEqual(side.trailing.filter(column => column.width).map(column => [column.key, column.offset]), [['qa', 0]]);
});
