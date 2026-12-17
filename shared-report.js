(() => {
  "use strict";

  function initThemePicker() {
    const toggle = document.getElementById("shared-theme-toggle");
    const menu = document.getElementById("shared-theme-menu");
    const choices = [...menu.querySelectorAll("[data-report-theme]")];
    const storageKey = "qa-report-shared-theme";
    const applyTheme = theme => {
      document.documentElement.dataset.theme = theme;
      const themeColor = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
      if (themeColor) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor);
      for (const choice of choices) choice.setAttribute("aria-pressed", String(choice.dataset.reportTheme === theme));
    };
    const setMenuOpen = open => {
      menu.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector('[aria-pressed="true"]')?.focus();
    };
    let theme = "graphite";
    try {
      const available = choices.map(choice => choice.dataset.reportTheme);
      theme = [localStorage.getItem(storageKey), localStorage.getItem("qa-report-theme")]
        .find(value => available.includes(value)) || theme;
    } catch {}
    applyTheme(theme);
    toggle.addEventListener("click", () => setMenuOpen(menu.hidden));
    for (const choice of choices) choice.addEventListener("click", () => {
      applyTheme(choice.dataset.reportTheme);
      try { localStorage.setItem(storageKey, choice.dataset.reportTheme); } catch {}
      setMenuOpen(false);
      toggle.focus();
    });
    const picker = toggle.parentElement;
    document.addEventListener("click", event => {
      if (!menu.hidden && !picker.contains(event.target)) setMenuOpen(false);
    });
    picker.addEventListener("focusout", event => {
      if (!menu.hidden && !picker.contains(event.relatedTarget)) setMenuOpen(false);
    });
    picker.addEventListener("keydown", event => {
      if (event.key !== "Escape" || menu.hidden) return;
      event.preventDefault();
      setMenuOpen(false);
      toggle.focus();
    });
  }

  initThemePicker();
  const reportId = /^\/shared-report\/([a-f0-9]{32})\/?$/.exec(location.pathname)?.[1];
  const token = /^#([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1];
  const api = `/api/shared-reports/${reportId}`;
  window.addEventListener("hashchange", () => location.reload());
  const pageState = document.getElementById("page-state");
  const filter = document.getElementById("report-filter");
  const filterValue = document.getElementById("report-filter-value");
  const filterOptions = document.getElementById("report-filter-options");
  const filterReset = document.getElementById("report-filter-reset");
  const roundFilter = document.getElementById("report-round-filter");
  const noMatches = document.getElementById("no-matches");
  const noMatchesMessage = document.getElementById("no-matches-message");
  const noMatchesReset = document.getElementById("no-matches-reset");
  let remarkReport = false;
  let showReference;
  const selectedStatuses = new Set();
  const selectedResults = new Set();
  const filterSource = document.getElementById("report-filter-source");
  const hidePassed = document.getElementById("hide-retest-ok");
  const resultSourceButton = filterSource.querySelector('[value="retest"]');
  let statusSource = "original";
  let usingDefaultStatuses = true;
  let onlyRoundPoints = false;
  const inViewScope = row => !onlyRoundPoints || row.inRound;
  const filteringResults = () => statusSource === "retest";
  const activeStatuses = () => filteringResults() ? selectedResults : selectedStatuses;
  let availableStatuses;
  const counts = document.getElementById("report-count");
  const view = document.getElementById("report");
  const {
    statuses, statusKey, statusMeta, statusTag, externalLink, renderOverview, createSection, createSectionHeadingObserver, syncSectionHeadings,
    lineCountLabel, formatReportCode, createCodePreview, createColumnPins, createColumnResizer, createColumnResizers, arrangeTableColumns, createOverviewControl, statusFilterLabel,
  } = window.QaReportView;
  const order = window.QaReportView.createOrderControl(document.getElementById("report-order"), updateVisibility);
  const saveIndicator = document.getElementById("saveState");
  const saveLabel = saveIndicator.querySelector(".save-state-label");
  const commentTools = window.QaReportSharedComment;
  const commentToolbar = document.getElementById("reply-comment-toolbar");
  const commentSelect = window.QaReportSelect.create({
    id: "comment-format-options",
    isVisible(trigger, bounds) {
      const clip = (trigger.closest(".answer-panel") || view).getBoundingClientRect();
      return bounds.bottom > clip.top && bounds.top < clip.bottom;
    },
  });
  const activateCommentTools = commentTools.bind(commentToolbar, commentSelect, objectIcon);
  window.addEventListener("resize", commentSelect.layout);
  window.addEventListener("scroll", event => {
    if (event.target !== commentSelect.list) commentSelect.layout();
  }, { capture: true, passive: true });
  let activeComment;
  let finishActiveComment;
  function endCommentEdit() {
    const finish = finishActiveComment;
    activeComment = undefined;
    finishActiveComment = undefined;
    activateCommentTools(null);
    finish?.();
  }
  function endCommentEditOutside(target) {
    if (!activeComment) return;
    if (target instanceof Node) {
      if (activeComment.closest(".answer-comment-field")?.contains(target) ||
          commentToolbar.contains(target) || commentSelect.list.contains(target)) return;
      if (panelComment.contains(activeComment) && target instanceof Element) {
        if (target.closest(".retest-panel-history-heading, #answer-panel-timeline")) return;
      }
    }
    endCommentEdit();
  }
  document.addEventListener("focusout", event => endCommentEditOutside(event.relatedTarget));
  document.addEventListener("pointerdown", event => endCommentEditOutside(event.target));
  view.addEventListener("click", event => {
    if (event.target.matches(".answer-comment-input")) commentTools.restoreAttachmentCaret(event.target);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) finishActiveComment?.();
  });
  const pendingAnswers = new Map();
  const answerIdleSaveDelay = 10_000;
  const saveLabels = {
    saved: "Сохранено",
    dirty: "Есть несохранённые изменения",
    saving: "Сохраняем изменения…",
    error: "Ошибка сохранения",
  };
  const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });
  const answers = new Map();
  const answerFiles = new Map();
  const retestFiles = new Map();
  const pointBindings = new Map();
  const pointStates = new Map();
  const attachmentMoves = new WeakMap();
  let draggedAnswerAttachment;

  function finishAttachmentMoves(editor, savedDocument) {
    const moves = attachmentMoves.get(editor);
    if (!moves?.size || !savedDocument) return;
    for (const node of savedDocument) {
      const move = node.tag === "attachment" && moves.get(node.id);
      if (move && editor.querySelector(`[data-answer-attachment="${CSS.escape(node.id)}"]`)) {
        moves.delete(node.id);
        // Keep the source in place until the new comment has saved the attachment.
        move.removeSource().catch(() => {
          move.notice.textContent = "Файл добавлен в новый пункт. Удалите исходное вложение вручную.";
        });
      } else if (node.children) finishAttachmentMoves(editor, node.children);
    }
  }
  const maxAnswerFileSize = 10 * 1024 * 1024;
  const maxAnswerFilesPerPoint = 10;
  const files = new Map();
  const pendingAttachmentCards = new Map();
  const sections = [];
  const rasterTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  const videoTypes = new Set(["video/mp4", "video/webm", "video/quicktime"]);
  const attachmentRemovers = new WeakMap();
  const timelineVideoPosters = new Map();
  const imagePreviews = new Map();
  const imagePreviewUrls = new Set();
  const thumbnailQueue = [];
  const thumbnailLoads = new WeakMap();
  let activeThumbnailLoads = 0;
  const thumbnailObserver = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        thumbnailObserver.unobserve(target);
        const load = thumbnailLoads.get(target);
        if (load) queueThumbnail(load);
        thumbnailLoads.delete(target);
      }
    }, { rootMargin: "160px" })
    : null;
  window.addEventListener("pagehide", event => {
    if (!event.persisted) imagePreviewUrls.forEach(url => URL.revokeObjectURL(url));
  });
  const answerStatuses = new Map([
    ["unreviewed", { label: "Не рассмотрено", tone: "neutral" }],
    ["fixed", { label: "Исправлено", tone: "positive" }],
    ["partially_fixed", { label: "Частично исправлено", tone: "warning" }],
    ["not_fixed", { label: "Не исправлено", tone: "negative" }],
    ["needs_clarification", { label: "Требует уточнения", tone: "clarification" }],
    ["clarified", { label: "Уточнено", tone: "informative" }],
    ["no_changes_needed", { label: "Изменения не требуются", tone: "positive" }],
    ["deferred", { label: "Отложено", tone: "muted" }],
  ]);
  const emptyAnswer = { status: "unreviewed", comment: "", revision: 0 };
  const answerRows = new Map();
  const Retest = window.QaReportRetest;
  const timelineSorts = [];
  const timelineOrderKey = "qa-report:history-order:" + reportId;
  let timelineOrder = "newest";
  try { if (sessionStorage.getItem(timelineOrderKey) === "oldest") timelineOrder = "oldest"; } catch {}
  const panelTimeline = document.getElementById("answer-panel-timeline");
  const answerPanel = document.getElementById("answer-panel");
  const panelRetest = document.getElementById("answer-panel-retest");
  const panelRetestStatus = document.getElementById("answer-panel-retest-status");
  const panelStatus = document.getElementById("answer-panel-status");
  const panelComment = document.getElementById("answer-panel-comment");
  const panelCommentActions = document.getElementById("answer-panel-comment-actions");
  const answerViewButtons = [...document.querySelectorAll("[data-answer-view]")];
  const toolbarSettings = document.getElementById("report-toolbar-settings");
  const toolbarMenu = document.getElementById("report-toolbar-menu");
  const toolbarLayout = document.getElementById("report-toolbar-layout");
  const toolbarRow = toolbarSettings.parentElement;
  const toolbarIdentity = toolbarRow.querySelector(".toolbar-identity");
  const details = document.getElementById("report-overview-toggle");
  const toolbarAi = document.getElementById("shared-mcp-open");
  const toolbarWorkflow = document.getElementById("workflow-controls");
  const toolbarHistory = document.getElementById("workflow");
  const workflowPopover = toolbarHistory.querySelector(".workflow-popover");
  const workflowRoundSelect = window.QaReportSelect.create({
    id: "workflow-round-options",
    isVisible(trigger, bounds) {
      const clip = (narrowToolbar.matches ? toolbarMenu : workflowPopover).getBoundingClientRect();
      return bounds.bottom > clip.top && bounds.top < clip.bottom;
    },
  });
  const compactToolbar = matchMedia("(max-width: 1319px)");
  const narrowToolbar = matchMedia("(max-width: 779px)");

  function layoutToolbar() {
    order.close();
    workflowRoundSelect.close();
    const compact = compactToolbar.matches, narrow = narrowToolbar.matches;
    if (compact) toolbarMenu.prepend(toolbarLayout);
    else toolbarSettings.before(toolbarLayout);
    if (narrow) toolbarMenu.append(details, toolbarAi, toolbarHistory);
    else {
      toolbarIdentity.append(details);
      toolbarWorkflow.prepend(toolbarHistory);
      toolbarWorkflow.after(toolbarAi);
    }
    toolbarSettings.hidden = !compact;
    if (!compact) toolbarSettings.open = false;
  }
  compactToolbar.addEventListener("change", layoutToolbar);
  narrowToolbar.addEventListener("change", layoutToolbar);
  document.addEventListener("click", event => {
    if (event.composedPath().includes(workflowRoundSelect.list)) return;
    if (toolbarHistory.open && !toolbarHistory.contains(event.target)) toolbarHistory.open = false;
    if (!toolbarSettings.contains(event.target) ||
      event.target.closest("button[data-answer-view], #report-overview-toggle")) toolbarSettings.open = false;
  });
  toolbarHistory.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !toolbarHistory.open) return;
    event.preventDefault();
    event.stopPropagation();
    toolbarHistory.open = false;
    toolbarHistory.querySelector("summary").focus();
  });
  toolbarHistory.addEventListener("toggle", () => {
    if (!toolbarHistory.open) {
      workflowRoundSelect.close();
      return;
    }
    if (!narrowToolbar.matches || !toolbarSettings.open) return;
    const menu = toolbarMenu.getBoundingClientRect();
    const history = toolbarHistory.getBoundingClientRect();
    const padding = parseFloat(getComputedStyle(toolbarMenu).paddingBlockEnd);
    const overflow = history.bottom - menu.bottom + padding;
    const roomAbove = history.top - menu.top - padding;
    toolbarMenu.scrollTop += Math.max(0, Math.min(overflow, roomAbove));
  });
  toolbarSettings.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && toolbarSettings.open) {
      toolbarSettings.open = false;
      toolbarSettings.querySelector("summary").focus();
    }
  });
  toolbarSettings.addEventListener("toggle", workflowRoundSelect.layout);
  toolbarMenu.addEventListener("scroll", workflowRoundSelect.layout, { passive: true });
  workflowPopover.addEventListener("scroll", workflowRoundSelect.layout, { passive: true });
  window.addEventListener("resize", workflowRoundSelect.layout);
  layoutToolbar();
  const toolbar = view.querySelector(":scope > .toolbar");
  const overlayObserver = new ResizeObserver(() => {
    const margin = parseFloat(getComputedStyle(toolbar).marginTop) || 0;
    view.style.setProperty("--toolbar-overlap", `${toolbar.offsetHeight + margin}px`);
    view.style.setProperty("--comment-toolbar-height", `${commentToolbar.offsetHeight}px`);
    const overviewHeight = document.getElementById("report-overview").offsetHeight;
    if (overviewHeight) view.style.setProperty("--overview-overlap", `${overviewHeight}px`);
  });
  overlayObserver.observe(toolbar);
  overlayObserver.observe(commentToolbar);
  overlayObserver.observe(document.getElementById("report-overview"));
  const contentViewport = document.querySelector(".report-content");
  const answerStatusControl = "select:not([hidden]), .field-select-trigger";
  function isPointSelectVisible(trigger, bounds) {
    const clip = (answerPanel.contains(trigger) ? answerPanel : contentViewport).getBoundingClientRect();
    return bounds.bottom > clip.top && bounds.top < clip.bottom && bounds.right > clip.left && bounds.left < clip.right;
  }
  const answerStatusSelect = window.QaReportSelect.create({ id: "answer-status-options", isVisible: isPointSelectVisible });
  const timelineOrderSelect = window.QaReportSelect.create({ id: "retest-sort-options", isVisible: isPointSelectVisible });
  let selectedAnswerKey;
  let hostedAnswer;
  let modeFocus;
  // Legacy links and narrow screens start with the reply panel.
  let answerView = "side";

  function rememberEditorFocus() {
    const active = document.activeElement;
    if (!active?.matches(".answer-comment-input, .retest-comment") &&
        !(active?.matches(answerStatusControl) && active.closest(".correction-status, .answer-status-slot"))) return null;
    const selection = window.getSelection();
    return { active, ...(selection?.rangeCount && active.contains(selection.anchorNode) && active.contains(selection.focusNode)
      ? { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset } : {}) };
  }

  function restoreEditorFocus(focus) {
    if (!focus?.active.isConnected) return;
    focus.active.focus({ preventScroll: true });
    if (focus.anchor?.isConnected && focus.focus?.isConnected) {
      window.getSelection().setBaseAndExtent(focus.anchor, focus.anchorOffset, focus.focus, focus.focusOffset);
    }
  }

  function returnPanelEditor() {
    if (!hostedAnswer) return;
    answerStatusSelect.close();
    hostedAnswer.statusCell.append(...hostedAnswer.statusNodes);
    hostedAnswer.commentCell.append(...hostedAnswer.commentNodes);
    hostedAnswer.commentActionHome?.append(hostedAnswer.commentAction);
    if (hostedAnswer.timeline) hostedAnswer.historyCell.prepend(hostedAnswer.timeline);
    hostedAnswer = undefined;
  }

  function showSelectedAnswer() {
    const record = answerRows.get(selectedAnswerKey);
    for (const candidate of answerRows.values()) {
      candidate.row.classList.toggle("answer-selected", answerView === "side" && candidate === record);
      candidate.row.tabIndex = answerView === "side" ? 0 : -1;
      if (answerView === "side") candidate.row.setAttribute("aria-selected", String(candidate === record));
      else candidate.row.removeAttribute("aria-selected");
    }
    const show = !view.hasAttribute("data-reference") && answerView === "side" && record && !record.row.hidden;
    answerPanel.hidden = !show;
    if (!show) {
      returnPanelEditor();
      return;
    }
    if (hostedAnswer !== record) {
      returnPanelEditor();
      panelStatus.replaceChildren(...record.statusNodes);
      panelComment.replaceChildren(...record.commentNodes);
      panelCommentActions.replaceChildren(...(record.commentAction ? [record.commentAction] : []));
      panelTimeline.replaceChildren(...(record.timeline ? [record.timeline] : []));
      panelTimeline.hidden = !record.timeline;
      hostedAnswer = record;
    }
    document.getElementById("answer-panel-title").textContent = remarkReport ? "Замечание " + record.number : `Раздел ${record.sectionNumber} · Пункт ${record.number.replace(/[.\s]+$/u, "")}`;
    document.getElementById("answer-panel-check").textContent = record.title;
    document.getElementById("answer-panel-qa-status").replaceChildren(statusTag(record.qaStatus));
    const retestStatus = retests.get(record.key)?.status;
    panelRetest.hidden = !retestStatus;
    panelRetestStatus.replaceChildren(...(retestStatus ? [statusTag(retestStatus)] : []));
    document.getElementById("answer-panel-fields").dataset.tone = record.statusCell.dataset.tone;
    panelStatus.dataset.tone = record.statusCell.dataset.tone;
    document.getElementById("answer-panel-help").hidden = !record.canReply;
    document.getElementById("answer-panel-fields").classList.toggle("is-read-only", !record.canReply);
    document.getElementById("answer-panel-status-label").htmlFor = panelStatus.querySelector(answerStatusControl)?.id || "";
    document.getElementById("answer-panel-comment-label").htmlFor = panelComment.querySelector("textarea")?.id || "";
  }

  function ensureSelectedAnswer() {
    const isVisible = row => row && !row.hidden && !row.closest(".table-frame")?.hidden;
    if (!isVisible(answerRows.get(selectedAnswerKey)?.row)) {
      selectedAnswerKey = sections.flatMap(section => [...section.points.children]).find(isVisible)?.dataset.answerKey;
    }
    showSelectedAnswer();
  }

  function setAnswerView(next, focus) {
    answerStatusSelect.close();
    timelineOrderSelect.close();
    const scroll = { top: contentViewport.scrollTop, left: contentViewport.scrollLeft };
    const selectedRow = answerRows.get(selectedAnswerKey)?.row;
    const rowOffset = selectedRow?.getBoundingClientRect().top - contentViewport.getBoundingClientRect().top;
    endCommentEdit();
    answerView = next;
    view.dataset.answerView = next;
    for (const control of answerViewButtons) control.setAttribute("aria-pressed", String(control.dataset.answerView === next));
    ensureSelectedAnswer();
    syncReportLayout();
    contentViewport.scrollTop = scroll.top;
    contentViewport.scrollLeft = scroll.left;
    if (selectedRow && Number.isFinite(rowOffset)) {
      contentViewport.scrollTop += selectedRow.getBoundingClientRect().top - contentViewport.getBoundingClientRect().top - rowOffset;
    }
    restoreEditorFocus(focus);
    syncReportLayout();
  }

  for (const control of answerViewButtons) {
    control.addEventListener("pointerdown", () => { modeFocus = rememberEditorFocus(); });
    control.addEventListener("click", () => {
      setAnswerView(control.dataset.answerView, modeFocus);
      modeFocus = undefined;
    });
  }

  function registerAnswer(row, key, number, canReply, statusCell, commentCell, historyCell, commentAction) {
    const record = { row, key, number, canReply, statusCell, commentCell, historyCell,
      commentAction, commentActionHome: commentAction?.parentElement,
      timeline: historyCell?.querySelector(".retest-timeline"),
      statusNodes: [...statusCell.childNodes], commentNodes: [...commentCell.childNodes],
      title: row.dataset.pointCaption || row.querySelector(".report-cell")?.innerText.trim() || `Пункт ${number}`,
      sectionNumber: row.dataset.sectionNumber,
      qaStatus: row.querySelector(".qa-status .report-tag")?.textContent || "" };
    row.dataset.answerKey = key;
    const control = statusCell.querySelector(answerStatusControl);
    if (control) control.id = `shared-answer-status-${answerRows.size}`;
    answerRows.set(key, record);
    refreshTimeline(record);
    const choose = () => { selectedAnswerKey = key; if (answerView === "side") showSelectedAnswer(); };
    row.addEventListener("focusin", choose);
    row.addEventListener("click", event => {
      if (answerView !== "side" || event.target.closest("a, button, input, select, textarea, [contenteditable], [role=button]")) return;
      choose();
    });
    row.addEventListener("keydown", event => {
      if (answerView !== "side" || event.target !== row || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      choose();
      (panelStatus.querySelector(answerStatusControl) || panelComment.querySelector("[contenteditable], textarea"))?.focus();
    });
  }

  const overview = document.getElementById("report-overview");
  const overviewControl = createOverviewControl({ view, overview,
    toggle: document.getElementById("report-overview-toggle"), pin: document.getElementById("report-overview-pin"),
    scrollport: contentViewport, onLayout: syncReportLayout });

  const intro = document.getElementById("report-intro");
  const introContent = document.getElementById("report-intro-content");
  const introToggle = document.getElementById("report-intro-toggle");
  introToggle.addEventListener("click", () => {
    const expanded = intro.dataset.expanded !== "true";
    intro.dataset.expanded = String(expanded);
    introToggle.setAttribute("aria-expanded", String(expanded));
    introToggle.textContent = expanded ? "Свернуть" : "Развернуть";
  });
  let reportLayoutKey;
  let sectionLayouts = [];
  const retestColumnWidths = {};
  const pins = createColumnPins(view, syncReportLayout, {
    previousRetest: [".retest-history-column", Retest.historyLabel],
  });
  function layoutRetestTables(viewportWidth) {
    const key = JSON.stringify([viewportWidth, answerView, pins.state, retestColumnWidths,
      sections.map(section => [section.element.hidden || section.frame.hidden, section.columnSizing.widths])]);
    if (key === reportLayoutKey) return;
    reportLayoutKey = key;
    const { pointWidth, dataMinWidth, trailing } = window.QaReportSharedTableLayout.retestColumns({
      viewportWidth, pointPinned: pins.state.point, qaPinned: pins.state.qa, historyPinned: pins.state.previousRetest,
      showHistory: answerView === "table" && hasWorkflowHistory(),
      showCurrent: answerView === "table" && showCurrentWork(),
      historyWidth: retestColumnWidths.history, currentWidth: retestColumnWidths.current,
    });
    const firstPinned = trailing.find(column => column.pinned);
    view.style.setProperty("--retest-pinned-width", `${firstPinned ? firstPinned.width + firstPinned.offset : 0}px`);
    const fixed = pointWidth + trailing.reduce((sum, column) => sum + column.width, 0);
    const { defaultColumnWidths } = window.QaReportSharedTableLayout;
    const minimumWidths = sections.map(({ columnCount, columnSizing }) => {
      const widths = columnSizing.widths.length ? columnSizing.widths :
        defaultColumnWidths(columnCount, 0, dataMinWidth, columnSizing.measureHeadings());
      return fixed + widths.reduce((sum, width) => sum + width, 0);
    });
    const canvasWidth = Math.max(viewportWidth, ...minimumWidths.filter((_, index) => !sections[index].element.hidden && !sections[index].frame.hidden));
    const root = document.getElementById("report-sections");
    root.style.width = canvasWidth + "px";
    root.style.setProperty("--report-viewport-width", viewportWidth + "px");
    root.style.setProperty("--point-index-width", pointWidth + "px");
    for (const [index, section] of sections.entries()) {
      const { columnCount, columnSizing } = section;
      const width = columnSizing.widths.length ? minimumWidths[index] : Math.max(minimumWidths[index], canvasWidth);
      section.retestLayout = { overflow: Math.max(0, width - viewportWidth), pinColumns: Boolean(firstPinned) };
      const dataWidths = columnSizing.widths.length ? columnSizing.widths : defaultColumnWidths(columnCount,
        width - fixed, dataMinWidth, columnSizing.measureHeadings(), columnCount === 3 ? [.9, 1.14, .96] : undefined);
      const table = section.table;
      table.style.width = width + "px";
      let group = table.querySelector("colgroup");
      if (!group) { group = element("colgroup"); table.prepend(group); }
      const spacerWidth = section.columnCount ? Math.max(0, width - fixed - dataWidths.reduce((sum, value) => sum + value, 0)) : 0;
      const widths = [pointWidth + (section.columnCount ? 0 : width - fixed), ...dataWidths, spacerWidth,
        ...trailing.filter(column => column.width).map(column => column.width)];
      group.replaceChildren(...widths.map(width => {
        const col = element("col");
        col.style.width = width + "px";
        return col;
      }));

      for (const row of table.rows) {
        row.cells[0].toggleAttribute("data-retest-pin-start", Boolean(pins.state.point));
        const cells = {
          qa: row.querySelector(".qa-status"),
          previousRetest: row.querySelector(".retest-history-column"),
          current: row.lastElementChild,
        };
        // Keep the active editor in the last cell so toggling another pin never moves its DOM.
        for (const column of trailing) {
          const cell = cells[column.key];
          if (!cell) continue;
          cell.toggleAttribute("data-retest-pin-end", Boolean(column.pinned));
          if (column.pinned) cell.style.setProperty("--retest-pin-end", column.offset + "px");
          else cell.style.removeProperty("--retest-pin-end");
        }
        const [first, second] = trailing.map(column => cells[column.key]);
        if (first && second && first.nextElementSibling !== second) row.insertBefore(first, second);
      }
      for (const column of trailing) {
        const button = table.tHead.querySelector(`[data-pin-column="${column.key}"]`);
        if (!button) continue;
        const name = column.key === "qa" ? "Статус" : Retest.historyLabel;
        button.disabled = !column.canPin;
        button.setAttribute("aria-pressed", String(Boolean(column.pinned)));
        button.title = column.canPin ? `${column.pinned ? "Открепить" : "Закрепить"} столбец «${name}»` :
          `На этой ширине нет места для закрепления столбца «${name}»`;
        button.setAttribute("aria-label", button.title);
      }
    }
  }

  function resizeRetestColumn(header, key, label) {
    const handle = createColumnResizer(header, width => {
      retestColumnWidths[key] = width;
      syncReportLayout();
    }, { label, fromStart: () => header.hasAttribute("data-retest-pin-end") });
    handle.classList.add("retest-column-resizer");
  }

  function syncReportLayout() {
    const viewportWidth = contentViewport.clientWidth;
    if (!viewportWidth || !sections.length || remarkReport) return;
    syncSectionHeadings(contentViewport, sections.map(section => section.element));
    if (view.hasAttribute("data-retest-table")) {
      layoutRetestTables(viewportWidth);
      const scrollLeft = Math.max(0, contentViewport.scrollLeft);
      for (const section of sections) {
        const state = window.QaReportSharedTableLayout.scrollState(section.retestLayout, scrollLeft);
        section.element.style.setProperty("--table-shift", `${state.offset}px`);
        section.element.toggleAttribute("data-retest-overlap-left", state.hiddenLeft);
        section.element.toggleAttribute("data-retest-overlap-right", state.hiddenRight);
      }
      return;
    }
    const desktop = matchMedia("(min-width: 761px)").matches;
    const key = JSON.stringify([viewportWidth, answerView, desktop, pins.state.qa, pins.state.point,
      [...selectedStatuses].sort(), sections.map(section => [section.element.hidden || section.frame.hidden, section.columnSizing.widths])]);
    if (key !== reportLayoutKey) {
      const styles = getComputedStyle(view);
      const width = name => parseFloat(styles.getPropertyValue(name));
      const qaWidth = width("--qa-status-width");
      const answerWidths = answerView === "table" ? [width("--answer-status-width"), width("--answer-comment-width")] : [];
      const indices = [...document.querySelectorAll("#report-sections .table-frame:not([hidden]) tbody tr:not([hidden]) .point-index")];
      const longest = indices.reduce((before, cell) => !before || cell.textContent.length > before.textContent.length ? cell : before, null);
      const range = document.createRange();
      if (longest) range.selectNodeContents(longest);
      const pointWidth = Math.max(64, longest ? Math.ceil(range.getBoundingClientRect().width) + 20 : 0);
      const pinAnswers = answerView === "table" && desktop;
      const fixedAnswersWidth = pinAnswers ? answerWidths.reduce((sum, width) => sum + width, 0) : 0;
      const pinColumns = pins.state.qa || pinAnswers;
      view.dataset.pinAnswers = String(pinAnswers);
      view.style.setProperty("--point-index-width", `${pointWidth}px`);
      view.style.setProperty("--pinned-answers-width", `${fixedAnswersWidth}px`);
      const plan = window.QaReportSharedTableLayout.plan({ viewportWidth, pointWidth,
        dataMinWidth: width("--report-data-min-width"), pinnedWidths: [qaWidth, ...answerWidths], pinColumns,
        sections: sections.map(({ columnCount, columnSizing, element, frame }) => ({ columnCount,
          columnWidths: columnSizing.widths.length ? columnSizing.widths : null, headingWidths: columnSizing.measureHeadings(), hidden: element.hidden || frame.hidden })),
      });
      const root = document.getElementById("report-sections");
      root.style.width = `${plan.canvasWidth}px`;
      root.style.setProperty("--report-viewport-width", `${viewportWidth}px`);
      sectionLayouts = plan.sections;
      sections.forEach((section, index) => {
        const layout = sectionLayouts[index];
        section.table.style.width = `${layout.width}px`;
        arrangeTableColumns(section.table, { pointWidth, columnCount: section.columnCount,
          columnWidth: layout.columnWidth, columnWidths: layout.columnWidths,
          spacerWidth: layout.spacerWidth, qaWidth, answerWidths, qaPinned: pins.state.qa, pinAnswers });
      });
      reportLayoutKey = key;
    }
    const scrollLeft = contentViewport.scrollLeft;
    document.getElementById("report-sections").style.setProperty("--report-scroll-left", `${scrollLeft}px`);
    sections.forEach((section, index) => {
      const layout = sectionLayouts[index];
      // Shorter sections stop at their own last column while sharing the report scrollbar.
      const state = window.QaReportSharedTableLayout.scrollState(layout, scrollLeft);
      const shiftData = layout.pinColumns && layout.spacerWidth > 0;
      section.element.style.setProperty("--data-shift", `${shiftData ? state.offset : 0}px`);
      section.element.style.setProperty("--table-shift", `${shiftData ? 0 : state.offset}px`);
      section.table.parentElement.classList.toggle("has-hidden-left", state.hiddenLeft);
      section.table.classList.toggle("has-pinned-overlap", state.hiddenRight);
    });
    if (!intro.hidden) introToggle.hidden = introContent.scrollHeight <= parseFloat(getComputedStyle(introContent).lineHeight) * 6 + 1;
  }
  const layoutObserver = new ResizeObserver(syncReportLayout);
  const sectionHeadingObserver = createSectionHeadingObserver();
  function layoutPointSelects() {
    answerStatusSelect.layout();
    timelineOrderSelect.layout();
  }
  let layoutFrame;
  contentViewport.addEventListener("scroll", () => {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = undefined;
      syncReportLayout();
      layoutPointSelects();
    });
  }, { passive: true });
  answerPanel.addEventListener("scroll", layoutPointSelects, { passive: true });
  window.addEventListener("resize", layoutPointSelects);
  layoutObserver.observe(contentViewport);
  layoutObserver.observe(introContent);
  layoutObserver.observe(overview);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, className) {
    const node = element("button", className, label);
    node.type = "button";
    return node;
  }

  function objectAction(icon, title, action) {
    const control = button(undefined, "object-action-button");
    control.title = title;
    control.setAttribute("aria-label", title);
    control.append(objectIcon(icon));
    control.addEventListener("click", action);
    return control;
  }

  function objectIcon(icon) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", `#shared-icon-${icon}`);
    svg.setAttribute("aria-hidden", "true");
    svg.append(use);
    return svg;
  }

  async function copyText(text, container, trigger) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const input = element("textarea", "clipboard-fallback");
      input.value = text;
      input.readOnly = true;
      container.append(input);
      input.select();
      try {
        if (!document.execCommand("copy")) throw new Error("Не удалось скопировать текст.");
      } finally {
        input.remove();
        trigger.focus({ preventScroll: true });
      }
    }
  }

  const sharedViewer = document.getElementById("shared-viewer");
  const viewerPart = name => document.getElementById(`shared-viewer-${name}`);
  const viewerKind = viewerPart("kind");
  const viewerTitle = viewerPart("title");
  const viewerDetail = viewerPart("detail");
  const viewerMessage = viewerPart("message");
  const viewerOptions = viewerPart("options");
  const viewerSource = viewerPart("source");
  const viewerText = viewerPart("text");
  const viewerLines = viewerPart("lines");
  const viewerImage = viewerPart("image");
  const viewerVideo = viewerPart("video");
  const viewerMedia = viewerPart("media");
  const viewerCopy = viewerPart("copy");
  const viewerWrap = viewerPart("wrap");
  const viewerReadable = viewerPart("readable");
  const viewerEncoding = viewerPart("encoding");
  const viewerFooter = viewerPart("footer");
  const viewerActionState = viewerPart("action-state");
  const viewerFileNotice = viewerPart("file-notice");
  const viewerDownload = viewerPart("download");
  const viewerRemove = viewerPart("remove");
  let viewerState;

  function setViewerMessage(text = "") {
    viewerMessage.textContent = text;
    viewerMessage.hidden = !text;
  }

  function updateViewerText() {
    const text = viewerReadable.checked ? viewerState.readable : viewerState.source;
    viewerText.textContent = text;
    viewerText.classList.toggle("wrap-lines", viewerState.kind === "file" && viewerWrap.checked);
    const count = text.split(/\r\n|\r|\n/).length;
    if (viewerState.kind === "code") {
      viewerLines.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
      viewerLines.scrollTop = viewerText.scrollTop;
      viewerDetail.textContent = lineCountLabel(count);
    } else {
      viewerActionState.textContent = text ? `${lineCountLabel(count)} · Только просмотр` : "Пустой файл";
      viewerCopy.textContent = "Копировать текст";
      viewerCopy.disabled = !text;
    }
  }

  function showViewerText({ text = "", readable, encoding, error }) {
    const tools = window.QaReportFilePreview;
    const code = viewerState.kind === "code";
    viewerState.source = text;
    viewerState.readable = code ? readable ?? formatReportCode(text) : tools.formatJson(tools.readableText(text));
    viewerDetail.textContent = [viewerState.detail, encoding?.toUpperCase()].filter(Boolean).join(" · ");
    viewerDetail.hidden = !viewerDetail.textContent;
    viewerOptions.hidden = false;
    viewerPart("encoding-control").hidden = !viewerState.decode;
    viewerPart("wrap-control").hidden = code || Boolean(error);
    viewerPart("readable-control").hidden = Boolean(error);
    viewerReadable.disabled = !code && viewerState.source === viewerState.readable;
    viewerSource.hidden = Boolean(error);
    viewerLines.hidden = !code;
    viewerFooter.hidden = code || Boolean(error);
    setViewerMessage(error);
    updateViewerText();
    viewerText.scrollTo(0, 0);
  }

  function clearViewerVideo() {
    if (viewerState?.kind !== "video") return;
    viewerVideo.pause();
    viewerVideo.removeAttribute("src");
    viewerVideo.load();
    URL.revokeObjectURL(viewerState.videoUrl);
  }

  function openSharedViewer({ title, kind, detail = "", trigger, content = {}, fileActions }) {
    clearViewerVideo();
    viewerState = { detail, trigger, kind, decode: content.decode, videoUrl: kind === "video" ? content.url : undefined, fileActions };
    viewerKind.textContent = { code: "Фрагмент кода", file: "Просмотр файла" }[kind] || "Вложение";
    viewerTitle.textContent = title;
    viewerTitle.title = title;
    viewerDetail.textContent = detail;
    viewerDetail.hidden = !detail;
    viewerText.textContent = "";
    viewerLines.textContent = "";
    viewerSource.hidden = viewerMedia.hidden = viewerOptions.hidden = viewerFooter.hidden = true;
    viewerDownload.hidden = !fileActions;
    viewerRemove.hidden = !fileActions?.remove;
    viewerDownload.disabled = viewerRemove.disabled = false;
    viewerFileNotice.textContent = "";
    viewerImage.hidden = kind !== "image";
    viewerVideo.hidden = kind !== "video";
    viewerImage.removeAttribute("src");
    viewerWrap.checked = viewerReadable.checked = true;
    viewerEncoding.value = "auto";
    setViewerMessage();
    if (kind === "image") {
      viewerImage.alt = content.alt;
      viewerImage.src = content.url;
      viewerMedia.hidden = false;
      viewerMedia.setAttribute("aria-label", "Изображение");
    } else if (kind === "video") {
      viewerVideo.src = content.url;
      viewerMedia.hidden = false;
      viewerMedia.setAttribute("aria-label", "Видео");
    } else if (kind === "attachment") {
      setViewerMessage(content.error || "Для этого файла доступно скачивание.");
    } else {
      showViewerText(content);
    }
    if (!sharedViewer.open) sharedViewer.showModal();
  }

  async function runViewerFileAction(action) {
    const state = viewerState;
    if (!state?.fileActions?.[action] || viewerDownload.disabled) return;
    viewerDownload.disabled = viewerRemove.disabled = true;
    viewerFileNotice.textContent = "";
    try {
      await state.fileActions[action]();
      if (sharedViewer.open && viewerState === state && action === "remove") sharedViewer.close();
    } catch (error) {
      if (viewerState === state) viewerFileNotice.textContent = error.message || "Не удалось выполнить действие с вложением.";
    } finally {
      if (viewerState === state) viewerDownload.disabled = viewerRemove.disabled = false;
    }
  }
  viewerDownload.addEventListener("click", () => runViewerFileAction("download"));
  viewerRemove.addEventListener("click", () => runViewerFileAction("remove"));
  viewerVideo.addEventListener("error", () => {
    if (viewerState?.kind !== "video") return;
    viewerMedia.hidden = true;
    setViewerMessage("Не удалось воспроизвести видео. Вложение можно скачать.");
  });
  viewerPart("close").addEventListener("click", () => sharedViewer.close());
  sharedViewer.addEventListener("close", () => {
    if (sharedViewer.open) return;
    viewerState?.trigger?.focus({ preventScroll: true });
    clearViewerVideo();
    viewerState = undefined;
    viewerText.textContent = "";
    viewerLines.textContent = "";
    viewerImage.removeAttribute("src");
  });
  viewerText.addEventListener("scroll", () => { viewerLines.scrollTop = viewerText.scrollTop; });
  viewerWrap.addEventListener("change", () => viewerText.classList.toggle("wrap-lines", viewerWrap.checked));
  viewerReadable.addEventListener("change", updateViewerText);
  viewerEncoding.addEventListener("change", () => {
    if (!viewerState?.decode) return;
    try {
      showViewerText(viewerState.decode(viewerEncoding.value));
    } catch (error) {
      showViewerText({ error: error.message });
    }
  });
  viewerCopy.addEventListener("click", async () => {
    const current = viewerState;
    const text = viewerText.textContent;
    try {
      await copyText(text, sharedViewer, viewerCopy);
      if (sharedViewer.open && viewerState === current && viewerText.textContent === text) viewerCopy.textContent = "Скопировано";
    } catch {
      if (sharedViewer.open && viewerState === current) viewerActionState.textContent = "Не удалось скопировать текст.";
    }
  });

  function appendText(node, text) {
    let end = 0;
    for (const link of window.QaReportTrackerLinks.wikiLinks(text)) {
      appendBareLinks(node, text.slice(end, link.index));
      node.append(externalLink(link.href, link.label) || link.label);
      end = link.end;
    }
    appendBareLinks(node, text.slice(end));
  }

  function appendBareLinks(node, text) {
    let end = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      let url = match[0].replace(/[.,;!?:]+$/, "");
      let excessClosing = (url.match(/\)/g)?.length || 0) - (url.match(/\(/g)?.length || 0);
      while (excessClosing > 0 && url.endsWith(")")) {
        url = url.slice(0, -1);
        excessClosing--;
      }
      const link = externalLink(url);
      if (!link) continue;
      node.append(text.slice(end, match.index), link);
      end = match.index + url.length;
    }
    node.append(text.slice(end));
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? dateFormat.format(date) : "";
  }

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} Б`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
    return `${(bytes / (1024 * 1024)).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} МБ`;
  }

  async function request(path = "", options = {}) {
    const corporateSession = document.documentElement.dataset.corporateSession === "required";
    let csrf;
    if (corporateSession && options.method && options.method !== "GET") {
      const response = await fetch("/api/auth/csrf", { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error("Не удалось подтвердить вход. Откройте отчёт заново.");
      csrf = (await response.json()).csrfToken;
    }
    const round = workflow?.round || requestedRound;
    const pinned = round && !path.includes("?") && (!path || /^\/(?:files|answer-files)\//.test(path)) && (!options.method || options.method === "GET");
    const response = await fetch(`${api}${path}${pinned ? "?round=" + round : ""}`, {
      method: options.method || "GET",
      headers: { "X-QA-Report-Token": token, Authorization: `Bearer ${token}`, ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(round && { "X-QA-Report-Round": String(round) }),
        ...(workflow?.revision !== undefined && { "X-QA-Report-Workflow-Revision": String(workflow.revision) }),
        ...(options.accountToken ? { "X-QA-Report-Session": options.accountToken } : {}),
        ...(csrf ? { "X-QA-CSRF-Token": csrf } : {}) },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      credentials: corporateSession ? "same-origin" : "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(/^\/(?:files|answer-files|point-files|retest-files)(?:\/|$)/.test(path) ? 60000 : 30000),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const message = response.status === 404 || (response.status === 401 && payload?.errorCode !== "REPORT_SIGN_IN_REQUIRED")
        ? "Отчёт или файл недоступен по этой ссылке."
        : payload?.error || `Ошибка сервера (${response.status}).`;
      throw Object.assign(new Error(message), { status: response.status, errorCode: payload?.errorCode || payload?.code });
    }
    return response;
  }

  let accountConfig;
  async function answerAttachmentSession() {
    accountConfig ||= fetch("/api/shared-reports/account", { credentials: document.documentElement.dataset.corporateSession === "required" ? "same-origin" : "omit", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(15_000) }).then(async response => {
      if (!response.ok) throw new Error("Не удалось проверить вход. Повторите загрузку.");
      return (await response.json()).publishableKey;
    }).catch(error => { accountConfig = undefined; throw error; });
    const publishableKey = await accountConfig;
    if (!publishableKey) return null;
    const account = await import("/report-account-dialog.js?v=4");
    if (!await account.sessionToken(publishableKey, true)) {
      if (!await account.signIn(publishableKey, "Войти, чтобы прикрепить файл")) throw new Error("Войдите, чтобы прикрепить файл.");
      if (!await account.sessionToken(publishableKey, true)) throw new Error("Не удалось проверить вход. Повторите загрузку.");
    }
    return () => account.sessionToken(publishableKey);
  }

  async function getReport() {
    const { report } = await (await request()).json();
    for (const answer of report.answers || []) {
      if (answer.status === "in_progress") answer.status = "unreviewed";
    }
    return report;
  }

  async function rasterPreview(blob, type) {
    const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const marker = String.fromCharCode(...bytes);
    const signatures = {
      "image/png": marker.startsWith("\x89PNG\r\n\x1a\n"),
      "image/jpeg": marker.startsWith("\xff\xd8\xff"),
      "image/gif": marker.startsWith("GIF87a") || marker.startsWith("GIF89a"),
      "image/webp": marker.startsWith("RIFF") && marker.slice(8) === "WEBP",
    };
    if (!signatures[type]) throw new Error("Предпросмотр недоступен. Можно скачать файл.");
    return new Blob([blob], { type });
  }

  async function createImagePreview(blob, type) {
    const url = URL.createObjectURL(await rasterPreview(blob, type));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return url;
    } catch {
      URL.revokeObjectURL(url);
      throw new Error("Не удалось открыть изображение.");
    }
  }

  function queueThumbnail(load) {
    thumbnailQueue.push(load);
    loadThumbnails();
  }

  function loadThumbnails() {
    const maxActive = 3;
    while (activeThumbnailLoads < maxActive && thumbnailQueue.length) {
      activeThumbnailLoads++;
      thumbnailQueue.shift()().finally(() => {
        activeThumbnailLoads--;
        loadThumbnails();
      });
    }
  }

  function loadImagePreview(file, path) {
    if (!imagePreviews.has(path)) {
      const pending = (async () => {
        const blob = await (await request(path)).blob();
        const url = await createImagePreview(blob, file.type);
        imagePreviewUrls.add(url);
        return url;
      })().catch(error => {
        imagePreviews.delete(path);
        throw error;
      });
      imagePreviews.set(path, pending);
    }
    return imagePreviews.get(path);
  }

  async function downloadAttachment(file, path) {
    const blob = await (await request(path)).blob();
    const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
    const link = element("a");
    link.href = url;
    link.download = file.name.replace(/[\\/\u0000-\u001f\u007f-\u009f]/g, "_").trim() || "вложение";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function fileExtension(file) {
    return /\.([a-z0-9]{1,6})$/i.exec(file.name)?.[1].toUpperCase() || "ФАЙЛ";
  }

  async function videoPreviewUrl(file, path) {
    const blob = await (await request(path)).blob();
    const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const signature = String.fromCharCode(...bytes);
    const valid = file.type === "video/webm" ? signature.startsWith("\x1a\x45\xdf\xa3") : signature.slice(4, 8) === "ftyp";
    if (!valid) throw new Error("Не удалось открыть видео. Вложение можно скачать.");
    return URL.createObjectURL(new Blob([blob], { type: file.type }));
  }

  async function videoThumbnail(file, path) {
    const url = await videoPreviewUrl(file, path);
    const video = element("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let timeout;
    try {
      await new Promise((resolve, reject) => {
        timeout = setTimeout(reject, 4000);
        video.addEventListener("loadeddata", resolve, { once: true });
        video.addEventListener("error", reject, { once: true });
        video.src = url;
      });
      const canvas = element("canvas");
      const scale = Math.min(1, 320 / video.videoWidth, 200 / video.videoHeight);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      const thumbnail = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .8));
      if (!thumbnail) throw new Error("Не удалось создать миниатюру видео.");
      const src = URL.createObjectURL(thumbnail);
      imagePreviewUrls.add(src);
      return { src, duration: video.duration };
    } finally {
      clearTimeout(timeout);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  async function readTextAttachment(file, path) {
    const bytes = new Uint8Array(await (await request(path)).arrayBuffer());
    const decode = encoding => window.QaReportFilePreview.decodeBytes(file, bytes, encoding);
    try { return { ...decode("auto"), decode }; }
    catch (error) { return { error: error.message, decode }; }
  }

  function attachmentFileActions(file, path, remove) {
    return { download: () => downloadAttachment(file, path), remove };
  }

  function fileCardContents(file, extension, detail) {
    const body = element("span", "file-card-body");
    const name = element("strong", "file-name file-card-name", file.name);
    name.title = file.name;
    body.append(name, element("span", "file-size file-card-meta", detail));
    return [element("span", "file-type-badge", extension), body];
  }

  const actionMenu = element("div", "answer-attachment-menu");
  actionMenu.id = "answer-attachment-menu";
  actionMenu.setAttribute("popover", "auto");
  actionMenu.setAttribute("role", "group");
  actionMenu.setAttribute("aria-label", "Действия с вложением");
  document.body.append(actionMenu);
  let actionMenuTrigger;
  actionMenu.addEventListener("beforetoggle", event => {
    if (event.newState === "closed") actionMenuTrigger?.setAttribute("aria-expanded", "false");
  });

  actionMenu.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    actionMenu.hidePopover();
    actionMenuTrigger?.focus({ preventScroll: true });
  });

  function showActionMenu(trigger, items, label = "Действия с вложением") {
    const wasOpen = actionMenuTrigger === trigger && actionMenu.matches(":popover-open");
    actionMenu.hidePopover();
    if (wasOpen) return;
    actionMenuTrigger = trigger;
    actionMenu.setAttribute("aria-label", label);
    actionMenu.classList.toggle("report-editor-menu", trigger.classList.contains("report-editor-trigger"));
    actionMenu.replaceChildren(...items.map(([icon, label, action]) => {
      const control = button(label);
      control.prepend(objectIcon(icon));
      control.addEventListener("click", () => {
        actionMenu.hidePopover();
        trigger.focus({ preventScroll: true });
        action();
      });
      return control;
    }));
    actionMenu.showPopover();
    trigger.setAttribute("aria-expanded", "true");
    const anchor = trigger.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const left = Math.max(8, Math.min(anchor.right - actionMenu.offsetWidth, clientWidth - actionMenu.offsetWidth - 8));
    const below = anchor.bottom + 6;
    const placeAbove = below + actionMenu.offsetHeight > clientHeight - 8;
    actionMenu.dataset.popupSide = placeAbove ? "above" : "below";
    actionMenu.style.left = `${left}px`;
    actionMenu.style.top = `${placeAbove ? Math.max(8, anchor.top - actionMenu.offsetHeight - 6) : below}px`;
    actionMenu.firstElementChild.focus({ preventScroll: true });
  }

  window.addEventListener("scroll", event => {
    if (event.target !== actionMenu) actionMenu.hidePopover();
  }, { capture: true, passive: true });
  window.addEventListener("resize", () => actionMenu.hidePopover());

  function applyAnswerImageLayout(item, { align = "left", width } = {}) {
    item.dataset.align = align;
    if (width === undefined) {
      delete item.dataset.width;
      item.style.removeProperty("--answer-image-width");
    } else {
      item.dataset.width = width;
      item.style.setProperty("--answer-image-width", `${width}%`);
    }
  }

  function addAnswerImageResize(item, object, changed) {
    const handle = element("span", "answer-image-resize");
    handle.tabIndex = 0;
    handle.title = "Потяните угол, чтобы изменить размер";
    handle.setAttribute("role", "slider");
    handle.setAttribute("aria-label", "Ширина изображения");
    handle.setAttribute("aria-valuemin", "25");
    handle.setAttribute("aria-valuemax", "100");
    handle.append(objectIcon("resize"));
    object.append(handle);
    let drag;

    function measuredWidth() {
      return Math.min(100, Math.max(25, Math.round(object.getBoundingClientRect().width * 100 / item.clientWidth) || 100));
    }

    function layout(width) {
      applyAnswerImageLayout(item, { align: item.dataset.align, width });
      handle.setAttribute("aria-valuenow", String(width ?? measuredWidth()));
    }

    function resize(width) {
      layout(Math.min(100, Math.max(25, Math.round(width))));
    }

    handle.setAttribute("aria-valuenow", item.dataset.width || "100");
    handle.addEventListener("focus", () => handle.setAttribute("aria-valuenow", String(item.dataset.width ?? measuredWidth())));
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || drag || !item.clientWidth) return;
      event.preventDefault();
      actionMenu.hidePopover();
      const direction = item.dataset.align === "right" ? -1 : item.dataset.align === "center" ? 2 : 1;
      const width = measuredWidth();
      drag = { id: event.pointerId, start: event.clientX, width, previous: item.dataset.width, scale: direction * 100 / item.clientWidth };
      item.draggable = false;
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      resize(drag.width + (event.clientX - drag.start) * drag.scale);
    });
    function stopResize(event) {
      if (drag?.id !== event.pointerId) return;
      const { width, previous } = drag;
      drag = undefined;
      item.draggable = true;
      if (event.type !== "pointerup" || Number(item.dataset.width) === width) layout(previous);
      else if (item.dataset.width !== previous) changed();
    }
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(type, stopResize);
    handle.addEventListener("keydown", event => {
      const width = Number(item.dataset.width ?? measuredWidth());
      const next = { ArrowLeft: width - 5, ArrowDown: width - 5, ArrowRight: width + 5, ArrowUp: width + 5,
        Home: 25, End: 100 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      resize(next);
      changed();
    });
    return () => { resize(100); changed(); };
  }

  async function answerImageClipboardBlob(file, path) {
    const bytes = await rasterPreview(await (await request(path)).blob(), file.type);
    if (bytes.type === "image/png") return bytes;
    const bitmap = await createImageBitmap(bytes);
    const canvas = element("canvas");
    try {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
    } finally { bitmap.close(); }
    const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("Не удалось скопировать изображение.");
    return png;
  }

  async function answerFileClipboardBlob(file, path) {
    const bytes = await (await request(path)).blob();
    const extension = fileExtension(file);
    const card = element("figure", "cell-file");
    card.contentEditable = "false";
    card.dataset.attachmentId = crypto.randomUUID();
    card.dataset.fileName = file.name;
    card.dataset.fileExtension = extension;
    card.dataset.fileSize = file.size;
    card.dataset.mimeType = file.type;
    card.dataset.dataUrl = `data:${file.type};base64,${await readFileData(bytes)}`;
    card.append(...fileCardContents(file, extension, formatSize(file.size)));
    return new Blob([card.outerHTML], { type: "text/html" });
  }

  async function copyAnswerAttachment(file, path, imageFile, trigger) {
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      try {
        const clipboard = imageFile
          ? { "image/png": answerImageClipboardBlob(file, path) }
          : { "text/html": answerFileClipboardBlob(file, path), "text/plain": new Blob([file.name], { type: "text/plain" }) };
        await navigator.clipboard.write([new ClipboardItem(clipboard)]);
        return imageFile ? "Изображение скопировано." : "Файл скопирован.";
      } catch { /* The clipboard may only accept plain text. */ }
    }
    await copyText(file.name, document.body, trigger);
    return "Имя файла скопировано.";
  }

  function fileItem(file, path = `/files/${encodeURIComponent(file.id)}`, { attachment, editor, compact } = {}) {
    const item = element(attachment ? "span" : "li", "file");
    const editorCard = attachment && !compact;
    const object = element("span", "file-object");
    const actions = element("span", "object-action-panel");
    const message = element("span", "file-error");
    const detail = formatSize(file.size);
    const imageFile = rasterTypes.has(file.type);
    const videoFile = Boolean(attachment) && videoTypes.has(file.type);
    const filePreview = window.QaReportFilePreview;
    const textFile = filePreview.isText(file.name, file.type) && file.size <= filePreview.MAX_BYTES;
    message.setAttribute("role", "status");
    const unavailable = element("span", "file-unavailable");
    const unavailableName = element("span", "file-name", file.name);
    unavailableName.title = file.name;
    const unavailableMessage = element("span", "file-error");
    unavailableMessage.setAttribute("role", "status");
    const retry = button("Повторить", "file-retry");
    unavailable.append(unavailableName, unavailableMessage, retry);
    unavailable.hidden = true;
    let card;
    let openPreview;
    let retryLoad;
    let loading = false;
    let removeAttachment;
    retry.addEventListener("click", () => retryLoad?.());

    function setUnavailable(failed) {
      item.toggleAttribute("data-load-failed", failed);
      unavailable.hidden = !failed;
      card.hidden = failed;
      actions.hidden = failed && !attachment;
      unavailableMessage.textContent = failed
        ? (imageFile ? "Не удалось загрузить изображение." : "Не удалось загрузить файл.") : "";
    }

    async function loadAttachment(action, control, onReady) {
      if (loading) return;
      loading = true;
      retryLoad = () => loadAttachment(action, control, onReady);
      const busyControl = unavailable.hidden ? control : retry;
      busyControl.setAttribute("aria-busy", "true");
      if (busyControl === retry) retry.textContent = "Загружаем…";
      message.textContent = "";
      let content;
      try {
        content = await action();
      } catch {
        const focused = document.activeElement === control;
        setUnavailable(true);
        if (focused) retry.focus({ preventScroll: true });
        return;
      } finally {
        loading = false;
        busyControl.removeAttribute("aria-busy");
        if (busyControl === retry) retry.textContent = "Повторить";
      }
      const focused = document.activeElement === retry;
      setUnavailable(false);
      if (focused) control.focus({ preventScroll: true });
      if (item.isConnected) onReady?.(content);
    }

    let downloading = false;
    const download = async () => {
      if (!attachment) return loadAttachment(() => downloadAttachment(file, path), downloadButton);
      if (downloading) return;
      downloading = true;
      downloadButton.setAttribute("aria-busy", "true");
      message.textContent = "";
      try {
        await downloadAttachment(file, path);
      } catch {
        message.textContent = "Не удалось скачать вложение. Попробуйте ещё раз.";
      } finally {
        downloading = false;
        downloadButton.removeAttribute("aria-busy");
      }
    };
    const downloadButton = objectAction("download", `Скачать ${file.name}`, download);
    downloadButton.classList.add(attachment ? "answer-attachment-download" : "attachment-content-action");

    if (imageFile) {
      const preview = card = button(undefined, "file-preview");
      const spinner = element("span", "shared-spinner");
      spinner.setAttribute("aria-hidden", "true");
      preview.append(spinner);
      object.classList.add("image-object");
      preview.setAttribute("aria-label", `Открыть ${file.name}`);
      preview.setAttribute("aria-haspopup", "dialog");
      preview.title = file.name;
      const showImage = url => {
        if (!preview.querySelector("img")) {
          const image = element("img");
          image.src = url;
          image.alt = "";
          image.draggable = false;
          preview.replaceChildren(image);
          if (compact) {
            const expand = element("span", "answer-image-expand");
            expand.append(objectIcon("expand"));
            preview.append(expand);
          }
        }
      };
      const load = () => loadImagePreview(file, path);
      let openWhenReady = false;
      const loadThumbnail = () => loadAttachment(load, preview, url => {
        showImage(url);
        if (!openWhenReady) return;
        openWhenReady = false;
        if (sharedViewer.open) return;
        openSharedViewer({
          title: "Просмотр изображения", kind: "image", trigger: preview, content: { url, alt: file.name },
          fileActions: attachmentFileActions(file, path, removeAttachment),
        });
      });
      openPreview = () => { openWhenReady = true; loadThumbnail(); };
      preview.addEventListener("click", openPreview);
      const loadVisibleThumbnail = async () => {
        if (unavailable.hidden && !preview.querySelector("img")) await loadThumbnail();
      };
      if (thumbnailObserver) {
        thumbnailLoads.set(preview, loadVisibleThumbnail);
        thumbnailObserver.observe(preview);
      } else {
        queueThumbnail(loadVisibleThumbnail);
      }
    } else {
      card = attachment || textFile ? button(undefined, "file-card") : element("span", "file-card");
      const extension = fileExtension(file);
      card.append(...fileCardContents(file, extension, editorCard || textFile ? detail : `${detail} · Доступно для скачивания`));
      if (textFile || attachment) {
        card.setAttribute("aria-label", `Открыть ${file.name}`);
        card.setAttribute("aria-haspopup", "dialog");
        const open = (kind, content) => openSharedViewer({ title: file.name, kind, detail: `${extension} · ${detail}`,
          trigger: card, content, fileActions: attachmentFileActions(file, path, removeAttachment) });
        openPreview = () => {
          if (sharedViewer.open) return;
          if (textFile) loadAttachment(() => readTextAttachment(file, path), card, content => open("file", content));
          else if (videoFile) loadAttachment(async () => {
            const url = await videoPreviewUrl(file, path);
            if (item.isConnected && !sharedViewer.open) return url;
            URL.revokeObjectURL(url);
          }, card, url => { if (url) open("video", { url }); });
          else open("attachment");
        };
        card.addEventListener("click", openPreview);
      }
    }
    if (!editor) actions.append(downloadButton);
    if (attachment) {
      item.classList.add("answer-attachment", compact ? "answer-attachment-compact" : "answer-attachment-editor");
      item.dataset.answerAttachment = file.id;
      item.contentEditable = "false";
      if (imageFile) applyAnswerImageLayout(item, attachment);
      if (editor) {
        item.classList.add("answer-attachment-editable");
        removeAttachment = addAnswerAttachmentActions({
          item, object, file, path, editor, actions, message, imageFile, openPreview,
          download,
        });
        attachmentRemovers.set(item, removeAttachment);
      }
    }
    object.prepend(card, unavailable);
    object.append(actions);
    if (compact && imageFile) {
      const name = element("span", "file-name answer-image-name", file.name);
      name.title = file.name;
      object.append(name);
    }
    item.append(object, message);
    return item;
  }

  function addAnswerAttachmentActions({ item, object, file, path, editor, actions, message, imageFile, openPreview, download }) {
    const changed = () => editor.dispatchEvent(new Event("answer-attachment-change"));
    async function removeAttachment() {
      if (remove.disabled) return;
      remove.disabled = true;
      remove.setAttribute("aria-busy", "true");
      const stateKey = `delete:${file.id}`;
      setAnswerSaveState(stateKey, "saving");
      message.textContent = "";
      try {
        await request(path, { method: "DELETE", accountToken: file.retestRound ? await getSessionToken() : undefined });
        const key = answerKey(file.sectionId, file.rowId);
        const attachments = file.retestRound ? retestFiles : answerFiles;
        attachments.set(key, (attachments.get(key) || []).filter(entry => entry.id !== file.id));
        attachmentMoves.get(editor)?.delete(file.id);
        // The answer may have rerendered while the request was in flight.
        for (const card of editor.querySelectorAll("[data-answer-attachment]")) {
          if (card.dataset.answerAttachment === file.id) card.remove();
        }
        changed();
        setAnswerSaveState(stateKey, "saved");
        if (!document.activeElement || document.activeElement === document.body) editor.focus({ preventScroll: true });
      } catch (error) {
        message.textContent = error.message || "Не удалось удалить вложение.";
        setAnswerSaveState(stateKey, "error");
        remove.disabled = false;
        remove.removeAttribute("aria-busy");
        throw error;
      }
    }
    const remove = objectAction("trash", `Удалить ${file.name}`, () => removeAttachment().catch(() => {}));
    remove.classList.add("object-action-danger", "answer-attachment-remove");
    const copy = objectAction("copy", imageFile ? "Копировать изображение" : "Копировать файл", async () => {
      if (copy.hasAttribute("aria-busy")) return;
      copy.setAttribute("aria-busy", "true");
      try { message.textContent = await copyAnswerAttachment(file, path, imageFile, copy); }
      catch { message.textContent = "Не удалось скопировать вложение."; }
      finally { copy.removeAttribute("aria-busy"); }
    });
    const fullWidth = imageFile && addAnswerImageResize(item, object, changed);
    const more = objectAction("more", "Ещё действия", () => {
      const items = imageFile ? [
        ["download", "Скачать изображение", download],
        ...[["left", "слева"], ["center", "по центру"], ["right", "справа"]].map(([align, label]) =>
          [`align-${align}`, `Выровнять ${label}`, () => {
            applyAnswerImageLayout(item, { align, width: item.dataset.width });
            changed();
          }]),
        ["stretch", "По ширине ячейки", fullWidth],
      ] : [["eye", "Просмотреть файл", openPreview], ["download", "Скачать файл", download]];
      showActionMenu(more, items);
    });
    more.setAttribute("aria-controls", actionMenu.id);
    more.setAttribute("aria-expanded", "false");
    actions.append(copy, remove, more);
    item.addEventListener("keydown", event => {
      if (["Backspace", "Delete"].includes(event.key) && !event.target.matches("input, select")) {
        event.preventDefault();
        remove.click();
      }
    });
    item.draggable = true;
    item.addEventListener("dragstart", event => {
      if (event.target.closest(".object-action-panel, .answer-image-resize")) { event.preventDefault(); return; }
      draggedAnswerAttachment = { item, file, path, removeAttachment };
      event.dataTransfer.setData("application/x-qa-report-answer-attachment", file.id);
      event.dataTransfer.effectAllowed = "move";
    });
    item.addEventListener("dragend", () => { draggedAnswerAttachment = undefined; });
    return removeAttachment;
  }

  async function copyCode(text, language, trigger) {
    const jiraCode = `{code}\n${text}\n{code}`;
    const snippet = element("pre", "cell-code-block");
    snippet.dataset.qaCodeSnippet = "true";
    snippet.dataset.language = language;
    snippet.append(element("code", "", text));
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([jiraCode], { type: "text/plain" }),
        "text/html": new Blob([snippet.outerHTML], { type: "text/html" }),
      })]);
    } catch {
      await copyText(jiraCode, document.body, trigger);
    }
  }

  function codeBlock(text, language = "text") {
    const block = createCodePreview(text, ({ text, readable, detail, trigger }) => openSharedViewer({
      title: "Просмотр кода", kind: "code", detail, trigger, content: { text, readable },
    }));
    const actions = element("div", "object-action-panel");
    const message = element("span", "object-action-feedback");
    message.setAttribute("role", "status");
    const copy = objectAction("copy", "Копировать код", async () => {
      message.textContent = "";
      try {
        await copyCode(text, language, copy);
        message.textContent = "Код скопирован.";
      } catch {
        message.textContent = "Не удалось скопировать код.";
      }
    });
    actions.append(copy);
    block.append(actions, message);
    return block;
  }

  function appendRichContent(target, fragments, appendAttachment, autoLink = true) {
    const format = window.QaReportTextFormat;
    for (const fragment of fragments) {
      const { type, tag, text } = fragment;
      if (type === "attachment") appendAttachment(fragment.id, target);
      else if (type === "code") target.append(codeBlock(text, fragment.language));
      else if (type === "text") {
        if (autoLink) appendText(target, text);
        else target.append(text);
      } else if (type === "element" && format.tags.has(tag)) {
        const child = tag === "a" ? externalLink(fragment.href, "") : element(tag);
        if (!child) continue;
        if (tag === "a") child.removeAttribute("title");
        if (tag === "code") child.className = "report-inline-code";
        format.applyStyles(child, format.normalizeStyles(fragment.styles));
        appendRichContent(child, fragment.children, appendAttachment, autoLink && tag !== "a" && tag !== "code");
        target.append(child);
      }
    }
  }

  function appendFormattedContent(node, fragments, appendAttachment) {
    let prose;
    for (const [index, fragment] of fragments.entries()) {
      let { type, text } = fragment;
      if (type === "attachment") {
        appendAttachment(fragment.id, node);
        prose = undefined;
        continue;
      }
      if (type === "rich-text") {
        const rich = element("div", "report-rich-text");
        appendRichContent(rich, fragment.children, appendAttachment);
        node.append(rich);
        prose = undefined;
        continue;
      }
      if (type === "code") {
        node.append(codeBlock(text, fragment.language));
        prose = undefined;
        continue;
      }
      if (type === "text") {
        if (["code", "attachment"].includes(fragments[index - 1]?.type)) text = text.replace(/^\n+/, "");
        if (["code", "attachment"].includes(fragments[index + 1]?.type)) text = text.replace(/\n+$/, "");
        if (!text) continue;
      }
      if (!prose) {
        prose = element("p", "prose");
        node.append(prose);
      }
      if (type === "inline-code") prose.append(element("code", "report-inline-code", text));
      else if (type === "link") prose.append(externalLink(fragment.href, text) || text);
      else appendText(prose, text);
    }
  }

  function appendContent(node, content) {
    const attached = (content?.attachments || []).map(id => files.get(id)).filter(Boolean);
    const placed = new Set();
    if (content?.fragments?.length) appendFormattedContent(node, content.fragments, (id, target) => {
      const file = attached.find(file => file.id === id);
      if (!file) return;
      appendFiles(target, [file]);
      placed.add(id);
    });
    else if (content?.text) {
      const prose = element("p", "prose");
      appendText(prose, content.text);
      node.append(prose);
    }
    // Snapshots published before attachment positions were saved keep their files.
    appendFiles(node, attached.filter(file => !placed.has(file.id)));
  }

  function appendFiles(node, attached) {
    if (attached.length) {
      const list = element("ul", "files");
      for (const file of attached) {
        if (!file.pending) {
          list.append(fileItem(file));
          continue;
        }
        const card = element("li", "file file-pending");
        card.append(element("span", "file-name", file.name), element("span", "file-size", "Вложение ещё не опубликовано"));
        if (!pendingAttachmentCards.has(file.id)) pendingAttachmentCards.set(file.id, []);
        pendingAttachmentCards.get(file.id).push(card);
        list.append(card);
      }
      node.append(list);
    }
  }

  function watchPendingAttachments() {
    if (!pendingAttachmentCards.size) return;
    setTimeout(async () => {
      if (!document.hidden) {
        try {
          const { pending } = await (await request("/attachment-status")).json();
          const stillPending = new Set(pending);
          for (const [id, cards] of pendingAttachmentCards) {
            if (stillPending.has(id)) continue;
            const file = files.get(id);
            file.pending = false;
            for (const card of cards) card.replaceWith(fileItem(file));
            pendingAttachmentCards.delete(id);
          }
        } catch (error) {
          if (error.status === 404) return;
        }
      }
      watchPendingAttachments();
    }, 5_000);
  }

  const answerKey = (sectionId, rowId) => JSON.stringify([sectionId, rowId]);

  function rememberAnswerFile(file) {
    const key = answerKey(file.sectionId, file.rowId);
    const attachments = file.retestRound ? retestFiles : answerFiles;
    const items = attachments.get(key) || [];
    if (items.some(item => item.id === file.id)) return;
    items.push(file);
    attachments.set(key, items);
  }

  function answerAttachment(file, attachment, { editor, compact } = {}) {
    const kind = file.retestRound ? "retest-files" : "answer-files";
    return fileItem(file, `/${kind}/${encodeURIComponent(file.id)}`, { attachment: attachment || {}, editor, compact });
  }

  function renderAnswerComment(target, value, key, editor, files = answerFiles.get(key) || [], includeUnplaced = true) {
    const unplaced = new Map(files.map(file => [file.id, file]));
    const uploading = [...target.querySelectorAll("[data-answer-upload]")];
    if (!editor && !value?.commentDocument) appendContent(target, { text: value?.comment });
    else {
      commentTools.render(target, value?.comment, value?.commentDocument, attachment => {
        const file = unplaced.get(attachment.id);
        if (!file) return null;
        unplaced.delete(file.id);
        return answerAttachment(file, attachment, { editor });
      });
    }
    if (includeUnplaced) {
      for (const file of unplaced.values()) target.append(answerAttachment(file, null, { editor }));
    }
    target.append(...uploading);
    if (editor) commentTools.ensureAttachmentCaret(editor);
  }

  function readFileData(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(reader.result.slice(reader.result.indexOf(",") + 1)));
      reader.addEventListener("error", () => reject(new Error("Не удалось прочитать файл.")));
      reader.readAsDataURL(file);
    });
  }

  function uploadErrorMessage(error) {
    if (!navigator.onLine) return "Нет подключения к сети. Подключитесь к интернету и нажмите «Повторить».";
    if (["TimeoutError", "AbortError"].includes(error?.name)) return "Загрузка заняла слишком много времени. Нажмите «Повторить».";
    if (error?.name === "TypeError") return "Не удалось загрузить файл. Проверьте подключение и нажмите «Повторить».";
    if (error?.status >= 500) return "Сервер временно не принимает файлы. Повторите загрузку позже.";
    if (error?.status === 413) return "Файл превышает допустимый размер. Выберите файл до 10 МБ.";
    if (error?.status === 401 || error?.status === 403) return "Не удалось подтвердить доступ к загрузке. Откройте отчёт заново и повторите попытку.";
    if (error?.name !== "SyntaxError" && /[А-Яа-яЁё]/.test(error?.message || "") && error.message.length <= 300) return error.message;
    return "Не удалось загрузить файл. Нажмите «Повторить». Текст комментария сохранён.";
  }

  function addAnswerFilePicker(comment, editor, sectionId, rowId, retest = false) {
    const picker = element("input");
    picker.type = "file";
    picker.multiple = true;
    picker.hidden = true;
    editor.append(picker);

    const notice = element("p", "file-error answer-upload-notice");
    notice.setAttribute("role", "status");
    editor.append(notice);
    const pending = new Map();
    const moves = new Map();
    attachmentMoves.set(comment, moves);
    const key = answerKey(sectionId, rowId);
    const uploadPath = retest ? "/retest-files" : "/answer-files";
    let uploading = false;
    let pickerRange;

    async function finishCancellation(entry) {
      if (entry.submitted) {
        setAnswerSaveState(entry.stateKey, "saving");
        try {
          await request(`${uploadPath}/${entry.id}`, {
            method: "DELETE", accountToken: retest ? await getSessionToken() : undefined,
          });
        } catch (error) {
          if (error.status !== 404) {
            entry.cleanupRetry.hidden = false;
            setAnswerSaveState(entry.stateKey, "error");
            return;
          }
        }
      }
      entry.cleanupRetry.remove();
      setAnswerSaveState(entry.stateKey, "saved");
    }

    async function uploadPending() {
      if (uploading) return;
      uploading = true;
      let access;
      try {
        for (;;) {
          const entry = [...pending.values()].find(item => item.queued);
          if (!entry) break;
          entry.queued = false;
          entry.uploading = true;
          entry.retry.hidden = true;
          entry.item.setAttribute("aria-busy", "true");
          entry.spinner.hidden = false;
          entry.message.textContent = "";
          setAnswerSaveState(entry.stateKey, "saving");
          try {
            let accountToken;
            if (retest) accountToken = await getSessionToken();
            else {
              access ||= answerAttachmentSession();
              const sessionToken = await access;
              accountToken = await sessionToken?.();
            }
            if (!pending.has(entry.id)) continue;
            const data = await readFileData(entry.file);
            if (!pending.has(entry.id)) continue;
            entry.submitted = true;
            const response = await request(uploadPath, {
              method: "POST",
              accountToken,
              body: { id: entry.id, sectionId, rowId, name: entry.file.name, type: entry.file.type, data,
                ...pointBindings.get(answerKey(sectionId, rowId)) },
            });
            const { file } = await response.json();
            if (!file || file.id !== entry.id || file.sectionId !== sectionId || file.rowId !== rowId ||
                typeof file.name !== "string" || typeof file.type !== "string" || !Number.isSafeInteger(file.size) || file.size !== entry.file.size) {
              throw new Error("Сервер не подтвердил загрузку файла. Нажмите «Повторить». Текст комментария сохранён.");
            }
            const previewUrl = await entry.preview;
            if (!pending.has(entry.id)) continue;
            if (previewUrl) {
              if (file.type === entry.file.type) {
                imagePreviews.set(`${uploadPath}/${encodeURIComponent(file.id)}`, entry.preview);
                imagePreviewUrls.add(previewUrl);
              } else URL.revokeObjectURL(previewUrl);
            }
            rememberAnswerFile(file);
            if (![...comment.querySelectorAll("[data-answer-attachment]")].some(card => card.dataset.answerAttachment === file.id)) {
              const card = answerAttachment(file, entry.layout, { editor: comment });
              if (comment.contains(entry.item)) entry.item.replaceWith(card);
              else commentTools.insertAttachment(comment, card);
            }
            pending.delete(entry.id);
            if (entry.removeSource) moves.set(entry.id, { removeSource: entry.removeSource, notice });
            entry.item.remove();
            entry.cleanupRetry.remove();
            comment.dispatchEvent(new Event("answer-attachment-change"));
            setAnswerSaveState(entry.stateKey, "saved");
          } catch (error) {
            if (pending.has(entry.id)) {
              if (!comment.contains(entry.item)) comment.append(entry.item);
              entry.message.textContent = uploadErrorMessage(error);
              entry.retry.hidden = false;
              setAnswerSaveState(entry.stateKey, "error");
            }
          } finally {
            entry.uploading = false;
            entry.item.removeAttribute("aria-busy");
            entry.spinner.hidden = true;
            // A sent POST may still commit after the card is removed. Delete only after it settles.
            if (entry.cancelled) await finishCancellation(entry);
          }
        }
      } finally {
        uploading = false;
      }
    }

    function queueFiles(selected, position, move) {
      const rejected = [];
      for (const file of selected) {
        if (((retest ? retestFiles : answerFiles).get(key)?.length || 0) + pending.size >= maxAnswerFilesPerPoint) {
          rejected.push("К одному пункту можно прикрепить до 10 файлов.");
          break;
        }
        if (!file.size || file.size > maxAnswerFileSize) {
          rejected.push(file.size ? `«${file.name}» превышает 10 МБ.` : `Файл «${file.name}» пуст.`);
          continue;
        }
        const id = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("");
        const item = element("span", "answer-upload answer-attachment-editor");
        item.dataset.answerUpload = "";
        item.contentEditable = "false";
        const imageFile = rasterTypes.has(file.type);
        const tile = element("span", imageFile ? "answer-upload-preview image-object" : "answer-upload-preview file-object");
        if (!imageFile) {
          const label = element("span", "file-card");
          label.append(...fileCardContents(file, fileExtension(file), formatSize(file.size)));
          tile.append(label);
        }
        const spinner = element("span", "shared-spinner");
        spinner.setAttribute("role", "status");
        spinner.setAttribute("aria-label", "Загружаем файл");
        const retry = button("Повторить", "file-retry");
        const stateKey = `file:${id}`;
        const cleanupRetry = button(`Повторить удаление файла «${file.name}»`, "answer-upload-notice");
        cleanupRetry.hidden = true;
        const preview = imageFile ? createImagePreview(file, file.type).catch(() => undefined) : undefined;
        const message = element("span", "file-error");
        const entry = { id, stateKey, file, item, spinner, retry, message, preview, cleanupRetry, queued: true };
        if (move) {
          entry.layout = { align: move.item.dataset.align, width: move.item.dataset.width };
          entry.removeSource = move.removeAttachment;
        }
        const remove = objectAction("close", `Удалить ${file.name}`, () => {
          entry.cancelled = true;
          pending.delete(id);
          preview?.then(url => { if (url) URL.revokeObjectURL(url); });
          const focused = document.activeElement === remove;
          item.remove();
          comment.dispatchEvent(new Event("input", { bubbles: true }));
          if (focused) comment.focus({ preventScroll: true });
          if (!entry.uploading) void finishCancellation(entry);
        });
        remove.classList.add("object-action-danger", "answer-attachment-remove");
        message.setAttribute("role", "status");
        retry.hidden = true;
        tile.append(spinner, retry, remove);
        item.append(tile, message);
        position = commentTools.insertAttachment(comment, item, position);
        comment.dataset.empty = "false";
        pending.set(id, entry);
        editor.append(cleanupRetry);
        cleanupRetry.addEventListener("click", async () => {
          cleanupRetry.hidden = true;
          await finishCancellation(entry);
        });
        preview?.then(url => {
          if (!url || !pending.has(id)) return;
          const image = element("img");
          image.src = url;
          image.alt = "";
          tile.prepend(image);
        });
        setAnswerSaveState(stateKey, "dirty");
        retry.addEventListener("click", () => {
          entry.queued = true;
          setAnswerSaveState(stateKey, "dirty");
          uploadPending();
        });
      }
      if (position && document.activeElement === comment) {
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(position);
      }
      notice.textContent = rejected.join(" ");
      uploadPending();
    }

    picker.addEventListener("change", () => {
      if (picker.files.length) {
        comment.focus({ preventScroll: true });
        queueFiles([...picker.files], pickerRange);
      }
      picker.value = "";
      pickerRange = null;
    });
    comment.addEventListener("paste", event => {
      let pasted = [...(event.clipboardData?.files || [])];
      if (!pasted.length) {
        const html = event.clipboardData?.getData("text/html") || "";
        if (html.length && html.length <= Math.ceil(maxAnswerFileSize / 3) * 4 + 4096) {
          const template = element("template");
          template.innerHTML = html;
          const card = template.content.querySelector(".cell-file[data-data-url]");
          const match = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(card?.dataset.dataUrl || "");
          if (match) {
            try {
              const bytes = Uint8Array.from(atob(match[2]), value => value.charCodeAt(0));
              pasted = [new File([bytes], card.dataset.fileName || "Вложение", { type: match[1] })];
            } catch { /* An invalid clipboard card can still be pasted as text. */ }
          }
        }
      }
      if (!pasted.length) {
        commentTools.paste(comment, event);
        return;
      }
      event.preventDefault();
      queueFiles(pasted, commentTools.selectionRange(comment));
    });
    function dropPosition(event) {
      if (document.caretRangeFromPoint) return document.caretRangeFromPoint(event.clientX, event.clientY);
      const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
      if (!position) return null;
      const range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      return range;
    }
    const attachmentDrag = event => event.dataTransfer?.types.includes("Files") ||
      (draggedAnswerAttachment && event.dataTransfer?.types.includes("application/x-qa-report-answer-attachment"));
    comment.addEventListener("dragover", event => {
      if (!attachmentDrag(event)) return;
      event.preventDefault();
      comment.classList.add("attachment-drop-target");
      event.dataTransfer.dropEffect = draggedAnswerAttachment ? "move" : "copy";
    });
    comment.addEventListener("dragleave", event => {
      if (!comment.contains(event.relatedTarget)) comment.classList.remove("attachment-drop-target");
    });
    comment.addEventListener("drop", event => {
      event.preventDefault();
      comment.classList.remove("attachment-drop-target");
      if (event.dataTransfer?.files.length) queueFiles([...event.dataTransfer.files], dropPosition(event));
      else if (attachmentDrag(event) && draggedAnswerAttachment) {
        const move = draggedAnswerAttachment;
        const position = dropPosition(event);
        if (comment.contains(move.item)) {
          commentTools.insertAttachment(comment, move.item, position);
          comment.dispatchEvent(new Event("answer-attachment-change"));
          return;
        }
        const { file, path } = move;
        notice.textContent = "Переносим вложение…";
        request(path).then(response => response.blob()).then(blob => {
          if (comment.isConnected) queueFiles([new File([blob], file.name, { type: file.type })], position, move);
        }).catch(() => {
          notice.textContent = "Не удалось перенести вложение. Попробуйте ещё раз.";
        });
      }
      else if (event.dataTransfer?.types.includes("text/plain")) {
        comment.focus();
        document.execCommand("insertText", false, event.dataTransfer.getData("text/plain"));
      }
    });
    return range => {
      pickerRange = range || commentTools.selectionRange(comment);
      picker.click();
    };
  }

  function warnAboutUnsavedAnswers(event) {
    finishActiveComment?.();
    event.preventDefault();
    event.returnValue = true;
  }

  function setAnswerSaveState(key, state) {
    if (state === "saved") pendingAnswers.delete(key);
    else pendingAnswers.set(key, state);
    const states = new Set(pendingAnswers.values());
    const next = ["error", "saving", "dirty"].find(value => states.has(value)) || "saved";
    if (saveIndicator.dataset.state === next) return;
    if (next === "saved") window.removeEventListener("beforeunload", warnAboutUnsavedAnswers);
    else window.addEventListener("beforeunload", warnAboutUnsavedAnswers);
    saveIndicator.dataset.state = next;
    saveLabel.textContent = saveLabels[next];
  }

  function answerDraft(key, next) {
    const legacyKey = `qa-report:shared-answer:${reportId}${workflow?.round > 1 ? ":" + workflow.round : ""}:${key}`;
    const storageKey = `qa-report:shared-answer:${reportId}${workflow?.round > 1 ? ":" + workflow.round : ""}:${pointBindings.get(key)?.pointId || key}`;
    try {
      if (next === undefined) return JSON.parse(sessionStorage.getItem(storageKey) || sessionStorage.getItem(legacyKey));
      if (next === null) { sessionStorage.removeItem(storageKey); sessionStorage.removeItem(legacyKey); }
      else sessionStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Editing and saving remain available if the browser restricts tab storage.
    }
    return null;
  }

  const pointSnapshotDialog = document.getElementById("point-snapshot-dialog");
  const pointSnapshotBody = pointSnapshotDialog.querySelector(".point-snapshot-body");
  const pointSnapshotWarning = "Ответ может относиться к прежней версии пункта или к другому пункту.";
  let pointSnapshotGeneration = 0;
  let pointSnapshotTrigger;
  let snapshotPointerOnBackdrop = false;
  pointSnapshotDialog.addEventListener("pointerdown", event => {
    snapshotPointerOnBackdrop = event.target === pointSnapshotDialog;
  });
  pointSnapshotDialog.addEventListener("click", event => {
    if (snapshotPointerOnBackdrop && event.target === pointSnapshotDialog) pointSnapshotDialog.close();
    snapshotPointerOnBackdrop = false;
  });
  pointSnapshotDialog.addEventListener("close", () => {
    if (pointSnapshotDialog.open) return;
    pointSnapshotBody.replaceChildren();
    if (pointSnapshotTrigger?.isConnected) pointSnapshotTrigger.focus({ preventScroll: true });
    pointSnapshotTrigger = undefined;
  });

  function pointSnapshotButton(getSnapshot) {
    const trigger = button("Открыть снимок пункта", "point-snapshot-button");
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", pointSnapshotDialog.id);
    trigger.addEventListener("click", async () => {
      if (pointSnapshotDialog.open) return;
      const generation = ++pointSnapshotGeneration;
      const notice = element("p", "point-snapshot-note");
      notice.setAttribute("role", "status");
      notice.textContent = "Загружаем снимок…";
      pointSnapshotTrigger = trigger;
      snapshotPointerOnBackdrop = false;
      pointSnapshotBody.replaceChildren(notice);
      pointSnapshotDialog.showModal();
      pointSnapshotBody.scrollTop = 0;
      try {
        const snapshot = await getSnapshot();
        if (pointSnapshotDialog.open && generation === pointSnapshotGeneration) renderPointSnapshot(pointSnapshotBody, snapshot);
      } catch {
        notice.textContent = "Не удалось загрузить снимок. Закройте окно и попробуйте снова.";
      }
    });
    return trigger;
  }

  function renderPointSnapshot(content, snapshot) {
    if (!snapshot?.available) {
      content.replaceChildren(element("p", "point-snapshot-note", "Прежнее содержание пункта неизвестно: ответ сохранён до появления снимков."));
      return;
    }
    const meta = [snapshot.sectionTitle, snapshot.reportTitle, snapshot.environment, snapshot.capturedAt && formatDate(snapshot.capturedAt)].filter(Boolean);
    const note = snapshot.inferred
      ? "Показан доступный снимок пункта. Участник мог видеть другую версию."
      : "Ответ участника относится к этой версии пункта.";
    const scroll = element("div", "point-snapshot-table-scroll");
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", remarkReport ? "Замечание" : "Строка чек-листа");
    const table = element("table", "point-snapshot-table");
    table.style.setProperty("--snapshot-columns", snapshot.columns.length);
    const columns = table.createTHead().insertRow();
    for (const label of ["№", ...snapshot.columns.map(column => column.label), "Статус"]) {
      const header = element("th", "", label);
      header.scope = "col";
      columns.append(header);
    }
    const row = table.createTBody().insertRow();
    const number = element("th", "", snapshot.row.number || "—");
    number.scope = "row";
    row.append(number);
    const archivedFiles = new Map(snapshot.files.map(file => [file.id, file]));
    for (const column of snapshot.columns) {
      const cell = snapshot.row.cells[column.id];
      const part = row.insertCell();
      const placed = new Set();
      const addFile = (id, target = part) => {
        const file = archivedFiles.get(id);
        if (!file) return;
        const list = element("ul", "files");
        list.append(fileItem(file, `/point-files/${snapshot.publicationVersionId}/${encodeURIComponent(id)}`));
        target.append(list);
        placed.add(id);
      };
      if (cell?.fragments?.length) appendFormattedContent(part, cell.fragments, addFile);
      else part.append(element("p", "prose", cell?.text || "—"));
      for (const id of cell?.attachments || []) if (!placed.has(id)) addFile(id);
    }
    row.insertCell().append(statusTag(snapshot.row.status));
    scroll.append(table);
    content.replaceChildren(element("p", "point-snapshot-note", meta.join(" · ")), element("p", "point-snapshot-context", note), scroll);
    if (snapshot.row.bugs?.length) {
      const bugs = element("div", "bug-links");
      for (const bug of snapshot.row.bugs) bugs.append(externalLink(bug.issueUrl, bug.key) || element("span", "", bug.key));
      content.append(bugs);
    }
  }

  function createCommentResizer(comment, number) {
    const handle = button(undefined, "answer-comment-resize");
    handle.title = "Потяните или используйте стрелки вверх и вниз";
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "horizontal");
    handle.setAttribute("aria-label", `Изменить высоту комментария к пункту ${number}`);
    handle.setAttribute("aria-controls", comment.id);

    function measure() {
      const height = Math.round(comment.getBoundingClientRect().height);
      const min = Math.ceil(parseFloat(getComputedStyle(comment).minHeight));
      const max = Math.max(1600, height);
      handle.setAttribute("aria-valuemin", String(min));
      handle.setAttribute("aria-valuemax", String(max));
      handle.setAttribute("aria-valuenow", String(height));
      return { height, min, max };
    }

    function resize(height, { min, max }) {
      const next = Math.round(Math.max(min, Math.min(max, height)));
      comment.style.height = `${next}px`;
      comment.classList.add("is-resized");
      handle.setAttribute("aria-valuenow", String(next));
    }

    let drag;
    handle.addEventListener("focus", measure);
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      // Keep the caret and formatting toolbar in the comment during a drag.
      event.stopPropagation();
      drag = { ...measure(), y: event.clientY, pointerId: event.pointerId };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", event => {
      if (drag?.pointerId === event.pointerId) resize(drag.height + event.clientY - drag.y, drag);
    });
    handle.addEventListener("lostpointercapture", () => { drag = undefined; });
    handle.addEventListener("keydown", event => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const size = measure();
      const next = { ArrowDown: size.height + 16, ArrowUp: size.height - 16, Home: size.min, End: size.max };
      resize(next[event.key], size);
    });
    return handle;
  }

  function appendAnswer(row, sectionId, rowId, number, canReply, uploadsPaused, historyCell, currentCell) {
    const key = answerKey(sectionId, rowId);
    const pointBinding = pointBindings.get(key) || {};
    let saved = answers.get(key);
    const statusCell = element(currentCell ? "div" : "td", "correction-status");
    const commentCell = element(currentCell ? "div" : "td", "correction-comment");
    const savedStatus = answerStatuses.get(saved?.status) || answerStatuses.get("unreviewed");
    statusCell.dataset.tone = savedStatus.tone;
    commentCell.dataset.tone = savedStatus.tone;
    const historyTrigger = canReply ? objectAction("clock", "История ответа", () => {
      endCommentEdit();
      document.body.append(history);
      history.showModal();
      loadHistory();
    }) : undefined;
    if (historyTrigger) {
      historyTrigger.classList.add("answer-history-trigger");
      historyTrigger.setAttribute("aria-haspopup", "dialog");
    }
    mountPointFields(row, currentCell, statusCell, commentCell, canReply, "Статус ответа", "Комментарий", historyTrigger);
    if (!canReply) {
      statusCell.append(readOnlyStatus(savedStatus.label, savedStatus.tone));
      const formatted = element("div", "answer-comment-view");
      renderAnswerComment(formatted, saved, key);
      commentCell.append(formatted);
      registerAnswer(row, key, number, canReply, statusCell, commentCell, historyCell);
      return;
    }
    statusCell.classList.add("is-editable");
    commentCell.classList.add("is-editable");
    const select = element("select");
    const commentEditor = element("div", "answer-comment-editor");
    const commentField = element("div", "answer-comment-field");
    const comment = element("div", "answer-comment-input");
    const retry = button("Повторить сохранение");
    const commentLimit = element("p", "file-error answer-upload-notice");
    commentLimit.setAttribute("role", "status");
    commentLimit.hidden = true;
    const conflict = element("div", "conflict");
    const latestText = element("p", "prose");
    const conflictActions = element("div", "conflict-actions");
    const keepLatest = button("Загрузить сохранённый ответ");
    const keepMine = button("Сохранить мой ответ");
    const refreshLatest = button("Обновить ответ");
    const reloadPoint = button("Обновить отчёт и сохранить черновик");
    reloadPoint.hidden = true;
    const contextNotice = element("div", "point-context-notice");
    contextNotice.hidden = true;
    const history = element("dialog", "answer-history");
    const historyHeading = element("header", "modal-header");
    const historyTitle = element("h2", "", "История ответа");
    historyTitle.id = `shared-answer-history-title-${answerRows.size}`;
    history.setAttribute("aria-labelledby", historyTitle.id);
    const closeHistory = objectAction("close", "Закрыть", () => history.close());
    closeHistory.autofocus = true;
    const historySpinner = element("span", "shared-spinner answer-history-spinner");
    historySpinner.setAttribute("aria-hidden", "true");
    historySpinner.hidden = true;
    historyTitle.append(historySpinner);
    historyHeading.append(historyTitle, closeHistory);
    const historyNotice = element("p", "answer-history-notice");
    historyNotice.setAttribute("role", "status");
    const historyList = element("div", "answer-history-list");
    const historyRefresh = button("Обновить историю", "button button-ghost answer-history-refresh");
    const historyMore = button("Показать ещё");
    historyMore.hidden = true;
    const historyBody = element("div", "answer-history-body");
    historyBody.append(historyNotice, historyList, historyRefresh, historyMore);
    history.append(historyHeading, historyBody);
    let historyGeneration = 0;
    let historyBefore;
    let latest;
    let busy = false;
    let timer;
    let saveRequested = false;
    let composing = false;

    select.setAttribute("aria-label", `Статус ответа пункта ${number}`);
    comment.id = `shared-answer-comment-${answerRows.size}`;
    comment.contentEditable = "true";
    comment.setAttribute("role", "textbox");
    comment.setAttribute("aria-multiline", "true");
    comment.setAttribute("aria-label", `Комментарий к пункту ${number}`);
    comment.setAttribute("aria-placeholder", "Добавить комментарий…");
    comment.setAttribute("aria-keyshortcuts", "Alt+F10");
    comment.dataset.placeholder = "Добавить комментарий…";
    for (const [value, { label }] of answerStatuses) {
      const option = element("option", "", label);
      option.value = value;
      select.append(option);
    }
    commentField.append(comment);
    retry.hidden = true;
    conflictActions.append(refreshLatest, keepLatest, keepMine, reloadPoint);
    conflict.append(element("p", "", "Ответ изменился. Ваши правки остались в полях."), latestText, conflictActions);
    conflict.hidden = true;
    statusCell.append(select);
    const statusControl = answerStatusSelect.enhance(select, { variant: "field-select-trigger", minWidth: 240 });
    commentEditor.append(commentField);
    if (!currentCell) commentEditor.append(createCommentResizer(comment, number));
    commentEditor.append(commentLimit, retry, conflict);
    const chooseFiles = uploadsPaused ? undefined : addAnswerFilePicker(comment, commentEditor, sectionId, rowId);
    if (uploadsPaused) {
      comment.addEventListener("paste", event => {
        if (event.clipboardData?.files.length) event.preventDefault();
        else commentTools.paste(comment, event);
      });
      comment.addEventListener("drop", event => {
        if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
      });
    }
    commentCell.append(contextNotice, commentEditor);

    const current = () => ({ status: select.value, ...commentTools.read(comment) });
    const sameComment = (a, b) => (a?.comment || "") === (b?.comment || "") &&
      JSON.stringify(a?.commentDocument ?? null) === JSON.stringify(b?.commentDocument ?? null);
    const sameAnswer = (a, b) => a.status === (b?.status || "unreviewed") && sameComment(a, b);
    const revision = () => saved?.revision || 0;
    const updatePlaceholder = () => { comment.dataset.empty = String(!commentTools.read(comment).comment &&
      !comment.querySelector("[data-answer-attachment], [data-answer-upload]")); };
    const syncStatusTone = () => {
      const tone = answerStatuses.get(select.value)?.tone ?? "neutral";
      statusCell.dataset.tone = commentCell.dataset.tone = tone;
      if (hostedAnswer?.key === key) {
        document.getElementById("answer-panel-fields").dataset.tone = tone;
        panelStatus.dataset.tone = tone;
      }
    };
    const writeFields = (value, force = false) => {
      select.value = value?.status || "unreviewed";
      statusControl.sync();
      if (force || !sameComment(commentTools.read(comment), value)) renderAnswerComment(comment, value, key, comment);
      updatePlaceholder();
      syncStatusTone();
    };
    const persist = (values = current()) => {
      if (busy || !sameAnswer(values, saved)) answerDraft(key, { ...values, revision: revision(), pointSnapshotId: pointBinding.pointSnapshotId });
      else answerDraft(key, null);
    };

    let pointNoticeState;
    contextNotice.append(element("p", "", pointSnapshotWarning),
      pointSnapshotButton(async () => {
        const state = pointNoticeState;
        if (state?.context) return state.context;
        const { versions } = await readAnswerHistory();
        const version = versions.find(entry => entry.revision === state?.revision);
        if (!version) throw new Error("Версия ответа отсутствует в истории.");
        return version.context;
      }));

    function updatePointNotice(state) {
      pointNoticeState = state;
      contextNotice.hidden = !state?.pointChanged;
    }
    updatePointNotice(pointStates.get(key));

    async function readAnswerHistory(beforeRevision) {
      const query = new URLSearchParams({ sectionId, rowId });
      if (pointBinding.pointId) query.set("pointId", pointBinding.pointId);
      if (beforeRevision) query.set("beforeRevision", beforeRevision);
      return (await request("/answer-history?" + query)).json();
    }

    async function loadHistory(append = false) {
      const generation = ++historyGeneration;
      historyRefresh.disabled = historyMore.disabled = true;
      historySpinner.hidden = false;
      delete historyNotice.dataset.empty;
      historyNotice.classList.add("visually-hidden");
      historyNotice.textContent = "Загрузка истории ответа";
      try {
        const data = await readAnswerHistory(append ? historyBefore : undefined);
        if (generation !== historyGeneration) return;
        if (!append) historyList.replaceChildren();
        const versionFiles = new Map(data.files.map(file => [file.id, file]));
        if (!append) updatePointNotice(data.versions.find(version => version.revision === revision()));
        for (const version of data.versions) {
          const card = element("div", "answer-version");
          card.append(element("p", "answer-version-heading", `Версия ${version.revision} · ${formatDate(version.updatedAt)}`),
            element("p", "answer-version-heading", Retest.answerHeading(version.authorName)),
            element("p", "", answerStatuses.get(version.status)?.label || version.status));
          if (version.pointChanged) card.append(element("p", "point-snapshot-note", pointSnapshotWarning));
          card.append(pointSnapshotButton(() => version.context));
          const preview = element("div", "answer-comment-view");
          if (version.commentDocument) {
            commentTools.render(preview, version.comment, version.commentDocument, attachment => {
              const file = versionFiles.get(attachment.id);
              return file?.available ? answerAttachment(file, attachment, { compact: true }) : element("p", "file-error", "Вложение недоступно");
            });
          } else preview.textContent = version.comment?.trim() ? version.comment : "Комментарий пустой.";
          const restore = button("Восстановить эту версию");
          restore.setAttribute("aria-label", `Восстановить версию ${version.revision} ответа пункта ${number}`);
          restore.disabled = version.revision === revision();
          restore.addEventListener("click", () => restoreVersion(version));
          card.append(preview, restore);
          historyList.append(card);
        }
        historyBefore = data.nextBeforeRevision;
        historyMore.hidden = !historyBefore;
        const empty = !historyList.children.length;
        historyNotice.toggleAttribute("data-empty", empty);
        historyNotice.textContent = empty ? "Версий пока нет." : "Восстановление сохранит ответ новой версией.";
      } catch (error) {
        if (generation === historyGeneration) historyNotice.textContent = error.message || "Не удалось загрузить историю.";
      } finally {
        if (generation === historyGeneration) {
          historySpinner.hidden = true;
          historyNotice.classList.remove("visually-hidden");
          historyRefresh.disabled = historyMore.disabled = false;
        }
      }
    }

    async function restoreVersion(version) {
      if (busy || composing || comment.querySelector("[data-answer-upload]") || !conflict.hidden || !sameAnswer(current(), saved)) {
        historyNotice.textContent = "Сначала дождитесь сохранения и загрузки файлов или разрешите конфликт ответа.";
        return;
      }
      clearTimeout(timer);
      if (activeComment === comment) endCommentEdit();
      busy = true;
      select.disabled = true;
      statusControl.sync();
      comment.contentEditable = "false";
      setAnswerSaveState(key, "saving");
      historyNotice.textContent = "Восстанавливаем ответ…";
      try {
        const restored = await (await request("/restore-answer", { method: "POST",
          body: { sectionId, rowId, revision: revision(), sourceRevision: version.revision, ...pointBinding } })).json();
        saved = restored.answer;
        answers.set(key, saved);
        answerFiles.set(key, restored.files);
        writeFields(saved, true);
        persist();
        setAnswerSaveState(key, "saved");
        updateVisibility();
        if (history.open) await loadHistory();
      } catch (error) {
        if (error.errorCode === "POINT_CONTEXT_CHANGED") {
          showPointConflict(error.message);
        } else if (error.status === 409) {
          const fresh = await fetchLatest().catch(() => undefined);
          if (fresh && sameAnswer(current(), fresh)) {
            saved = fresh;
            answers.set(key, saved);
            setAnswerSaveState(key, "saved");
          } else showConflict(fresh);
        } else setAnswerSaveState(key, "error");
        historyNotice.textContent = error.message || "Не удалось восстановить ответ. Обновите историю и повторите.";
        if (!conflict.hidden && history.open) history.close();
      } finally {
        busy = false;
        select.disabled = false;
        statusControl.sync();
        comment.contentEditable = "true";
      }
    }

    history.addEventListener("close", () => {
      if (history.open) return;
      historyGeneration++;
      history.remove();
      historyList.replaceChildren();
    });
    historyRefresh.addEventListener("click", () => loadHistory());
    historyMore.addEventListener("click", () => loadHistory(true));

    function showPointConflict(message) {
      showConflict(saved || emptyAnswer);
      latestText.textContent = message;
      keepLatest.disabled = keepMine.disabled = true;
      refreshLatest.hidden = true;
      reloadPoint.hidden = false;
    }
    reloadPoint.addEventListener("click", () => {
      persist();
      window.removeEventListener("beforeunload", warnAboutUnsavedAnswers);
      location.reload();
    });

    function showConflict(answer) {
      conflict.hidden = false;
      retry.hidden = true;
      latest = answer;
      keepLatest.disabled = !latest;
      keepMine.disabled = !latest;
      keepMine.removeAttribute("title");
      latestText.textContent = latest
        ? `${answerStatuses.get(latest.status)?.label || latest.status}\n${latest.comment || "Комментария нет."}`
        : "Не удалось получить сохранённый ответ. Попробуйте обновить его.";
      setAnswerSaveState(key, "error");
    }

    async function fetchLatest() {
      const report = await getReport();
      answerFiles.set(key, (report.answerFiles || []).filter(file => file.sectionId === sectionId && file.rowId === rowId));
      return report.answers.find(answer => answerKey(answer.sectionId, answer.rowId) === key) || emptyAnswer;
    }

    function checkComment(values) {
      const message = values.error || (values.comment.length > 10_000 ? "В комментарии может быть до 10 000 символов." : "");
      commentLimit.textContent = message;
      commentLimit.hidden = !message;
      if (message) setAnswerSaveState(key, "error");
      return !message;
    }

    function queue(commit = activeComment !== comment || document.hidden) {
      clearTimeout(timer);
      const values = current();
      persist(values);
      if (!checkComment(values) || !conflict.hidden) return;
      saveRequested ||= commit;
      if (busy) return;
      retry.hidden = true;
      if (sameAnswer(values, saved)) {
        saveRequested = false;
        setAnswerSaveState(key, "saved");
        return;
      }
      setAnswerSaveState(key, "dirty");
      if (!composing) timer = setTimeout(() => save(revision()), saveRequested ? 0 : answerIdleSaveDelay);
    }

    async function save(baseRevision) {
      if (busy || composing) return;
      const submitted = current();
      if (!checkComment(submitted)) return;
      if (conflict.hidden && sameAnswer(submitted, saved)) return;
      clearTimeout(timer);
      saveRequested = false;
      const wasConflict = !conflict.hidden;
      let accepted;
      busy = true;
      retry.hidden = true;
      keepMine.disabled = true;
      setAnswerSaveState(key, "saving");
      persist();
      try {
        const response = await request("/answers", {
          method: "POST",
          body: { sectionId, rowId, ...submitted, revision: baseRevision, ...pointBinding },
        });
        ({ answer: accepted } = await response.json());
      } catch (error) {
        if (error.errorCode === "POINT_CONTEXT_CHANGED") {
          showPointConflict(error.message);
        } else if (error.status === 409) {
          const fresh = await fetchLatest().catch(() => undefined);
          if (fresh && sameAnswer(submitted, fresh)) accepted = fresh;
          else showConflict(fresh);
        } else {
          const action = wasConflict ? keepMine : retry;
          action.title = error.message || "Не удалось сохранить ответ.";
          retry.hidden = wasConflict;
          keepMine.disabled = !latest;
          setAnswerSaveState(key, "error");
        }
      } finally {
        busy = false;
        if (accepted) {
          saved = accepted;
          answers.set(key, saved);
          finishAttachmentMoves(comment, saved.commentDocument);
          conflict.hidden = true;
          latest = undefined;
          // An earlier request can finish while the user is still editing the row.
          if (sameAnswer(current(), submitted)) writeFields(saved);
          persist();
          if (sameAnswer(current(), saved)) {
            saveRequested = false;
            setAnswerSaveState(key, "saved");
          } else queue();
          updateVisibility();
          contextNotice.hidden = true;
          if (history.open) loadHistory();
        }
      }
    }

    select.addEventListener("change", () => { syncStatusTone(); queue(true); });
    statusCell.addEventListener("click", event => {
      if (event.target === statusCell) statusControl.open();
    });
    commentCell.addEventListener("click", event => {
      if ([commentCell, commentEditor, commentField].includes(event.target)) comment.focus();
    });
    comment.addEventListener("focusin", () => {
      if (activeComment === comment) return;
      activeComment = comment;
      finishActiveComment = () => { if (retry.hidden) queue(true); };
      (answerView === "side" ? panelComment : view).append(commentToolbar);
      activateCommentTools(comment, chooseFiles);
    });
    comment.addEventListener("keydown", event => {
      if (event.altKey && event.key === "F10") {
        event.preventDefault();
        commentToolbar.querySelector("button")?.focus();
      }
    });
    comment.addEventListener("compositionstart", () => { composing = true; });
    comment.addEventListener("compositionend", () => { composing = false; queue(); });
    comment.addEventListener("input", () => { updatePlaceholder(); queue(); });
    comment.addEventListener("answer-attachment-change", () => { updatePlaceholder(); queue(true); });
    retry.addEventListener("click", () => save(revision()));
    refreshLatest.addEventListener("click", async () => {
      refreshLatest.disabled = true;
      showConflict(await fetchLatest().catch(() => undefined));
      refreshLatest.disabled = false;
    });
    keepLatest.addEventListener("click", () => {
      if (busy || !latest) return;
      saveRequested = false;
      saved = latest;
      answers.set(key, saved);
      conflict.hidden = true;
      latest = undefined;
      writeFields(saved, true);
      persist();
      setAnswerSaveState(key, "saved");
      updateVisibility();
    });
    keepMine.addEventListener("click", () => { if (latest) save(latest.revision); });

    writeFields(saved, true);
    const recovered = answerDraft(key);
    if (recovered?.status === "in_progress") recovered.status = "unreviewed";
    if (recovered && answerStatuses.has(recovered.status) && typeof recovered.comment === "string") {
      if (sameAnswer(recovered, saved)) answerDraft(key, null);
      else {
        writeFields(recovered);
        if (recovered.pointSnapshotId && recovered.pointSnapshotId !== pointBinding.pointSnapshotId) showConflict(saved || emptyAnswer);
        else if (recovered.revision === revision()) queue();
        else showConflict(saved || emptyAnswer);
      }
    }
    registerAnswer(row, key, number, canReply, statusCell, commentCell, historyCell, historyTrigger);
  }

  const correctionLabel = round => "Доработка " + round;
  const transferResultsLabel = "Перенести результаты";
  const workflowLabels = { corrections: "Доработка", ready: "Готов к ретесту", retest: "Ретест", finished: "Ретест пройден" };
  let workflow;
  let requestedRound;
  try {
    requestedRound = Number(sessionStorage.getItem("qa-retest-view:" + reportId)) || null;
    sessionStorage.removeItem("qa-retest-view:" + reportId);
  } catch {}
  const retests = new Map();
  const archivedTimeline = new Map();
  const requiredKeysForTimeline = new Set();
  const addedAfterClose = new Set();
  let closedWithoutReply = false;
  const hasWorkflowHistory = () => Boolean(workflow?.closedAt) || archivedTimeline.size > 0;
  const timelineDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const workflowBar = document.getElementById("workflow");
  const workflowInfo = document.getElementById("workflow-info");
  const workflowStats = document.getElementById("workflow-stats");
  const checkedCount = document.getElementById("workflow-checked");
  const additionalCount = document.getElementById("workflow-additional");
  const workflowNotice = document.getElementById("workflow-notice");
  const workflowAction = document.getElementById("workflow-action");
  const includeAllCorrections = document.getElementById("workflow-include-all-corrections");
  const nextRequired = document.getElementById("workflow-next");
  const isRetest = () => ["retest", "finished"].includes(workflow?.phase);
  const showCurrentWork = () => workflow?.phase !== "ready" && !isFinalWorkflow();
  const isFinalWorkflow = () => workflow?.archived || workflow?.phase === "finished";
  window.addEventListener("pageshow", event => {
    if (event.persisted && !pendingAnswers.size && workflow && !workflow.archived) location.reload();
  });
  const canRetest = () => workflow?.author && workflow.phase === "retest";
  let getSessionToken = async () => null;
  let signInForRetest;

  function renderWorkflowHistory() {
    const events = [];
    const addEvent = (title, date, note) => {
      const item = element("li", "workflow-event");
      item.append(element("strong", "", title));
      const formattedDate = date && formatDate(date);
      if (formattedDate) {
        const time = element("time", "", formattedDate);
        time.dateTime = date;
        item.append(time);
      }
      if (note) item.append(element("p", "workflow-event-note", note));
      events.push(item);
    };
    if (workflow.phase === "corrections") {
      addEvent(correctionLabel(workflow.round) + " открыта");
    } else {
      addEvent(Retest.handoffEvent, workflow.closedAt, closedWithoutReply ? "Ответов нет" : "");
    }
    if (workflow.finishedAt) addEvent("Ретест завершён", workflow.finishedAt);
    if (workflow.returnedAt) addEvent("Возвращён на доработку", workflow.returnedAt);
    workflowInfo.replaceChildren(...events);
  }

  function progress() {
    const missing = workflow.required.filter(ids => {
      const result = retests.get(answerKey(...ids));
      return !result?.status || result.status === "НЕ ПРОВЕРЕНО";
    });
    const requiredKeys = new Set(workflow.required.map(ids => answerKey(...ids)));
    const additional = [...retests].filter(([key, result]) => !requiredKeys.has(key) && Retest.hasRetestEntry(result)).length;
    workflowStats.hidden = !isRetest() && !additional;
    checkedCount.parentElement.hidden = !isRetest();
    checkedCount.textContent = `${workflow.required.length - missing.length} из ${workflow.required.length}`;
    additionalCount.parentElement.hidden = !additional;
    additionalCount.textContent = additional;
    if (!pendingAnswers.size) workflowNotice.textContent = "";
    nextRequired.hidden = !canRetest() || !missing.some(ids => {
      const record = answerRows.get(answerKey(...ids));
      return record && !record.row.hidden;
    });
    nextRequired.onclick = () => {
      workflowBar.open = false;
      const target = missing.map(ids => answerRows.get(answerKey(...ids))).find(record => record && !record.row.hidden);
      if (!target) return;
      toolbarSettings.open = false;
      if (view.hasAttribute("data-reference")) view.querySelector(".publication-tabs [data-remarks-tab]").click();
      sections.find(section => section.table === target.row.closest("table"))?.setCollapsed(false);
      selectedAnswerKey = target.key;
      updateVisibility();
      const row = target.row;
      row?.scrollIntoView({ block: "nearest" });
      row?.focus();
    };

  }

  function openInEditor(path, transferResults = false) {
    try {
      const key = transferResults ? "qa-retest-transfer" : "qa-shared-copy";
      const query = transferResults ? "retest" : "sharedCopy";
      const round = transferResults || workflow?.archived ? workflow.round : undefined;
      sessionStorage.setItem(key, JSON.stringify({ id: reportId, token, round }));
      // Older service workers may still serve a cached editor on ordinary local routes.
      const url = new URL(path?.startsWith("/cloud-report/") ? path : "/report/from-link", location.origin);
      const source = /^\/report\/([a-f0-9]{7,8})$/.exec(path)?.[1];
      if (source) url.searchParams.set("source", source);
      url.searchParams.set(query, reportId);
      location.assign(url);
    } catch {
      void confirmStage("Не удалось открыть чек-лист", "Проверьте, разрешено ли в браузере сохранять данные сайта, и попробуйте ещё раз.");
    }
  }

  function hasLocalChecklist(publicId) {
    let recoveredId;
    try {
      const current = JSON.parse(localStorage.getItem("qa-report-editor-draft-v2") || "null");
      if (current?.publicId === publicId) return Promise.resolve(true);
      if (!workflow?.archived) recoveredId = localStorage.getItem("qa-shared-recovery:" + reportId);
    } catch {}

    // Inspect the editor's existing store without creating or migrating it.
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("qa-report-editor");
      request.onupgradeneeded = () => {
        request.transaction.abort();
        resolve(false);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Checklist storage unavailable"));
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("reports")) {
          database.close();
          resolve(false);
          return;
        }
        const transaction = database.transaction("reports");
        const cursorRequest = transaction.objectStore("reports").openCursor();
        transaction.oncomplete = () => database.close();
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) { resolve(false); return; }
          const record = cursor.value;
          if (record.document && (record.id === recoveredId || (record.publicId || record.document.publicId) === publicId)) {
            resolve(true);
          } else cursor.continue();
        };
      };
    });
  }

  function checklistEditorAction(editorPath) {
    const trigger = button("В редактор", "report-editor-trigger");
    trigger.setAttribute("aria-controls", actionMenu.id);
    trigger.setAttribute("aria-expanded", "false");
    const chevron = objectIcon("chevron-down");
    trigger.append(chevron);
    const publicId = /^\/report\/([a-f0-9]{7,8})$/.exec(editorPath)?.[1];
    const menuIsOpen = () => actionMenuTrigger === trigger && actionMenu.matches(":popover-open");
    let closeOnClick = false;
    trigger.addEventListener("pointerdown", () => { closeOnClick = menuIsOpen(); });
    trigger.addEventListener("click", async event => {
      if (menuIsOpen() || (event.detail && closeOnClick)) { actionMenu.hidePopover(); return; }
      if (trigger.hasAttribute("aria-busy")) return;
      let available = Boolean(editorPath);
      if (publicId) {
        trigger.focus({ preventScroll: true });
        trigger.setAttribute("aria-busy", "true");
        try { available = await hasLocalChecklist(publicId); } catch {}
        finally { trigger.removeAttribute("aria-busy"); }
        if (document.activeElement !== trigger || !trigger.getClientRects().length) return;
      }
      const items = [];
      if (available) {
        items.push(["eye", remarkReport ? "Открыть исходный чек-лист" : "Открыть чек-лист", () => {
          if (editorPath.startsWith("/cloud-report/")) window.QaReportNavigation.openPage(location.origin + editorPath);
          else openInEditor(editorPath);
        }]);
      }
      items.push(["copy", "Скопировать в редактор", () => openInEditor(available ? undefined : editorPath)]);
      showActionMenu(trigger, items, remarkReport ? "Действия с публикацией" : "Действия с чек-листом");
    });
    return trigger;
  }

  function confirmStage(title, text, action, cancelText = action ? "Отмена" : "Закрыть") {
    const dialog = document.getElementById("workflow-dialog");
    dialog.querySelector("h2").textContent = title;
    dialog.querySelector("p").textContent = text;
    const accept = dialog.querySelector("[value=accept]");
    accept.hidden = !action;
    accept.textContent = action || "";
    const cancel = dialog.querySelector("[value=cancel]");
    cancel.textContent = cancelText;
    cancel.className = action ? "button button-ghost" : "button button-primary";
    dialog.returnValue = "";
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue === "accept"), { once: true }));
  }

  async function chooseRetestOutcome(report) {
    const review = window.QaReportRetest.review({ ...workflow, results: [...retests.values()] });
    const dialog = document.getElementById("decision");
    document.getElementById("decision-title").textContent = "Итог ретеста " + workflow.round;
    const success = dialog.querySelector('[value="success"]');
    const rework = dialog.querySelector('[value="rework"]');
    const accept = dialog.querySelector('[value="accept"]');
    dialog.querySelector(".decision-head small").textContent = report.title;
    dialog.querySelector(".decision-stats").textContent = [
      review.passed + " без замечаний", review.issues.length + " с замечаниями", review.pending.length + " без результата",
    ].join(" · ");
    rework.checked = Boolean(review.issues.length || review.pending.length);
    success.checked = !rework.checked;
    dialog.querySelector("#success-help").textContent = review.issues.length || review.pending.length
      ? "Результаты и открытые замечания сохранятся. Пропущенные пункты сохранят прежние статусы."
      : remarkReport ? "После завершения можно перенести результаты в ленту замечаний." : "После завершения можно перенести результаты в основной чек-лист.";
    dialog.querySelector("#return-help").textContent = review.issues.length || review.pending.length
      ? "В доработку вернутся пункты с замечаниями и без результата. Ссылка останется прежней."
      : "Пункты текущей доработки снова откроются для ответов.";
    const update = () => {
      accept.disabled = !rework.checked && !success.checked;
      accept.textContent = rework.checked ? "Открыть доработку " + (workflow.round + 1) :
        success.checked ? "Завершить успешно" : "Подтвердить";
    };
    dialog.onchange = update;
    update();
    dialog.returnValue = "";
    dialog.showModal();
    await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
    if (dialog.returnValue !== "accept") return null;
    return rework.checked ? "rework" : "passed";
  }

  function retestComment(report) {
    const { pending, issues } = Retest.review(report.workflow);
    const checked = report.workflow.results.filter(result => result.status && result.status !== "НЕ ПРОВЕРЕНО");
    const pointStatuses = [...checked.map(result => result.status), ...pending.map(() => "НЕ ПРОВЕРЕНО")];
    const { reportStatusSummary, reportCommentHtml } = window.QaReportView;
    const counts = reportStatusSummary(pointStatuses);
    const label = report.publicationKind === "remarks" ? "Замечания" : "Пункты";
    const summary = counts ? [label + ": " + counts] : [];
    if (issues.length) {
      const issueKeys = new Set(issues.map(ids => answerKey(...ids)));
      const numbers = report.sections.flatMap((section, sectionIndex) => section.rows
        .map((row, rowIndex) => issueKeys.has(answerKey(section.id, row.id)) && (row.number || `${sectionIndex + 1}.${rowIndex + 1}`))
        .filter(Boolean));
      if (numbers.length) summary.push("С замечаниями: " + numbers.join(", "));
    }

    const environment = report.environment?.trim();
    const result = "РЕ-ТЕСТ — НЕ ОК";
    const color = "#de350b";
    const heading = [...(environment ? [{ text: "Проверено на " + environment }] : []), { text: result, color }];
    const detail = "Пункты, требующие внимания, доступны по ссылке:";
    const url = `${location.origin}/shared-report/${reportId}#${token}`;
    const html = reportCommentHtml({ heading, summary, detail, url });
    const escapeWiki = text => text.replace(/\s*\n\s*/g, " ").replace(/[\\*|\[\]{}]/g, "\\$&");
    const wikiHeading = [...(environment ? [`*Проверено на ${escapeWiki(environment)}*`] : []), `{color:${color}}*${result}*{color}`];
    const wiki = [wikiHeading.join("\n"), ...summary.map(escapeWiki), `${detail}\n[Открыть отчёт|${url}]`].join("\n\n");
    return { html, wiki };
  }

  function configureRetestComment() {
    if (workflow.phase !== "corrections" || workflow.archived || !workflow.handoff?.corrections) return;
    const copy = document.getElementById("workflow-copy-retest");
    copy.hidden = false;
    let comment;
    async function load() {
      if (comment || copy.disabled) return;
      copy.disabled = true;
      workflowNotice.textContent = "Загружаем результаты ретеста…";
      try {
        const { report } = await (await request("?round=" + (workflow.round - 1))).json();
        comment = retestComment(report);
        workflowNotice.textContent = "";
      } catch {
        workflowNotice.textContent = "Не удалось загрузить результаты ретеста. Попробуйте ещё раз.";
      } finally {
        copy.disabled = false;
      }
    }
    workflowBar.addEventListener("toggle", () => {
      if (workflowBar.open) void load();
    });
    copy.onclick = async () => {
      if (!comment) {
        await load();
        if (comment) workflowNotice.textContent = "Результаты загружены. Теперь можно скопировать комментарий.";
        return;
      }
      try {
        try {
          await navigator.clipboard.write([new ClipboardItem({
            "text/html": new Blob([comment.html], { type: "text/html" }),
            "text/plain": new Blob([comment.wiki], { type: "text/plain" }),
          })]);
        } catch {
          await copyText(comment.wiki, workflowPopover, copy);
        }
        workflowNotice.textContent = "Комментарий ретеста скопирован.";
      } catch {
        workflowNotice.textContent = "Не удалось скопировать комментарий ретеста.";
      }
    };
  }

  function configureWorkflow(report) {
    workflow = report.workflow;
    if (!workflow) return;
    const timelineHeading = element("div", "retest-panel-history-heading");
    timelineHeading.append(element("strong", "", Retest.historyLabel));
    panelTimeline.before(timelineHeading);
    addTimelineSort(timelineHeading);
    closedWithoutReply = workflow.closedAt && !(report.answers || []).some(Retest.hasDeveloperReply) && !report.answerFiles?.length;
    for (const ids of workflow.required) requiredKeysForTimeline.add(answerKey(...ids));
    for (const ids of workflow.addedAfterClose || []) addedAfterClose.add(answerKey(...ids));
    document.getElementById("answer-panel-fields").hidden = !showCurrentWork();
    workflowBar.hidden = false;
    document.getElementById("workflow-controls").hidden = false;
    const selector = document.getElementById("workflow-round");
    const rounds = workflow.rounds || [];
    if (rounds.length > 1) {
      document.getElementById("workflow-round-label").hidden = false;
      for (const number of rounds) {
        const latest = number === (workflow.currentRound || rounds.at(-1));
        const title = latest
          ? correctionLabel(number) + " · сейчас"
          : correctionLabel(number) + " · архив";
        selector.add(new Option(title, number));
      }
      selector.value = workflow.round;
      const control = workflowRoundSelect.enhance(selector, { variant: "field-select-trigger" });
      selector.onchange = () => {
        if (pendingAnswers.size) {
          selector.value = workflow.round;
          control.sync();
          workflowNotice.textContent = "Дождитесь сохранения правок.";
          return;
        }
        sessionStorage.setItem("qa-retest-view:" + reportId, selector.value);
        location.reload();
      };
    }
    const phase = workflow.outcome === "qualified" ? "Принято с замечаниями" : workflowLabels[workflow.phase];
    const stage = phase + " · " + workflow.round + (workflow.archived ? " · архив" : "");
    document.getElementById("workflow-stage").textContent = stage;
    workflowBar.querySelector("summary").setAttribute("aria-label", stage + ". История этапов");
    renderWorkflowHistory();
    configureRetestComment();
    for (const item of workflow.history || []) archivedTimeline.set(answerKey(item.sectionId, item.rowId), item.rounds);
    for (const result of workflow.results) retests.set(answerKey(result.sectionId, result.rowId), result);
    for (const file of workflow.files || []) rememberAnswerFile(file);
    view.setAttribute("data-retest-table", "");
    if (isRetest()) {
      document.getElementById("answer-panel-status-label").textContent = "Результат ретеста";
      document.getElementById("answer-panel-comment-label").textContent = "Комментарий ретеста";
    }
    const finished = workflow.phase === "finished" && !workflow.archived;
    const transfer = finished && workflow.author;
    const signInForStage = !workflow.archived && !workflow.author && Boolean(signInForRetest) && workflow.phase !== "corrections";
    const sourceHelp = document.getElementById("workflow-source-help");
    if (finished && !transfer) {
      sourceHelp.hidden = false;
      sourceHelp.textContent = "Перенос результатов ретеста доступен автору публикации.";
    }
    const ready = workflow.author && workflow.phase === "ready";
    const primary = ready ? "Начать ретест" : workflow.canClose ? Retest.handoffAction : canRetest() ? "Завершить ретест" :
      transfer ? transferResultsLabel : signInForStage ? "Войти как автор" : "";
    workflowAction.textContent = primary;
    workflowAction.hidden = !primary;
    workflowAction.setAttribute("aria-label", primary + (transfer || ready || signInForStage ? "" : " по всему отчёту"));
    const login = document.getElementById("workflow-login");
    const signIn = async () => {
      try { if (await signInForRetest()) location.reload(); }
      catch (error) { await confirmStage("Не удалось войти", error.message); }
    };
    login.onclick = signIn;
    progress();
    async function changeStage(action, details, trigger) {
      trigger.disabled = true;
      try {
        rememberReportView();
        await request("/" + action, { method: "POST", accountToken: await getSessionToken(), body: {
          edition: report.edition?.version, ...details } });
        if (action === "include-all-corrections") resetStatusFilter();
        if (action === "finish-retest" && await confirmStage("Ретест завершён",
          remarkReport ? "Проверьте и перенесите результаты в ленту замечаний." : "В редакторе можно перенести результаты ретеста.", transferResultsLabel, "Позже")) openInEditor(workflow.editorPath, true);
        else location.reload();
      } catch (error) {
        trigger.disabled = false;
        await confirmStage("Не удалось выполнить действие", error.message);
      }
    }
    function canChangeStage() {
      if (!pendingAnswers.size && !view.querySelector("[data-answer-upload]")) return true;
      void confirmStage("Сохранение изменений", "Дождитесь сохранения изменений и вложений. Проверьте сообщения у пунктов.");
      return false;
    }
    includeAllCorrections.onclick = async () => {
      if (!canChangeStage()) return;
      if (!await confirmStage("Добавить все пункты в доработку?",
        "По ссылке с правом ответа можно будет отвечать по всем опубликованным пунктам. Все они войдут в следующий ретест.",
        includeAllCorrections.textContent)) return;
      await changeStage("include-all-corrections", {}, includeAllCorrections);
    };
    const retestRevision = () => [...retests.values()].reduce((sum, item) => sum + item.revision, 0);
    if (!workflow.archived && workflow.undoHandoff) {
      const undo = document.getElementById("workflow-undo-handoff");
      const { phase, round, at } = workflow.undoHandoff;
      const corrections = phase === "corrections";
      undo.textContent = (corrections ? "Вернуться к доработке " : "Вернуться к ретесту ") + round;
      undo.hidden = false;
      undo.onclick = async () => {
        if (!canChangeStage()) return;
        const message = corrections
          ? "Статусы, комментарии и вложения снова можно будет изменить по ссылке с правом ответа."
          : "Результаты, комментарии и вложения снова откроются для редактирования в этом ретесте.";
        if (!await confirmStage(undo.textContent + "?", message, undo.textContent) || !canChangeStage()) return;
        await changeStage("undo-handoff", { at }, undo);
      };
    }
    const reopen = document.getElementById("workflow-reopen");
    if (finished && workflow.author) {
      const next = workflow.round + 1;
      reopen.textContent = "Начать доработку " + next;
      reopen.hidden = false;
      reopen.onclick = async () => {
        if (!await confirmStage("Начать доработку " + next + "?",
          "По этой же ссылке откроется новый раунд. Результаты завершённого ретеста сохранятся в архиве.", reopen.textContent)) return;
        await changeStage("return-to-corrections", { reopenFinished: true, revision: retestRevision() }, reopen);
      };
    }
    workflowAction.onclick = async () => {
      if (signInForStage) { await signIn(); return; }
      if (!canChangeStage()) return;
      if (transfer) {
        openInEditor(workflow.editorPath, true);
        return;
      }
      const closing = workflow.phase === "corrections";
      const outcome = closing || ready ? null : await chooseRetestOutcome(report);
      if (closing && !await confirmStage(Retest.handoffAction + "?",
        "Ответы сохранятся в истории. Автор сможет начать ретест.", primary)) return;
      if (!closing && !ready && !outcome) return;
      const action = closing ? "close-corrections" : ready ? "start-retest" : outcome === "rework" ? "return-to-corrections" : "finish-retest";
      await changeStage(action, outcome && { outcome, revision: retestRevision() }, workflowAction);
    };
  }

  function readOnlyStatus(label, tone) {
    return element("span", "retest-status-chip retest-tone-" + tone, label);
  }

  function mountPointFields(row, currentCell, status, comment, editable, statusLabel, commentLabel, commentAction) {
    if (!currentCell) {
      if (commentAction) {
        const actions = element("div", "answer-comment-heading answer-comment-heading-legacy");
        actions.append(element("span", "retest-field-label", commentLabel), commentAction);
        comment.append(actions);
      }
      row.append(status, comment);
      return;
    }
    const fields = element("div", "retest-fields" + (editable ? " is-editable" : ""));
    for (const [field, label] of [[status, statusLabel], [comment, commentLabel]]) {
      const wrapper = element("div", "retest-field");
      const fieldLabel = element("span", "retest-field-label", label);
      if (field === comment && commentAction) {
        const heading = element("div", "answer-comment-heading");
        heading.append(fieldLabel, commentAction);
        wrapper.append(heading);
      } else wrapper.append(fieldLabel);
      wrapper.append(field);
      fields.append(wrapper);
    }
    currentCell.append(fields);
  }

  function addTimelineSort(container) {
    const select = element("select");
    select.add(new Option("Новые сверху", "newest"));
    select.add(new Option("Новые снизу", "oldest"));
    container.append(select);
    const control = timelineOrderSelect.enhance(select, {
      variant: "retest-history-sort",
      minWidth: 185,
      optionMarker(option) {
        const icon = objectIcon("history-sort");
        icon.classList.add("retest-sort-direction");
        icon.dataset.order = option.value;
        return icon;
      },
    });
    function sync() {
      select.value = timelineOrder;
      select.title = `Сортировка истории проверки. ${select.selectedOptions[0].label}`;
      control.trigger.setAttribute("aria-label", select.title);
      control.sync();
    }
    timelineSorts.push(sync);
    sync();
    select.addEventListener("change", () => {
      timelineOrder = select.value;
      try { sessionStorage.setItem(timelineOrderKey, timelineOrder); } catch {}
      for (const update of timelineSorts) update();
      for (const record of answerRows.values()) refreshTimeline(record);
      syncReportLayout();
    });
  }

  function timelineAttachment(file, round, record, feedback) {
    const path = file.retestRound ? `/retest-files/${encodeURIComponent(file.id)}`
      : `/answer-files/${encodeURIComponent(file.id)}?round=${round}`;
    const download = objectAction("download", `Скачать ${file.name}`, async () => {
      if (download.hasAttribute("aria-busy")) return;
      download.setAttribute("aria-busy", "true");
      feedback.textContent = "";
      try { await downloadAttachment(file, path); }
      catch { feedback.textContent = `Не удалось скачать «${file.name}».`; }
      finally { download.removeAttribute("aria-busy"); }
    });
    const card = element("span", "retest-attachment-thumb");
    const thumb = button(undefined, "retest-attachment-open");
    thumb.setAttribute("aria-label", `Открыть ${file.name}`);
    thumb.setAttribute("aria-haspopup", "dialog");
    thumb.title = file.name;
    const preview = element("span", "retest-attachment-preview");
    const extension = fileExtension(file);
    preview.append(element("span", "retest-attachment-extension", extension));
    card.append(thumb, element("span", "retest-attachment-name", file.name), download);
    thumb.append(preview);
    const isImage = rasterTypes.has(file.type);
    const isVideo = videoTypes.has(file.type);
    const isText = window.QaReportFilePreview.isText(file.name, file.type) && file.size <= window.QaReportFilePreview.MAX_BYTES;
    thumb.addEventListener("click", async () => {
      if (thumb.hasAttribute("aria-busy") || sharedViewer.open) return;
      thumb.setAttribute("aria-busy", "true");
      const fileId = CSS.escape(file.id);
      const attachment = file.retestRound === workflow.round && round === workflow.round && canRetest()
        ? record.commentNodes.map(part => part.querySelector?.(`[data-answer-attachment="${fileId}"]`)).find(Boolean) : null;
      const fileActions = attachmentFileActions(file, path, attachmentRemovers.get(attachment));
      const viewer = { title: file.name, detail: `${extension} · ${formatSize(file.size)}`, trigger: thumb, fileActions };
      let kind = "attachment";
      let content;
      try {
        if (isImage) {
          content = { url: await loadImagePreview(file, path), alt: file.name };
          kind = "image";
        } else if (isVideo) {
          content = { url: await videoPreviewUrl(file, path) };
          kind = "video";
        } else if (isText) {
          content = await readTextAttachment(file, path);
          kind = "file";
        }
      } catch {
        content = { error: "Предпросмотр недоступен. Вложение можно скачать." };
      } finally {
        thumb.removeAttribute("aria-busy");
      }
      if (thumb.isConnected && !sharedViewer.open) openSharedViewer({ ...viewer, kind, content });
      else if (kind === "video") URL.revokeObjectURL(content.url);
    });
    if (isImage || isVideo) {
      const load = async () => {
        if (!thumb.isConnected) return;
        try {
          if (isVideo && !timelineVideoPosters.has(path)) {
            timelineVideoPosters.set(path, videoThumbnail(file, path).catch(() => undefined));
          }
          const poster = isVideo ? await timelineVideoPosters.get(path) : { src: await loadImagePreview(file, path) };
          if (poster?.src && thumb.isConnected) {
            const image = element("img");
            image.alt = "";
            image.src = poster.src;
            preview.replaceChildren(image);
            if (isVideo) {
              preview.append(objectIcon("play"));
              if (Number.isFinite(poster.duration) && poster.duration > 0) {
                const seconds = Math.ceil(poster.duration);
                preview.append(element("span", "retest-attachment-duration", `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`));
              }
            }
          }
        } catch { /* The download button remains available if there is no preview. */ }
      };
      if (thumbnailObserver) {
        thumbnailLoads.set(thumb, load);
        thumbnailObserver.observe(thumb);
      } else queueThumbnail(load);
    }
    return card;
  }

  function timelineComment(entry, round, record) {
    const comment = element("div", "retest-event-comment answer-comment-view");
    const files = new Map((entry.files || []).map(file => [file.id, file]));
    const feedback = element("p", "file-error retest-attachment-feedback");
    feedback.setAttribute("role", "status");
    const card = ({ id }) => {
      const file = files.get(id);
      if (!file) return null;
      files.delete(id);
      return timelineAttachment(file, round, record, feedback);
    };
    if (entry.commentDocument?.length) commentTools.render(comment, entry.comment, entry.commentDocument, card);
    else if (entry.comment) appendText(comment, entry.comment);
    // Older developer replies may have attachments without a position in the text.
    for (const file of files.values()) comment.append(timelineAttachment(file, round, record, feedback));
    const attachments = comment.querySelectorAll(".retest-attachment-thumb");
    for (const attachment of attachments) {
      let group = attachment.previousSibling;
      if (!group?.matches?.(".retest-attachments")) {
        group = element("span", "retest-attachments");
        attachment.before(group);
      }
      group.append(attachment);
    }
    if (attachments.length) comment.append(feedback);
    return comment;
  }

  function refreshTimeline(record) {
    if (!record?.timeline) return;
    const answer = workflow?.closedAt ? answers.get(record.key) : null;
    const result = retests.get(record.key);
    if (record.lastAnswer === answer && record.lastResult === result && record.timelineOrder === timelineOrder) return;
    record.lastAnswer = answer;
    record.lastResult = result;
    record.timelineOrder = timelineOrder;
    const prior = archivedTimeline.get(record.key) || [];
    const required = requiredKeysForTimeline.has(record.key) ? [JSON.parse(record.key)] : [];
    const files = retestFiles.get(record.key);
    const developerFiles = workflow.closedAt ? answerFiles.get(record.key) : undefined;
    const entries = Retest.roundEntries(answer ? [answer] : [], result ? [result] : [],
      { closedAt: !addedAfterClose.has(record.key) && workflow.closedAt, required, files, answerFiles: developerFiles }).get(record.key) || [];
    let rounds = [...prior, ...(entries.length ? [{ round: workflow.round, entries }] : [])];
    if (timelineOrder === "newest") {
      rounds = rounds.reverse().map(item => ({ ...item, entries: [...item.entries].reverse() }));
    }
    const formatter = value => {
      const text = element("span", "", String(value ?? ""));
      return text.innerHTML;
    };
    const shortDate = value => {
      const time = new Date(value);
      return Number.isNaN(time.getTime()) ? "" : timelineDate.format(time);
    };
    const returned = workflow.phase === "corrections" && workflow.handoff?.corrections;
    const incomingRole = !workflow.archived && (["ready", "retest"].includes(workflow.phase) ? "developer" : returned ? "tester" : null);
    const incomingRound = returned ? workflow.round - 1 : workflow.round;
    record.timeline.classList.add("retest-chat");
    record.timeline.innerHTML = Retest.timelineHtml(rounds, reportId, formatter, shortDate);
    const current = record.timeline.querySelector(`.retest-round-${reportId}-${workflow.round}`);
    if (current) current.classList.add("retest-current-round");
    for (const [index, round] of rounds.entries()) {
      const events = record.timeline.children[index]?.querySelectorAll(".retest-event");
      for (const [eventIndex, entry] of round.entries.entries()) {
        const node = events?.[eventIndex];
        if (!node || entry.role === "stage") continue;
        if (entry.role === "developer" && entry.status === "unreviewed") node.querySelector(".retest-status-chip")?.remove();
        node.querySelector(".retest-event-comment")?.remove();
        const comment = timelineComment(entry, round.round, record);
        const hasMessage = Boolean(comment.textContent.trim());
        const message = element("div", "retest-message");
        message.append(...node.childNodes);
        if (hasMessage) {
          node.classList.add("retest-event-with-message");
          if (entry.role === incomingRole && round.round === incomingRound) node.classList.add("retest-event-incoming");
        }
        if (hasMessage) message.append(comment);
        node.append(message);
      }
    }
    if (!rounds.length) record.timeline.append(element("span", "retest-empty", "Пока нет записей"));
  }

  function appendRetest(tr, sectionId, rowId, number, historyCell, currentCell, uploadsPaused, editable) {
    const key = answerKey(sectionId, rowId);
    let saved = retests.get(key);
    const statusCell = element("div", "correction-status");
    const commentCell = element("div", "correction-comment");
    mountPointFields(tr, currentCell, statusCell, commentCell, editable, "Результат ретеста", "Комментарий ретеста");
    statusCell.dataset.tone = saved ? statusMeta(saved.status).tone : "neutral";
    if (!editable) {
      statusCell.append(readOnlyStatus(saved?.status || "Без результата", statusCell.dataset.tone));
      const readOnly = element("div", "answer-comment-view prose");
      if (saved && Retest.hasRetestEntry(saved)) renderAnswerComment(readOnly, saved, key, null, retestFiles.get(key) || [], false);
      else readOnly.textContent = "—";
      commentCell.append(readOnly);
    } else {
      statusCell.classList.add("is-editable");
      const select = element("select");
      select.setAttribute("aria-label", "Результат ретеста пункта " + number);
      select.add(new Option("Выбрать…", ""));
      select.options[0].disabled = true;
      for (const status of window.QaReportRetest.outcomes) select.add(new Option(status, status));
      select.value = saved?.status || "";
      const comment = element("div", "answer-comment-input retest-comment");
      comment.id = `shared-answer-comment-${answerRows.size}`;
      comment.contentEditable = "true";
      comment.setAttribute("role", "textbox");
      comment.setAttribute("aria-multiline", "true");
      comment.setAttribute("aria-label", "Комментарий ретеста пункта " + number);
      comment.setAttribute("aria-keyshortcuts", "Alt+F10");
      comment.setAttribute("aria-placeholder", "Добавить комментарий…");
      comment.dataset.placeholder = "Добавить комментарий…";
      const message = element("p", "file-error");
      message.setAttribute("role", "status");
      const retry = button("Повторить сохранение");
      retry.hidden = true;
      const conflict = element("div", "conflict");
      conflict.hidden = true;
      const remoteText = element("p", "prose");
      const conflictActions = element("div", "conflict-actions");
      const keepRemote = button("Принять сохранённое");
      const keepLocal = button("Сохранить мои правки");
      conflictActions.append(keepRemote, keepLocal);
      conflict.append(element("p", "", "Сохранённая версия изменилась. Ваши правки остались в полях."), remoteText, conflictActions);
      statusCell.append(select);
      const statusControl = answerStatusSelect.enhance(select, {
        variant: "field-select-trigger",
        minWidth: 240,
        optionMarker(option) {
          const marker = element("span", "retest-status-marker");
          marker.dataset.tone = statusMeta(option.value).tone;
          marker.setAttribute("aria-hidden", "true");
          return marker;
        },
        syncTrigger(trigger) {
          trigger.dataset.tone = statusMeta(select.value).tone;
        },
      });
      statusControl.trigger.classList.add("retest-status-trigger");
      const commentEditor = element("div", "retest-comment-editor");
      const commentField = element("div", "answer-comment-field");
      commentField.append(comment);
      commentEditor.append(commentField, createCommentResizer(comment, number));
      const chooseFiles = uploadsPaused ? undefined : addAnswerFilePicker(comment, commentEditor, sectionId, rowId, true);
      if (uploadsPaused) comment.addEventListener("paste", event => commentTools.paste(comment, event));
      commentCell.classList.add("is-editable");
      commentCell.append(commentEditor, message, retry, conflict);

      function updatePlaceholder(values = commentTools.read(comment)) {
        comment.dataset.empty = String(!values.comment && !comment.querySelector("[data-answer-attachment], [data-answer-upload]"));
      }
      function writeComment(value) {
        renderAnswerComment(comment, value, key, comment, retestFiles.get(key) || [], false);
        updatePlaceholder();
      }
      writeComment(saved);
      let busy = false, timer, latest;
      const fieldNames = ["status", "note"];
      const readFields = () => ({ status: select.value, note: commentTools.read(comment) });
      const savedFields = () => ({ status: saved?.status || "", note: saved || {} });
      const sameComment = (first, second) => (first.comment || "") === (second.comment || "") &&
        JSON.stringify(first.commentDocument ?? null) === JSON.stringify(second.commentDocument ?? null);
      const sameField = (first, second, field) => field === "note" ? sameComment(first.note, second.note) : first.status === second.status;
      const dirty = (values = readFields()) => fieldNames.some(field => !sameField(values, savedFields(), field));
      const queue = () => {
        clearTimeout(timer);
        if (latest) return;
        const values = readFields();
        updatePlaceholder(values.note);
        message.textContent = values.note.error || "";
        retry.hidden = true;
        if (values.note.error) {
          setAnswerSaveState(key, "error");
          return;
        }
        const changed = dirty(values);
        setAnswerSaveState(key, busy ? "saving" : changed ? "dirty" : "saved");
        if (changed && !busy) timer = setTimeout(save, 350);
      };

      function acceptSaved(result) {
        const previousStatus = saved?.status || "";
        saved = result;
        retests.set(key, saved);
        finishAttachmentMoves(comment, saved.commentDocument);
        statusCell.dataset.tone = statusMeta(saved.status).tone;
        queue();
        if (saved.status !== previousStatus) {
          if (filteringResults()) configureStatusFilter();
          updateVisibility();
        } else {
          refreshTimeline(answerRows.get(key));
          progress();
          showSelectedAnswer();
        }
      }

      function resolveConflict(useLocal) {
        const base = savedFields(), local = readFields();
        const remote = { status: latest.status, note: latest };
        const useField = field => !sameField(local, base, field) && (useLocal || sameField(remote, base, field))
          ? local[field] : remote[field];
        const status = useField("status"), note = useField("note");
        if (select.value !== status) {
          select.value = status;
          statusControl.sync();
        }
        if (!sameComment(local.note, note)) writeComment(note);
        const accepted = latest;
        latest = undefined;
        conflict.hidden = true;
        acceptSaved(accepted);
      }

      function reviewConflict(remote) {
        const base = savedFields(), local = readFields();
        latest = remote;
        const remoteFields = { status: remote.status, note: remote };
        const overlaps = fieldNames.some(field => !sameField(local, base, field) &&
          !sameField(remoteFields, base, field) && !sameField(local, remoteFields, field));
        if (!overlaps) {
          resolveConflict(true);
          return;
        }
        remoteText.replaceChildren(element("strong", "", remote.status || "Без результата"));
        const preview = element("div", "answer-comment-view");
        if (Retest.hasRetestEntry({ ...remote, status: "" })) renderAnswerComment(preview, remote, key, null, retestFiles.get(key) || [], false);
        else preview.textContent = "Комментария нет.";
        remoteText.append(preview);
        conflict.hidden = false;
        setAnswerSaveState(key, "error");
      }

      async function fetchLatest() {
        const report = await getReport();
        if (report.workflow?.round !== workflow.round || report.workflow.phase !== "retest" || report.workflow.archived) return;
        for (const file of report.workflow.files || []) rememberAnswerFile(file);
        return report.workflow.results.find(item => item.sectionId === sectionId && item.rowId === rowId);
      }

      async function save() {
        if (busy || latest) return;
        const submitted = readFields();
        if (submitted.note.error || !dirty(submitted)) return;
        const { comment: text, commentDocument } = submitted.note;
        busy = true;
        retry.hidden = true;
        message.textContent = "";
        setAnswerSaveState(key, "saving");
        try {
          const response = await request("/retest-result", { method: "POST", accountToken: await getSessionToken(),
            body: { sectionId, rowId, status: submitted.status, comment: text, commentDocument, revision: saved?.revision || 0 } });
          const { result } = await response.json();
          busy = false;
          acceptSaved(result);
        } catch (error) {
          const remote = error.errorCode === "RETEST_RESULT_CHANGED" ? await fetchLatest().catch(() => undefined) : undefined;
          busy = false;
          if (remote && remote.revision > (saved?.revision || 0)) {
            reviewConflict(remote);
            return;
          }
          message.textContent = error.errorCode === "RETEST_RESULT_CHANGED"
            ? "Не удалось получить сохранённую версию. Ваши правки остались в полях." : error.message;
          retry.hidden = error.status === 409 && error.errorCode !== "RETEST_RESULT_CHANGED";
          setAnswerSaveState(key, "error");
        }
      }
      retry.onclick = save;
      keepRemote.onclick = () => resolveConflict(false);
      keepLocal.onclick = () => resolveConflict(true);
      select.addEventListener("change", queue);
      comment.addEventListener("focusin", () => {
        if (activeComment === comment) return;
        activeComment = comment;
        finishActiveComment = () => { if (retry.hidden) queue(); };
        (answerView === "side" ? panelComment : view).append(commentToolbar);
        activateCommentTools(comment, chooseFiles);
      });
      comment.addEventListener("keydown", event => {
        if (event.altKey && event.key === "F10") {
          event.preventDefault();
          commentToolbar.querySelector("button")?.focus();
        }
      });
      comment.addEventListener("input", event => { if (!event.isComposing) queue(); });
      comment.addEventListener("compositionend", queue);
      comment.addEventListener("answer-attachment-change", queue);
      comment.addEventListener("blur", () => {
        if (filteringResults() || hidePassed.checked) requestAnimationFrame(updateVisibility);
      });
    }
    registerAnswer(tr, key, number, editable, statusCell, commentCell, historyCell);
  }

  function setupRemarkView(report) {
    view.setAttribute("data-remarks", "");
    contentViewport.setAttribute("aria-label", "Замечания");
    document.getElementById("publication-update").setAttribute("aria-label", "Обновление публикации");
    document.getElementById("publication-changes-title").textContent = "Изменения публикации";
    filterSource.querySelector('[value="original"]').textContent = "Статус замечания";
    document.querySelector('button[data-answer-view="table"]').textContent = "В списке";
    if (!report.referenceSections?.length) return;
    const frame = contentViewport.closest(".report-scroll-frame");
    const tabs = element("div", "publication-tabs");
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "Состав публикации");
    const reference = element("div", "reference-checklist");
    reference.tabIndex = 0;
    reference.setAttribute("role", "region");
    reference.setAttribute("aria-label", "Чек-лист для справки");
    const checks = button("Чек-лист · " + report.referenceSections.reduce((n, section) => n + section.rows.length, 0));
    const notes = button("Замечания · " + report.sections[0].rows.length);
    notes.setAttribute("data-remarks-tab", "");
    tabs.append(checks, notes, element("span", "", "Ответы и ретест — в замечаниях"));
    frame.before(tabs, reference);
    const targets = new Map();
    const linked = new Map();
    for (const row of report.sections[0].rows) {
      if (!row.ref) continue;
      if (!linked.has(row.ref)) linked.set(row.ref, []);
      linked.get(row.ref).push(answerKey(report.sections[0].id, row.id));
    }
    function activate(reading) {
      endCommentEdit();
      view.toggleAttribute("data-reference", reading);
      checks.setAttribute("aria-pressed", String(reading));
      notes.setAttribute("aria-pressed", String(!reading));
      frame.hidden = reading;
      reference.hidden = !reading;
      showSelectedAnswer();
    }
    function bind(ref, target, container) {
      targets.set(ref, target);
      const keys = linked.get(ref);
      if (!keys) return;
      const jump = button("Замечания · " + keys.length, "publication-jump");
      jump.addEventListener("click", () => {
        activate(false);
        const record = answerRows.get(keys[0]);
        if (record.row.hidden) resetStatusFilter();
        sections[0].setCollapsed(false);
        selectedAnswerKey = record.key;
        showSelectedAnswer();
        contentViewport.scrollTop += record.row.getBoundingClientRect().top - contentViewport.getBoundingClientRect().top - 4;
        record.row.focus({ preventScroll: true });
      });
      container.append(jump);
    }
    for (const section of report.referenceSections) {
      const heading = element("h2", "", section.title);
      bind("section:" + section.id, heading, heading);
      const table = element("table");
      const head = table.createTHead().insertRow();
      for (const label of ["№", ...section.columns.map(c => c.label), "Статус"]) head.append(element("th", "", label));
      const body = table.createTBody();
      for (const row of section.rows) {
        const line = body.insertRow();
        line.append(element("th", "", row.number));
        for (const column of section.columns) {
          const cell = line.insertCell();
          cell.className = "report-cell";
          if (column.type === "tags") window.QaReportTags.view(cell, (row.cells[column.id].text || "").split("\n"));
          else appendContent(cell, row.cells[column.id]);
        }
        const status = line.insertCell();
        status.append(statusTag(row.status));
        for (const bug of row.bugs || []) {
          const link = externalLink(bug.issueUrl, bug.key);
          if (link) status.append(link);
        }
        bind("row:" + row.id, line, status);
      }
      reference.append(heading, table);
    }
    showReference = ref => {
      activate(true);
      const target = targets.get(ref);
      if (target) {
        target.tabIndex = -1;
        reference.scrollTop += target.getBoundingClientRect().top - reference.getBoundingClientRect().top - 4;
        target.focus({ preventScroll: true });
      }
    };
    checks.addEventListener("click", () => activate(true));
    notes.addEventListener("click", () => activate(false));
    activate(false);
  }

  function remarkCard(row, number) {
    const card = element("td", "report-cell published-remark");
    card.append(element("h3", "", number + ". " + row.cells.check.text));
    const meta = element("div", "published-remark-meta");
    const state = statusTag(row.status);
    state.dataset.tone = ({ "Новое": "warning", "На доработке": "clarification", "На ретесте": "informative", "Закрыто": "positive" })[row.status] || "neutral";
    meta.append(state);
    for (const value of [row.cells.severity.text, row.cells.assignee.text]) {
      if (value) meta.append(element("span", "", value));
    }
    card.append(meta);
    if (row.cells.context.text) {
      const label = row.cells.context.text;
      if (row.ref && showReference) {
        const jump = button(label, "publication-jump");
        jump.addEventListener("click", () => showReference(row.ref));
        card.append(jump);
      } else card.append(element("div", "published-remark-context", label));
    }
    appendContent(card, row.cells.details);
    return card;
  }

  function renderPoint(section, row, number, canReply, uploadsPaused, sectionNumber, inRound) {
    const tr = element("tr");
    if (row.pointId) tr.dataset.pointId = row.pointId;
    tr.dataset.sectionNumber = sectionNumber;
    const index = element("th", "point-index", number);
    index.scope = "row";
    tr.append(index);
    const bugs = element("div", "bug-links");
    for (const bug of row.bugs || []) {
      const link = externalLink(bug.issueUrl, bug.key || "Связанный дефект");
      if (link) bugs.append(link);
    }
    if (remarkReport) tr.append(remarkCard(row, number));
    else for (const [position, column] of section.columns.entries()) {
      const td = element("td", "report-cell");
      if (column.type === "tags") window.QaReportTags.view(td, (row.cells[column.id]?.text || "").split("\n"));
      else appendContent(td, row.cells[column.id]);
      if (position === 0 && bugs.children.length) td.append(bugs);
      tr.append(td);
    }
    const firstCell = row.cells[section.columns[0]?.id];
    const caption = firstCell?.fragments?.some(fragment => fragment.type === "rich-text") && firstCell.text?.trim();
    tr.dataset.pointCaption = remarkReport ? firstCell.text : caption || tr.querySelector(".report-cell")?.innerText.trim() || "";
    if (!workflow) {
      const spacer = element("td", "report-scroll-spacer");
      spacer.setAttribute("aria-hidden", "true");
      tr.append(spacer);
    }
    const statusCell = element("td", "qa-status");
    statusCell.append(statusTag(row.status));
    if (!section.columns.length && bugs.children.length) statusCell.append(bugs);
    tr.append(statusCell);
    const historyCell = hasWorkflowHistory() ? element("td", "report-cell retest-history-column") : null;
    if (historyCell) {
      historyCell.append(element("div", "retest-timeline"));
      tr.append(historyCell);
    }
    const currentCell = workflow && element("td", "report-cell retest-current-column");
    if (currentCell) {
      currentCell.hidden = !showCurrentWork();
      tr.append(currentCell);
    }
    if (workflow?.phase === "ready") registerAnswer(tr, answerKey(section.id, row.id), number, false, element("div"), element("div"), historyCell);
    else if (isRetest()) appendRetest(tr, section.id, row.id, number, historyCell, currentCell, uploadsPaused, inRound && canRetest());
    else appendAnswer(tr, section.id, row.id, number, inRound && canReply, uploadsPaused, historyCell, currentCell);
    return tr;
  }

  function resultStatus(row) {
    return statusKey(isRetest() ? retests.get(row.key)?.status : row.previousResult) || "НЕ ПРОВЕРЕНО";
  }

  function updateVisibility() {
    const selected = activeStatuses();
    const priority = row => filteringResults() ? statusMeta(resultStatus(row)).rank
      : answers.get(row.key)?.status === "needs_clarification" ? 0 : row.rank;
    let visible = 0;
    let hiddenPassed = 0;
    let total = 0;
    for (const section of sections) {
      const rows = order.value === "priority"
        ? [...section.rows].sort((a, b) => priority(a) - priority(b))
        : section.rows;
      total += rows.length;
      let sectionVisible = 0;
      rows.forEach((row, index) => {
        const result = resultStatus(row);
        const status = filteringResults() ? result : row.status;
        // A save can finish while the tester is still typing in this point.
        const editingComment = document.activeElement?.matches(".retest-comment") && selectedAnswerKey === row.key;
        const showAddition = filteringResults() && result === "НЕ ПРОВЕРЕНО"
          && row.added && !workflow.archived && workflow.phase !== "finished";
        const inSelection = inViewScope(row) && (!selected.size || selected.has(status) || showAddition);
        const passed = hidePassed.checked && result === "OK";
        const editingRetest = editingComment || isRetest() && pendingAnswers.has(row.key);
        const matches = editingRetest || (inSelection && !passed);
        if (inSelection && passed && !editingRetest) hiddenPassed++;
        row.element.hidden = !matches;
        if (section.points.children[index] !== row.element) section.points.insertBefore(row.element, section.points.children[index] || null);
        if (matches) sectionVisible++;
      });
      section.element.hidden = !sectionVisible;
      visible += sectionVisible;
    }
    counts.textContent = `${visible} из ${total}`;
    counts.setAttribute("aria-label", `Показано ${visible} из ${total}`);
    const feedback = document.getElementById("retest-filter-feedback");
    feedback.hidden = !hidePassed.checked;
    feedback.textContent = hidePassed.checked ? `Скрыто по ретесту: ${hiddenPassed}. Показано ${visible} из ${total}.` : "";
    filterValue.textContent = statusFilterLabel(availableStatuses, selected.size ? selected : null) + (hidePassed.checked ? " · без OK ретеста" : "");
    filterValue.title = [...selected].join(", ");
    roundFilter.textContent = remarkReport ? (onlyRoundPoints ? "Все замечания" : "Только замечания этапа")
      : onlyRoundPoints ? "Весь чек-лист" : "Только пункты этапа";
    filterReset.disabled = !onlyRoundPoints && !selected.size && !hidePassed.checked;
    for (const input of filterOptions.querySelectorAll("input")) input.checked = selected.has(input.value);
    noMatches.hidden = visible > 0;
    noMatchesMessage.textContent = remarkReport ? "Нет замечаний с выбранными статусами" : total ? "Пунктов с выбранными статусами нет" : "В чек-листе пока нет заполненных пунктов";
    noMatchesReset.hidden = filterReset.disabled;
    for (const record of answerRows.values()) refreshTimeline(record);
    ensureSelectedAnswer();
    if (workflow) progress();
    syncReportLayout();
    layoutPointSelects();
  }

  const viewStorageKey = () => `qa-report:shared-view:${reportId}:${workflow?.round || 1}${remarkReport ? ":remarks" : ""}`;
  const resultRound = () => isRetest() ? workflow.round : workflow?.phase === "corrections" && workflow.handoff?.corrections ? workflow.round - 1 : null;
  function rememberReportView() {
    try {
      sessionStorage.setItem(viewStorageKey(), JSON.stringify({ statuses: [...selectedStatuses], order: order.value, answerView,
        resultRound: resultRound(), source: statusSource, results: [...selectedResults], hidePassed: hidePassed.checked,
        usingDefaultStatuses, onlyRoundPoints }));
    } catch {}
  }

  function loadReportView(defaults) {
    if (workflow?.phase === "corrections" && resultRound()) {
      statusSource = "retest";
      if (onlyRoundPoints) {
        for (const section of sections) for (const row of section.rows) {
          const status = resultStatus(row);
          if (row.inRound && status !== "OK") selectedResults.add(status);
        }
      }
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(viewStorageKey()) || "null");
      if (saved) {
        onlyRoundPoints = onlyRoundPoints && saved.onlyRoundPoints !== false;
        order.setValue(saved.order);
        if (["side", "table"].includes(saved.answerView)) answerView = saved.answerView;
        if (resultRound() && saved.resultRound === resultRound()) {
          statusSource = saved.source === "retest" ? "retest" : "original";
          selectedResults.clear();
          for (const status of saved.results || []) if (Retest.outcomes.includes(status)) selectedResults.add(status);
          hidePassed.checked = saved.hidePassed === true;
        }
        if (Array.isArray(saved.statuses)) {
          usingDefaultStatuses = saved.usingDefaultStatuses === true;
          return usingDefaultStatuses ? defaults : saved.statuses;
        }
      }
    } catch {}
    if (workflow) answerView = matchMedia("(min-width: 900px)").matches ? "table" : "side";
    return defaults;
  }

  function applyStatusFilter() {
    updateVisibility();
    if (workflow) rememberReportView();
  }

  function resetStatusFilter(roundOnly = false) {
    onlyRoundPoints = roundOnly;
    if (!filteringResults()) usingDefaultStatuses = false;
    activeStatuses().clear();
    hidePassed.checked = false;
    configureStatusFilter();
    applyStatusFilter();
    filter.open = false;
    filter.querySelector("summary").focus();
  }
  roundFilter.addEventListener("click", () => resetStatusFilter(!onlyRoundPoints));
  filterReset.addEventListener("click", () => resetStatusFilter());
  noMatchesReset.addEventListener("click", () => resetStatusFilter());
  document.addEventListener("click", event => {
    if (!filter.contains(event.target)) filter.open = false;
  });
  filter.addEventListener("keydown", event => {
    // Let native label activation finish; close on keyboard navigation instead.
    if (event.key === "Tab") {
      requestAnimationFrame(() => { if (!filter.contains(document.activeElement)) filter.open = false; });
      return;
    }
    if (event.key !== "Escape" || !filter.open) return;
    event.preventDefault();
    filter.open = false;
    filter.querySelector("summary").focus();
  });

  filterSource.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || statusSource === button.value) return;
    statusSource = button.value;
    configureStatusFilter();
    applyStatusFilter();
  });
  hidePassed.addEventListener("change", applyStatusFilter);

  function configureStatusFilter() {
    const byResult = filteringResults();
    const selected = activeStatuses();
    for (const button of filterSource.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.value === statusSource));
    const label = byResult ? resultSourceButton.textContent : remarkReport ? "Статус замечания" : "Статус в чек-листе";
    document.getElementById("report-filter-label").textContent = label;
    filterOptions.setAttribute("aria-label", label);
    filter.querySelector(".toolbar-caption").textContent = byResult ? "Ретест:" : "Статусы:";
    const statusCounts = new Map();
    for (const row of sections.flatMap(section => section.rows)) {
      if (!inViewScope(row)) continue;
      const status = byResult ? resultStatus(row) : row.status;
      statusCounts.set(status, (statusCounts.get(status) || 0) + 1);
    }
    availableStatuses = new Set([...statusCounts.keys()].filter(Boolean));
    const choices = new Set([...(byResult ? Retest.outcomes : remarkReport ? [] : statuses.keys()), ...availableStatuses, ...selected]);
    const active = element("div", "report-filter-available");
    const unavailable = element("div", "report-filter-unavailable");
    unavailable.append(element("p", "report-filter-heading", onlyRoundPoints ? "Нет среди пунктов этапа" : "Нет в отчёте"));
    for (const status of choices) {
      const label = element("label");
      const input = element("input");
      input.type = "checkbox";
      input.value = status;
      input.disabled = !availableStatuses.has(status) && !selected.has(status);
      input.addEventListener("change", () => {
        if (!byResult) usingDefaultStatuses = false;
        if (input.checked) selected.add(status);
        else selected.delete(status);
        applyStatusFilter();
      });
      label.append(input, element("span", "", status), element("span", "report-filter-count", String(statusCounts.get(status) || 0)));
      (input.disabled ? unavailable : active).append(label);
    }
    filterOptions.replaceChildren(active, ...(unavailable.children.length > 1 ? [unavailable] : []));
  }

  function showPublicationChanges(report) {
    if (!report.edition) return;
    let edition = report.edition, knownVersion = edition.version, checking = false;
    const dismissalKey = "qa-report:shared-update-dismissed:" + reportId;
    let dismissed;
    try { dismissed = localStorage.getItem(dismissalKey); } catch {}
    const banner = document.getElementById("publication-update");
    const dialog = document.getElementById("publication-changes");
    const refresh = document.getElementById("publication-refresh");
    const canReload = () => !pendingAnswers.size && !view.querySelector("[data-answer-upload]");
    const update = () => {
      banner.hidden = !edition.items?.length || dismissed === edition.version;
      if (banner.hidden) { if (dialog.open) dialog.close(); return; }
      const text = (remarkReport ? "Публикация обновлена " : "Чек-лист обновлён ") + formatDate(edition.at);
      document.getElementById("publication-update-date").textContent = text;
      document.getElementById("publication-changes-date").textContent = text;
      refresh.hidden = edition.version === report.edition.version || Boolean(workflow?.archived);
      refresh.parentElement.hidden = refresh.hidden;
    };
    const renderChanges = () => {
      const body = dialog.querySelector(".publication-changes-body");
      body.replaceChildren();
      const groups = new Map();
      for (const [place, detail, kind = "legacy"] of edition.items || []) {
        if (!groups.has(kind)) groups.set(kind, new Map());
        const places = groups.get(kind);
        if (!places.has(place)) places.set(place, []);
        places.get(place).push(detail);
      }
      for (const [kind, title] of Object.entries({ added: "Добавлено", changed: "Изменено", removed: "Удалено", legacy: "Изменения" })) {
        const places = groups.get(kind);
        if (!places) continue;
        const group = element("section", "publication-change-group");
        group.dataset.kind = kind;
        group.append(element("h3", "", title));
        const list = element("dl");
        for (const [place, details] of places) {
          list.append(element("dt", "", place));
          for (const detail of details) list.append(element("dd", "", detail));
        }
        group.append(list);
        body.append(group);
      }
    };
    document.getElementById("publication-update-dismiss").onclick = () => {
      dismissed = edition.version;
      try { localStorage.setItem(dismissalKey, dismissed); } catch {}
      update();
      document.querySelector(".toolbar .report-home")?.focus();
    };
    document.getElementById("publication-changes-open").onclick = () => { renderChanges(); dialog.showModal(); };
    refresh.onclick = () => {
      if (!canReload()) {
        document.getElementById("publication-changes-date").textContent = "Дождитесь сохранения правок и загрузки вложений.";
        return;
      }
      location.reload();
    };
    update();
    const check = async () => {
      if (document.hidden || checking) return;
      checking = true;
      try {
        const { edition: next, workflow: current } =
          await (await request("/changes?" + new URLSearchParams({ known: knownVersion, base: report.edition.version }))).json();
        if (current && workflow && canReload() &&
          (workflow.archived ? current.round <= workflow.round : current.revision !== workflow.revision)) {
          rememberReportView();
          location.reload();
          return;
        }
        if (workflow?.archived) return;
        if (next && next.version !== knownVersion) {
          knownVersion = next.version;
          if (!next.items?.length) return;
          edition = next;
          update();
          if (dialog.open) renderChanges();
        }
      } catch { /* Retry when the report is visible again. */ }
      finally { checking = false; }
    };
    if (!workflow?.archived) window.setInterval(check, 60000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", event => {
      if (event.persisted && workflow?.archived) void check();
    });
  }

  function renderReport(report) {
    remarkReport = report.publicationKind === "remarks";
    configureWorkflow(report);
    showPublicationChanges(report);
    for (const section of report.sections) for (const row of section.rows) {
      pointBindings.set(answerKey(section.id, row.id), { pointId: row.pointId, pointSnapshotId: row.pointSnapshotId });
    }
    for (const state of report.pointStates || []) pointStates.set(answerKey(state.sectionId, state.rowId), state);
    window.QaReportMcpSetup.init({ shareUrl: `${location.origin}/shared-report/${reportId}#${token}`, canReply: report.canReply });
    const title = report.title?.trim() || window.QaReportTrackerLinks.parse(report.issueUrl)?.key || "Отчёт о тестировании";
    const titleNode = document.getElementById("report-title");
    titleNode.textContent = window.QaReportTrackerLinks.parse(report.issueUrl)?.key || title;
    titleNode.title = title;
    saveIndicator.hidden = !(report.canReply || canRetest());
    if ((report.canReply || canRetest()) && report.uploadsPaused) {
      document.getElementById("report-sections").before(element("p", "prose", "Загрузка вложений приостановлена. Текстовые комментарии доступны."));
    }
    for (const file of report.files || []) files.set(file.id, file);
    for (const answer of report.answers || []) answers.set(answerKey(answer.sectionId, answer.rowId), answer);
    for (const file of report.answerFiles || []) rememberAnswerFile(file);
    renderOverview(document.getElementById("report-overview"), {
      ...report, published: report.createdAt && formatDate(report.createdAt),
      updated: formatDate(report.updatedAt || "") || "—",
      checklistAction: checklistEditorAction(report.workflow?.editorPath),
    }, target => {
      const content = report.intro;
      const hasText = content?.text?.trim() || content?.fragments?.some(fragment => fragment.text?.trim() || fragment.type === "link");
      const hasFiles = content?.attachments?.some(id => files.has(id));
      if (hasText || hasFiles) appendContent(target, content);
      return Boolean(hasText || hasFiles);
    });

    if (remarkReport) setupRemarkView(report);
    overviewControl.reset(!overview.hidden);

    const root = document.getElementById("report-sections");
    const additions = new Set((workflow?.additions || []).map(ids => answerKey(...ids)));
    const corrections = workflow?.handoff?.corrections;
    const roundPoints = corrections && new Set(corrections.map(ids => answerKey(...ids)));
    for (const [sectionIndex, section] of report.sections.entries()) {
      const title = section.title || `Раздел ${sectionIndex + 1}`;
      const labels = remarkReport ? ["Замечание"] : section.columns.map(column => column.label);
      const { section: node, body: points } = createSection(title, labels, workflow ? [] : [
        ["Статус ответа", "correction-status"], ["Комментарий", "correction-comment"],
      ]);
      const table = node.querySelector("table");
      const head = table.tHead.rows[0];
      if (workflow) {
        if (hasWorkflowHistory()) {
          const header = element("th", "report-cell retest-history-column", Retest.historyLabel);
          header.scope = "col";
          head.append(header);
        }
        const current = element("th", "report-cell retest-current-column", isRetest() ? "Текущий ретест" : "Ответ на замечание");
        current.scope = "col";
        current.hidden = !showCurrentWork();
        head.append(current);
      } else {
        const spacer = element("th", "report-scroll-spacer");
        spacer.setAttribute("aria-hidden", "true");
        head.querySelector(".qa-status").before(spacer);
      }
      pins.attach(table);
      if (workflow) {
        for (const header of head.cells) {
          if (header.querySelector(":scope > .report-column-heading")) continue;
          const heading = element("span", "report-column-heading");
          heading.append(...header.childNodes);
          header.append(heading);
        }
        const historyHeading = head.querySelector(".retest-history-column .report-column-heading");
        if (historyHeading) {
          addTimelineSort(historyHeading);
          resizeRetestColumn(historyHeading.parentElement, "history", Retest.historyLabel);
        }
        const currentHeader = head.querySelector(".retest-current-column");
        if (showCurrentWork()) resizeRetestColumn(currentHeader, "current", currentHeader.textContent);
      }
      const frame = table.parentElement;
      if (workflow) {
        const shadows = element("div", "retest-scroll-shadows");
        shadows.setAttribute("aria-hidden", "true");
        shadows.append(element("span", "retest-scroll-shadow-start"), element("span", "retest-scroll-shadow-end"));
        frame.append(shadows);
      }
      frame.id = "report-section-table-" + sectionIndex;
      const heading = node.querySelector("h2");
      const caption = element("span", "", title);
      caption.id = "report-section-title-" + sectionIndex;
      heading.setAttribute("aria-labelledby", caption.id);
      const collapse = button(undefined, "report-section-toggle");
      collapse.setAttribute("aria-controls", frame.id);
      collapse.setAttribute("aria-expanded", "true");
      collapse.setAttribute("aria-label", "Свернуть раздел");
      collapse.title = "Свернуть раздел";
      collapse.append(objectIcon("history-chevron"));
      heading.replaceChildren(caption, collapse);
      const setCollapsed = collapsed => {
        if (frame.hidden === collapsed) return;
        frame.hidden = collapsed;
        const label = collapsed ? "Развернуть раздел" : "Свернуть раздел";
        collapse.title = label;
        collapse.setAttribute("aria-label", label);
        collapse.setAttribute("aria-expanded", String(!collapsed));
        ensureSelectedAnswer();
        syncReportLayout();
      };
      collapse.addEventListener("click", () => setCollapsed(!frame.hidden));
      const columnSizing = createColumnResizers(table, labels.length, syncReportLayout);
      root.append(node);
      layoutObserver.observe(table);
      sectionHeadingObserver.observe(heading);
      const sectionNumber = /^\s*(\d+(?:\.\d+)*)\.\s/.exec(title)?.[1] || String(sectionIndex + 1);
      const rows = section.rows.map((row, rowIndex) => {
        const key = answerKey(section.id, row.id), status = row.status;
        const inRound = !roundPoints || roundPoints.has(key);
        const point = renderPoint(section, row, row.number || `${sectionIndex + 1}.${rowIndex + 1}`,
          report.canReply, report.uploadsPaused, sectionNumber, inRound);
        points.append(point);
        const previousResult = !isRetest() && corrections
          ? archivedTimeline.get(key)?.find(item => item.round === workflow.round - 1)?.entries.find(entry => entry.role === "tester")?.status
          : undefined;
        return { element: point, status: statusKey(status), rank: statusMeta(status).rank, key, inRound, previousResult, added: additions.has(key) };
      });
      if (workflow) {
        for (const row of table.rows) {
          const spacer = element(row.parentElement === table.tHead ? "th" : "td", "report-scroll-spacer");
          spacer.setAttribute("aria-hidden", "true");
          row.querySelector(".qa-status").before(spacer);
        }
      }
      sections.push({ element: node, frame, points, rows, table, columnCount: labels.length, columnSizing, setCollapsed });
    }
    const hasOutsidePoints = sections.some(section => section.rows.some(row => !row.inRound));
    onlyRoundPoints = hasOutsidePoints;
    roundFilter.hidden = !hasOutsidePoints;
    const canExpandCorrections = hasOutsidePoints && workflow.phase === "corrections" && !workflow.archived;
    includeAllCorrections.hidden = !(canExpandCorrections && workflow.author && workflow.canClose);
    document.getElementById("workflow-login").hidden = !(canExpandCorrections && !workflow.author && signInForRetest);
    counts.classList.toggle("visually-hidden", !hasOutsidePoints);
    document.getElementById("retest-filter-controls").hidden = !resultRound();
    if (workflow?.phase === "corrections" && resultRound()) resultSourceButton.textContent = "Ретест " + resultRound();
    const defaults = remarkReport || workflow?.handoff?.corrections ? [] : report.defaultStatuses || [];
    for (const status of loadReportView(defaults)) selectedStatuses.add(statusKey(status));
    if (remarkReport) {
      for (const status of selectedStatuses) if (!sections[0].rows.some(row => row.status === status)) selectedStatuses.delete(status);
    }
    const focusPoint = new URL(location.href).searchParams.get("focusPoint");
    if (focusPoint) {
      onlyRoundPoints = false;
      activeStatuses().clear();
      hidePassed.checked = false;
    }
    configureStatusFilter();
    updateVisibility();
    setAnswerView(answerView);
    view.hidden = false;
    pageState.hidden = true;
    watchPendingAttachments();
    if (focusPoint) requestAnimationFrame(() => {
      const point = [...view.querySelectorAll("[data-point-id]")].find(row => row.dataset.pointId === focusPoint);
      point?.scrollIntoView({ block: "center" });
      point?.click();
      const url = new URL(location.href); url.searchParams.delete("focusPoint"); window.history.replaceState(null, "", url.href);
    });
  }

  function showPageError(title, help) {
    document.getElementById("report-error-title").textContent = title;
    document.getElementById("report-error-help").textContent = help;
    document.getElementById("report-loading").hidden = true;
    document.getElementById("report-error").hidden = false;
  }

  if (!reportId || !token) {
    showPageError("Ссылка неполная", "Попросите автора отчёта прислать её целиком.");
    return;
  }
  getReport().then(renderReport).catch(error => {
    if (error.status === 401 || error.status === 404) {
      showPageError("Отчёт о тестировании недоступен по ссылке", "Попросите автора проверить доступность.");
      return;
    }
    showPageError("Не удалось открыть отчёт", "Обновите страницу и попробуйте ещё раз.");
  });
})();
