(function (root) {
  "use strict";

  function defaultColumnWidths(columnCount, availableWidth, dataMinWidth, headingWidths = [], weights) {
    const minimums = Array.from({ length: columnCount }, (_, index) => Math.max(dataMinWidth, headingWidths[index] || 0));
    const extra = availableWidth - minimums.reduce((sum, width) => sum + width, 0);
    if (extra <= 0 || !columnCount) return minimums;
    const base = availableWidth / columnCount;
    const remaining = minimums.map((width, index) => Math.max(0, base * (weights?.[index] ?? 1) - width));
    const share = extra / remaining.reduce((sum, room) => sum + room, 0);
    return minimums.map((width, index) => width + remaining[index] * share);
  }

  function plan({ viewportWidth, pointWidth, dataMinWidth, pinnedWidths, pinColumns, sections }) {
    const pinnedWidth = pinnedWidths.reduce((sum, width) => sum + width, 0);
    const availableDataWidth = Math.max(0, viewportWidth - pointWidth - pinnedWidth);
    const layouts = sections.map(section => {
      const retestResultWidth = section.retestResultWidth || 0;
      const columnWidth = section.columnCount
        ? Math.max(dataMinWidth, (availableDataWidth - retestResultWidth) / section.columnCount) : 0;
      const columnWidths = section.columnWidths || defaultColumnWidths(section.columnCount,
        availableDataWidth - retestResultWidth, dataMinWidth, section.headingWidths);
      const dataWidth = pointWidth + columnWidths.reduce((sum, width) => sum + width, 0) + retestResultWidth;
      return { ...section, columnWidth, columnWidths, dataWidth, minimumWidth: dataWidth + pinnedWidth };
    });
    const canvasWidth = Math.ceil(Math.max(viewportWidth, ...layouts.filter(section => !section.hidden).map(section => section.minimumWidth)));
    return {
      canvasWidth,
      sections: layouts.map((section, index) => {
        const fitWidth = pinColumns ? canvasWidth : viewportWidth;
        const width = sections[index].columnWidths?.length ? section.minimumWidth : Math.max(fitWidth, section.minimumWidth);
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
  function columns({ pointWidth, columnCount, columnWidth, columnWidths, retestResultWidth, retestPinned,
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

    const widths = { point: [pointWidth], data: columnWidths || Array(columnCount).fill(columnWidth),
      spacer: [spacerWidth], qa: [qaWidth], previousRetest: [retestResultWidth], answers: answerWidths };
    return { order, widths: order.flatMap(part => widths[part]) };
  }

  function retestColumns({ viewportWidth, pointPinned, qaPinned, historyPinned, showHistory, showCurrent, historyWidth, currentWidth }) {
    const compact = viewportWidth < 620;
    const pointWidth = compact ? 48 : 64;
    const qaWidth = compact ? 106 : 126;
    // Leave room to read the scrolling columns even in the narrow table view.
    const dataSpace = Math.min(170, Math.round(viewportWidth * 0.30));
    const pinSpace = Math.max(0, viewportWidth - dataSpace - (pointPinned ? pointWidth : 0));
    const defaultCurrentWidth = Math.min(310, Math.round(viewportWidth * 0.19));
    const current = showCurrent ? Math.min(1000, Math.max(245, currentWidth ?? defaultCurrentWidth), pinSpace) : 0;
    const qa = { key: "qa", width: qaWidth, canPin: pinSpace - current >= qaWidth };
    qa.pinned = qaPinned && qa.canPin;
    const historySpace = pinSpace - current - (qa.pinned ? qaWidth : 0);
    const history = { key: "previousRetest", canPin: showHistory && historySpace >= 230 };
    history.pinned = historyPinned && history.canPin;
    const defaultHistoryWidth = Math.min(280, Math.round(viewportWidth * 0.18));
    const preferredHistoryWidth = Math.min(1000, Math.max(230, historyWidth ?? defaultHistoryWidth));
    history.width = !showHistory ? 0 : history.pinned ? Math.min(preferredHistoryWidth, historySpace) : preferredHistoryWidth;

    // Sticky columns form a continuous suffix. An unpinned column stays reachable through scrolling.
    const optional = [qa, history];
    const trailing = optional.filter(column => !column.pinned).concat(optional.filter(column => column.pinned),
      { key: "current", width: current, pinned: current > 0 });
    let offset = 0;
    for (const column of trailing.slice().reverse()) {
      if (!column.pinned) continue;
      column.offset = offset;
      offset += column.width;
    }
    return { pointWidth, dataMinWidth: compact ? 138 : 165, trailing };
  }

  const api = { plan, scrollOffset, scrollState, columns, retestColumns, defaultColumnWidths };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QaReportSharedTableLayout = api;
})(typeof window === "object" ? window : globalThis);
