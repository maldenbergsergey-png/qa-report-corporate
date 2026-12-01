(function (root) {
  "use strict";

  function plan({ viewportWidth, pointWidth, dataMinWidth, pinnedWidths, pinColumns, sections }) {
    const pinnedWidth = pinnedWidths.reduce((sum, width) => sum + width, 0);
    const availableDataWidth = Math.max(0, viewportWidth - pointWidth - pinnedWidth);
    const layouts = sections.map(section => {
      const retestResultWidth = section.retestResultWidth || 0;
      const columnWidth = section.columnCount
        ? Math.max(dataMinWidth, (availableDataWidth - retestResultWidth) / section.columnCount) : 0;
      const dataWidth = pointWidth + section.columnCount * columnWidth + retestResultWidth;
      return { ...section, columnWidth, dataWidth, minimumWidth: dataWidth + pinnedWidth };
    });
    const canvasWidth = Math.ceil(Math.max(viewportWidth, ...layouts.filter(section => !section.hidden).map(section => section.minimumWidth)));
    return {
      canvasWidth,
      sections: layouts.map(section => {
        const width = pinColumns ? Math.max(canvasWidth, section.minimumWidth) : Math.max(viewportWidth, section.minimumWidth);
        return { ...section, width, spacerWidth: width - section.minimumWidth,
          overflow: Math.max(0, section.minimumWidth - viewportWidth), pinColumns };
      }),
    };
  }

  function scrollOffset(section, scrollLeft) {
    return Math.max(0, scrollLeft - section.overflow);
  }

  function scrollState(section, scrollLeft) {
    const scrolled = Math.max(0, scrollLeft);
    return { offset: scrollOffset(section, scrolled),
      hiddenLeft: Math.min(scrolled, section.overflow) > 1.5,
      hiddenRight: section.pinColumns && section.overflow - scrolled > 1.5 };
  }

  // Keep the spacer before the first fixed column so different sections align.
  function columns({ pointWidth, columnCount, columnWidth, retestResultWidth, retestPinned,
    spacerWidth, qaWidth, answerWidths, qaPinned, pinAnswers }) {
    const answersBeforeStatus = answerWidths.length && !pinAnswers && (qaPinned || retestPinned);
    const order = ["point", "data"];
    if (answersBeforeStatus) order.push("answers");
    if (qaPinned) order.push("spacer");
    order.push("qa");
    if (!qaPinned && retestPinned) order.push("spacer");
    if (retestResultWidth) order.push("previousRetest");
    if (!qaPinned && !retestPinned) order.push("spacer");
    if (!answersBeforeStatus) order.push("answers");

    const widths = { point: [pointWidth], data: Array(columnCount).fill(columnWidth),
      spacer: [spacerWidth], qa: [qaWidth], previousRetest: [retestResultWidth], answers: answerWidths };
    return { order, widths: order.flatMap(part => widths[part]) };
  }

  const api = { plan, scrollOffset, scrollState, columns };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QaReportSharedTableLayout = api;
})(typeof window === "object" ? window : globalThis);
