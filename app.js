const tagScopes = {};
function mountTagScope(name, anchor, source, initial, changed = () => {}) {
  let host = document.getElementById(`tagScope-${name}`);
  if (!host) { host = document.createElement("div"); host.id = `tagScope-${name}`; host.className = "qa-tags-filter-host"; anchor.before(host); }
  tagScopes[name] = window.QaReportTags.scope(initial ?? window.QaReportTags.editorScope);
  host.replaceChildren(window.QaReportTags.createPublicationFilter(source, tagScopes[name], value => { tagScopes[name] = value; changed(); }, { compact: name !== "html" }));
}
function updateTagToolbar() {
  const button = document.getElementById("tagFilterButton");
  const api = window.QaReportTags, scope = api.editorScope;
  const count = scope.include.length + scope.exclude.length;
  button.querySelector("[data-tag-filter-label]").textContent = count ? `Метки · ${count}` : "Метки";
  const active = api.active(scope);
  button.classList.toggle("filter-active", active);
  button.title = active ? "Отбор по меткам включён" : "Отбор пунктов по меткам";
  if (active) button.setAttribute("aria-description", button.title);
  else button.removeAttribute("aria-description");
  button.setAttribute("aria-expanded", String(Boolean(document.getElementById("tagFilterPanel").firstElementChild?.open)));
  document.getElementById("selectionTagsButton").disabled = !selectedRowIds.size;
}
function loadTagLibrary() {
  try { return window.QaReportTags.normalizeLibrary(JSON.parse(localStorage.getItem(tagLibraryKey))); }
  catch { return []; }
}

function storeTagLibrary(library) {
  localStorage.setItem(tagLibraryKey, JSON.stringify(library));
  globalTagLibrary = library;
}

function refreshTagLibrary() {
  flushDraftFromDom();
  globalTagLibrary = loadTagLibrary();
  if (window.QaReportTags.refreshLibraryEntries(draft.sections, globalTagLibrary)) {
    renderSections();
    renderSummary();
    saveLocalMutationNow();
  }
}

function tagEditorOptions() {
  const draftId = draft.draftId;
  return {
    getSource: () => draft,
    getLibrary: () => globalTagLibrary,
    openSettings() { openJiraSettings(); setSettingsSection("tags"); },
    mutateTag(entry, patch) {
      if (draft.draftId !== draftId) throw new Error("Чек-лист изменился. Откройте метки заново.");
      const tags = window.QaReportTags;
      const label = tags.name(patch.name ?? entry.name);
      if (!label) throw new Error("Введите название метки.");
      const library = loadTagLibrary();
      const saved = library.find(item => item.id === entry.id);
      const color = patch.color ?? saved?.color ?? entry.color ?? draft.tagColors?.[tags.key(entry.name)] ?? null;
      const sameName = item => tags.key(item.name) === tags.key(label);
      const oldKey = tags.entryKey(entry);
      const used = tags.allEntries(draft);
      const collision = library.find(item => item.id !== saved?.id && sameName(item));
      let next = patch.remove ? null : { name: label, id: saved?.id || null, color };
      if (patch.promote) {
        next = collision || { ...next, id: crypto.randomUUID() };
        if (!collision) storeTagLibrary([...library, next]);
      } else if (saved && !patch.remove) {
        if (collision) throw new Error("Глобальная метка с таким названием уже есть.");
        storeTagLibrary(library.map(item => item.id === saved.id ? next : item));
      } else if (!patch.remove && patch.name !== undefined && used.some(item =>
        !library.some(global => global.id === item.id) && tags.entryKey(item) !== oldKey && sameName(item))) {
        throw new Error("Локальная метка с таким названием уже есть в чек-листе.");
      }
      flushDraftFromDom();
      const scope = tags.editorScope;
      const oldFilter = tags.filterValue(entry);
      for (const field of ["include", "exclude"]) {
        scope[field] = scope[field].flatMap(value => (entry.id ? value === oldFilter : tags.key(value) === oldKey)
          ? next ? [tags.filterValue(next)] : [] : [value]);
      }
      if (scope.include.length === 0 && !scope.exclude.length && !next) scope.untagged = true;
      commitSelectionMutation(() => {
        tags.editEntries(draft.sections, item => tags.entryKey(item) === oldKey ? next : item);
        if (!entry.id && (!next || tags.entryKey(next) !== oldKey)) delete draft.tagColors[oldKey];
      });
      return next;
    },
  };
}

function showTagLibrarySettings() {
  if (tagLibrarySettings) return;
  const baseline = JSON.stringify(loadTagLibrary());
  tagLibrarySettings = {
    baseline,
    dirty: false,
    form: window.QaReportTags.librarySettings(document.getElementById("tagLibrarySettings"), JSON.parse(baseline), () => {
      tagLibrarySettings.dirty = true;
      markSettingsDirty();
    }),
  };
}

function saveTagLibrarySettings() {
  if (!tagLibrarySettings?.dirty) return;
  if (tagLibrarySettings.baseline !== JSON.stringify(loadTagLibrary())) {
    tagLibrarySettings = null;
    showTagLibrarySettings();
    throw new Error("Список меток изменился в другой вкладке. Настройки обновлены.");
  }
  const library = tagLibrarySettings.form.value;
  storeTagLibrary(library);
  tagLibrarySettings.baseline = JSON.stringify(library);
  tagLibrarySettings.dirty = false;
  refreshTagLibrary();
}

function tagColumnCoverage() {
  const isTagColumn = window.QaReportTags.isColumn;
  const count = draft.sections.filter(section => section.columns.some(isTagColumn)).length;
  if (!count) return "none";
  return count === draft.sections.length ? "all" : "some";
}
function ensureTagColumn(section) {
  if (section.columns.some(window.QaReportTags.isColumn)) return;
  const column = { id: `column-${crypto.randomUUID()}`, title: "Метки", type: "tags", width: 200 };
  section.columns.push(column);
  section.rows.forEach(row => { row.cells[column.id] = ""; });
}
function showTagColumns() {
  const scope = window.QaReportTags.editorScope;
  const wasHidden = !scope.showTags;
  scope.showTags = true;
  if (tagColumnCoverage() !== "all") {
    commitSelectionMutation(() => draft.sections.forEach(ensureTagColumn));
  } else if (wasHidden) {
    renderSections();
    renderSummary();
  }
}
function revealTagColumns() {
  const revision = renderSectionsRevision;
  requestAnimationFrame(() => {
    // The section render restores the previous scroll positions in the same frame.
    if (revision !== renderSectionsRevision) return;
    const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
    for (const section of elements.sections.querySelectorAll(".check-section:not(.collapsed)")) {
      const header = section.querySelector(".qa-tags-column-header");
      if (!header) continue;

      const scroll = section.querySelector(".table-scroll");
      const left = scroll.getBoundingClientRect().left + scroll.clientLeft;
      const headerWidth = selector => [...header.parentElement.querySelectorAll(selector)]
        .reduce((width, cell) => width + cell.getBoundingClientRect().width, 0);
      const visibleLeft = left + (pinnedColumns.number ? headerWidth(".number-header, .selection-cell") : 0);
      const visibleRight = left + scroll.clientWidth -
        headerWidth(pinnedColumns.status ? ".status-header, .actions-header" : ".actions-header");
      const column = header.getBoundingClientRect();
      const delta = column.left < visibleLeft || column.width > visibleRight - visibleLeft
        ? column.left - visibleLeft : Math.max(0, column.right - visibleRight);

      const selector = `[data-column-id="${CSS.escape(header.dataset.columnId)}"]`;
      section.querySelectorAll(selector).forEach(cell => cell.classList.add("qa-tags-column-highlight"));
      if (delta) scroll.scrollTo({ left: scroll.scrollLeft + delta, behavior });
    }
  });
}
function openTagFilter() {
  const host = document.getElementById("tagFilterPanel");
  if (host.firstElementChild?.open) { closeTagFilter(); return; }
  closeSelectionMenus();
  const api = window.QaReportTags;
  const panel = api.createFilter(draft, api.editorScope, (value, field) => {
    flushDraftFromDom();
    if (field === "showTags" && value.showTags) {
      showTagColumns();
      revealTagColumns();
      return;
    }
    api.editorScope = value;
    renderSections(); renderSummary();
  }, {
    compact: true,
    tagColumnCoverage,
    library: globalTagLibrary,
  });
  panel.addEventListener("toggle", () => {
    if (!panel.open && panel.isConnected) {
      const trigger = document.getElementById("tagFilterButton");
      trigger.setAttribute("aria-expanded", "false"); trigger.focus({ preventScroll: true });
    }
  });
  panel.open = true; host.replaceChildren(panel);
  document.getElementById("tagFilterButton").setAttribute("aria-expanded", "true");
  positionTagFilter();
}
function closeTagFilter() {
  document.getElementById("tagFilterPanel").replaceChildren();
  document.getElementById("tagFilterButton").setAttribute("aria-expanded", "false");
}
function positionTagFilter() {
  const panel = document.getElementById("tagFilterPanel").firstElementChild;
  if (panel?.open) positionEditorPopover(document.getElementById("tagFilterButton"), panel);
}
window.addEventListener("resize", positionTagFilter);
window.addEventListener("scroll", positionTagFilter, true);
function tagSelectedRows() {
  flushDraftFromDom();
  const reportId = draft.draftId, ids = new Set(selectedRowIds);
  if (!ids.size) return;
  const trigger = document.getElementById("selectionTagsButton");
  const panel = window.QaReportTags.picker(trigger, { ...tagEditorOptions(), bulk: true, change(values, action) {
    if (draft.draftId !== reportId) return;
    flushDraftFromDom();
    commitSelectionMutation(() => {
      const api = window.QaReportTags;
      if (action === "add") draft.sections.forEach(ensureTagColumn);
      const removed = new Set(values.map(api.entryKey));
      for (const section of draft.sections) {
        const column = section.columns.find(api.isColumn);
        if (!column) continue;
        const rows = section.rows.filter(row => ids.has(row.id));
        for (const row of rows) {
          const existing = api.entries(row.cells[column.id]);
          row.cells[column.id] = api.html(action === "remove" ? existing.filter(tag => !removed.has(api.entryKey(tag))) : [...existing, ...values]);
        }
      }
    });
  } });
  trigger.setAttribute("aria-expanded", "true");
  panel.addEventListener("toggle", event => {
    if (event.newState === "closed") trigger.setAttribute("aria-expanded", "false");
  });
}
document.getElementById("tagFilterButton").addEventListener("click", openTagFilter);
document.getElementById("selectionTagsButton").addEventListener("click", tagSelectedRows);
document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".qa-tags-toolbar")) closeTagFilter();
});

const STORAGE_KEY = "qa-report-editor-draft-v2";
const DRAFT_LOCATION_KEY = "qa-report-draft-location-v1";
const LOCAL_DRAFT_COPY_LIMIT = 1024 * 1024;
const DRAFT_SYNC_CHANNEL = "qa-report-draft-sync-v1";
const HISTORY_PROJECT_NAMES_KEY = "qa-report-project-names-v1";
const HISTORY_PROJECT_COLORS_KEY = "qa-report-project-colors-v1";
const PINNED_COLUMNS_KEY = "qa-report-pinned-columns-v1";
const DEFAULT_NUMBERING_KEY = "qa-report-default-numbering-v1";
const CLIENT_ID_KEY = "qa-report-client-id-v1";
const WORKSPACE_KEY_STORAGE_KEY = "qa-report-workspace-key-v1";
const DB_NAME = "qa-report-editor";
const REPORT_STORE = "reports";
const HISTORY_STORE = "historySummaries";
const HISTORY_PAGE_SIZE = 10;
const staleHistoryIds = new Set();
const REQUIRED_API_REVISION = 9;
const ATTACHMENT_UPLOAD_BATCH_SIZE = 1;
const { parseJiraMarkup, normalizeStatus, stripSectionNumber } = window.QaReportJiraImport;
const nativeFetch = window.fetch.bind(window);
let authRedirectStarted = false;

window.fetch = async (...args) => {
  const response = await nativeFetch(...args);
  const target = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
  if (response.status === 401 && !String(target).startsWith("/api/auth/") && !authRedirectStarted) {
    authRedirectStarted = true;
    const callback = `${location.pathname}${location.search}`;
    location.assign(`/login?callbackUrl=${encodeURIComponent(callback)}`);
  }
  return response;
};

const STATUS_META = {
  OK: { className: "status-ok", color: "var(--qa-positive)", jiraColor: "#14892c" },
  "НЕ ОК": { className: "status-fail", color: "var(--qa-negative)", jiraColor: "#de350b" },
  "ПОЧТИ ОК": { className: "status-almost", color: "var(--qa-informative)", jiraColor: "#59afe1" },
  "НЕ ПРОВЕРЕНО": { className: "status-unchecked", color: "var(--qa-unchecked)", jiraColor: "#654982" },
  "ЗАБЛОКИРОВАНО": { className: "status-blocked", color: "var(--qa-muted)", jiraColor: "#505f79" },
  "ЧАСТИЧНО ПРОВЕРЕНО": {
    className: "status-partial",
    color: "var(--qa-warning)",
    jiraColor: "#ff8b00",
  },
  "ТРЕБУЕТ УТОЧНЕНИЯ": {
    className: "status-clarification",
    color: "var(--qa-clarification)",
    jiraColor: "#bf6700",
  },
};

const DEFAULT_COLUMNS = [
  { id: "check", title: "Проверка" },
  { id: "expected", title: "Ожидаемый результат" },
  { id: "actual", title: "Фактический результат" },
  { id: "comment", title: "Комментарий" },
];

function loadDefaultColumns() {
  try {
    const stored = JSON.parse(localStorage.getItem("qa-report-default-columns-v1"));
    if (Array.isArray(stored) && stored.every(column => column && typeof column.id === "string" && typeof column.title === "string" && column.title.trim()) &&
        new Set(stored.map(column => column.id)).size === stored.length) return stored.map(column => ({ id: column.id, title: column.title }));
  } catch {}
  return DEFAULT_COLUMNS.map(column => ({ ...column }));
}

let defaultColumnsDraft = [];
let defaultColumnHighlightId = "";
let defaultColumnDraggingId = "";

function clearDefaultColumnDropIndicators() {
  document.querySelectorAll("#defaultColumnsList .drop-before, #defaultColumnsList .drop-after")
    .forEach(card => card.classList.remove("drop-before", "drop-after"));
}

function renderDefaultColumnsSettings() {
  const list = document.getElementById("defaultColumnsList");
  list.replaceChildren();
  const locked = label => {
    const item = document.createElement("div");
    item.className = "default-column-card locked";
    item.title = `${label} — неизменяемый столбец`;
    item.append(createUiIcon("lock"), document.createTextNode(label));
    return item;
  };
  list.append(locked("№"));
  defaultColumnsDraft.forEach((column, index) => {
    const card = document.createElement("div");
    card.className = "default-column-card";
    card.dataset.defaultColumnId = column.id;
    if (column.id === defaultColumnHighlightId) {
      card.classList.add("just-moved");
      setTimeout(() => card.classList.remove("just-moved"), 900);
    }
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "default-column-handle";
    handle.title = "Перетащить столбец";
    handle.setAttribute("aria-label", "Перетащить столбец");
    handle.append(createUiIcon("drag"));
    handle.draggable = true;
    handle.addEventListener("dragstart", event => {
      event.stopPropagation();
      defaultColumnDraggingId = column.id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/default-column", column.id);
      requestAnimationFrame(() => card.classList.add("is-dragging"));
    });
    handle.addEventListener("dragend", () => {
      defaultColumnDraggingId = "";
      card.classList.remove("is-dragging");
      clearDefaultColumnDropIndicators();
    });
    card.addEventListener("dragover", event => {
      if (!defaultColumnDraggingId || defaultColumnDraggingId === column.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const placeAfter = event.clientX >= card.getBoundingClientRect().left + card.getBoundingClientRect().width / 2;
      clearDefaultColumnDropIndicators();
      card.classList.add(placeAfter ? "drop-after" : "drop-before");
    });
    card.addEventListener("dragleave", event => {
      if (!card.contains(event.relatedTarget)) card.classList.remove("drop-before", "drop-after");
    });
    card.addEventListener("drop", event => {
      const id = defaultColumnDraggingId || event.dataTransfer.getData("text/default-column");
      const from = defaultColumnsDraft.findIndex(item => item.id === id);
      if (from < 0) return;
      event.preventDefault(); event.stopPropagation();
      const placeAfter = event.clientX >= card.getBoundingClientRect().left + card.getBoundingClientRect().width / 2;
      let destination = index + (placeAfter ? 1 : 0);
      const [moving] = defaultColumnsDraft.splice(from, 1);
      if (from < destination) destination -= 1;
      defaultColumnsDraft.splice(destination, 0, moving);
      defaultColumnDraggingId = "";
      defaultColumnHighlightId = moving.id;
      clearDefaultColumnDropIndicators();
      renderDefaultColumnsSettings(); setSettingsSavedState(false);
    });
    const input = document.createElement("input");
    input.value = column.title; input.setAttribute("aria-label", `Название столбца по умолчанию ${index + 1}`);
    input.addEventListener("input", () => { column.title = input.value; setSettingsSavedState(false); });
    const actions = document.createElement("div"); actions.className = "default-column-actions";
    for (const [label, offset, icon] of [["Переместить влево", -1, "arrow-left"], ["Переместить вправо", 1, "arrow-right"], ["Удалить столбец", 0, "trash"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `object-action-button${icon === "trash" ? " object-action-danger" : ""}`;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.append(createUiIcon(icon));
      button.disabled = offset !== 0 && (index + offset < 0 || index + offset >= defaultColumnsDraft.length);
      button.addEventListener("click", () => {
        if (offset) {
          defaultColumnHighlightId = column.id;
          [defaultColumnsDraft[index], defaultColumnsDraft[index + offset]] = [defaultColumnsDraft[index + offset], defaultColumnsDraft[index]];
        } else {
          defaultColumnHighlightId = "";
          defaultColumnsDraft.splice(index, 1);
        }
        renderDefaultColumnsSettings();
        setSettingsSavedState(false);
        if (offset) {
          requestAnimationFrame(() => {
            const moved = list.querySelector(`[data-default-column-id="${CSS.escape(column.id)}"]`);
            moved?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
            moved?.querySelector(`[aria-label="${label}"]`)?.focus();
          });
        }
      }); actions.append(button);
    }
    card.append(handle, input, actions); list.append(card);
  });
  list.append(locked("Статус"));
}

function saveDefaultColumnsSettings() {
  if (defaultColumnsDraft.some(column => !column.title.trim())) throw new Error("Введите названия столбцов по умолчанию");
  const columns = defaultColumnsDraft.map(column => ({ id: column.id, title: column.title.trim() }));
  localStorage.setItem("qa-report-default-columns-v1", JSON.stringify(columns));
  DEFAULT_DRAFT.sections = [createSection("Основные проверки", columns, 2)];
}

function toggleStatusSort(sectionId) {
  flushDraftFromDom();
  const section = draft.sections.find(item => item.id === sectionId);
  if (!section) return;
  section.statusSort = !section.statusSort;
  closeSelectionMenus();
  renderSections(); saveLocalMutationNow();
}

function createRow(columns = DEFAULT_COLUMNS) {
  return {
    id: crypto.randomUUID(),
    status: "НЕ ПРОВЕРЕНО",
    cells: Object.fromEntries(columns.map((column) => [column.id, ""])),
  };
}

function createSection(title = "Основные проверки", columns = DEFAULT_COLUMNS, rowCount = 1) {
  const copiedColumns = columns.map((column) => ({ ...column }));
  return {
    id: crypto.randomUUID(),
    title,
    collapsed: false,
    columns: copiedColumns,
    rows: Array.from({ length: rowCount }, () => createRow(copiedColumns)),
  };
}

function createSectionForDraft(title, rowCount) {
  const section = createSection(title, loadDefaultColumns(), rowCount);
  if (tagColumnCoverage() === "all") ensureTagColumn(section);
  return section;
}

const DEFAULT_DRAFT = {
  draftId: crypto.randomUUID(),
  reportId: crypto.randomUUID(),
  publicId: createPublicId(),
  schemaVersion: 3,
  revision: 0,
  updatedAt: new Date(0).toISOString(),
  lastSavedBy: "",
  lastSavedClientId: "",
  issueUrl: "",
  taskInfo: null,
  reportTitle: "",
  releaseVersion: "",
  environment: "",
  overallStatus: "",
  intro: "",
  numberingMode: loadDefaultNumberingMode(),
  pinnedColumns: loadPinnedColumns(),
  sectionNumberingMode: "automatic",
  sections: [createSection("Основные проверки", loadDefaultColumns(), 2)],
};

const elements = {
  issueUrl: document.querySelector("#issueUrl"),
  reportRelease: document.querySelector("#reportRelease"),
  environment: document.querySelector("#environment"),
  overallStatus: document.querySelector("#overallStatus"),
  reportCard: document.querySelector(".report-card"),
  introEditor: document.querySelector("#introEditor"),
  sections: document.querySelector("#sections"),
  sectionTemplate: document.querySelector("#sectionTemplate"),
  addSectionButton: document.querySelector("#addSectionButton"),
  previewButton: document.querySelector("#previewButton"),
  copyButton: document.querySelector("#copyButton"),
  copyVisualButton: document.querySelector("#copyVisualButton"),
  exportXlsxButton: document.querySelector("#exportXlsxButton"),
  clearButton: document.querySelector("#clearButton"),
  importButton: document.querySelector("#importButton"),
  previewModal: document.querySelector("#previewModal"),
  publishProgressModal: document.querySelector("#publishProgressModal"),
  publishProgressBar: document.querySelector("#publishProgressBar"),
  publishSteps: document.querySelector("#publishSteps"),
  publishStatusText: document.querySelector("#publishStatusText"),
  publishErrorText: document.querySelector("#publishErrorText"),
  publishProgressHint: document.querySelector("#publishProgressHint"),
  publishCancelButton: document.querySelector("#publishCancelButton"),
  publishScopeModal: document.querySelector("#publishScopeModal"),
  publishScopeSelectAll: document.querySelector("#publishScopeSelectAll"),
  publishScopeList: document.querySelector("#publishScopeList"),
  publishScopeSummary: document.querySelector("#publishScopeSummary"),
  closePublishScopeButton: document.querySelector("#closePublishScopeButton"),
  cancelPublishScopeButton: document.querySelector("#cancelPublishScopeButton"),
  acceptPublishScopeButton: document.querySelector("#acceptPublishScopeButton"),
  importModal: document.querySelector("#importModal"),
  closeImportButton: document.querySelector("#closeImportButton"),
  importMarkup: document.querySelector("#importMarkup"),
  importWarning: document.querySelector("#importWarning"),
  applyImportButton: document.querySelector("#applyImportButton"),
  summaryTotal: document.querySelector("#summaryTotal"),
  summaryChart: document.querySelector("#summaryChart"),
  summaryList: document.querySelector("#summaryList"),
  saveState: document.querySelector("#saveState"),
  feedbackButton: document.querySelector("#feedbackButton"),
  toast: document.querySelector("#toast"),
  blockFormat: document.querySelector("#blockFormat"),
  linkButton: document.querySelector("#linkButton"),
  linkPopover: document.querySelector("#linkPopover"),
  linkPopoverTitle: document.querySelector("#linkPopoverTitle"),
  linkTextInput: document.querySelector("#linkTextInput"),
  linkUrlInput: document.querySelector("#linkUrlInput"),
  linkPopoverError: document.querySelector("#linkPopoverError"),
  closeLinkPopoverButton: document.querySelector("#closeLinkPopoverButton"),
  showLinkUrlButton: document.querySelector("#showLinkUrlButton"),
  openLinkButton: document.querySelector("#openLinkButton"),
  applyLinkButton: document.querySelector("#applyLinkButton"),
  textColorInput: document.querySelector("#textColorInput"),
  textColorMenu: document.querySelector("#textColorMenu"),
  themeToggle: document.querySelector("#themeToggle"),
  settingsButton: document.querySelector("#settingsButton"),
  publishButton: document.querySelector("#publishButton"),
  jiraSettingsModal: document.querySelector("#jiraSettingsModal"),
  closeJiraSettingsButton: document.querySelector("#closeJiraSettingsButton"),
  settingsChecklistSectionButton: document.querySelector("#settingsChecklistSectionButton"),
  settingsJiraSection: document.querySelector("#settingsJiraSection"),
  settingsFooter: document.querySelector("#settingsFooter"),
  jiraConnections: document.querySelector("#jiraConnections"),
  saveJiraSettingsButton: document.querySelector("#saveJiraSettingsButton"),
  settingsSaveCheck: document.querySelector("#settingsSaveCheck"),
  undoButton: document.querySelector("#undoButton"),
  redoButton: document.querySelector("#redoButton"),
  historyButton: document.querySelector("#historyButton"),
  focusModeButton: document.querySelector("#focusModeButton"),
  reportMenuButton: document.querySelector("#reportMenuButton"),
  reportMenu: document.querySelector("#reportMenu"),
  copyMenuButton: document.querySelector("#copyMenuButton"),
  copyMenu: document.querySelector("#copyMenu"),
  focusExitButton: document.querySelector("#focusExitButton"),
  codeButton: document.querySelector("#codeButton"),
  imageButton: document.querySelector("#imageButton"),
  imageInput: document.querySelector("#imageInput"),
  commentImportUrl: document.querySelector("#commentImportUrl"),
  markupImportPane: document.querySelector("#markupImportPane"),
  commentImportPane: document.querySelector("#commentImportPane"),
  importSummary: document.querySelector("#importSummary"),
  historyModal: document.querySelector("#historyModal"),
  closeHistoryButton: document.querySelector("#closeHistoryButton"),
  historySearch: document.querySelector("#historySearch"),
  historyProjectFilter: document.querySelector("#historyProjectFilter"),
  historyParentFilter: document.querySelector("#historyParentFilter"),
  historyReleaseFilter: document.querySelector("#historyReleaseFilter"),
  historyResetFilters: document.querySelector("#historyResetFilters"),
  historySort: document.querySelector("#historySort"),
  historySelectionToggle: document.querySelector("#historySelectionToggle"),
  historySelectionToolbar: document.querySelector("#historySelectionToolbar"),
  historySelectAll: document.querySelector("#historySelectAll"),
  historySelectionCount: document.querySelector("#historySelectionCount"),
  historySelectionExit: document.querySelector("#historySelectionExit"),
  deleteSelectedHistoryButton: document.querySelector("#deleteSelectedHistoryButton"),
  projectSettingsList: document.querySelector("#projectSettingsList"),
  historyUsage: document.querySelector("#historyUsage"),
  historyList: document.querySelector("#historyList"),
  mediaViewerModal: document.querySelector("#mediaViewerModal"),
  mediaViewerImage: document.querySelector("#mediaViewerImage"),
  closeMediaViewerButton: document.querySelector("#closeMediaViewerButton"),
  codeEditorModal: document.querySelector("#codeEditorModal"),
  codeEditorTextarea: document.querySelector("#codeEditorTextarea"),
  codeEditorReadable: document.querySelector("#codeEditorReadable"),
  codeEditorLineNumbers: document.querySelector("#codeEditorLineNumbers"),
  codeEditorLanguage: document.querySelector("#codeEditorLanguage"),
  codeEditorState: document.querySelector("#codeEditorState"),
  saveCodeButton: document.querySelector("#saveCodeButton"),
  closeCodeEditorButton: document.querySelector("#closeCodeEditorButton"),
  confirmModal: document.querySelector("#confirmModal"),
  confirmModalTitle: document.querySelector("#confirmModalTitle"),
  confirmModalMessage: document.querySelector("#confirmModalMessage"),
  closeConfirmButton: document.querySelector("#closeConfirmButton"),
  cancelConfirmButton: document.querySelector("#cancelConfirmButton"),
  alternativeConfirmButton: document.querySelector("#alternativeConfirmButton"),
  acceptConfirmButton: document.querySelector("#acceptConfirmButton"),
  feedbackModal: document.querySelector("#feedbackModal"),
  closeFeedbackButton: document.querySelector("#closeFeedbackButton"),
  cancelFeedbackButton: document.querySelector("#cancelFeedbackButton"),
  draftSyncBanner: document.querySelector("#draftSyncBanner"),
};

const sanitizedDraftFields = new WeakMap();
const tabId = crypto.randomUUID();
const draftSyncChannel =
  typeof BroadcastChannel === "function" ? new BroadcastChannel(DRAFT_SYNC_CHANNEL) : null;
let draft = loadDraft();
let remarksUI;
let saveTimer;
let localEditGeneration = 0;
let savedContentForHistory = null;
let draftWriteQueue = Promise.resolve();
let reportMetadataWorker = null;
let reportMetadataWorkerDisabled = false;
let reportMetadataRequestId = 0;
const reportMetadataRequests = new Map();
let toastTimer;
let activeEditor = elements.introEditor;
let savedEditorRange = null;
let floatingMenu = null;
let retestHistoryOrder = "newest";
const retestHistorySorts = [];
const reportSelect = window.QaReportSelect.create({
  id: "reportSelectList",
  position: (trigger, panel, dialog) => positionEditorPopover(trigger, panel, { fitBeside: true, dialog }),
  isVisible(trigger, bounds, dialog) {
    const table = trigger.closest(".table-scroll")?.getBoundingClientRect();
    const top = dialog?.getBoundingClientRect().top ?? editorTopbar.getBoundingClientRect().bottom;
    return bounds.bottom > top && (!table || (bounds.right > table.left && bounds.left < table.right));
  },
  beforeOpen() {
    if (!elements.linkPopover.hidden) closeLinkPopover();
    closeFloatingMenu();
  },
});
let objectStorageConfigured = false;
let reportClientId = loadReportClientId();
const settingsWorkspaceKey = loadReportWorkspaceKey();
const tagLibraryKey = "qa-report-tag-library-v1:" + (settingsWorkspaceKey || "local");
let globalTagLibrary = loadTagLibrary();
let tagLibrarySettings = null;
window.addEventListener("storage", event => { if (event.key === tagLibraryKey) refreshTagLibrary(); });
let undoStack = [];
let redoStack = [];
const HISTORY_MEMORY_LIMIT = 32 * 1024 * 1024;
const HISTORY_STEP_LIMIT = 100;
let historyCurrent = "";
let historyTimer;
let suppressHistory = false;
let importSource = "markup";
let selectedReportFile = null;
let reportDragDepth = 0;
let pendingImportedDraft = null;
let preparedImport = null;
let importWizard = null;
let importPlanSummary = null;
let importBusy = false;
let importContext = null;
let pendingImportErrors = [];
let dbPromise;
let draggedCodeBlock = null;
let draggedImageFigure = null;
let rowDragAutoScroll = null;
let pointerObjectGesture = null;
const suppressObjectOpenUntil = new WeakMap();
let editingCodeBlock = null;
let codeEditorInitialValue = "";
let codeEditorTextViews = null;
let stickyUpdateFrame = 0;
let pinnedColumns = draft.pinnedColumns;
let selectionMode = false;
let reportStatusFilter = null;
let selectedRowIds = new Set();
let appliedSelectionStatuses = new Set();
let selectionDraftId = null;
let selectionTransferAction = "copy";
const selectionUi = Object.fromEntries([
  "Toggle", "Toolbar", "All", "Count", "StatusButton", "StatusBadge", "StatusMenu", "StatusOptions", "StatusCount", "StatusApply",
  "FilterButton", "FilterMenu", "FilterOptions", "FilterAll", "FilterCount", "FilterApply", "FilterReset", "FilterClose",
  "MoveButton", "MoveMenu", "TransferHint", "Search", "Destinations", "NewSection", "CreateForm", "CreateSubmit", "NewTitle", "CopyButton", "Delete", "Exit",
].map((name) => [name, document.getElementById(`selection${name}`)]));
const reportWorkspace = document.getElementById("reportWorkspace");
const editorDock = document.querySelector(".report-editor-dock");
const editorToolbar = editorDock.querySelector(".editor-toolbar");
const editorTopbar = document.querySelector(".topbar");
const reportHeaderToggle = document.getElementById("reportHeaderToggle");
const reportHeaderAreas = ["reportHeadingArea", "reportContextArea"].map(id => document.getElementById(id));
let reportHeaderDraftId = draft.publicId;
let linkEditorRange = null;
let editingLink = null;
let linkPopoverAnchor = null;
let pointerLinkGesture = null;
let publishAbortController = null;
let publishInProgress = false;
let publishScopeResolver = null;
let publishExclusionPicker = null;
let confirmResolver = null;
let hasUnsavedLocalChanges = false;
let applyingRemoteDraft = false;
let forceLocalDraftSave = false;
let pendingRemoteDraft = null;
const historyCommentTimers = new Map();
let historyRenderRequestId = 0;
let historyLoading = false;
let historySelectionMode = false;
let historyDeleting = false;
let historyFilteredReports = [];
let historyReportsCache = null;
let historyCheckObserver;
let historyMoreObserver;
let historyCheckQueue = Promise.resolve();
let historyStoreRevision = 0;
const selectedHistoryReportIds = new Set();
let projectSettingsRequestId = 0;
let projectSettingsLoaded = false;

function syncOperationDock() {
  const dock = document.getElementById("bugDockStack");
  dock.hidden = !dock.querySelector(".bug-report-dock:not([hidden])");
}

function syncBodyModalOverflow() {
  document.body.style.overflow = document.querySelector(".modal-backdrop:not([hidden]), #fileViewerDialog[open], #previewModal[open]")
    ? "hidden"
    : "";
}

applyTheme(localStorage.getItem("qa-report-theme") || "graphite");
historyCurrent = serializeDraft();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createPublicId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function normalizePublicId(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-f0-9]/g, "").slice(0, 8);
}

function shortHashFromString(value) {
  let hash = 2166136261;
  for (const char of String(value || "")) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 8);
}

function reportPublicId(report) {
  return (
    normalizePublicId(report?.publicId || report?.document?.publicId) ||
    shortHashFromString(report?.id || report?.document?.reportId || "")
  );
}

function isDefaultColumnTitle(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return !normalized || normalized === "новый столбец" || /^столбец \d+$/i.test(normalized);
}

function preserveKnownColumnMetadata(nextDraft, baseDraft = draft) {
  const next = normalizeDraft(nextDraft);
  const baseSections = new Map(normalizeDraft(baseDraft).sections.map((section) => [section.id, section]));
  next.sections.forEach((section) => {
    const baseSection = baseSections.get(section.id);
    if (!baseSection) return;
    const baseColumns = new Map(baseSection.columns.map((column) => [column.id, column]));
    section.columns.forEach((column) => {
      const baseColumn = baseColumns.get(column.id);
      if (!baseColumn) return;
      if (isDefaultColumnTitle(column.title) && !isDefaultColumnTitle(baseColumn.title)) {
        column.title = baseColumn.title;
      }
      ["name", "width", "required", "type"].forEach((key) => {
        if ((column[key] === undefined || column[key] === "" || column[key] === null) && baseColumn[key] !== undefined) {
          column[key] = baseColumn[key];
        }
      });
    });
  });
  return next;
}

function normalizeSections(sections) {
  return copyDraftValue(sections).map((section, sectionIndex) => {
    const columns = (Array.isArray(section.columns) ? section.columns : DEFAULT_COLUMNS).map(
      (column, columnIndex) => ({
        ...column,
        id: column.id || `column-${crypto.randomUUID()}`,
        title: window.QaReportRetest.isHistoryColumn(column) ? window.QaReportRetest.historyLabel : String(column.title || column.name || "").trim() || `Столбец ${columnIndex + 1}`,
      }),
    );
    return {
      ...section,
      id: section.id || crypto.randomUUID(),
      title: String(section.title || "").trim() || `Раздел ${sectionIndex + 1}`,
      collapsed: Boolean(section.collapsed),
      columns,
      rows: (Array.isArray(section.rows) && section.rows.length ? section.rows : [createRow(columns)]).map((row) => {
        const cells = { ...(row.cells || {}) };
        columns.forEach((column) => {
          if (!Object.hasOwn(cells, column.id)) cells[column.id] = "";
          if (window.QaReportRetest.isHistoryColumn(column)) cells[column.id] = window.QaReportRetest.normalizeStoredTimeline(cells[column.id]);
          if (column.type === "tags") cells[column.id] = window.QaReportTags.html(window.QaReportTags.entries(cells[column.id]));
        });
        return {
          ...row,
          id: row.id || crypto.randomUUID(),
          status: row.status || "НЕ ПРОВЕРЕНО",
          cells,
        };
      }),
    };
  });
}

function normalizeDraft(value) {
  const base = clone(DEFAULT_DRAFT);
  const parsed = value && typeof value === "object" ? value : {};
  const publicId = normalizePublicId(parsed.publicId) || createPublicId();
  const sections =
    Array.isArray(parsed.sections) && parsed.sections.length
      ? normalizeSections(parsed.sections)
      : normalizeSections(base.sections);
  const normalized = {
    ...base,
    ...parsed,
    ...(parsed.remarks !== undefined ? { remarks: window.QaRemarks.normalize(parsed.remarks, sections) } : {}),
    draftId: parsed.draftId || parsed.reportId || crypto.randomUUID(),
    reportId: parsed.reportId || crypto.randomUUID(),
    publicId,
    schemaVersion: 3,
    jiraPublication: window.QaReportJiraPublication.normalize(parsed.jiraPublication, parsed.reportId),
    revision: Number(parsed.revision) || 0,
    updatedAt: parsed.updatedAt || new Date(0).toISOString(),
    lastSavedBy: parsed.lastSavedBy || "",
    lastSavedClientId: parsed.lastSavedClientId || "",
    issueUrl: parsed.issueUrl || "",
    taskInfo: window.QaReportTaskContext.normalize(parsed.taskInfo, parsed.issueUrl),
    reportTitle: String(parsed.reportTitle || "").slice(0, 500),
    releaseVersion: String(parsed.releaseVersion || "").slice(0, 120),
    tagColors: window.QaReportTags.normalizeColors(parsed.tagColors),
    environment: String(parsed.environment || "").trim().replace(/^Не указано$/i, ""),
    overallStatus: parsed.overallStatus || "",
    numberingMode: ChecklistNumbering.normalizeMode(parsed.numberingMode),
    pinnedColumns: window.QaReportTable.normalizePinning(parsed.pinnedColumns, loadPinnedColumns()),
    sectionNumberingMode: ChecklistNumbering.normalizeSectionMode(parsed.sectionNumberingMode),
    sections,
  };
  sanitizeDraftHtmlField(normalized, "intro", parsed);
  normalized.sections.forEach((section, sectionIndex) => {
    section.rows.forEach((row, rowIndex) => {
      const previousCells = parsed.sections?.[sectionIndex]?.rows?.[rowIndex]?.cells;
      Object.keys(row.cells || {}).forEach((columnId) => {
        sanitizeDraftHtmlField(row.cells, columnId, previousCells);
      });
    });
  });
  return normalized;
}

function sanitizeDraftHtmlField(owner, key, previousOwner) {
  // Only a value previously returned by the sanitizer may bypass parsing.
  // Loading/importing a new object, or changing any field, runs the same sanitizer.
  const value = owner[key];
  const checked = previousOwner && sanitizedDraftFields.get(previousOwner);
  const safeValue = checked?.has(key) && checked.get(key) === value ? value : sanitizeRichHtml(value);
  owner[key] = safeValue;
  let fields = sanitizedDraftFields.get(owner);
  if (!fields) { fields = new Map(); sanitizedDraftFields.set(owner, fields); }
  fields.set(key, safeValue);
}

function sanitizeRichHtml(value) {
  const template = document.createElement("template");
  template.innerHTML = String(value || "");
  const format = window.QaReportTextFormat;
  const allowedAttributes = new Set([
    "alt", "class", "contenteditable", "data-align", "data-attachment-id", "data-file-extension",
    "data-file-name", "data-file-size", "data-jira-id", "data-jira-name", "data-jira-thumbnail",
    "data-jira-options", "data-jira-url", "data-jira-source-issue", "data-jira-source-hash", "data-jira-kind", "data-jira-exact-url", "data-language", "data-mime-type", "data-qa-code-snippet", "data-data-url",
    "href", "rel", "src", "style", "target", "title",
  ]);
  const safeUrl = (raw, { image = false, fileData = false } = {}) => {
    const text = String(raw || "").trim();
    if (image && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(text)) return text;
    if (fileData && /^data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]*$/i.test(text)) return text;
    try {
      const url = new URL(text, window.location.origin);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };
  template.content.querySelectorAll("*").forEach((original) => {
    const node = format.normalizeLegacyFont(original);
    if (!format.isTextElement(node) && !["FIGURE", "IMG", "PRE"].includes(node.tagName)) {
      node.replaceWith(...node.childNodes);
      return;
    }
    const styles = format.readStyles(node);
    [...node.attributes].forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || !allowedAttributes.has(name)) node.removeAttribute(attribute.name);
    });
    if (node.hasAttribute("href")) {
      const href = safeUrl(node.getAttribute("href"));
      if (!href) node.removeAttribute("href");
      else {
        node.setAttribute("href", href);
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
    if (node.hasAttribute("src")) {
      const src = safeUrl(node.getAttribute("src"), { image: node.tagName === "IMG" });
      if (!src) node.removeAttribute("src");
      else node.setAttribute("src", src);
    }
    if (node.hasAttribute("data-data-url")) {
      const dataUrl = safeUrl(node.getAttribute("data-data-url"), { fileData: true });
      if (!dataUrl) node.removeAttribute("data-data-url");
    }
    if (node.hasAttribute("style")) {
      const width = node.style.width;
      node.removeAttribute("style");
      if (width && /^(?:100|[1-9]?\d(?:\.\d+)?)%$/.test(width)) node.style.width = width;
    }
    format.applyStyles(node, styles);
  });
  template.content.querySelectorAll(".jira-image-placeholder[data-jira-name]").forEach((placeholder) => {
    placeholder.textContent = placeholder.dataset.jiraName;
  });
  return template.innerHTML;
}

function copyDraftValue(value) {
  // Documents contain JSON values. Copy containers while sharing immutable HTML
  // strings, instead of encoding and decoding every embedded attachment.
  if (value && typeof value.toJSON === "function") return copyDraftValue(value.toJSON());
  if (Array.isArray(value)) return Array.from(value, (item) => copyDraftValue(item) ?? null);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
      const copy = copyDraftValue(item);
      return copy === undefined ? [] : [[key, copy]];
    }));
  }
  if (typeof value === "number") return Number.isFinite(value) ? (value || 0) : null;
  if (["undefined", "function", "symbol"].includes(typeof value)) return undefined;
  if (typeof value === "bigint") throw new TypeError("Draft values must be JSON-compatible");
  return value;
}

function draftContentFields(value = draft) {
  const copy = { ...value };
  delete copy.revision;
  delete copy.updatedAt;
  delete copy.lastSavedBy;
  delete copy.lastSavedClientId;
  delete copy.tabId;
  delete copy.clientId;
  delete copy.browserId;
  delete copy.selectedCell;
  delete copy.focus;
  delete copy.scroll;
  delete copy.syncTimestamps;
  return copy;
}

function draftContentSnapshot(value = draft) {
  return clone(draftContentFields(value));
}

function isNewerDraft(candidate, current = draft) {
  if (!candidate) return false;
  if (!current) return true;
  const candidateRevision = Number(candidate.revision) || 0;
  const currentRevision = Number(current.revision) || 0;
  if (candidate.draftId && current.draftId && candidate.draftId === current.draftId) {
    if (candidateRevision !== currentRevision) return candidateRevision > currentRevision;
  }
  const candidateTime = Date.parse(candidate.updatedAt || "") || 0;
  const currentTime = Date.parse(current.updatedAt || "") || 0;
  return candidateTime > currentTime;
}

function isSameDraftLineage(candidate, current = draft) {
  if (!candidate || !current) return false;
  if (candidate.draftId && current.draftId) return candidate.draftId === current.draftId;
  if (candidate.reportId && current.reportId) return candidate.reportId === current.reportId;
  return false;
}

function isSavedByThisBrowser(candidate) {
  return Boolean(candidate?.lastSavedClientId && candidate.lastSavedClientId === reportClientId);
}

function setSaveStatus(status, { saving = false } = {}) {
  elements.saveState.classList.toggle("saving", saving);
  elements.saveState.classList.toggle("save-error", status === "Ошибка сохранения");
  elements.saveState.classList.toggle("save-dirty", status === "Есть несохранённые изменения");
  elements.saveState.setAttribute("aria-label", status);
  elements.saveState.querySelector("span:last-child").textContent = status;
}

function loadDraft() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return normalizeDraft(DEFAULT_DRAFT);
    return normalizeDraft(JSON.parse(saved));
  } catch {
    return normalizeDraft(DEFAULT_DRAFT);
  }
}

function loadReportClientId() {
  try {
    const saved = localStorage.getItem(CLIENT_ID_KEY);
    if (saved) return saved;
    const created = crypto.randomUUID();
    localStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function loadReportWorkspaceKey() {
  try {
    return localStorage.getItem(WORKSPACE_KEY_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function reportIdentityHeaders() {
  return {
    "X-QA-Report-Client": reportClientId,
  };
}

async function reportApi(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...reportIdentityHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function requestReportDatabase(version) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HISTORY_STORE)) db.createObjectStore(HISTORY_STORE, { keyPath: "id" });
      const store = db.objectStoreNames.contains(REPORT_STORE)
        ? request.transaction.objectStore(REPORT_STORE)
        : db.createObjectStore(REPORT_STORE, { keyPath: "id" });
      if (!store.indexNames.contains("updatedAt")) store.createIndex("updatedAt", "updatedAt");
      if (!store.indexNames.contains("checklistRuns")) {
        store.createIndex("checklistRuns", ["document.checklistRun.groupId", "document.checklistRun.number", "environment"]);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => showToast("Закройте другие вкладки и окна QA Report, чтобы восстановить историю.", 9000);
  });
}

function openDatabase() {
  if (dbPromise) return dbPromise;
  const invalidateConnection = () => {
    if (dbPromise !== opening) return;
    dbPromise = undefined;
    historyReportsCache = null;
    historyStoreRevision++;
  };
  const opening = requestReportDatabase().then(async (db) => {
    if (!db.objectStoreNames.contains(REPORT_STORE) || !db.objectStoreNames.contains(HISTORY_STORE)
      || !db.transaction(REPORT_STORE).objectStore(REPORT_STORE).indexNames.contains("checklistRuns")) {
      // Repair older history databases and index linked runs in place.
      const version = db.version + 1;
      db.close();
      db = await requestReportDatabase(version);
    }
    db.onclose = invalidateConnection;
    db.onversionchange = () => {
      db.close();
      invalidateConnection();
    };
    return db;
  }).catch((error) => {
    invalidateConnection();
    throw error;
  });
  dbPromise = opening;
  return opening;
}

// Keep only fields used by the list. In particular, do not retain cells,
// introductions or remark evidence, all of which may contain inline files.
function historySummary(record) {
  const { id, publicId, title, issueUrl, issueKey, taskInfo, environment, createdAt, updatedAt, historyComment } = record;
  const doc = record.document;
  return { id, publicId, title, issueUrl, issueKey, taskInfo, environment, createdAt, updatedAt, historyComment, source: "local",
    ...(Object.hasOwn(record, "jiraPublication") && { jiraPublication: record.jiraPublication }),
    document: doc && { reportId: doc.reportId, publicId: doc.publicId, issueUrl: doc.issueUrl,
      environment: doc.environment, updatedAt: doc.updatedAt, firstSectionTitle: doc.sections?.[0]?.title,
      ...(Object.hasOwn(doc, "taskInfo") && { taskInfo: doc.taskInfo }),
      reportTitle: doc.reportTitle, releaseVersion: doc.releaseVersion, checklistRun: doc.checklistRun,
      jiraPublication: doc.jiraPublication },
  };
}

// Both stores are committed or rolled back together, including imports, copies
// and linked runs. The full report remains the only editable document.
function reportWriteStore(transaction) {
  const reports = transaction.objectStore(REPORT_STORE);
  const summaries = transaction.objectStore(HISTORY_STORE);
  function write(method, record) {
    const request = reports[method](record);
    summaries.put(historySummary(record));
    return request;
  }
  return {
    get: id => reports.get(id),
    getAll: () => reports.getAll(),
    index: name => reports.index(name),
    // Check for an existing task inside the same transaction as the insert.
    // A report from an older editor may still be missing its summary.
    findTask(issueUrl, done) {
      const keys = reports.getAllKeys();
      const list = summaries.getAll();
      list.onsuccess = () => {
        const byId = new Map(list.result.map(report => [report.id, report]));
        const matches = report => window.QaReportTrackerLinks.identity(report.document?.issueUrl ?? report.issueUrl) === issueUrl;
        const missing = [];
        for (const id of keys.result) {
          const report = byId.get(id);
          if (!report || staleHistoryIds.has(id)) missing.push(id);
          else if (matches(report)) return done(true);
        }
        function checkNext() {
          if (!missing.length) return done(false);
          const request = reports.get(missing.pop());
          request.onsuccess = () => matches(request.result) ? done(true) : checkNext();
        }
        checkNext();
      };
    },
    put: record => write("put", record),
    add: record => write("add", record),
    delete(id) { summaries.delete(id); return reports.delete(id); },
    clear() { summaries.clear(); return reports.clear(); },
  };
}

async function dbTransaction(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(mode === "readwrite" ? [REPORT_STORE, HISTORY_STORE] : REPORT_STORE, mode);
    const store = mode === "readwrite" ? reportWriteStore(transaction) : transaction.objectStore(REPORT_STORE);
    let result;
    try {
      result = action(store);
    } catch (error) {
      transaction.abort();
      reject(error);
      return;
    }
    transaction.oncomplete = () => {
      if (mode === "readwrite") { historyReportsCache = null; historyStoreRevision++; }
      resolve(result?.result);
    };
    transaction.onabort = () => reject(transaction.error || new Error("Не удалось обновить историю"));
  });
}

function issueKeyFromUrl(value) {
  const text = String(value || "").trim();
  if (/^[A-Z][A-Z0-9_]*-\d+$/i.test(text)) return text.toUpperCase();
  try {
    const pathname = new URL(text).pathname;
    const match = pathname.match(/\/browse\/([A-Z][A-Z0-9_]*-\d+)(?:\/|$)/i)
      || pathname.match(/\/([A-Z][A-Z0-9_]*-\d+)\/?$/i);
    return match?.[1]?.toUpperCase() || "";
  } catch {
    return "";
  }
}

function reportIssueLabel(report) {
  const issueUrl = report.document?.issueUrl ?? (report.issueUrl || report.issueKey || "");
  return issueKeyFromUrl(issueUrl) || String(issueUrl).trim() || "Без задачи";
}

function reportProjectKey(report) {
  const issueKey = issueKeyFromUrl(reportIssueLabel(report));
  return issueKey ? issueKey.replace(/-\d+$/, "") : "";
}

function loadProjectNames() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_PROJECT_NAMES_KEY) || "{}");
    return Object.fromEntries(Object.entries(saved || {}).filter(([key, name]) =>
      /^[A-Z][A-Z0-9_]*$/.test(key) && typeof name === "string" && name.trim(),
    ).map(([key, name]) => [key, name.trim().slice(0, 120)]));
  } catch {
    return {};
  }
}

function normalizeProjectColor(value) {
  const hex = String(value || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) return `#${[...hex].map(char => char.repeat(2)).join("").toLowerCase()}`;
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : "";
}

function loadProjectColors() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_PROJECT_COLORS_KEY) || "{}");
    return Object.fromEntries(Object.entries(saved || {}).filter(([key, color]) =>
      /^[A-Z][A-Z0-9_]*$/.test(key) && typeof color === "string" && normalizeProjectColor(color),
    ).map(([key, color]) => [key, normalizeProjectColor(color)]));
  } catch {
    return {};
  }
}

function defaultProjectColor() {
  return normalizeProjectColor(getComputedStyle(document.documentElement).getPropertyValue("--primary")) || "#579dff";
}

function bindProjectColorControls() {
  elements.projectSettingsList.querySelectorAll("[data-project-row]").forEach(row => {
    const picker = row.querySelector("[data-project-color-picker]");
    const code = row.querySelector("[data-project-color-key]");
    picker.addEventListener("input", () => {
      code.value = picker.value;
      code.setCustomValidity("");
      code.removeAttribute("aria-invalid");
      markSettingsDirty();
    });
    code.addEventListener("input", () => {
      const color = normalizeProjectColor(code.value);
      const invalid = Boolean(code.value.trim() && !color);
      code.setCustomValidity(invalid ? "Введите цвет в формате #RRGGBB, например #E5484D." : "");
      code.setAttribute("aria-invalid", String(invalid));
      picker.value = color || defaultProjectColor();
    });
    code.addEventListener("blur", () => {
      const color = normalizeProjectColor(code.value);
      if (color) code.value = color;
    });
    row.querySelector("[data-reset-project-color]").addEventListener("click", () => {
      code.value = "";
      code.setCustomValidity("");
      code.removeAttribute("aria-invalid");
      picker.value = defaultProjectColor();
      markSettingsDirty();
    });
  });
}

function historyProjectKeys(reports) {
  return [...new Set(reports.map(reportProjectKey).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function renderHistoryProjectFilter(reports, names) {
  const selected = elements.historyProjectFilter.value;
  const keys = historyProjectKeys(reports);
  elements.historyProjectFilter.innerHTML = '<option value="">Все проекты</option>'
    + keys.map(key => `<option value="${escapeHtml(key)}">${escapeHtml(names[key] || key)}</option>`).join("")
    + (reports.some(report => !reportProjectKey(report)) ? '<option value="none">Без проекта</option>' : "");
  elements.historyProjectFilter.value = keys.includes(selected) || selected === "none" && reports.some(report => !reportProjectKey(report))
    ? selected : "";
}

function historyReportRelease(report) {
  const value = report.document?.releaseVersion;
  return typeof value === "string" ? value.trim() : "";
}

function renderHistoryReleaseFilter(reports) {
  const select = elements.historyReleaseFilter;
  const selected = select.value;
  const releases = new Set(reports.map(historyReportRelease));
  const hasUnreleasedReports = releases.delete("");
  const options = [new Option("Все релизы", "")];
  if (hasUnreleasedReports) options.push(new Option("Без релиза", "none"));
  for (const release of [...releases].sort((a, b) => a.localeCompare(b, "ru", { numeric: true }))) {
    options.push(new Option(release, `release:${release}`));
  }
  select.replaceChildren(...options);
  select.value = options.some(option => option.value === selected) ? selected : "";
}

function resetProjectSettingsForm() {
  projectSettingsRequestId++;
  projectSettingsLoaded = false;
  elements.projectSettingsList.setAttribute("aria-busy", "false");
  elements.projectSettingsList.innerHTML = "";
}

async function fillProjectSettingsForm() {
  const requestId = ++projectSettingsRequestId;
  projectSettingsLoaded = true;
  elements.projectSettingsList.setAttribute("aria-busy", "true");
  const skeleton = `<div class="project-settings-row project-settings-skeleton" aria-hidden="true">
    <div class="history-skeleton-bar project-skeleton-key"></div>
    <div class="history-skeleton-bar project-skeleton-name"></div>
    <div class="history-skeleton-bar project-skeleton-color"></div>
  </div>`;
  elements.projectSettingsList.innerHTML = `<span class="sr-only" role="status">Загрузка проектов</span>${skeleton.repeat(3)}`;
  let reports;
  try {
    reports = await getAllHistoryReports();
  } catch {
    if (requestId !== projectSettingsRequestId) return;
    projectSettingsLoaded = false;
    elements.projectSettingsList.setAttribute("aria-busy", "false");
    elements.projectSettingsList.innerHTML = '<p class="settings-note" role="status">Не удалось загрузить проекты.</p><button class="button button-secondary" type="button" data-retry-projects>Повторить</button>';
    elements.projectSettingsList.querySelector("[data-retry-projects]").addEventListener("click", fillProjectSettingsForm);
    return;
  }
  if (requestId !== projectSettingsRequestId) return;
  elements.projectSettingsList.setAttribute("aria-busy", "false");
  const names = loadProjectNames();
  const colors = loadProjectColors();
  const keys = historyProjectKeys([...reports, draft]);
  elements.projectSettingsList.innerHTML = keys.length
    ? keys.map(key => `<div class="project-settings-row" data-project-row="${escapeHtml(key)}"><code>${escapeHtml(key)}</code>
      <label class="project-name-field"><span class="sr-only">Название проекта ${escapeHtml(key)}</span><input type="text" data-project-key="${escapeHtml(key)}" maxlength="120" placeholder="Название проекта" value="${escapeHtml(names[key] || "")}" /></label>
      <div class="project-color-field"><span class="project-color-caption">Цвет метки</span><div class="project-color-controls">
        <input class="project-color-picker" type="color" data-project-color-picker="${escapeHtml(key)}" aria-label="Выбрать цвет проекта ${escapeHtml(key)}" value="${colors[key] || defaultProjectColor()}" />
        <input class="project-color-code" type="text" data-project-color-key="${escapeHtml(key)}" aria-label="HEX-код цвета проекта ${escapeHtml(key)}" maxlength="7" spellcheck="false" autocomplete="off" placeholder="Авто" value="${colors[key] || ""}" />
        <button class="project-color-reset icon-button" type="button" data-reset-project-color aria-label="Сбросить цвет проекта ${escapeHtml(key)}" title="Стандартный цвет">×</button>
      </div></div></div>`).join("")
    : '<p class="settings-note" role="status">Проектов пока нет. Укажите ключ или ссылку на задачу в чек-листе — проект появится здесь автоматически.</p>';
  bindProjectColorControls();
}

function saveProjectSettings() {
  const inputs = elements.projectSettingsList.querySelectorAll("[data-project-key]");
  if (!inputs.length) return;
  const names = loadProjectNames();
  const colors = loadProjectColors();
  const colorInputs = elements.projectSettingsList.querySelectorAll("[data-project-color-key]");
  for (const input of colorInputs) {
    const color = normalizeProjectColor(input.value);
    if (input.value.trim() && !color) {
      setSettingsSection("projects");
      input.setCustomValidity("Введите цвет в формате #RRGGBB, например #E5484D.");
      input.setAttribute("aria-invalid", "true");
      input.reportValidity();
      throw new Error(`Укажите цвет проекта ${input.dataset.projectColorKey} в формате #RRGGBB.`);
    }
    if (color) colors[input.dataset.projectColorKey] = color;
    else delete colors[input.dataset.projectColorKey];
  }
  inputs.forEach(input => {
    const key = input.dataset.projectKey;
    const name = input.value.trim().slice(0, 120);
    if (name) names[key] = name;
    else delete names[key];
    input.value = name;
  });
  localStorage.setItem(HISTORY_PROJECT_NAMES_KEY, JSON.stringify(names));
  localStorage.setItem(HISTORY_PROJECT_COLORS_KEY, JSON.stringify(colors));
  colorInputs.forEach(input => { input.value = normalizeProjectColor(input.value); });
  if (!elements.historyModal.hidden) flushVisibleHistoryComments().then(() => renderHistoryList()).catch(() => {});
}

async function getReportMetadata(id) {
  if (typeof Worker !== "function" || reportMetadataWorkerDisabled) return getReportRecord(id);
  await openDatabase();
  try {
    if (!reportMetadataWorker) {
      reportMetadataWorker = new Worker("/draft-storage-worker.js?v=5");
      reportMetadataWorker.addEventListener("message", ({ data }) => {
        const pending = reportMetadataRequests.get(data.requestId);
        if (!pending) return;
        reportMetadataRequests.delete(data.requestId);
        clearTimeout(pending.timer);
        if (data.error) pending.reject(new Error(data.error));
        else pending.resolve(data.metadata);
      });
      reportMetadataWorker.addEventListener("error", () => {
        reportMetadataWorkerDisabled = true;
        reportMetadataWorker.terminate();
        reportMetadataWorker = null;
        for (const pending of reportMetadataRequests.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("Metadata worker unavailable"));
        }
        reportMetadataRequests.clear();
      });
    }
    return await new Promise((resolve, reject) => {
      const requestId = ++reportMetadataRequestId;
      const timer = setTimeout(() => {
        reportMetadataRequests.delete(requestId);
        reject(new Error("Metadata read timed out"));
      }, 10000);
      reportMetadataRequests.set(requestId, { resolve, reject, timer });
      reportMetadataWorker.postMessage({ requestId, databaseName: DB_NAME, storeName: REPORT_STORE, reportId: id });
    });
  } catch {
    // Older browsers, blocked workers, and storage errors retain the old path.
    return getReportRecord(id);
  }
}

async function saveReportSnapshot(reason = "manual", candidate = null, { expectedDocument, validate, uniqueTask = false } = {}) {
  if (!candidate) flushDraftFromDom();
  const snapshot = candidate || copyDraftValue(draft);
  const now = new Date().toISOString();
  const existing = await getReportMetadata(snapshot.reportId);
  const issueKey = issueKeyFromUrl(snapshot.issueUrl);
  const historyContentFingerprint = QaReportHistory.contentFingerprint(snapshot);
  const previousFingerprint = existing?.historyContentFingerprint
    || (existing?.document ? QaReportHistory.contentFingerprint(existing.document) : "");
  const unchanged = previousFingerprint === historyContentFingerprint;
  const record = {
    id: snapshot.reportId,
    publicId: snapshot.publicId,
    title: `${reportIssueLabel(snapshot)} — ${snapshot.environment}`,
    issueUrl: snapshot.issueUrl,
    taskInfo: snapshot.taskInfo,
    issueKey,
    environment: snapshot.environment,
    overallStatus: snapshot.overallStatus,
    createdAt: existing?.createdAt || existing?.updatedAt || now,
    updatedAt: unchanged ? existing.updatedAt || existing.createdAt || now : now,
    historyContentFingerprint,
    lastOpenedAt: now,
    reason,
    historyComment: existing?.historyComment || "",
    document: snapshot,
    schemaVersion: 3,
  };
  const expected = JSON.stringify(expectedDocument);
  let conflict, duplicate;
  await dbTransaction("readwrite", (store) => {
    if (uniqueTask) {
      store.findTask(snapshot.issueUrl, found => {
        duplicate = found;
        if (!found) store.add(record);
      });
      return;
    }
    if (expectedDocument === undefined && snapshot.checklistRun) return store.put(record);
    if (expectedDocument === undefined) {
      const request = store.index("checklistRuns").getKey(checklistRunRange(record.id, 1));
      request.onsuccess = () => {
        if (request.result === record.id) {
          record.document = { ...snapshot, checklistRun: { groupId: record.id, number: 1 } };
        }
        store.put(record);
      };
      return request;
    }
    const request = store.get(record.id);
    request.onsuccess = () => {
      try {
        validate?.();
        if (JSON.stringify(request.result?.document) !== expected) {
          throw Object.assign(new Error("Отчёт изменился во время сохранения. Повторяем приём"), { localImportRetryable: true });
        }
        const run = request.result?.document?.checklistRun;
        if (run && !snapshot.checklistRun) record.document = { ...snapshot, checklistRun: run };
        store.put({ ...record, historyComment: request.result?.historyComment || "" });
      } catch (error) { conflict = error; }
    };
    return request;
  });
  if (conflict) throw conflict;
  if (duplicate) return null;
  return record;
}

async function uploadStoragePayload(reportId, file) {
  const response = await fetch("/api/storage/upload", {
    method: "POST",
    headers: { ...reportIdentityHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ reportId, file }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}

function isStoredObjectUrl(value) {
  try {
    return new URL(String(value || ""), window.location.origin).pathname.startsWith("/api/storage/object/");
  } catch {
    return false;
  }
}

async function getReportRecord(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(REPORT_STORE, "readonly").objectStore(REPORT_STORE).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function ensureReportPublicId(store, report) {
  const publicId = normalizePublicId(report.publicId || report.document?.publicId) || createPublicId();
  if (report.publicId !== publicId || (report.document && report.document.publicId !== publicId)) {
    report.publicId = publicId;
    if (report.document) report.document.publicId = publicId;
    store.put(report);
  }
  return report;
}

async function getAllReports() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([REPORT_STORE, HISTORY_STORE], "readwrite");
    const store = reportWriteStore(transaction);
    const request = store.getAll();
    let reports = [];
    request.onsuccess = () => {
      reports = (request.result || []).map(report => ensureReportPublicId(store, report));
    };
    transaction.oncomplete = () => resolve(reports.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    transaction.onerror = () => reject(transaction.error);
    request.onerror = () => reject(request.error);
  });
}

function routeChecklistPublicId() {
  const pathMatch = window.location.pathname.match(/^\/report\/([a-f0-9]{7,8})$/i);
  const hashMatch = window.location.hash.match(/^#\/checklists\/([a-f0-9]{7,8})$/i);
  const source = window.location.pathname === "/report/from-link" ? new URLSearchParams(window.location.search).get("source") : "";
  return normalizePublicId(pathMatch?.[1] || hashMatch?.[1] || (/^[a-f0-9]{7,8}$/.test(source) ? source : ""));
}

function updateChecklistUrl(publicId = draft.publicId, { replace = true } = {}) {
  if (window.QaReportCloud.keepRoute(draft.reportId)) return;
  const normalized = normalizePublicId(publicId);
  if (!normalized) return;
  const next = `/report/${normalized}`;
  if (window.location.pathname === next && !window.location.search && !window.location.hash) return;
  if (replace) window.history.replaceState({}, "", next);
  else window.history.pushState({}, "", next);
}

async function findLocalReportByPublicId(publicId) {
  const reports = await getAllHistoryReports();
  const match = reports.find(report => report.publicId === publicId);
  return match ? getReportRecord(match.id) : null;
}

async function openReportFromRoute({ sharedHandoff = false } = {}) {
  if (window.QaReportCloud.routeId()) return;
  const location = readDraftLocation();
  const publicId = routeChecklistPublicId() || (isNewerDraft(location) ? location?.publicId : "");
  if (!publicId) {
    updateChecklistUrl(draft.publicId);
    return;
  }
  // Черновик из localStorage загружается синхронно до IndexedDB. При быстром
  // обновлении страницы запись истории могла ещё не успеть сохраниться, но
  // совпадающий publicId уже однозначно указывает на открытый чек-лист.
  if (normalizePublicId(draft.publicId) === publicId && !isNewerDraft(location)) {
    if (sharedHandoff) updateChecklistUrl(draft.publicId);
    return true;
  }
  try {
    const recent = location?.publicId === publicId && await getReportRecord(location.reportId);
    const saved = recent || await findLocalReportByPublicId(publicId);
    const cached = sharedHandoff && readStoredDraft({ normalize: false });
    const snapshot = saved?.document || (normalizePublicId(cached?.publicId) === publicId && cached);
    if (snapshot) {
      applyDraftLocally(snapshot, { status: "Сохранено" });
      return true;
    }
  } catch (error) {
    if (sharedHandoff) throw error;
  }
  if (!sharedHandoff) showToast("Чек-лист по ссылке не найден. Можно создать новый.");
  return false;
}

function historyTimestamp(report, field) {
  const timestamp = Date.parse(report[field] || report[field === "createdAt" ? "updatedAt" : "createdAt"] || "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function sortHistoryReports(reports, mode = "updated") {
  const field = mode === "created" ? "createdAt" : "updatedAt";
  const secondary = field === "createdAt" ? "updatedAt" : "createdAt";
  return reports.sort((a, b) => historyTimestamp(b, field) - historyTimestamp(a, field)
    || historyTimestamp(b, secondary) - historyTimestamp(a, secondary)
    || String(a.id).localeCompare(String(b.id)));
}

function historyDatesMarkup(report) {
  return historyDate(historyTimestamp(report, "createdAt"), "Создан")
    + historyDate(historyTimestamp(report, "updatedAt"), "Изменён");
}


async function getAllHistoryReports() {
  const db = await openDatabase();
  const { ids, summaries } = await new Promise((resolve, reject) => {
    const tx = db.transaction([REPORT_STORE, HISTORY_STORE], "readonly");
    const keys = tx.objectStore(REPORT_STORE).getAllKeys();
    const list = tx.objectStore(HISTORY_STORE).getAll();
    tx.oncomplete = () => resolve({ ids: keys.result, summaries: list.result });
    tx.onabort = () => reject(tx.error);
  });
  const byId = new Map(summaries.map(report => [report.id, report]));
  // Earlier editors and the migration wizard can write just the original store.
  // Backfill one record at a time so the first opening never holds all files.
  const missing = ids.filter(id => {
    const report = byId.get(id);
    return staleHistoryIds.has(id) || !report?.publicId || normalizePublicId(report.publicId) !== report.publicId
      || (report.document && report.document.publicId !== report.publicId);
  });
  for (const id of missing) {
    staleHistoryIds.delete(id);
    const summary = await indexHistoryReport(db, id);
    if (summary) byId.set(id, summary);
    else byId.delete(id);
  }
  return ids.map(id => byId.get(id)).filter(Boolean).sort((a, b) => String(b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

function indexHistoryReport(db, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([REPORT_STORE, HISTORY_STORE], "readwrite");
    const store = tx.objectStore(REPORT_STORE);
    const request = store.get(id);
    let summary;
    request.onsuccess = () => {
      if (!request.result) return;
      summary = historySummary(ensureReportPublicId(store, request.result));
      tx.objectStore(HISTORY_STORE).put(summary);
    };
    tx.oncomplete = () => resolve(summary);
    tx.onabort = () => {
      staleHistoryIds.add(id);
      // Even a full disk must allow viewing and deleting old entries.
      if (tx.error?.name === "QuotaExceededError" && summary) resolve(summary);
      else reject(tx.error);
    };
  });
}

async function getFreshestStoredDraft() {
  const candidates = [];
  const stored = readStoredDraft({ normalize: false });
  if (stored && isSameDraftLineage(stored)) candidates.push(stored);
  try {
    const metadata = await getReportMetadata(draft.reportId);
    if (metadata?.document && isSameDraftLineage(metadata.document) && isNewerDraft(metadata.document)) {
      const currentReport = await getReportRecord(draft.reportId);
      const reportDraft = currentReport?.document;
      if (isSameDraftLineage(reportDraft)) candidates.push(reportDraft);
    }
  } catch {
    // IndexedDB может быть недоступна в приватном режиме; localStorage остаётся основным источником.
  }
  return candidates.reduce((freshest, item) => (isNewerDraft(item, freshest) ? item : freshest), null);
}

async function deleteReportRecord(id) {
  await dbTransaction("readwrite", (store) => store.delete(id));
}

async function updateLocalReportComment(id, historyComment) {
  const value = String(historyComment || "").slice(0, 1000);
  // Read and patch in the same transaction. A concurrent save in another tab
  // must not be overwritten by an older copy of the report and its files.
  let saved;
  await dbTransaction("readwrite", store => {
    const request = store.get(id);
    request.onsuccess = () => {
      saved = request.result;
      if (!saved || value === (saved.historyComment || "")) return;
      saved.historyComment = value;
      saved.updatedAt = new Date().toISOString();
      store.put(saved);
    };
    return request;
  });
  return saved;
}

async function clearReportHistory() {
  await dbTransaction("readwrite", (store) => store.clear());
}

async function saveDraft({ collect = true } = {}) {
  if (collect) flushDraftFromDom();
  const confirmation = guardPublishedEdit();
  if (confirmation) return confirmation;
  if (!applyingRemoteDraft && !forceLocalDraftSave) {
    const stored = await getFreshestStoredDraft();
    if (stored && isNewerDraft(stored)) {
      if (hasUnsavedLocalChanges || serializeDraft() !== historyCurrent) {
        if (isSavedByThisBrowser(stored)) {
          applyRemoteDraft(stored);
          return false;
        }
      } else {
        applyRemoteDraft(stored);
        return false;
      }
    }
  }
  if (!applyingRemoteDraft) {
    draft = normalizeDraft(draft);
    draft.revision = (Number(draft.revision) || 0) + 1;
    draft.updatedAt = new Date().toISOString();
    draft.lastSavedBy = tabId;
    draft.lastSavedClientId = reportClientId;
  }
  const saving = persistLocalDraft();
  forceLocalDraftSave = false;
  return saving.completion;
}

// localStorage is a fast copy; reports with attachments may fit only in IndexedDB.
function persistLocalDraft({ forceLocalCopy = false } = {}) {
  const currentDraft = draft;
  const generation = localEditGeneration;
  const snapshot = copyDraftValue(draft);
  const content = serializeDraft();
  savedContentForHistory = { draft: currentDraft, generation, content };
  const isCurrent = () => draft === currentDraft && localEditGeneration === generation
    && draft.reportId === snapshot.reportId && draft.revision === snapshot.revision;
  const localStorageSaved = writeLocalDraftCopy(snapshot, forceLocalCopy ? 0 : content.length);
  hasUnsavedLocalChanges = !localStorageSaved;
  setSaveStatus(localStorageSaved ? "Сохранено" : "Сохранение…", { saving: !localStorageSaved });
  // Keep writes in request order, including a save started during a slow write.
  const write = draftWriteQueue.catch(() => {}).then(() => saveReportSnapshot("autosave", snapshot));
  draftWriteQueue = write;
  const completion = write.then(() => {
    if (isCurrent()) {
      hasUnsavedLocalChanges = false;
      setSaveStatus("Сохранено");
      try { localStorage.setItem(DRAFT_LOCATION_KEY, JSON.stringify(draftSaveMetadata(snapshot))); } catch {}
      if (!applyingRemoteDraft) broadcastDraftUpdate(snapshot);
    }
    return true;
  }, error => {
    if (isCurrent()) {
      if (error?.name === "QuotaExceededError") {
        showToast("В браузере не хватает места для истории. Скачайте резервные копии и удалите ненужные отчёты.", 10000);
      }
      hasUnsavedLocalChanges = !localStorageSaved;
      if (!localStorageSaved) setSaveStatus("Ошибка сохранения");
      else if (!applyingRemoteDraft) broadcastDraftUpdate(snapshot, { localStorageOnly: true });
    }
    return localStorageSaved;
  });
  return { localStorageSaved, completion };
}

function writeLocalDraftCopy(snapshot, contentLength) {
  // Keep the existing small-report fallback and its file format. Large reports
  // already use IndexedDB; do not repeatedly encode a copy that cannot fit.
  if (contentLength > LOCAL_DRAFT_COPY_LIMIT) return false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

function draftSaveMetadata(value = draft) {
  const { reportId, publicId, draftId, revision, updatedAt, lastSavedBy, lastSavedClientId } = value;
  return { reportId, publicId, draftId, revision, updatedAt, lastSavedBy, lastSavedClientId };
}

function readDraftLocation() {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_LOCATION_KEY) || "null");
    return value?.reportId && normalizePublicId(value.publicId) ? value : null;
  } catch {
    return null;
  }
}

async function handleDraftSyncMessage(message) {
  if (message?.type !== "draft-updated" || message.storageKey !== STORAGE_KEY) return;
  historyReportsCache = null; historyStoreRevision++;
  if (message.reportId) staleHistoryIds.add(message.reportId);
  // Accept messages from a tab that still runs the previous application version.
  if (message.draft) { handleRemoteDraftUpdate(message.draft); return; }
  if (!isSameDraftLineage(message) || !isNewerDraft(message) || message.tabId === tabId) return;
  const reportId = draft.reportId;
  try {
    const remote = message.localStorageOnly ? readStoredDraft({ normalize: false })
      : (await getReportRecord(message.reportId))?.document;
    if (draft.reportId === reportId && isSameDraftLineage(remote) && isNewerDraft(remote)) {
      handleRemoteDraftUpdate(remote);
    }
  } catch {
    // A missing or unavailable store must not replace the current document.
  }
}

function flushPendingDraftSave() {
  clearTimeout(saveTimer);
  flushDraftFromDom();
  guardPublishedEdit();
  if (!applyingRemoteDraft) {
    const stored = readStoredDraft({ normalize: false });
    if (stored && isNewerDraft(stored) && (hasUnsavedLocalChanges || serializeDraft() !== historyCurrent)) {
      if (isSavedByThisBrowser(stored)) {
        applyRemoteDraft(stored);
        return false;
      }
    }
    draft = normalizeDraft(draft);
    draft.revision = (Number(draft.revision) || 0) + 1;
    draft.updatedAt = new Date().toISOString();
    draft.lastSavedBy = tabId;
    draft.lastSavedClientId = reportClientId;
  }
  return persistLocalDraft({ forceLocalCopy: true }).localStorageSaved;
}

function broadcastDraftUpdate(snapshot = draft, { localStorageOnly = false } = {}) {
  draftSyncChannel?.postMessage({
    type: "draft-updated",
    storageKey: STORAGE_KEY,
    ...draftSaveMetadata(snapshot),
    localStorageOnly,
    tabId,
  });
}

function readStoredDraft({ normalize = true } = {}) {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    return normalize ? normalizeDraft(parsed) : parsed;
  } catch {
    return null;
  }
}

function hideDraftSyncBanner() {
  pendingRemoteDraft = null;
  if (elements.draftSyncBanner) elements.draftSyncBanner.hidden = true;
}

function countDraftAttachments(value) {
  const draftValue = normalizeDraft(value);
  let count = 0;
  const countInHtml = (html) => {
    if (!html) return;
    count += (String(html).match(/<figure\b[^>]*class="[^"]*\bcell-image\b/gi) || []).length;
    count += (String(html).match(/<(?:span|figure)\b[^>]*class="[^"]*\bcell-file\b/gi) || []).length;
  };
  countInHtml(draftValue.intro);
  draftValue.remarks?.forEach(item => countInHtml(item.evidence));
  draftValue.sections.forEach((section) => {
    section.rows.forEach((row) => Object.values(row.cells || {}).forEach(countInHtml));
  });
  return count;
}

function cellText(value) {
  return htmlToText(value || "").replace(/\s+/g, " ").trim();
}

function applyDraftLocally(nextDraft, { status = "Сохранено" } = {}) {
  const normalized = normalizeDraft(nextDraft);
  applyingRemoteDraft = true;
  clearTimeout(saveTimer);
  clearTimeout(historyTimer);
  draft = normalized;
  historyCurrent = serializeDraft();
  writeLocalDraftCopy(draft, historyCurrent.length);
  hasUnsavedLocalChanges = false;
  undoStack = [];
  redoStack = [];
  render();
  updateChecklistUrl(draft.publicId);
  updateHistoryButtons();
  setSaveStatus(status);
  hideDraftSyncBanner();
  applyingRemoteDraft = false;
}

function applyRemoteDraft(remoteDraft) {
  applyDraftLocally(remoteDraft);
}

function keepCurrentDraft() {
  if (pendingRemoteDraft) {
    draft.revision = Math.max(Number(draft.revision) || 0, Number(pendingRemoteDraft.revision) || 0);
  }
  flushDraftFromDom();
  hideDraftSyncBanner();
  forceLocalDraftSave = true;
  saveDraft();
}

function handleRemoteDraftUpdate(remoteDraft) {
  const normalized = preserveKnownColumnMetadata(remoteDraft, draft);
  if (normalized.lastSavedBy === tabId || normalized.tabId === tabId) return;
  if (!isSameDraftLineage(normalized)) return;
  if (!isNewerDraft(normalized)) return;
  applyRemoteDraft(normalized);
}

async function checkStoredDraftFreshness() {
  flushDraftFromDom();
  const stored = await getFreshestStoredDraft();
  if (stored) handleRemoteDraftUpdate(stored);
}

function scheduleSave({ collect = true } = {}) {
  // Input handlers that already updated the current draft can skip the full scan.
  // Structural operations keep the existing collection path.
  if (collect) flushDraftFromDom();
  if (guardPublishedEdit()) return;
  localEditGeneration++;
  hasUnsavedLocalChanges = true;
  setSaveStatus("Есть несохранённые изменения");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveDraft({ collect: false }), 400);
  scheduleHistoryCommit();
  schedulePublicationState();
}

function saveLocalMutationNow() {
  flushDraftFromDom();
  if (guardPublishedEdit()) return;
  hasUnsavedLocalChanges = true;
  setSaveStatus("Сохранение…", { saving: true });
  clearTimeout(saveTimer);
  forceLocalDraftSave = true;
  saveDraft();
  scheduleHistoryCommit();
  schedulePublicationState();
}

function serializeDraft() {
  return JSON.stringify(draftContentFields(draft));
}

function scheduleHistoryCommit() {
  if (suppressHistory) return;
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    // Input handlers already collected the changed field; structural handlers
    // collected the document before scheduling this commit. Reuse the save text.
    const cached = savedContentForHistory;
    const next = cached?.draft === draft && cached.generation === localEditGeneration
      ? cached.content : serializeDraft();
    if (next === historyCurrent) return;
    undoStack.push(historyCurrent);
    historyCurrent = next;
    redoStack = [];
    updateHistoryButtons();
  }, 500);
}

function trimHistoryStacks() {
  // JSON snapshots include embedded attachments. Count two bytes per character
  // conservatively, and keep the nearest undo/redo even for an oversized report.
  let bytes = 2 * (historyCurrent.length + [...undoStack, ...redoStack]
    .reduce((total, snapshot) => total + snapshot.length, 0));
  while (bytes > HISTORY_MEMORY_LIMIT || undoStack.length + redoStack.length > HISTORY_STEP_LIMIT) {
    const stack = undoStack.length > 1 && (redoStack.length <= 1 || undoStack.length >= redoStack.length)
      ? undoStack : redoStack.length > 1 ? redoStack : null;
    if (!stack) break;
    bytes -= 2 * stack.shift().length;
  }
}

function updateHistoryButtons() {
  trimHistoryStacks();
  if (savedContentForHistory && (savedContentForHistory.draft !== draft
    || savedContentForHistory.generation !== localEditGeneration)) savedContentForHistory = null;
  elements.undoButton.disabled = undoStack.length === 0;
  elements.redoButton.disabled = redoStack.length === 0;
}

function restoreSerializedDraft(serialized) {
  suppressHistory = true;
  const currentMeta = {
    draftId: draft.draftId,
    revision: draft.revision,
    updatedAt: draft.updatedAt,
    lastSavedBy: draft.lastSavedBy,
  };
  draft = normalizeDraft({ ...JSON.parse(serialized), ...currentMeta });
  historyCurrent = serialized;
  render();
  saveDraft();
  suppressHistory = false;
  updateHistoryButtons();
}

function undo() {
  clearTimeout(historyTimer);
  collectDocumentFields();
  const current = serializeDraft();
  if (guardPublishedHistory(current !== historyCurrent ? historyCurrent : undoStack.at(-1), undo)) return;
  if (current !== historyCurrent) {
    undoStack.push(historyCurrent);
    historyCurrent = current;
  }
  const previous = undoStack.pop();
  if (!previous) return updateHistoryButtons();
  redoStack.push(historyCurrent);
  restoreSerializedDraft(previous);
}

function redo() {
  if (guardPublishedHistory(redoStack.at(-1), redo)) return;
  const next = redoStack.pop();
  if (!next) return updateHistoryButtons();
  undoStack.push(historyCurrent);
  restoreSerializedDraft(next);
}

function setReportMetadataError(control, message = "") {
  const error = document.getElementById(`${control.id}Error`);
  if (message) control.setAttribute("aria-invalid", "true");
  else control.removeAttribute("aria-invalid");
  if (control === elements.overallStatus) {
    const trigger = document.getElementById("reportStatusButton");
    if (message) trigger.setAttribute("aria-invalid", "true");
    else trigger.removeAttribute("aria-invalid");
  }
  error.textContent = message;
  error.hidden = !message;
}

function reportMetadataError(control) {
  if (control === elements.issueUrl) {
    if (!control.value.trim()) return "Укажите ссылку на задачу";
    return window.QaReportTrackerLinks.parse(control.value, "jira") ? "" : "Проверьте ссылку на задачу";
  }
  if (control === elements.environment) {
    return control.value.trim().replace(/^Не указано$/i, "") ? "" : "Укажите окружение";
  }
  return Object.hasOwn(STATUS_META, control.value) ? "" : "Выберите итог проверки";
}

function validateReportMetadata() {
  let firstInvalid = null;
  for (const control of [elements.environment, elements.overallStatus]) {
    const message = reportMetadataError(control);
    setReportMetadataError(control, message);
    if (message && !firstInvalid) firstInvalid = control;
  }
  if (!firstInvalid) return true;
  setReportHeaderCollapsed(false);
  environmentPicker.close();
  openContextPanel(firstInvalid === elements.environment ? "environmentPanel" : "overallStatusPanel");
  if (firstInvalid === elements.environment) environmentPicker.open();
  else updateOverallStatusChoices();
  const focusTarget = firstInvalid === elements.environment ? firstInvalid : document.querySelector("#overallStatusOptions [role=option]");
  focusTarget.scrollIntoView({ block: "nearest" });
  focusTarget.focus({ preventScroll: true });
  showToast("Заполните окружение и итог перед публикацией");
  return false;
}

async function validateReportPublication(requireChecklist = true) {
  const message = reportMetadataError(elements.issueUrl);
  setReportMetadataError(elements.issueUrl, message);
  if (!message) return !requireChecklist || validateReportMetadata();
  environmentPicker.close();
  const previousFocus = document.activeElement;
  const edit = await askConfirmation(
    "Для публикации отчёта нужна полная ссылка на конкретную задачу. Добавьте её в поле «Ссылка на задачу».",
    { title: "Укажите задачу", confirmText: "Заполнить ссылку" },
  );
  if (edit) {
    setFocusMode(false);
    openContextPanel("taskDetailsPanel");
    elements.issueUrl.scrollIntoView({ block: "center", behavior: "smooth" });
    elements.issueUrl.focus({ preventScroll: true });
  } else {
    const returnFocus = previousFocus?.getClientRects().length ? previousFocus : elements.copyMenuButton;
    returnFocus.focus({ preventScroll: true });
  }
  return false;
}

function collectDocumentFields() {
  localEditGeneration++;
  draft.issueUrl = elements.issueUrl.value;
  draft.taskInfo = window.QaReportTaskContext.normalize(draft.taskInfo, draft.issueUrl);
  draft.environment = elements.environment.value.trim();
  draft.overallStatus = elements.overallStatus.value;
  if (elements.reportRelease) draft.releaseVersion = elements.reportRelease.value.trim();
  draft.intro = cleanEditorHtml(elements.introEditor);
  collectSectionsFromDom();
}

function collectSectionsFromDom() {
  const sectionsById = new Map(draft.sections.map((section) => [section.id, section]));
  elements.sections.querySelectorAll(".check-section[data-section-id]").forEach((sectionElement) => {
    const section = sectionsById.get(sectionElement.dataset.sectionId);
    if (!section) return;
    const columnsById = new Map(section.columns.map((column) => [column.id, column]));
    const rowsById = new Map(section.rows.map((row) => [row.id, row]));
    const title = sectionElement.querySelector(".section-title");
    if (title) section.title = title.value;
    const sectionNumber = sectionElement.querySelector(".section-number-input");
    if (sectionNumber && draft.sectionNumberingMode === "manual") section.manualNumber = ChecklistNumbering.normalizeSectionNumber(sectionNumber.value);
    section.collapsed = sectionElement.classList.contains("collapsed");
    sectionElement.querySelectorAll("th[data-column-id]").forEach((columnElement) => {
      const column = columnsById.get(columnElement.dataset.columnId);
      const columnTitle = columnElement.querySelector("input");
      if (column && columnTitle) column.title = columnTitle.value;
    });
    sectionElement.querySelectorAll("tr[data-row-id]").forEach((rowElement) => {
      const row = rowsById.get(rowElement.dataset.rowId);
      if (!row) return;
      rowElement.querySelectorAll(".cell-editor[data-column-id]").forEach((editor) => {
        row.cells[editor.dataset.columnId] = cleanEditorHtml(editor);
      });
      const number = rowElement.querySelector(".row-number-input");
      if (number && draft.numberingMode === "manual") row.manualNumber = ChecklistNumbering.normalizeNumber(number.value);
      const status = rowElement.querySelector(".status-select");
      if (status) row.status = status.value;
    });
  });
}

function flushDraftFromDom() {
  collectDocumentFields();
}

function renderReportContext() {
  const task = window.QaReportTaskContext.forReport(draft);
  const taskKey = task?.key || issueKeyFromUrl(draft.issueUrl) || String(draft.issueUrl || "").trim();
  const key = document.getElementById("reportContextKey");
  const title = document.getElementById("reportContextTitle");
  const environment = document.getElementById("reportContextEnvironment");
  const status = document.getElementById("reportContextStatus");

  key.textContent = taskKey || "+ Добавить задачу";
  key.title = taskKey;
  title.textContent = draft.reportTitle || task?.summary || "";
  title.title = title.textContent;
  title.hidden = !title.textContent;
  environment.textContent = draft.environment || "Не задано";
  environment.title = draft.environment;
  const runButton = document.getElementById("checklistRunsButton");
  const run = draft.checklistRun;
  const runLabel = run ? `Прогон ${run.number}` : "Новый прогон";
  document.getElementById("checklistRunsLabel").textContent = runLabel;
  runButton.setAttribute("aria-controls", run ? "checklistRunsDialog" : "checklistRunCreateDialog");
  status.textContent = draft.overallStatus || "Выбрать";
  status.title = draft.overallStatus;
  setStatusClass(status, draft.overallStatus);
  const heading = document.getElementById("reportTitleButton");
  heading.textContent = draft.reportTitle || task?.summary || "Чек-лист";
  heading.title = `${heading.textContent} — изменить название`;
}

function render() {
  window.QaReportTags.refreshLibraryEntries(draft.sections, globalTagLibrary);
  if (reportHeaderDraftId !== draft.publicId) {
    reportHeaderDraftId = draft.publicId;
    setReportHeaderCollapsed(false);
  }
  elements.issueUrl.value = draft.issueUrl || "";
  window.QaReportTaskUI?.render();
  setReportMetadataError(elements.issueUrl);
  elements.environment.value = draft.environment;
  environmentPicker.close();
  renderEnvironmentOptions();
  elements.overallStatus.value = draft.overallStatus;
  setStatusClass(elements.overallStatus, draft.overallStatus);
  setReportMetadataError(elements.environment);
  setReportMetadataError(elements.overallStatus);
  renderReportContext();
  document.getElementById("reportRelease").value = draft.releaseVersion || "";
  elements.introEditor.innerHTML = draft.intro;
  elements.introEditor.querySelectorAll("figcaption").forEach((caption) => caption.remove());
  highlightCodeBlocks(elements.introEditor);
  enhanceImageControls(elements.introEditor);
  enhanceFileControls(elements.introEditor);
  draft.intro = cleanEditorHtml(elements.introEditor);
  renderSections();
  renderSummary();
  renderPublicationState();
  if (publishedEditGuard?.reportId !== draft.reportId || applyingRemoteDraft) resetPublishedEditGuard();
}

function matchesReportStatusFilter(row) {
  return (reportStatusFilter === null || reportStatusFilter.has(row.status)) && window.QaReportTags.matches(row, window.QaReportTags.editorScope);
}

function checklistRows(section) {
  return window.QaReportTable.visibleRows(section).filter(matchesReportStatusFilter);
}

function updateReportStatusFilterUi() {
  const rows = draft.sections.flatMap((section) => section.rows);
  const count = rows.filter(matchesReportStatusFilter).length;
  const active = reportStatusFilter !== null;
  document.getElementById("resetReportStatusFilter").disabled = !active && !window.QaReportTags.active(window.QaReportTags.editorScope);
  const summary = document.getElementById("reportStatusFilterSummary");
  const total = document.createElement("strong");
  total.textContent = `${count} из ${rows.length}`;
  summary.replaceChildren("Показано ", total, " пунктов");
  document.getElementById("selectionFilterLabel").textContent = active
    ? `Статусы: ${reportStatusFilter.size} из ${Object.keys(STATUS_META).length}` : "Статусы: все";
  selectionUi.FilterButton.classList.toggle("filter-active", active);
}

function updateReportStatusFilterOptions() {
  const inputs = [...selectionUi.FilterOptions.querySelectorAll("input")];
  const count = inputs.filter(input => input.checked).length;
  selectionUi.FilterAll.checked = count === inputs.length;
  selectionUi.FilterAll.indeterminate = count > 0 && count < inputs.length;
  selectionUi.FilterCount.textContent = `${count} из ${inputs.length}`;
}

function setReportStatusFilter(statuses) {
  flushDraftFromDom();
  reportStatusFilter = statuses === null || statuses.size === Object.keys(STATUS_META).length ? null : new Set(statuses);
  closeSelectionMenus();
  renderSections();
  renderSummary();
}

function createSelectionCheckbox(label) {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.className = "selection-checkbox";
  input.setAttribute("aria-label", label);
  return input;
}

function closeSelectionMenus() {
  for (const name of ["Status", "Filter", "Move"]) {
    selectionUi[`${name}Menu`].hidden = true;
    selectionUi[`${name}Button`].setAttribute("aria-expanded", "false");
  }
}

function setSelectionMode(enabled) {
  flushDraftFromDom();
  selectionMode = enabled;
  selectedRowIds.clear();
  closeSelectionMenus();
  selectionUi.Toolbar.hidden = !enabled;
  document.querySelector(".report-filter-trailing").hidden = enabled;
  selectionUi.Toggle.setAttribute("aria-pressed", String(enabled));
  document.body.classList.toggle("selection-mode", enabled);
  renderSections();
  if (!enabled) selectionUi.Toggle.focus();
}

function updateSelectionUi() {
  document.getElementById("selectionTagsButton").disabled = !selectedRowIds.size;
  const rows = draft.sections.flatMap(checklistRows);
  const currentIds = new Set(rows.map((row) => row.id));
  selectedRowIds = new Set([...selectedRowIds].filter((id) => currentIds.has(id)));
  const count = selectedRowIds.size;
  if (appliedSelectionStatuses.size && (!count || !rows.every(row => selectedRowIds.has(row.id) === appliedSelectionStatuses.has(row.status)))) {
    appliedSelectionStatuses.clear();
  }
  const statusCount = appliedSelectionStatuses.size;
  selectionUi.StatusBadge.hidden = !statusCount;
  selectionUi.StatusBadge.textContent = statusCount ? statusCount : "";
  selectionUi.StatusButton.classList.toggle("filter-active", Boolean(statusCount));
  selectionUi.StatusButton.title = statusCount ? `Выбраны пункты со статусами: ${[...appliedSelectionStatuses].join(", ")}` : "Выбрать показанные пункты по статусу";
  if (statusCount) selectionUi.StatusButton.setAttribute("aria-description", selectionUi.StatusButton.title);
  else selectionUi.StatusButton.removeAttribute("aria-description");
  selectionUi.Count.textContent = `Выбрано: ${count}`;
  selectionUi.All.checked = count > 0 && count === rows.length;
  selectionUi.All.indeterminate = count > 0 && count < rows.length;
  selectionUi.Delete.disabled = count === 0;
  selectionUi.CopyButton.disabled = count === 0 || selectionCopyBusy;
  selectionUi.MoveButton.disabled = count === 0;
  selectionUi.MoveButton.title = "Копировать или перенести выбранные строки в раздел";
  if (selectionUi.MoveButton.disabled && !selectionUi.MoveMenu.hidden) closeSelectionMenus();
  elements.sections.querySelectorAll("[data-selection-row]").forEach((checkbox) => {
    checkbox.checked = selectedRowIds.has(checkbox.dataset.selectionRow);
    checkbox.closest("tr").classList.toggle("row-selected", checkbox.checked);
  });
  const sectionsById = new Map(draft.sections.map((section) => [section.id, section]));
  elements.sections.querySelectorAll("[data-selection-section]").forEach((checkbox) => {
    const section = sectionsById.get(checkbox.dataset.selectionSection);
    const rows = checklistRows(section);
    const selected = rows.filter((row) => selectedRowIds.has(row.id)).length;
    checkbox.checked = selected > 0 && selected === rows.length;
    checkbox.indeterminate = selected > 0 && selected < rows.length;
  });
  if (!selectionUi.MoveMenu.hidden) updateSelectionTransferAction();
}

function openSelectionMenu(name) {
  if (name === "Move" && !selectedRowIds.size) return;
  const opening = selectionUi[`${name}Menu`].hidden;
  closeSelectionMenus();
  if (!opening) return;
  closeTagFilter();
  selectionUi[`${name}Menu`].hidden = false;
  selectionUi[`${name}Button`].setAttribute("aria-expanded", "true");
  let initialFocus;
  if (name === "Move") {
    flushDraftFromDom();
    selectionUi.Search.value = "";
    setSelectionCreateExpanded(false);
    document.querySelector('[name="selectionTransferAction"][value="copy"]').checked = true;
    updateSelectionTransferAction();
    initialFocus = selectionUi.Search;
  } else if (name === "Filter") {
    selectionUi.FilterOptions.querySelectorAll("input").forEach(input => {
      input.checked = reportStatusFilter === null || reportStatusFilter.has(input.value);
    });
    updateReportStatusFilterOptions();
    initialFocus = selectionUi.FilterAll;
  } else {
    selectionUi.StatusOptions.querySelectorAll("input").forEach(input => {
      input.checked = appliedSelectionStatuses.has(input.value);
    });
    updateSelectionStatusCount();
    initialFocus = selectionUi.StatusOptions.querySelector("input");
  }
  updateSelectionMenuLayout();
  initialFocus?.focus({ preventScroll: true });
  scheduleStickySectionUpdate();
}

function updateSelectionTransferAction() {
  selectionTransferAction = document.querySelector('[name="selectionTransferAction"]:checked').value;
  const copying = selectionTransferAction === "copy";
  const canTransfer = copying || window.QaReportTable.canMove(draft.sections, selectedRowIds);
  selectionUi.TransferHint.textContent = copying ? "Исходные строки останутся на месте."
    : canTransfer ? "Строки будут удалены из исходных разделов."
    : "Для переноса верните исходный порядок выбранных строк.";
  selectionUi.CreateSubmit.textContent = copying ? "Копировать в новый раздел" : "Перенести в новый раздел";
  selectionUi.CreateSubmit.disabled = !selectedRowIds.size || !canTransfer;
  renderSelectionDestinations();
}

function renderSelectionDestinations() {
  selectionUi.Destinations.replaceChildren();
  const search = normalizeColumnTitle(selectionUi.Search.value);
  const matching = draft.sections.filter((section) => normalizeColumnTitle(section.title).includes(search));
  for (const section of matching) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-ghost";
    button.textContent = section.title;
    button.title = section.title;
    const copying = selectionTransferAction === "copy";
    const hasRowsElsewhere = draft.sections.some((source) => source.id !== section.id && source.rows.some((row) => selectedRowIds.has(row.id)));
    button.disabled = !selectedRowIds.size || (!copying && (!window.QaReportTable.canMove(draft.sections, selectedRowIds, section.id) || !hasRowsElsewhere));
    if (button.disabled) button.title = section.statusSort ? "Верните исходный порядок строк в разделе назначения" : "Перенос недоступен: проверьте сортировку и выбранные строки";
    button.addEventListener("click", () => transferSelectedRows(section.id));
    selectionUi.Destinations.append(button);
  }
  scheduleStickySectionUpdate();
  if (!matching.length) {
    const empty = document.createElement("p");
    empty.textContent = "Разделы не найдены";
    selectionUi.Destinations.append(empty);
  }
}

// Record a bulk operation as its own undo step, including when text was just edited.
function commitSelectionMutation(mutate, movedPoints, { publishedChangeConfirmed = false } = {}) {
  clearTimeout(historyTimer);
  const before = serializeDraft();
  mutate();
  const confirmation = !publishedChangeConfirmed && guardPublishedEdit(draft, null, movedPoints);
  if (confirmation) return confirmation;
  if (historyCurrent !== before) undoStack.push(historyCurrent);
  renderSections();
  renderSummary();
  // A confirmed retest transfer advances the baseline for subsequent manual edits.
  if (publishedChangeConfirmed && publishedEditGuard?.before && publishedEditGuard.reportId === draft.reportId) {
    publishedEditGuard.before = publishedEditSnapshot();
  }
  saveLocalMutationNow();
  clearTimeout(historyTimer);
  undoStack.push(before);
  historyCurrent = serializeDraft();
  redoStack = [];
  updateHistoryButtons();
  return true;
}

async function moveSelectedRows(targetId, newTitle = "") {
  return transferSelectedRows(targetId, newTitle, "move");
}

function focusSelectionMoveTrigger() {
  selectionUi.MoveButton.focus();
}

async function transferSelectedRows(targetId, newTitle = "", action = selectionTransferAction) {
  const copying = action === "copy";
  if (!copying && !window.QaReportTable.canMove(draft.sections, selectedRowIds, targetId)) return;
  flushDraftFromDom();
  const ids = new Set(selectedRowIds);
  const documentId = draft.draftId;
  const target = draft.sections.find((section) => section.id === targetId);
  const count = draft.sections.filter((section) => copying || section.id !== targetId)
    .reduce((sum, section) => sum + section.rows.filter((row) => ids.has(row.id)).length, 0);
  if (!count || (!target && !newTitle)) return;
  closeSelectionMenus();
  const rowWord = count % 10 === 1 && count % 100 !== 11 ? "строку"
    : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "строки" : "строк";
  const verb = copying ? "скопировать" : "перенести";
  const message = newTitle
    ? `Создать раздел «${newTitle}» и ${verb} в него ${count} ${rowWord}?`
    : `${copying ? "Скопировать" : "Перенести"} ${count} ${rowWord} в раздел «${target.title}»?`;
  const confirmed = await askConfirmation(`${message} ${copying ? "Исходные строки останутся на месте." : "Строки будут удалены из исходных разделов."}`, {
    title: copying ? "Копирование строк" : "Перенос строк", confirmText: copying ? "Копировать" : "Перенести",
  });
  if (!confirmed) { focusSelectionMoveTrigger(); return; }
  if (draft.draftId !== documentId) { showToast("Отчёт изменился. Выберите строки заново."); return; }
  flushDraftFromDom();
  if (targetId && !draft.sections.some((section) => section.id === targetId)) {
    showToast("Раздел больше не существует. Выберите другой раздел.");
    return;
  }
  if (!draft.sections.some((section) => (copying || section.id !== targetId) && section.rows.some((row) => ids.has(row.id)))) return;
  if (!copying && !window.QaReportTable.canMove(draft.sections, ids, targetId)) return;
  const movedPoints = copying ? null : draft.sections
    .filter(section => section.id !== targetId)
    .flatMap(section => section.rows.filter(row => ids.has(row.id))
      .map(row => publishedPointId(section.id, row.id)));
  let destinationId = targetId;
  let transferredCount = 0;
  const transferred = await commitSelectionMutation(() => {
    if (newTitle) {
      const source = draft.sections.find((section) => section.rows.some((row) => ids.has(row.id)));
      const section = createSection(newTitle, source.columns, 0);
      draft.sections.push(section);
      destinationId = section.id;
    }
    transferredCount = copying
      ? window.QaReportSelection.copyRows(draft.sections, ids, destinationId, () => crypto.randomUUID())
      : window.QaReportSelection.moveRows(draft.sections, ids, destinationId, () => crypto.randomUUID(), createRow);
  }, movedPoints);
  if (!transferred) return;
  if (!copying) { selectedRowIds.clear(); updateSelectionUi(); }
  const destination = [...elements.sections.children].find((section) => section.dataset.sectionId === destinationId);
  destination?.scrollIntoView({ behavior: "smooth", block: "start" });
  showToast(`${copying ? "Скопировано" : "Перенесено"} строк: ${transferredCount}`);
}

let selectionCopyBusy = false;

let selectionCopyOptionsResolver = null;

function updateSelectionCopyOptions() {
  const withSections = document.querySelector('[name="selectionCopyGrouping"]:checked').value === "sections";
  document.getElementById("selectionCopyTitleField").hidden = withSections;
  document.getElementById("selectionCopySectionNumbersOption").hidden = !withSections;
  document.getElementById("selectionCopyPreserveSectionNumbers").disabled = !withSections;
  document.getElementById("selectionCopyGroupingHint").hidden = withSections;
}

function askSelectionCopyOptions(ids) {
  document.querySelector('[name="selectionCopyGrouping"][value="sections"]').checked = true;
  document.getElementById("selectionCopyTitle").value = "Выбранные пункты";
  document.getElementById("selectionCopyPreserveRowNumbers").checked = true;
  document.getElementById("selectionCopyPreserveSectionNumbers").checked = true;
  const sections = draft.sections.filter(section => section.rows.some(row => ids.has(row.id)));
  const count = sections.reduce((sum, section) => sum + section.rows.filter(row => ids.has(row.id)).length, 0);
  document.getElementById("selectionCopyOptionsSummary").textContent = `Выбрано пунктов: ${count} · разделов: ${sections.length}`;
  updateSelectionCopyOptions();
  document.getElementById("selectionCopyOptionsModal").hidden = false;
  syncBodyModalOverflow();
  document.querySelector('[name="selectionCopyGrouping"]:checked').focus();
  return new Promise(resolve => { selectionCopyOptionsResolver = resolve; });
}

function resolveSelectionCopyOptions(accepted) {
  if (!selectionCopyOptionsResolver) return;
  const resolve = selectionCopyOptionsResolver;
  selectionCopyOptionsResolver = null;
  const grouping = document.querySelector('[name="selectionCopyGrouping"]:checked').value;
  const options = accepted ? {
    grouping,
    title: document.getElementById("selectionCopyTitle").value.trim() || "Выбранные пункты",
    preserveRows: document.getElementById("selectionCopyPreserveRowNumbers").checked,
    preserveSections: grouping === "sections" && document.getElementById("selectionCopyPreserveSectionNumbers").checked,
  } : null;
  document.getElementById("selectionCopyOptionsModal").hidden = true;
  syncBodyModalOverflow();
  resolve(options);
}



async function saveSelectionCopy(before, next) {
  const db = await openDatabase();
  let sourceRecord, copyRecord;
  // Either both history entries are durable, or neither write is committed.
  await new Promise((resolve, reject) => {
    const transaction = db.transaction([REPORT_STORE, HISTORY_STORE], "readwrite");
    const store = reportWriteStore(transaction);
    const request = store.get(before.reportId);
    request.onsuccess = () => {
      try {
        if (next.remarkSource && (request.result?.document?.revision !== before.revision || request.result.document.lastSavedBy !== before.lastSavedBy)) {
          transaction.abort(); return;
        }
        sourceRecord = portableHistoryRecord(before, "before-selection-copy", request.result);
        copyRecord = portableHistoryRecord(next, "selection-copy");
        copyRecord.historyComment = next.remarkSource ? `Замечания из чек-листа ${before.publicId}` : `Выбранные пункты из чек-листа ${before.publicId}`;
        store.put(sourceRecord);
        store.add(copyRecord);
      } catch { transaction.abort(); }
    };
    transaction.oncomplete = resolve;
    transaction.onerror = transaction.onabort = () => reject(new Error("Не удалось сохранить чек-листы в истории. Проверьте свободное место в браузере и повторите копирование."));
  });
}

async function copySelectedRowsToNewChecklist() {
  if (selectionCopyBusy) return;
  flushDraftFromDom();
  const ids = new Set(selectedRowIds);
  if (!draft.sections.some((section) => section.rows.some((row) => ids.has(row.id)))) return;
  const documentId = draft.draftId;
  selectionCopyBusy = true;
  updateSelectionUi();
  closeSelectionMenus();
  try {
    const copyOptions = await askSelectionCopyOptions(ids);
    if (!copyOptions) return;
    if (draft.draftId !== documentId) throw new Error("Отчёт изменился. Выберите строки заново.");
    clearTimeout(saveTimer);
    if (await saveDraft() === false) throw new Error("Не удалось сохранить текущий чек-лист. Проверьте сохранение и повторите копирование.");
    if (draft.draftId !== documentId) throw new Error("Отчёт изменился. Выберите строки заново.");
    flushDraftFromDom();
    const before = clone(draft);
    const beforeContent = serializeDraft();
    const sections = window.QaReportSelection.copySelection(before.sections, ids, () => crypto.randomUUID(), {
      grouping: copyOptions.grouping, title: copyOptions.title,
      rowNumbers: copyOptions.preserveRows ? ChecklistNumbering.rowNumbers(before) : null,
      sectionNumbers: copyOptions.preserveSections ? ChecklistNumbering.sectionNumbers(before) : null,
    });
    if (!sections.length) return;
    const next = normalizeDraft({
      ...clone(DEFAULT_DRAFT),
      issueUrl: before.issueUrl, taskInfo: before.taskInfo, reportTitle: before.reportTitle, releaseVersion: before.releaseVersion,
      environment: before.environment, overallStatus: before.overallStatus,
      intro: before.intro, numberingMode: before.numberingMode, sections,
      tagColors: window.QaReportTags.colorsForSections(before.tagColors, sections),
      draftId: crypto.randomUUID(), reportId: crypto.randomUUID(), publicId: createPublicId(),
      revision: 1, updatedAt: new Date().toISOString(), lastSavedBy: tabId, lastSavedClientId: reportClientId,
    });
    ChecklistNumbering.configureImport(next, copyOptions.preserveRows, before.numberingMode, copyOptions.preserveSections);
    await saveSelectionCopy(before, next);
    const count = sections.reduce((sum, section) => sum + section.rows.length, 0);
    const unchanged = () => {
      flushDraftFromDom();
      return draft.draftId === documentId && serializeDraft() === beforeContent;
    };
    if (!unchanged()) {
      showToast("Новый чек-лист сохранён в истории. Текущий отчёт изменился и остаётся открытым.");
      return;
    }
    const open = await askConfirmation(
      `Скопировано ${count} ${window.QaReportImportOptions.itemWord(count)}. Оба чек-листа доступны в истории.`,
      { title: "Новый чек-лист создан", confirmText: "Открыть новый", cancelText: "Остаться в текущем" },
    );
    if (open && unchanged()) {
      applyDraftLocally(next);
      broadcastDraftUpdate();
      showToast("Открыт новый чек-лист с выбранными пунктами");
    } else if (open) {
      showToast("Текущий отчёт изменился. Новый чек-лист доступен в истории.");
    }
  } catch (error) {
    showToast(error.message || "Не удалось скопировать выбранные пункты", 9000);
  } finally {
    selectionCopyBusy = false;
    updateSelectionUi();
    if (draft.draftId === documentId && selectionMode && elements.confirmModal.hidden) focusSelectionMoveTrigger();
  }
}

async function confirmChecklistMutation(mutate, message, { title, confirmText }) {
  const documentId = draft.draftId;
  const before = serializeDraft();
  const candidate = publishedEditSnapshot();
  mutate(candidate);
  const commit = () => commitSelectionMutation(() => Object.assign(draft, candidate));
  const isCurrent = () => draft.draftId === documentId && serializeDraft() === before;
  const confirmChange = async affectsPublication => {
    if (!isCurrent()) return false;
    let warning = "";
    if (affectsPublication) {
      warning = " Читатели увидят изменения после обновления отчёта по ссылке.";
    } else if (acceptedPublishedEdits.has(draft.reportId) && sharedPublications(draft.reportId).length) {
      warning = " Если пункты вошли в отчёт по ссылке, читатели увидят изменения после его обновления.";
    }
    if (!await askConfirmation(message + warning, { title, confirmText, danger: true, focusTitle: true })) return false;
    if (isCurrent()) return true;
    showToast("Чек-лист изменился. Повторите действие.");
    return false;
  };
  const confirmation = guardPublishedEdit(candidate, commit, null, confirmChange);
  if (confirmation) return confirmation;
  return await confirmChange(false) && commit();
}

async function deleteSelectedRows() {
  flushDraftFromDom();
  const ids = new Set(selectedRowIds);
  if (!ids.size) return;
  const allSelected = draft.sections.every((section) => section.rows.every((row) => ids.has(row.id)));
  closeSelectionMenus();
  const message = `Выбранные пункты (${ids.size}) будут удалены. ${allSelected
    ? "Останется раздел «Основные проверки» с двумя пустыми строками."
    : "В опустевших разделах останется по одной пустой строке."}`;
  let deletedCount = 0;
  const deleted = await confirmChecklistMutation(candidate => {
    const result = window.QaReportSelection.deleteRows(candidate.sections, ids, createRow,
      () => createSectionForDraft("Основные проверки", 2));
    candidate.sections = result.sections;
    deletedCount = result.count;
  }, message, { title: "Удалить выбранные пункты?", confirmText: "Удалить" });
  if (!deleted) {
    if (selectionMode && elements.confirmModal.hidden) selectionUi.Delete.focus();
    return;
  }
  selectedRowIds.clear();
  updateSelectionUi();
  showToast(`Удалено строк: ${deletedCount}`);
  selectionUi.All.focus();
}

let renderSectionsRevision = 0;

function clearTagColumnHighlight(event) {
  if (!event.target.closest(".qa-tags-column-highlight")) return;
  elements.sections.querySelectorAll(".qa-tags-column-highlight")
    .forEach(cell => cell.classList.remove("qa-tags-column-highlight"));
}

elements.sections.addEventListener("pointermove", clearTagColumnHighlight);
elements.sections.addEventListener("pointerdown", clearTagColumnHighlight);
elements.sections.addEventListener("focusin", clearTagColumnHighlight);

function captureChecklistViewport() {
  const page = document.scrollingElement || document.documentElement;
  return {
    pageLeft: page.scrollLeft,
    pageTop: page.scrollTop,
    sections: new Map([...elements.sections.querySelectorAll(".check-section[data-section-id]")].map(sectionElement => [
      sectionElement.dataset.sectionId,
      sectionElement.querySelector(".table-scroll")?.scrollLeft || 0,
    ])),
  };
}

function restoreChecklistViewport(viewport) {
  const page = document.scrollingElement || document.documentElement;
  for (const [sectionId, scrollLeft] of viewport.sections) {
    const sectionElement = elements.sections.querySelector(`[data-section-id="${CSS.escape(sectionId)}"]`);
    const tableScroll = sectionElement?.querySelector(".table-scroll");
    const headerScroll = sectionElement?.querySelector(".section-header-scroll");
    if (tableScroll) tableScroll.scrollLeft = scrollLeft;
    if (headerScroll) headerScroll.scrollLeft = scrollLeft;
  }
  page.scrollLeft = viewport.pageLeft;
  page.scrollTop = viewport.pageTop;
}

function renderSections() {
  retestHistorySorts.length = 0;
  try {
    retestHistoryOrder = sessionStorage.getItem(retestHistoryOrderKey()) === "oldest" ? "oldest" : "newest";
  } catch {
    retestHistoryOrder = "newest";
  }
  if (reportSelect.trigger && elements.sections.contains(reportSelect.trigger)) reportSelect.close();
  const preserveViewport = selectionDraftId === draft.draftId;
  const viewport = preserveViewport ? captureChecklistViewport() : null;
  const revision = ++renderSectionsRevision;
  if (selectionDraftId !== draft.draftId) {
    reportStatusFilter = null;
    window.QaReportTags.editorScope = window.QaReportTags.scope();
    selectedRowIds.clear();
    selectionDraftId = draft.draftId;
    closeSelectionMenus();
  }
  const rowNumbers = ChecklistNumbering.rowNumbers(draft);
  if (draft.remarks?.length) draft.remarks = window.QaRemarks.normalize(draft.remarks, draft.sections);
  const sectionNumbers = ChecklistNumbering.sectionNumbers(draft);
  elements.sections.innerHTML = "";
  draft.sections.forEach((section, sectionIndex) => {
    if ((reportStatusFilter !== null || window.QaReportTags.active(window.QaReportTags.editorScope)) && !checklistRows(section).length) return;
    const fragment = elements.sectionTemplate.content.cloneNode(true);
    const sectionElement = fragment.querySelector(".check-section");
    sectionElement.dataset.sectionId = section.id;
    sectionElement.draggable = true;
    sectionElement.classList.toggle("collapsed", Boolean(section.collapsed));

    const sectionNumber = fragment.querySelector(".section-number");
    if (draft.sectionNumberingMode === "manual") {
      const input = document.createElement("input");
      input.type = "text"; input.className = "section-number-input"; input.placeholder = "№";
      input.value = sectionNumbers.get(section.id); input.maxLength = 60;
      input.setAttribute("aria-label", `Номер раздела «${section.title}»`);
      input.addEventListener("input", () => {
        section.manualNumber = ChecklistNumbering.normalizeSectionNumber(input.value);
        if (draft.numberingMode === "hierarchical") {
          const numbers = ChecklistNumbering.rowNumbers(draft);
          sectionElement.querySelectorAll("tr[data-row-id]").forEach(row => {
            row.querySelector(".row-number-text").textContent = numbers.get(row.dataset.rowId);
          });
        }
        scheduleSave();
      });
      input.addEventListener("change", () => { flushDraftFromDom(); renderSections(); saveLocalMutationNow(); });
      sectionNumber.replaceWith(input);
    } else sectionNumber.textContent = `${sectionNumbers.get(section.id)}.`;
    const title = fragment.querySelector(".section-title");
    title.value = section.title;
    title.addEventListener("input", () => {
      section.title = title.value;
      scheduleSave();
    });

    if (remarksUI) fragment.querySelector(".section-actions").prepend(remarksUI.badge(window.QaRemarks.refKey("section", section.id)));
    const collapseButton = fragment.querySelector(".collapse-section");
    const sectionContent = fragment.querySelector(".section-content");
    sectionContent.id = `check-section-content-${sectionIndex}`;
    collapseButton.setAttribute("aria-controls", sectionContent.id);
    const updateCollapseButton = () => {
      collapseButton.title = section.collapsed ? "Развернуть раздел" : "Свернуть раздел";
      collapseButton.setAttribute("aria-label", collapseButton.title);
      collapseButton.setAttribute("aria-expanded", String(!section.collapsed));
    };
    updateCollapseButton();
    collapseButton.addEventListener("click", () => {
      section.collapsed = !section.collapsed;
      sectionElement.classList.toggle("collapsed", section.collapsed);
      updateCollapseButton();
      scheduleStickySectionUpdate();
      scheduleSave();
    });
    const moveUpButton = fragment.querySelector(".move-section-up");
    const moveDownButton = fragment.querySelector(".move-section-down");
    moveUpButton.disabled = sectionIndex === 0;
    moveDownButton.disabled = sectionIndex === draft.sections.length - 1;
    moveUpButton.addEventListener("click", () => moveSection(section.id, -1));
    moveDownButton.addEventListener("click", () => moveSection(section.id, 1));
    fragment.querySelector(".delete-section").addEventListener("click", () => deleteSection(section.id));
    fragment.querySelector(".add-row-button").addEventListener("click", () => {
      flushDraftFromDom();
      const currentSection = draft.sections.find((item) => item.id === section.id);
      if (!currentSection) return;
      currentSection.rows.push(createRow(currentSection.columns));
      renderSections();
      saveLocalMutationNow();
    });
    renderTable(fragment, section, rowNumbers);
    enableSectionDragging(sectionElement, section.id);
    elements.sections.append(fragment);
    highlightCodeBlocks(sectionElement);
    enhanceImageControls(sectionElement);
    enhanceFileControls(sectionElement);
  });
  if ((reportStatusFilter !== null || window.QaReportTags.active(window.QaReportTags.editorScope)) && !elements.sections.childElementCount) {
    const empty = document.createElement("p");
    empty.className = "report-filter-empty";
    empty.textContent = "Нет пунктов с выбранными статусами и метками. Измените или сбросьте отбор.";
    elements.sections.append(empty);
  }
  updateReportStatusFilterUi();
  updateTagToolbar();
  updateSelectionUi();
  remarksUI?.sync();
  applyPinnedColumns();
  if (viewport) {
    restoreChecklistViewport(viewport);
    requestAnimationFrame(() => {
      if (revision === renderSectionsRevision) restoreChecklistViewport(viewport);
    });
  }
  scheduleStickySectionUpdate();
}

function renderTable(fragment, section, rowNumbers) {
  const table = fragment.querySelector(".check-table");
  const tableScroll = fragment.querySelector(".table-scroll");
  tableScroll.tabIndex = 0;
  tableScroll.setAttribute("role", "region");
  tableScroll.setAttribute("aria-label", `Таблица раздела «${section.title}»`);
  const headerTable = fragment.querySelector(".section-header-table");
  const headerScroll = fragment.querySelector(".section-header-scroll");
  const bodyColgroup = table.querySelector("colgroup");
  const headerColgroup = headerTable.querySelector("colgroup");
  const header = headerTable.querySelector("thead tr");
  if (selectionMode) {
    bodyColgroup.append(createColumnElement("selection-col", 44));
    headerColgroup.append(createColumnElement("selection-col", 44));
    const cell = document.createElement("th");
    cell.className = "selection-cell";
    const checkbox = createSelectionCheckbox(`Выбрать все строки раздела «${section.title}»`);
    checkbox.dataset.selectionSection = section.id;
    checkbox.addEventListener("change", () => {
      checklistRows(section).forEach((row) => checkbox.checked ? selectedRowIds.add(row.id) : selectedRowIds.delete(row.id));
      updateSelectionUi();
    });
    cell.append(checkbox);
    header.append(cell);
  }
  const numberColumnWidth = Math.max(76, ChecklistNumbering.columnWidth(draft));
  bodyColgroup.append(createColumnElement("number-col", numberColumnWidth));
  headerColgroup.append(createColumnElement("number-col", numberColumnWidth));
  header.append(createNumberHeader(section));

  let totalWidth = Math.max(56, ChecklistNumbering.columnWidth(draft)) + 164 + 40 + (selectionMode ? 44 : 0);
  const retest = window.QaReportRetest;
  const history = section.columns.find(retest.isHistoryColumn);
  section.columns.forEach((column, index) => {
    if (retest.isHistoryColumn(column) || (column.type === "tags" && !window.QaReportTags.editorScope.showTags)) return;
    column.width = Math.max(140, Number(column.width) || 240);
    bodyColgroup.append(createColumnElement("dynamic-col", column.width));
    headerColgroup.append(createColumnElement("dynamic-col", column.width));
    const th = createColumnHeader(section, column, index);
    th.classList.toggle("qa-tags-column-header", column.type === "tags");
    th.dataset.columnId = column.id;
    header.append(th);
    totalWidth += column.width;
  });

  if (history) {
    history.width = Math.max(140, Math.min(1000, Number(history.width) || 420));
    bodyColgroup.append(createColumnElement("retest-history-col", history.width));
    headerColgroup.append(createColumnElement("retest-history-col", history.width));
    header.append(createRetestHistoryHeader(section, history));
    totalWidth += history.width;
  }
  bodyColgroup.append(createColumnElement("status-col"));
  headerColgroup.append(createColumnElement("status-col"));
  header.append(createStatusHeader(section));
  bodyColgroup.append(createColumnElement("actions-col"));
  headerColgroup.append(createColumnElement("actions-col"));
  const actionsHeader = createHeader("");
  actionsHeader.className = "actions-header";
  header.append(actionsHeader);
  table.style.width = `${totalWidth}px`;
  table.style.minWidth = "100%";
  headerTable.style.width = `${totalWidth}px`;
  headerTable.style.minWidth = "100%";

  const tbody = fragment.querySelector("tbody");
  checklistRows(section).forEach((row) => tbody.append(createRowElement(section, row, rowNumbers.get(row.id))));
  tbody.addEventListener("dragover", (event) => {
    if (section.statusSort || !hasDragType(event, "text/row-id")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    updateRowDragAutoScroll(event);
    const rows = [...tbody.querySelectorAll("tr[data-row-id]")];
    if (!rows.length) {
      clearRowDropState();
      tbody.classList.add("row-drop-empty");
      return;
    }
    const lastRow = rows.at(-1);
    if (lastRow && event.clientY > lastRow.getBoundingClientRect().bottom) {
      clearRowDropState();
      lastRow.classList.add("row-drop-after");
    }
  });
  tbody.addEventListener("dragleave", (event) => {
    if (section.statusSort || !hasDragType(event, "text/row-id")) return;
    if (event.relatedTarget && tbody.contains(event.relatedTarget)) return;
    tbody.classList.remove("row-drop-empty");
    clearRowDropState(tbody);
  });
  tbody.addEventListener("drop", (event) => {
    const sourceId = event.dataTransfer.getData("text/row-id");
    if (!sourceId) return;
    const directRow = event.target.closest("tr[data-row-id]");
    if (directRow && tbody.contains(directRow)) return;
    event.preventDefault();
    event.stopPropagation();
    tbody.classList.remove("row-drop-empty");
    moveRowTo(section, sourceId);
    clearRowDragState();
  });
  const revealEditor = (event) => {
    const scroll = event.currentTarget;
    const target = event.target;
    const editor = target.matches(".editable-column-header > input")
      ? target
      : target.isContentEditable && target.closest(".cell-editor");
    if (!editor || editor !== document.activeElement) return;
    // Let the browser place the caret and perform its own focus scrolling first.
    requestAnimationFrame(() => {
      if (editor !== document.activeElement) return;
      const cell = editor.parentElement;
      revealChecklistCell(scroll, cell, scroll === headerScroll ? editor : cell);
      // Native focus can scroll the header before this callback runs.
      if (scroll === headerScroll && tableScroll.scrollLeft !== headerScroll.scrollLeft) {
        tableScroll.scrollLeft = headerScroll.scrollLeft;
      }
    });
  };
  for (const scroll of [tableScroll, headerScroll]) {
    scroll.addEventListener("focusin", revealEditor);
    scroll.addEventListener("click", revealEditor);
  }
  tableScroll.addEventListener("scroll", () => {
    if (headerScroll) headerScroll.scrollLeft = tableScroll.scrollLeft;
    scheduleStickySectionUpdate();
  });
}

function revealChecklistCell(scroll, cell, field) {
  if (scroll.scrollWidth <= scroll.clientWidth) return;
  const row = cell.parentElement;
  const viewportLeft = scroll.getBoundingClientRect().left + scroll.clientLeft;
  const viewportRight = viewportLeft + scroll.clientWidth;
  const left = pinnedColumns.number
    ? Math.max(viewportLeft, row.querySelector(".row-number, .number-header").getBoundingClientRect().right)
    : viewportLeft;
  const rightColumn = row.querySelector(pinnedColumns.status
    ? ".status-cell, .status-header"
    : ".row-actions, .actions-header");
  const right = Math.min(viewportRight, rightColumn.getBoundingClientRect().left);
  if (right <= left) return;

  const width = right - left;
  const cellBounds = cell.getBoundingClientRect();
  const bounds = field !== cell && cellBounds.width > width ? field.getBoundingClientRect() : cellBounds;
  if (bounds.width > width || bounds.left < left) {
    scroll.scrollLeft += bounds.left - left;
  } else if (bounds.right > right) {
    scroll.scrollLeft += bounds.right - right;
  }
}

function createColumnElement(className, width = null) {
  const col = document.createElement("col");
  col.className = className;
  if (width !== null) col.style.width = `${width}px`;
  return col;
}

function getSectionTableWidth(section) {
  return Math.max(56, ChecklistNumbering.columnWidth(draft)) + 164 + 40 + (selectionMode ? 44 : 0) + section.columns.filter(column => column.type !== "tags" || window.QaReportTags.editorScope.showTags).reduce((sum, item) => sum + (Number(item.width) || 240), 0);
}

function positionEditorPopover(trigger, panel, { alignEnd = false, sheet = false, fitBeside = false, dialog } = {}) {
  const margin = 16;
  const gap = 8;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const anchor = trigger.getBoundingClientRect();
  const dialogBounds = dialog?.getBoundingClientRect();
  const viewportTop = sheet ? margin : (dialogBounds?.top ?? editorTopbar.getBoundingClientRect().bottom) + margin;
  const viewportBottom = (dialogBounds?.bottom ?? viewportHeight) - margin;
  const maxHeight = Math.max(0, Math.min(520, viewportBottom - viewportTop));
  const below = anchor.bottom + gap;
  const spaceBelow = viewportBottom - below;
  const spaceAbove = anchor.top - gap - viewportTop;
  const placeAbove = fitBeside && Math.min(panel.scrollHeight + 2, maxHeight) > spaceBelow && spaceAbove > spaceBelow;
  panel.style.maxHeight = `${fitBeside ? Math.max(0, Math.min(maxHeight, placeAbove ? spaceAbove : spaceBelow)) : maxHeight}px`;
  const width = panel.offsetWidth, height = panel.offsetHeight;
  const above = anchor.top - height - gap;
  // Prefer the space below the trigger, then above, then fit over the document.
  const top = sheet ? viewportHeight - height - margin
    : placeAbove || (below + height > viewportBottom && above >= viewportTop) ? above : below;
  const left = sheet ? (viewportWidth - width) / 2 : alignEnd ? anchor.right - width : anchor.left;
  panel.dataset.popupSide = sheet ? "sheet" : top === above ? "above" : "below";
  panel.dataset.popupAlign = alignEnd ? "end" : "start";
  panel.style.left = `${Math.max(margin, Math.min(left, viewportWidth - width - margin))}px`;
  panel.style.top = `${Math.max(viewportTop, Math.min(top, viewportBottom - height))}px`;
}

function updateSelectionMenuLayout() {
  for (const name of ["Status", "Filter", "Move"]) {
    const menu = selectionUi[`${name}Menu`];
    if (!menu.hidden) positionEditorPopover(selectionUi[`${name}Button`], menu, {
      sheet: name === "Filter" && window.matchMedia("(max-width: 600px)").matches,
    });
  }
}

function updateContextPanelLayout() {
  const openPanelId = contextPanels.find(id => !document.getElementById(id).hidden);
  if (!openPanelId) return;
  const panel = document.getElementById(openPanelId);
  const trigger = document.querySelector(`[aria-controls="${openPanelId}"]`);
  positionEditorPopover(trigger, panel, { alignEnd: openPanelId !== "taskDetailsPanel" });
}

function updateStickyOffsets() {
  updatePinnedColumnOffsets();
  const topbar = editorTopbar.getBoundingClientRect();
  const toggleHeight = reportHeaderToggle.offsetHeight;
  const dockTop = Math.ceil(topbar.bottom) + (toggleHeight ? toggleHeight + 4 : 16);
  editorDock.style.setProperty("--report-dock-top", `${dockTop}px`);
  document.documentElement.style.setProperty("--summary-sticky-top", `${dockTop}px`);
  remarksUI?.fitFeed(dockTop);
  const dock = editorDock.getBoundingClientRect();
  if (dock.width) {
    reportHeaderToggle.style.right = `${topbar.right - editorTopbar.clientLeft - dock.right}px`;
  }
  const isStuck = dock.height > 0 && dock.top <= dockTop + 1;
  const inFocusMode = document.body.classList.contains("focus-mode-active");
  // The heading ends where the dock would be in normal flow, even while the dock is stuck.
  const stickyTravel = isStuck ? Math.max(0, dockTop - reportHeaderAreas[0].getBoundingClientRect().bottom) : 0;
  const titleProgress = isStuck && inFocusMode ? 1 : Math.min(1, stickyTravel / 56);
  editorDock.classList.toggle("is-stuck", isStuck);
  editorDock.style.setProperty("--report-context-title-progress", String(titleProgress));
  const sectionClearance = updateIntroQuickVisibility(stickyTravel, inFocusMode);
  const dockBottom = editorDock.getBoundingClientRect().bottom;
  const stickyTop = Math.max(0, dockBottom) + sectionClearance;
  document.documentElement.style.setProperty("--section-sticky-top", `${stickyTop}px`);
  updateSelectionMenuLayout();
  updateContextPanelLayout();
  elements.sections?.querySelectorAll(".section-sticky-block").forEach((stickyBlock) => {
    const rect = stickyBlock.getBoundingClientRect();
    const isPushedOut = rect.top < stickyTop - 1;
    const isStuck = !isPushedOut && rect.top <= stickyTop + 1;
    stickyBlock.classList.toggle("is-pushed-out", isPushedOut);
    stickyBlock.classList.toggle("is-stuck", isStuck);
  });
}

function updateStickySection() {
  stickyUpdateFrame = 0;
  updateStickyOffsets();
  reportSelect.layout();
}

function scheduleStickySectionUpdate() {
  if (stickyUpdateFrame) return;
  stickyUpdateFrame = requestAnimationFrame(updateStickySection);
}

function createHeader(content, html = false) {
  const th = document.createElement("th");
  if (html) th.innerHTML = content;
  else th.textContent = content;
  return th;
}

function retestHistoryOrderKey() {
  return "qa-report:editor-history-order:" + draft.reportId;
}

function reverseRetestHistory(timeline) {
  const rounds = [...timeline.querySelectorAll(":scope > .retest-round")].reverse();
  for (const round of rounds) {
    round.append(...[...round.querySelectorAll(":scope > .retest-event")].reverse());
    timeline.append(round);
  }
}

function createRetestHistoryHeader(section, column) {
  const label = window.QaReportRetest.historyLabel;
  const header = createHeader("");
  header.scope = "col";
  header.className = "retest-history-header";
  header.dataset.columnId = column.id;
  const heading = document.createElement("div");
  heading.className = "retest-history-heading";
  const title = document.createElement("span");
  title.textContent = label;
  const select = document.createElement("select");
  select.add(new Option("Новые сверху", "newest"));
  select.add(new Option("Новые снизу", "oldest"));
  select.value = retestHistoryOrder;
  heading.append(createUiIcon("history"), title, select);
  header.append(heading);
  const { trigger, sync } = reportSelect.enhance(select, {
    variant: "retest-history-sort",
    minWidth: 185,
    syncTrigger(button) {
      button.title = `Сортировка истории проверки. ${select.selectedOptions[0].label}`;
      button.setAttribute("aria-label", button.title);
      button.dataset.order = select.value;
    },
  });
  trigger.append(createUiIcon("history-sort"));
  retestHistorySorts.push(() => {
    select.value = retestHistoryOrder;
    sync();
  });
  select.addEventListener("change", () => {
    if (select.value === retestHistoryOrder) return;
    retestHistoryOrder = select.value;
    try { sessionStorage.setItem(retestHistoryOrderKey(), retestHistoryOrder); } catch {}
    retestHistorySorts.forEach(update => update());
    elements.sections.querySelectorAll(".retest-history-cell > .retest-timeline").forEach(reverseRetestHistory);
  });

  const resizer = window.QaReportView.createColumnResizer(header, width => {
    const next = Math.max(140, Math.min(1000, Math.round(width)));
    if (next === column.width) return;
    column.width = next;
    updateSectionColumnLayout(header.closest(".check-section"), header.cellIndex, next, getSectionTableWidth(section));
    scheduleSave({ collect: false });
  }, { label });
  resizer.classList.add("column-resizer");
  return header;
}

function hasDragType(event, type) {
  return [...(event.dataTransfer?.types || [])].includes(type);
}

function clearColumnDragState() {
  document
    .querySelectorAll(
      ".column-dragging, .column-drop-before, .column-drop-after, .column-drop-target",
    )
    .forEach((item) =>
      item.classList.remove(
        "column-dragging",
        "column-drop-before",
        "column-drop-after",
        "column-drop-target",
      ),
    );
}

function setColumnDropTarget(sectionElement, columnIndex, placeAfter) {
  sectionElement
    ?.querySelectorAll(".column-drop-before, .column-drop-after, .column-drop-target")
    .forEach((item) =>
      item.classList.remove("column-drop-before", "column-drop-after", "column-drop-target"),
    );
  sectionElement?.querySelectorAll(`tr > *:nth-child(${columnIndex + 1})`).forEach((cell) => {
    cell.classList.add("column-drop-target");
    cell.classList.toggle("column-drop-before", !placeAfter);
    cell.classList.toggle("column-drop-after", placeAfter);
  });
}

function createColumnHeader(section, column, index) {
  const th = document.createElement("th");
  th.className = "editable-column-header";
  const dragHandle = document.createElement("span");
  dragHandle.className = "column-drag-handle";
  dragHandle.textContent = "⋮⋮";
  dragHandle.title = "Перетащить столбец";
  dragHandle.draggable = true;
  dragHandle.addEventListener("dragstart", (event) => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/column-id", column.id);
    const sectionElement = th.closest(".check-section");
    sectionElement?.querySelectorAll(`th[data-column-id="${column.id}"], td[data-column-id="${column.id}"]`).forEach((cell) => {
      cell.classList.add("column-dragging");
    });
    const ghost = document.createElement("div");
    ghost.className = "column-drag-ghost";
    ghost.textContent = column.title || "Столбец";
    document.body.append(ghost);
    event.dataTransfer.setDragImage(ghost, 24, 20);
    requestAnimationFrame(() => ghost.remove());
  });
  dragHandle.addEventListener("dragend", () => {
    clearColumnDragState();
  });
  th.addEventListener("dragover", (event) => {
    if (!hasDragType(event, "text/column-id")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = th.getBoundingClientRect();
    const placeAfter = event.clientX > rect.left + rect.width / 2;
    const sectionElement = th.closest(".check-section");
    const cellIndex = [...th.parentElement.children].indexOf(th);
    setColumnDropTarget(sectionElement, cellIndex, placeAfter);
  });
  th.addEventListener("dragleave", () => {
    th.classList.remove("column-drop-before", "column-drop-after", "column-drop-target");
  });
  th.addEventListener("drop", (event) => {
    const sourceId = event.dataTransfer.getData("text/column-id");
    if (!sourceId) return;
    event.preventDefault();
    event.stopPropagation();
    clearColumnDragState();
    const rect = th.getBoundingClientRect();
    moveColumnTo(section, sourceId, column.id, event.clientX > rect.left + rect.width / 2);
  });
  const input = document.createElement("input");
  input.value = column.title;
  input.setAttribute("aria-label", `Название столбца ${column.title}`);
  input.addEventListener("input", () => {
    column.title = input.value;
    input.setAttribute("aria-label", `Название столбца ${input.value || "Без названия"}`);
    scheduleSave();
  });
  const menuButton = document.createElement("button");
  menuButton.type = "button";
  menuButton.className = "column-menu-button";
  menuButton.textContent = "•••";
  menuButton.title = "Действия со столбцом";
  menuButton.setAttribute("aria-label", menuButton.title);
  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const items = [
      { label: "Вставить столбец слева", icon: "column-insert-left", action: () => insertColumn(section, index) },
      { label: "Вставить столбец справа", icon: "column-insert-right", action: () => insertColumn(section, index + 1) },
    ];
    if (index > 0) {
      items.push({ label: "Переместить влево", icon: "arrow-left", action: () => moveColumn(section, column.id, -1) });
    }
    if (index < section.columns.length - 1) {
      items.push({ label: "Переместить вправо", icon: "arrow-right", action: () => moveColumn(section, column.id, 1) });
    }
    items.push({
      label: "Очистить столбец",
      icon: "broom",
      danger: true,
      action: () => clearSectionColumn(section.id, column.id),
    });
    items.push({
      label: "Удалить столбец",
      icon: "trash",
      danger: true,
      action: () => deleteColumn(section, column.id),
    });
    showFloatingMenu(menuButton, items);
  });
  th.append(dragHandle, input, menuButton);
  const resizer = document.createElement("span");
  resizer.className = "column-resizer";
  resizer.title = "Изменить ширину столбца";
  resizer.addEventListener("pointerdown", (event) => startColumnResize(event, section, column));
  th.append(resizer);
  return th;
}

function startColumnResize(event, section, column) {
  event.preventDefault();
  event.stopPropagation();
  const startX = event.clientX;
  const startWidth = Math.max(140, Number(column.width) || 240);
  const onMove = (moveEvent) => {
    column.width = Math.max(140, Math.min(1000, startWidth + moveEvent.clientX - startX));
    const sectionElement = elements.sections.querySelector(`[data-section-id="${section.id}"]`);
    const col = sectionElement?.querySelector(`th[data-column-id="${column.id}"]`);
    if (!col) return;
    const colIndex = [...col.parentElement.children].indexOf(col);
    const total = getSectionTableWidth(section);
    updateSectionColumnLayout(sectionElement, colIndex, column.width, total);
  };
  const onUp = () => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    scheduleSave();
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
}

function updateSectionColumnLayout(sectionElement, columnIndex, columnWidth, tableWidth) {
  sectionElement.querySelectorAll("colgroup").forEach((colgroup) => {
    const colElement = colgroup.children[columnIndex];
    if (colElement) colElement.style.width = `${columnWidth}px`;
  });
  sectionElement.querySelectorAll(".check-table, .section-header-table").forEach((table) => {
    table.style.width = `${tableWidth}px`;
  });
}

function createEditorColumnPin(column) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "editor-column-pin";
  button.dataset.pinColumn = column;
  button.append(createUiIcon("pin"));
  button.addEventListener("click", event => {
    event.stopPropagation();
    flushDraftFromDom();
    draft.pinnedColumns = { ...pinnedColumns, [column]: !pinnedColumns[column] };
    applyPinnedColumns();
    saveLocalMutationNow();
  });
  return button;
}

function createNumberingPreview(columns, icon) {
  const preview = document.createElement("span");
  preview.className = "numbering-preview";
  preview.setAttribute("aria-hidden", "true");
  for (const numbers of columns) {
    const column = document.createElement("span");
    column.textContent = numbers.join("\n");
    preview.append(column);
  }
  if (icon) preview.append(createUiIcon(icon));
  return preview;
}

function createNumberHeader(section) {
  const header = createHeader("");
  header.className = "number-header";
  const controls = document.createElement("div");
  controls.className = "number-header-controls";
  const picker = document.createElement("button");
  picker.type = "button";
  picker.className = "numbering-mode-picker";
  picker.setAttribute("aria-label", "Нумерация пунктов");
  picker.setAttribute("aria-haspopup", "menu");
  picker.setAttribute("aria-expanded", "false");
  const options = [
    ["section", "С начала раздела", [[1, 2], [1, 2]]],
    ["continuous", "Сквозная", [[1, 2], [3, 4]]],
    ["hierarchical", "Раздел.пункт", [["1.1", "1.2"]]],
    ["manual", "Вручную", [[7]], "pencil"],
  ];
  const mode = ChecklistNumbering.normalizeMode(draft.numberingMode);
  picker.dataset.numberingMode = mode;
  picker.title = `Нумерация пунктов: ${options.find(([value]) => value === mode)[1]}`;
  const label = document.createElement("span");
  label.textContent = "№";
  const chevron = createUiIcon("chevron-down");
  chevron.classList.add("ui-select-chevron");
  picker.append(label, chevron);
  picker.addEventListener("mousedown", event => {
    // Keep focus in the open menu until the trigger's click toggles it closed.
    if (event.button === 0 && floatingMenu?.numberingTrigger === picker) event.preventDefault();
  });
  picker.addEventListener("click", event => {
    event.stopPropagation();
    if (floatingMenu?.numberingTrigger === picker) {
      closeFloatingMenu();
      picker.focus({ preventScroll: true });
      return;
    }
    showFloatingMenu(picker, options.map(([value, text, columns, icon]) => ({
      label: text,
      leading: createNumberingPreview(columns, icon),
      trailingIcon: "check",
      action() {
        if (value !== draft.numberingMode) {
          flushDraftFromDom();
          ChecklistNumbering.setMode(draft, value);
          renderSections();
          saveLocalMutationNow();
        }
        elements.sections.querySelector(`[data-section-id="${CSS.escape(section.id)}"] .numbering-mode-picker`)?.focus({ preventScroll: true });
      },
    })), "numbering-menu");
    const menu = floatingMenu;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Нумерация пунктов");
    menu.numberingTrigger = picker;
    picker.setAttribute("aria-expanded", "true");
    const buttons = [...menu.querySelectorAll("button")];
    buttons.forEach((button, index) => {
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", String(options[index][0] === mode));
    });
    menu.addEventListener("keydown", keyEvent => {
      const index = buttons.indexOf(document.activeElement);
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(keyEvent.key)) {
        keyEvent.preventDefault(); keyEvent.stopPropagation();
        const next = keyEvent.key === "Home" ? 0 : keyEvent.key === "End" ? buttons.length - 1
          : (index + (keyEvent.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      } else if (keyEvent.key === "Escape") {
        keyEvent.preventDefault(); keyEvent.stopPropagation(); closeFloatingMenu(); picker.focus({ preventScroll: true });
      }
    });
    menu.addEventListener("focusout", () => requestAnimationFrame(() => {
      if (floatingMenu === menu && !menu.contains(document.activeElement)) closeFloatingMenu();
    }));
    buttons[options.findIndex(([value]) => value === mode)].focus({ preventScroll: true });
  });
  controls.append(createEditorColumnPin("number"), picker);
  header.append(controls);
  return header;
}

function createStatusHeader(section) {
  const th = document.createElement("th");
  th.className = "status-header";
  const label = document.createElement("span");
  label.innerHTML = 'Статус <span class="required">*</span>' + (section.statusSort ? ' ↓' : '');
  const menuButton = document.createElement("button");
  menuButton.type = "button";
  menuButton.className = "column-menu-button";
  menuButton.textContent = "•••";
  menuButton.title = "Действия рядом со статусом";
  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    showFloatingMenu(menuButton, [
      { label: section.statusSort ? "Вернуть исходный порядок" : "Сортировать по статусу", icon: section.statusSort ? "undo" : "arrow-down", action: () => toggleStatusSort(section.id) },
      {
        label: "Вставить столбец слева",
        icon: "column-insert-left",
        action: () => insertColumn(section, section.columns.length),
      },
      {
        label: "Очистить столбец",
        icon: "broom",
        danger: true,
        action: () => clearSectionColumn(section.id),
      },
    ]);
  });
  th.addEventListener("contextmenu", event => { event.preventDefault(); menuButton.click(); });
  th.append(createEditorColumnPin("status"), label, menuButton);
  return th;
}

function createRowElement(section, row, number) {
  const tr = document.createElement("tr");
  tr.dataset.rowId = row.id;
  if (selectionMode) {
    const cell = document.createElement("td");
    cell.className = "selection-cell";
    const checkbox = createSelectionCheckbox(`Выбрать строку ${number.replace(/\.$/, "")} раздела «${section.title}»`);
    checkbox.dataset.selectionRow = row.id;
    checkbox.addEventListener("change", () => {
      checkbox.checked ? selectedRowIds.add(row.id) : selectedRowIds.delete(row.id);
      updateSelectionUi();
    });
    cell.append(checkbox);
    tr.append(cell);
  }

  const numberCell = document.createElement("td");
  numberCell.className = "row-number";
  const rowDragHandle = document.createElement("span");
  rowDragHandle.className = "row-drag-handle";
  rowDragHandle.textContent = "⋮⋮";
  rowDragHandle.title = "Перетащить строку";
  rowDragHandle.draggable = !section.statusSort;
  rowDragHandle.hidden = Boolean(section.statusSort);
  const manual = draft.numberingMode === "manual";
  const rowNumber = document.createElement(manual ? "input" : "span");
  rowNumber.className = manual ? "row-number-text row-number-input" : "row-number-text";
  if (manual) {
    rowNumber.type = "text";
    rowNumber.value = number;
    rowNumber.placeholder = "№";
    rowNumber.setAttribute("aria-label", `Номер пункта в разделе «${section.title}»`);
    rowNumber.addEventListener("input", () => {
      row.manualNumber = ChecklistNumbering.normalizeNumber(rowNumber.value);
      scheduleSave();
    });
    rowNumber.addEventListener("change", () => {
      saveLocalMutationNow();
    });
  } else rowNumber.textContent = number;
  numberCell.append(rowDragHandle, rowNumber);
  tr.append(numberCell);

  section.columns.forEach((column) => {
    if (window.QaReportRetest.isHistoryColumn(column) || (column.type === "tags" && !window.QaReportTags.editorScope.showTags)) return;
    const td = document.createElement("td");
    td.className = "editor-cell";
    td.dataset.columnId = column.id;
    td.addEventListener("dragover", (event) => {
      if (!hasDragType(event, "text/column-id")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const rect = td.getBoundingClientRect();
      const sectionElement = tr.closest(".check-section");
      setColumnDropTarget(sectionElement, [...tr.children].indexOf(td), event.clientX > rect.left + rect.width / 2);
    });
    td.addEventListener("drop", (event) => {
      const sourceId = event.dataTransfer.getData("text/column-id");
      if (!sourceId) return;
      event.preventDefault();
      event.stopPropagation();
      clearColumnDragState();
      const rect = td.getBoundingClientRect();
      moveColumnTo(section, sourceId, column.id, event.clientX > rect.left + rect.width / 2);
    });
    if (window.QaReportTags.isColumn(column)) {
      td.classList.add("qa-tags-column");
      const reportId = draft.draftId;
      const resolveAnchor = () => draft.draftId === reportId
        ? elements.sections.querySelector(`[data-section-id="${CSS.escape(section.id)}"] [data-row-id="${CSS.escape(row.id)}"] [data-column-id="${CSS.escape(column.id)}"] .qa-tags-cell`)
        : null;
      td.append(window.QaReportTags.cell(row.cells[column.id], {
        ...tagEditorOptions(),
        resolveAnchor,
        change(values) {
          if (draft.draftId !== reportId) return;
          flushDraftFromDom();
          const current = draft.sections.find(item => item.id === section.id)?.rows.find(item => item.id === row.id);
          if (!current) return;
          current.cells[column.id] = window.QaReportTags.html(values);
          scheduleSave();
          renderSummary();
        },
        close() {
          renderSections();
          renderSummary();
        },
      }));
      tr.append(td); return;
    }
    const editor = document.createElement("div");
    editor.className = "cell-editor";
    editor.contentEditable = "true";
    editor.dataset.columnId = column.id;
    editor.dataset.placeholder = column.title || "Введите значение";
    editor.innerHTML = row.cells[column.id] || "";
    editor.querySelectorAll("figcaption").forEach((caption) => caption.remove());
    row.cells[column.id] = editor.innerHTML;
    editor.addEventListener("input", () => {
      updateCellFromEditor(section.id, row.id, column.id, editor);
    });
    td.append(editor);
    tr.append(td);
  });

  const history = section.columns.find(window.QaReportRetest.isHistoryColumn);
  if (history) {
    const cell = document.createElement("td");
    cell.className = "retest-history-cell";
    cell.dataset.columnId = history.id;
    const timeline = document.createElement("div");
    timeline.className = "retest-timeline";
    timeline.innerHTML = row.cells[history.id] || "";
    if (retestHistoryOrder === "newest") reverseRetestHistory(timeline);
    cell.append(timeline);
    tr.append(cell);
  }

  const statusCell = document.createElement("td");
  statusCell.className = "status-cell";
  const statusSelect = createStatusSelect(row.status);
  const statusControl = document.createElement("span");
  statusControl.className = "status-select-control";
  statusControl.append(statusSelect);
  const { trigger: statusTrigger } = enhanceReportSelect(statusSelect);
  const carriedStatus = row.status === "НЕ ПРОВЕРЕНО" && Object.hasOwn(STATUS_META, row.runStatus?.value) ? row.runStatus : null;
  let carriedButton;
  if (carriedStatus) {
    carriedButton = document.createElement("button");
    carriedButton.className = "checklist-run-status-hint";
    carriedButton.type = "button";
    const source = document.createElement("small");
    source.textContent = carriedStatus.label;
    carriedButton.append(`Подтвердить ${carriedStatus.value}`, source);
    carriedButton.setAttribute("aria-label", `Подтвердить ${carriedStatus.value} из ${carriedStatus.label}`);
    carriedButton.addEventListener("click", () => {
      statusTrigger.focus({ preventScroll: true });
      statusSelect.value = carriedStatus.value;
      statusSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    statusControl.append(carriedButton);
  }
  statusSelect.addEventListener("change", () => {
    if (carriedButton) {
      const current = draft.sections.find(item => item.id === section.id)?.rows.find(item => item.id === row.id);
      if (current) delete current.runStatus;
      delete row.runStatus;
      carriedButton.remove();
    }
    row.status = statusSelect.value;
    statusSelect.title = row.status;
    setStatusClass(statusSelect, row.status);
    if (section.statusSort || reportStatusFilter !== null) {
      const restoreFocus = document.activeElement === statusTrigger;
      flushDraftFromDom(); renderSections(); renderSummary(); saveLocalMutationNow();
      if (restoreFocus) {
        const next = elements.sections.querySelector(`tr[data-row-id="${CSS.escape(row.id)}"] .status-select-trigger`);
        (next || selectionUi.FilterButton).focus({ preventScroll: true });
      }
      return;
    }
    // The captured row may predate autosave. scheduleSave synchronizes the current draft.
    scheduleSave();
    renderSummary();
  });
  statusCell.append(statusControl);
  tr.append(statusCell);

  const actions = document.createElement("td");
  actions.className = "row-actions";
  const menuButton = document.createElement("button");
  menuButton.className = "row-menu-button";
  menuButton.type = "button";
  menuButton.title = "Действия со строкой";
  menuButton.textContent = "•••";
  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    showFloatingMenu(menuButton, [
      ...(draft.checklistRun?.sourceId ? [{
        label: "Сравнить с предыдущим прогоном", icon: "history", action: () => compareChecklistRunPoint(section, row),
      }] : []),
      { label: "Добавить замечание", icon: "comment", action: () => remarksUI.open(menuButton, window.QaRemarks.refKey("row", row.id)) },
      { label: row.pendingBug ? "Проверить создание бага" : row.bugs?.some(b => b.attachmentsPending || b.evidencePending) ? "Завершить создание бага" : "Завести баг-репорт", icon: "bug", action: () => window.QaReportBugUI.open(section.id, row.id, menuButton) },
      { label: "Метки пункта", icon: "tag", action: () => {
        flushDraftFromDom();
        const current = draft.sections.find(item => item.id === section.id);
        if (!current?.rows.some(item => item.id === row.id)) return;
        showTagColumns();
        const column = current.columns.find(window.QaReportTags.isColumn);
        const cell = elements.sections.querySelector(`[data-row-id="${CSS.escape(row.id)}"] [data-column-id="${CSS.escape(column.id)}"] .qa-tags-cell`);
        if (cell) {
          cell.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          cell.click();
        }
      } },
      { label: "Добавить строку выше", icon: "row-insert-above", disabled: Boolean(section.statusSort), action: () => applyRowAction(section, row.id, "insert-above") },
      { label: "Добавить строку ниже", icon: "row-insert-below", disabled: Boolean(section.statusSort), action: () => applyRowAction(section, row.id, "insert-below") },
      { label: "Дублировать", icon: "copy", action: () => applyRowAction(section, row.id, "duplicate") },
      { label: "Новый раздел отсюда", icon: "section-split", disabled: Boolean(section.statusSort), action: () => applyRowAction(section, row.id, "split") },
      { label: "Поднять выше", icon: "arrow-up", disabled: Boolean(section.statusSort), action: () => applyRowAction(section, row.id, "move-up") },
      { label: "Опустить ниже", icon: "arrow-down", disabled: Boolean(section.statusSort), action: () => applyRowAction(section, row.id, "move-down") },
      {
        label: "Удалить",
        icon: "trash",
        danger: true,
        action: () => applyRowAction(section, row.id, "delete"),
      },
    ]);
  });
  actions.append(menuButton);
  if (remarksUI) actions.append(remarksUI.badge(window.QaRemarks.refKey("row", row.id)));
  tr.append(actions);
  rowDragHandle.addEventListener("dragstart", (event) => {
    if (section.statusSort) { event.preventDefault(); return; }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/row-id", row.id);
    tr.classList.add("row-dragging");
  });
  rowDragHandle.addEventListener("dragend", clearRowDragState);
  tr.addEventListener("dragover", (event) => {
    if (section.statusSort || !hasDragType(event, "text/row-id")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    updateRowDragAutoScroll(event);
    const rect = tr.getBoundingClientRect();
    const placeAfter = event.clientY > rect.top + rect.height / 2;
    clearRowDropState();
    tr.classList.add(placeAfter ? "row-drop-after" : "row-drop-before");
  });
  tr.addEventListener("dragleave", (event) => {
    if (section.statusSort || !hasDragType(event, "text/row-id")) return;
    if (event.relatedTarget && tr.contains(event.relatedTarget)) return;
    tr.classList.remove("row-drop-before", "row-drop-after");
  });
  tr.addEventListener("drop", (event) => {
    const sourceId = event.dataTransfer.getData("text/row-id");
    if (!sourceId) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = tr.getBoundingClientRect();
    moveRowTo(section, sourceId, row.id, event.clientY > rect.top + rect.height / 2);
    clearRowDragState();
  });
  return tr;
}

function updateCellFromEditor(sectionId, rowId, columnId, editor) {
  // Autosave replaces draft objects. Resolve IDs instead of mutating a captured row.
  const section = draft.sections.find((item) => item.id === sectionId);
  const row = section?.rows.find((item) => item.id === rowId);
  if (!row || !section.columns.some((column) => column.id === columnId)) return;
  const hadContent = hasRowContent(row);
  row.cells[columnId] = cleanEditorHtml(editor);
  scheduleSave({ collect: false });
  if (hadContent !== hasRowContent(row)) renderSummary();
}

function createStatusSelect(value) {
  const select = document.createElement("select");
  select.className = "status-select";
  select.setAttribute("aria-label", "Статус проверки");
  Object.keys(STATUS_META).forEach((status) => {
    const option = document.createElement("option");
    option.value = status;
    option.textContent = status;
    select.append(option);
  });
  select.value = value;
  select.title = value;
  setStatusClass(select, value);
  return select;
}

function insertColumn(section, index) {
  flushDraftFromDom();
  const currentSection = draft.sections.find((item) => item.id === section.id);
  if (!currentSection) return;
  const column = { id: `column-${crypto.randomUUID()}`, title: "Новый столбец" };
  const insertionIndex = Math.max(0, Math.min(index, currentSection.columns.length));
  currentSection.columns.splice(insertionIndex, 0, column);
  currentSection.rows.forEach((row) => (row.cells[column.id] = ""));
  closeFloatingMenu();
  renderSections();
  saveLocalMutationNow();
  const target = elements.sections.querySelector(
    `[data-section-id="${currentSection.id}"] th[data-column-id="${column.id}"] input`,
  );
  target?.select();
}

function moveColumn(section, columnId, offset) {
  flushDraftFromDom();
  const currentSection = draft.sections.find((item) => item.id === section.id);
  if (!currentSection) return;
  const index = currentSection.columns.findIndex((column) => column.id === columnId);
  const targetIndex = index + offset;
  if (index < 0 || targetIndex < 0 || targetIndex >= currentSection.columns.length) return;
  const [column] = currentSection.columns.splice(index, 1);
  currentSection.columns.splice(targetIndex, 0, column);
  closeFloatingMenu();
  renderSections();
  saveLocalMutationNow();
}

function moveColumnTo(section, sourceId, targetId, placeAfter = false) {
  flushDraftFromDom();
  const currentSection = draft.sections.find((item) => item.id === section.id);
  if (!currentSection) return;
  const sourceIndex = currentSection.columns.findIndex((column) => column.id === sourceId);
  const targetIndex = currentSection.columns.findIndex((column) => column.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return;
  let insertionIndex = targetIndex + (placeAfter ? 1 : 0);
  if (sourceIndex < insertionIndex) insertionIndex -= 1;
  if (sourceIndex === insertionIndex) return;
  const [column] = currentSection.columns.splice(sourceIndex, 1);
  currentSection.columns.splice(insertionIndex, 0, column);
  renderSections();
  saveLocalMutationNow();
}

function clearRowDropState(root = document) {
  root
    .querySelectorAll?.(".row-drop-before, .row-drop-after")
    .forEach((item) => item.classList.remove("row-drop-before", "row-drop-after"));
}

function updateRowDragAutoScroll(event) {
  const scrollElement = document.scrollingElement || document.documentElement;
  const threshold = 96;
  const maxSpeed = 18;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  let speed = 0;
  if (event.clientY < threshold) {
    speed = -Math.round(((threshold - event.clientY) / threshold) * maxSpeed);
  } else if (viewportHeight - event.clientY < threshold) {
    speed = Math.round(((threshold - (viewportHeight - event.clientY)) / threshold) * maxSpeed);
  }

  if (!speed) {
    if (rowDragAutoScroll) {
      cancelAnimationFrame(rowDragAutoScroll.frame);
      rowDragAutoScroll = null;
    }
    return;
  }

  if (rowDragAutoScroll) {
    rowDragAutoScroll.speed = speed;
    return;
  }

  rowDragAutoScroll = { speed, frame: 0 };
  const tick = () => {
    if (!rowDragAutoScroll) return;
    scrollElement.scrollTop += rowDragAutoScroll.speed;
    rowDragAutoScroll.frame = requestAnimationFrame(tick);
  };
  rowDragAutoScroll.frame = requestAnimationFrame(tick);
}

function stopRowDragAutoScroll() {
  if (!rowDragAutoScroll) return;
  cancelAnimationFrame(rowDragAutoScroll.frame);
  rowDragAutoScroll = null;
}

function clearRowDragState() {
  stopRowDragAutoScroll();
  document.querySelectorAll(".row-dragging").forEach((item) => item.classList.remove("row-dragging"));
  document.querySelectorAll(".row-drop-empty").forEach((item) => item.classList.remove("row-drop-empty"));
  clearRowDropState();
}

function normalizeColumnTitle(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function adaptRowCellsForSection(row, sourceSection, targetSection) {
  if (sourceSection.id === targetSection.id) return row;
  const sourceTags = sourceSection.columns.find(column => column.type === "tags");
  if (sourceTags && !targetSection.columns.some(column => column.type === "tags")) {
    const column = { ...sourceTags, id: crypto.randomUUID() };
    targetSection.columns.push(column);
    targetSection.rows.forEach(item => { item.cells[column.id] = ""; });
  }
  const sourceColumnsByTitle = new Map(
    sourceSection.columns.map((column) => [normalizeColumnTitle(column.title), column]),
  );
  const usedSourceIds = new Set();
  const mappedCells = {};
  targetSection.columns.forEach((targetColumn, index) => {
    let sourceColumn = sourceSection.columns.find((column) => (column.type === "tags") === (targetColumn.type === "tags") && (column.id === targetColumn.id || (column.type === "tags" && targetColumn.type === "tags")));
    if (!sourceColumn) {
      sourceColumn = sourceColumnsByTitle.get(normalizeColumnTitle(targetColumn.title));
      if ((sourceColumn?.type === "tags") !== (targetColumn.type === "tags")) sourceColumn = null;
    }
    if (!sourceColumn || usedSourceIds.has(sourceColumn.id)) {
      sourceColumn = sourceSection.columns[index];
      if ((sourceColumn?.type === "tags") !== (targetColumn.type === "tags")) sourceColumn = null;
    }
    if (sourceColumn) usedSourceIds.add(sourceColumn.id);
    mappedCells[targetColumn.id] = sourceColumn ? row.cells[sourceColumn.id] || "" : "";
  });
  row.cells = mappedCells;
  return row;
}

function moveRowTo(targetSectionRef, sourceId, targetId, placeAfter = false) {
  if (!window.QaReportTable.canMove(draft.sections, new Set([sourceId]), targetSectionRef.id)) return;
  flushDraftFromDom();
  const targetSection = draft.sections.find((item) => item.id === targetSectionRef.id);
  const sourceSection = draft.sections.find((item) => item.rows.some((row) => row.id === sourceId));
  if (!targetSection || !sourceSection) return;
  const sourceIndex = sourceSection.rows.findIndex((row) => row.id === sourceId);
  const targetIndex = targetId == null ? targetSection.rows.length
    : targetSection.rows.findIndex((row) => row.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return;
  let insertionIndex = targetIndex + (placeAfter ? 1 : 0);
  if (sourceSection.id === targetSection.id) {
    if (sourceIndex < insertionIndex) insertionIndex -= 1;
    if (sourceIndex === insertionIndex) return;
  }
  moveChecklistRow(sourceSection, sourceIndex, targetSection, insertionIndex);
}

function moveChecklistRow(sourceSection, sourceIndex, targetSection, insertionIndex) {
  const [row] = sourceSection.rows.splice(sourceIndex, 1);
  adaptRowCellsForSection(row, sourceSection, targetSection);
  targetSection.rows.splice(insertionIndex, 0, row);
  const movedPoints = [publishedPointId(sourceSection.id, row.id)];
  if (guardPublishedEdit(draft, null, movedPoints)) return;
  renderSections();
  renderSummary();
  saveLocalMutationNow();
}

function clearSectionColumn(sectionId, columnId = null) {
  flushDraftFromDom();
  const index = draft.sections.findIndex((section) => section.id === sectionId);
  const section = draft.sections[index];
  const isStatus = columnId === null;
  const column = section?.columns.find((item) => item.id === columnId);
  if (!section || (!isStatus && !column)) return;
  if (!section.rows.some((row) => isStatus ? row.status !== "НЕ ПРОВЕРЕНО" || row.runStatus : Boolean(row.cells[columnId]))) return;
  const message = isStatus
    ? "Во всех пунктах этого раздела статус изменится на «НЕ ПРОВЕРЕНО»."
    : `Все данные в столбце «${column.title || "Без названия"}» этого раздела будут очищены, включая вложения.`;
  return confirmChecklistMutation(({ sections }) => {
    for (const row of sections[index].rows) {
      if (isStatus) {
        row.status = "НЕ ПРОВЕРЕНО";
        delete row.runStatus;
      } else row.cells[columnId] = "";
    }
  }, message, { title: "Очистить столбец?", confirmText: "Очистить" });
}

function deleteColumn(section, columnId) {
  flushDraftFromDom();
  const index = draft.sections.findIndex((item) => item.id === section.id);
  const column = draft.sections[index]?.columns.find((item) => item.id === columnId);
  if (!column) return;
  return confirmChecklistMutation(({ sections }) => {
    const target = sections[index];
    target.columns = target.columns.filter((item) => item.id !== columnId);
    target.rows.forEach((row) => delete row.cells[columnId]);
  }, `Столбец «${column.title || "Без названия"}» будет удалён из раздела вместе с данными и вложениями.`, {
    title: "Удалить столбец?", confirmText: "Удалить",
  });
}

function splitSectionAtRow(section, rowIndex) {
  if (draft.sections.find(item => item.id === section.id)?.statusSort) return;
  flushDraftFromDom();
  const currentSection = draft.sections.find((item) => item.id === section.id);
  if (!currentSection) return;
  if (rowIndex <= 0) {
    showToast("Выберите строку ниже первой");
    return;
  }
  const sectionIndex = draft.sections.findIndex((item) => item.id === currentSection.id);
  const movedRows = currentSection.rows.splice(rowIndex);
  const newSection = {
    id: crypto.randomUUID(),
    title: `${currentSection.title} — продолжение`,
    collapsed: false,
    columns: clone(currentSection.columns),
    rows: movedRows,
  };
  draft.sections.splice(sectionIndex + 1, 0, newSection);
  renderSections();
  renderSummary();
  saveLocalMutationNow();
}

function applyRowAction(section, rowId, action) {
  flushDraftFromDom();
  const currentSection = draft.sections.find((item) => item.id === section.id);
  if (!currentSection) return;
  if (currentSection.statusSort && ["insert-above", "insert-below", "split", "move-up", "move-down"].includes(action)) return;
  const index = currentSection.rows.findIndex((row) => row.id === rowId);
  if (index < 0) return;
  if (action === "insert-above") {
    currentSection.rows.splice(index, 0, createRow(currentSection.columns));
  } else if (action === "insert-below") {
    currentSection.rows.splice(index + 1, 0, createRow(currentSection.columns));
  } else if (action === "duplicate") {
    currentSection.rows.splice(currentSection.statusSort ? currentSection.rows.length : index + 1, 0, { ...clone(currentSection.rows[index]), id: crypto.randomUUID(), ...(draft.numberingMode === "manual" ? { manualNumber: "" } : {}) });
  } else if (action === "split") {
    splitSectionAtRow(currentSection, index);
    return;
  } else if (action === "move-up" || action === "move-down") {
    const target = index + (action === "move-up" ? -1 : 1);
    if (currentSection.rows[target]) moveChecklistRow(currentSection, index, currentSection, target);
    return;
  } else if (action === "delete") {
    if (currentSection.rows.length === 1) {
      showToast("В разделе должна остаться хотя бы одна строка");
      return;
    }
    return confirmChecklistMutation(({ sections }) => {
      sections.find((item) => item.id === currentSection.id).rows.splice(index, 1);
    }, "Пункт будет удалён вместе с его данными и вложениями.", { title: "Удалить пункт?", confirmText: "Удалить" });
  }
  renderSections();
  renderSummary();
  saveLocalMutationNow();
}

function deleteSection(sectionId) {
  if (draft.sections.length === 1) {
    showToast("В отчёте должен остаться хотя бы один раздел");
    return;
  }
  draft.sections = draft.sections.filter((section) => section.id !== sectionId);
  renderSections();
  renderSummary();
  scheduleSave();
}

async function moveSection(sectionId, offset) {
  const index = draft.sections.findIndex((section) => section.id === sectionId);
  const next = index + offset;
  if (index < 0 || next < 0 || next >= draft.sections.length) return;
  const moveButton = offset < 0 ? ".move-section-up" : ".move-section-down";
  const restoreFocus = document.activeElement?.matches(`${moveButton}:focus-visible`);
  const confirmation = reorderSection(index, next);
  if (confirmation) await confirmation;
  if (restoreFocus) {
    const sectionElement = elements.sections.querySelector(`[data-section-id="${CSS.escape(sectionId)}"]`);
    const button = sectionElement?.querySelector(`${moveButton}:enabled`) ||
      sectionElement?.querySelector(".section-actions .icon-button:enabled");
    button?.focus({ preventScroll: true });
  }
}

function reorderSection(source, target) {
  flushDraftFromDom();
  const [section] = draft.sections.splice(source, 1);
  draft.sections.splice(target, 0, section);
  const movedPoints = section.rows.map(row => publishedPointId(section.id, row.id));
  const confirmation = guardPublishedEdit(draft, null, movedPoints);
  if (confirmation) return confirmation;
  renderSections();
  scheduleSave();
}

function enableSectionDragging(sectionElement, sectionId) {
  const handle = sectionElement.querySelector(".drag-handle");
  let handlePressed = false;
  handle.addEventListener("pointerdown", () => (handlePressed = true));
  sectionElement.addEventListener("pointerup", () => (handlePressed = false));
  sectionElement.addEventListener("pointercancel", () => (handlePressed = false));
  sectionElement.addEventListener("dragstart", (event) => {
    if (!handlePressed) return event.preventDefault();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", sectionId);
    sectionElement.classList.add("dragging");
  });
  sectionElement.addEventListener("dragend", () => {
    sectionElement.classList.remove("dragging");
    document.querySelectorAll(".check-section").forEach((item) => item.classList.remove("drag-over"));
  });
  sectionElement.addEventListener("dragover", (event) => {
    event.preventDefault();
    sectionElement.classList.add("drag-over");
  });
  sectionElement.addEventListener("dragleave", () => sectionElement.classList.remove("drag-over"));
  sectionElement.addEventListener("drop", (event) => {
    event.preventDefault();
    const sourceId = event.dataTransfer.getData("text/plain");
    const source = draft.sections.findIndex((section) => section.id === sourceId);
    const target = draft.sections.findIndex((section) => section.id === sectionId);
    if (source < 0 || target < 0 || source === target) return;
    reorderSection(source, target);
  });
}

function showFloatingMenu(anchor, items, className) {
  closeFloatingMenu();
  const menu = document.createElement("div");
  menu.className = "floating-context-menu";
  if (className) menu.classList.add(className);
  items.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    if (item.icon) button.append(createUiIcon(item.icon));
    if (item.leading) button.append(item.leading);
    const label = document.createElement("span");
    label.textContent = item.label;
    button.append(label);
    if (item.trailingIcon) button.append(createUiIcon(item.trailingIcon));
    if (item.danger) button.className = "danger-text";
    button.disabled = Boolean(item.disabled);
    if (item.disabled) button.title = "Верните исходный порядок строк, чтобы выполнить действие";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      item.action();
      closeFloatingMenu();
    });
    menu.append(button);
  });
  document.body.append(menu);
  floatingMenu = menu;
  const anchorRect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const margin = 8;
  let left = Math.min(anchorRect.right - width, window.innerWidth - width - margin);
  left = Math.max(margin, left);
  const below = anchorRect.bottom + 6;
  const placeAbove = below + height > window.innerHeight - margin;
  const top = placeAbove ? Math.max(margin, anchorRect.top - height - 6) : below;
  menu.dataset.popupSide = placeAbove ? "above" : "below";
  menu.dataset.popupAlign = "end";
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function createUiIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("ui-icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function enhanceReportSelect(select) {
  const status = select.matches(".status-select");
  return reportSelect.enhance(select, {
    variant: status ? "status-select-trigger" : select.closest(".field") ? "field-select-trigger" : "toolbar-format-trigger",
    minWidth: status ? 240 : 172,
    ...(status && {
      optionMarker(option) {
        const dot = document.createElement("span");
        dot.className = "overall-status-dot";
        dot.style.backgroundColor = STATUS_META[option.value].color;
        return dot;
      },
      syncTrigger(trigger) {
        trigger.title = trigger.firstElementChild.textContent;
        setStatusClass(trigger, select.value);
      },
    }),
  });
}

function closeFloatingMenu() {
  floatingMenu?.numberingTrigger?.setAttribute("aria-expanded", "false");
  floatingMenu?.remove();
  floatingMenu = null;
}

function setStatusClass(select, status) {
  Object.values(STATUS_META).forEach((meta) => select.classList.remove(meta.className));
  if (!status) return;
  const meta = STATUS_META[status] || STATUS_META["НЕ ПРОВЕРЕНО"];
  select.classList.add(meta.className);
}

function hasRowContent(row) {
  return (
    row.status !== "НЕ ПРОВЕРЕНО" ||
    Object.keys(row.cells).length === 0 ||
    Object.values(row.cells).some((value) => /<img|<pre/i.test(value) || htmlToText(value))
  );
}

function renderSummary() {
  const rows = draft.sections.flatMap((section) => section.rows).filter(matchesReportStatusFilter).filter(hasRowContent);
  const filtered = reportStatusFilter !== null || window.QaReportTags.active(window.QaReportTags.editorScope);
  document.getElementById("reportSummaryHeading").textContent = filtered ? "Показанные проверки" : "Сводка";
  elements.summaryTotal.textContent = rows.length;
  elements.summaryChart.innerHTML = "";
  elements.summaryList.innerHTML = "";
  Object.entries(STATUS_META).forEach(([status, meta]) => {
    if (reportStatusFilter !== null && !reportStatusFilter.has(status)) return;
    const count = rows.filter((row) => row.status === status).length;
    const segment = document.createElement("div");
    segment.className = "chart-segment";
    segment.style.width = rows.length ? `${(count / rows.length) * 100}%` : "0";
    segment.style.background = meta.color;
    elements.summaryChart.append(segment);
    const item = document.createElement("button");
    const active = reportStatusFilter?.size === 1 && reportStatusFilter.has(status);
    item.type = "button";
    item.className = "summary-row";
    item.dataset.status = status;
    item.setAttribute("aria-pressed", String(active));
    item.title = active ? "Сбросить фильтр по статусу" : `Показать только «${status}»`;
    item.innerHTML = `<span class="summary-color" style="background:${meta.color}"></span><span class="summary-label">${status}</span> <span class="summary-count">${count}</span>`;
    item.addEventListener("click", () => {
      setReportStatusFilter(active ? null : new Set([status]));
      elements.summaryList.querySelector(`[data-status="${CSS.escape(status)}"]`)?.focus({ preventScroll: true });
    });
    elements.summaryList.append(item);
  });
}

function htmlToText(html) {
  const container = document.createElement("div");
  container.innerHTML = html || "";
  return (container.textContent || "").trim();
}

function wrapSpreadsheetLongLine(line, maxLength = 96) {
  const chunks = [];
  let rest = String(line || "");
  while (rest.length > maxLength) {
    const window = rest.slice(0, maxLength + 1);
    const softBreak = Math.max(
      window.lastIndexOf(","),
      window.lastIndexOf(";"),
      window.lastIndexOf(" "),
      window.lastIndexOf("&"),
    );
    const index = softBreak > Math.floor(maxLength * 0.55) ? softBreak + 1 : maxLength;
    chunks.push(rest.slice(0, index).trimEnd());
    rest = rest.slice(index).trimStart();
  }
  chunks.push(rest);
  return chunks.join("\n");
}

function normalizeSpreadsheetCodeBlock(value) {
  return String(value || "")
    .split("\n")
    .map((line) => wrapSpreadsheetLongLine(line, 92))
    .join("\n")
    .trim();
}

function htmlToSpreadsheetText(html) {
  const container = document.createElement("div");
  container.innerHTML = html || "";
  container.querySelectorAll("[data-editor-ui], figcaption").forEach((node) => node.remove());
  const lines = [];
  let current = "";
  const append = (value) => {
    current += String(value || "").replace(/\u00a0/g, " ");
  };
  const newline = () => {
    const line = current.trimEnd();
    if (line || lines.length) lines.push(line);
    current = "";
  };
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      append(node.textContent || "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches?.("[data-editor-ui]")) return;
    if (node.matches?.(".cell-file")) {
      const name = node.dataset.jiraName || node.dataset.fileName || "файл";
      const link = node.dataset.jiraUrl || "";
      append(link ? `[Файл: ${name}] ${link}` : `[Файл: ${name}]`);
      return;
    }
    const tag = node.tagName.toLowerCase();
    if (tag === "br") {
      newline();
      return;
    }
    if (tag === "img") {
      const name = node.dataset.jiraName || node.dataset.fileName || node.alt || "изображение";
      const link = node.dataset.jiraUrl || (node.src && !node.src.startsWith("data:") ? node.src : "");
      append(link ? `[Изображение: ${name}] ${link}` : `[Изображение: ${name}]`);
      return;
    }
    if (tag === "a") {
      const text = node.textContent?.trim() || node.getAttribute("href") || "";
      const href = node.getAttribute("href") || "";
      append(href && href !== text ? `${text} (${href})` : text);
      return;
    }
    if (tag === "pre") {
      newline();
      append(`Код:\n${normalizeSpreadsheetCodeBlock(extractCodeText(node))}`);
      newline();
      return;
    }
    const block = ["p", "div", "figure", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6"].includes(tag);
    if (tag === "li" && current.trim()) newline();
    for (const child of node.childNodes) walk(child);
    if (block) newline();
  };
  for (const child of container.childNodes) walk(child);
  if (current.trim()) newline();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function extractCodeText(node, { preserveWhitespace = false } = {}) {
  let output = "";
  const walk = (current) => {
    if (current.nodeType === Node.TEXT_NODE) {
      output += current.textContent || "";
      return;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) return;
    if (current.matches?.("[data-editor-ui]")) return;
    if (current.tagName === "BR") {
      output += "\n";
      return;
    }
    const block = ["DIV", "P"].includes(current.tagName);
    for (const child of current.childNodes) walk(child);
    if (block && output && !output.endsWith("\n")) output += "\n";
  };
  for (const child of node.childNodes) walk(child);
  return preserveWhitespace ? output : output.replace(/\u00a0/g, " ").replace(/\n+$/, "");
}

function escapeWikiNotEquals(value, protect = value => value) {
  // Protect generated escapes from the later table-cell backslash conversion.
  return value.replace(/!=/g, () => protect("\\!="));
}

function removeExportAttachments(container, options = {}) {
  const { includeImages, includeFiles } = window.QaReportJiraPublication.attachmentOptions(options);
  if (includeImages && includeFiles) return;
  const imageLinks = new Set();
  container.querySelectorAll(".cell-image, .cell-file, .jira-image-placeholder, .jira-file-placeholder, .jira-attachment-reference, img, video, audio, a[href]").forEach((node) => {
    const kind = window.QaReportJiraReuse.attachmentKind(node);
    if (!kind || (kind === "image" ? includeImages : includeFiles)) return;
    const link = node.closest("a");
    if (link && link !== node) imageLinks.add(link);
    node.remove();
  });
  // Keep a linked image's caption as text, without leaving an empty attachment link.
  imageLinks.forEach((link) => link.replaceWith(...link.childNodes));
}

function formatRetestHistory(container) {
  const dateLabel = date => date.replace(/\s+г\.,\s*(?=\d{1,2}:\d{2})/u, " · ");
  for (const round of container.querySelectorAll(".retest-round")) {
    let heading = round.querySelector(":scope > .retest-round-label");
    if (!heading) {
      const number = /\bretest-round-[a-f0-9]{32}-(\d+)\b/.exec(round.className)?.[1];
      if (number) {
        heading = document.createElement("div");
        heading.className = "retest-round-label";
        heading.textContent = "Доработка " + number;
        round.prepend(heading);
      }
    }
    const events = [...round.querySelectorAll(":scope > .retest-event")];
    const dates = events.map(event => event.querySelector(".retest-event-meta > .retest-event-date")?.textContent.trim());
    const sharedDate = heading && dates[0] && dates.every(date => date === dates[0]) ? dates[0] : "";
    if (heading) {
      const title = document.createElement("strong");
      title.textContent = heading.textContent;
      heading.replaceChildren(title);
      if (sharedDate) heading.append(" · " + dateLabel(sharedDate));
    }
    for (const [index, event] of events.entries()) {
      const heading = event.querySelector(":scope > .retest-event-meta");
      if (!heading) continue;
      const role = heading.querySelector("strong");
      const status = event.querySelector(":scope > .retest-status-chip");
      heading.replaceChildren(event.classList.contains("retest-event-tester") ? "Ретест" : role?.textContent || window.QaReportRetest.answerLabel);
      if (status) {
        const strong = document.createElement("strong");
        strong.textContent = status.textContent;
        status.replaceChildren(strong);
        const color = status.classList.contains("retest-tone-positive") ? STATUS_META.OK.jiraColor
          : status.classList.contains("retest-tone-negative") ? STATUS_META["НЕ ОК"].jiraColor
          : status.classList.contains("retest-tone-warning") ? STATUS_META["ТРЕБУЕТ УТОЧНЕНИЯ"].jiraColor : "";
        if (color) status.style.color = color;
        heading.append(" — ", status);
      }
      if (!sharedDate && dates[index]) heading.append(" · " + dateLabel(dates[index]));
      const comment = event.querySelector(":scope > p.retest-event-comment");
      if (comment) {
        const line = document.createElement("div");
        line.className = comment.className;
        line.append(...comment.childNodes);
        comment.replaceWith(line);
      }
    }
  }
}

function htmlToWiki(html, options = {}) {
  const { protect = value => value, forPublication = false } = options;
  const container = document.createElement("div");
  container.innerHTML = html || "";
  if (forPublication && options.retestHistory) formatRetestHistory(container);
  removeExportAttachments(container, options);
  function childrenToWiki(parent) {
    const parts = [];
    let inline = "";
    const flush = () => { if (inline) parts.push({value:inline, gap:1}); inline = ""; };
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE && child.matches("[data-editor-ui]")) continue;
      const block = child.nodeType === Node.ELEMENT_NODE && /^(P|DIV|FIGURE|PRE|UL|OL|H[1-6])$/.test(child.tagName);
      if (!block) { inline += walk(child); continue; }
      flush();
      const empty = /^(P|DIV)$/.test(child.tagName) && child.querySelectorAll("br").length <= 1 && [...child.childNodes].every(node =>
        node.nodeType === Node.TEXT_NODE ? !node.textContent.trim() : node.nodeType === Node.ELEMENT_NODE && node.tagName === "BR");
      parts.push({value:empty ? "" : walk(child), gap:child.tagName === "P" ? 2 : 1});
    }
    flush();
    let output = "";
    parts.forEach((part, index) => {
      if (index) {
        const previous = parts[index-1];
        const trailing = previous.value ? (output.match(/\n*$/)?.[0].length || 0) : 0;
        const leading = part.value.match(/^\n*/)?.[0].length || 0;
        output += "\n".repeat(Math.max(0, Math.max(previous.gap,part.gap) - trailing - leading));
      }
      output += part.value;
    });
    return output;
  }
  function walk(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = forPublication
        ? window.QaReportJiraPublication.textForPublication(node.textContent, { wiki: true, protect })
        : node.textContent;
      return escapeWikiNotEquals(text, protect);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    if (node.matches?.("[data-editor-ui]")) return "";
    if (node.matches?.(".cell-file")) return protect(fileCardToWiki(node));
    if (node.matches?.(".jira-image-placeholder")) {
      const name = node.dataset.jiraName || "image.png";
      const options = node.dataset.jiraOptions;
      return protect(`!${name}${options ? `|${options}` : ""}!`);
    }
    if (node.matches?.(".jira-file-placeholder")) return protect(`[^${node.dataset.jiraName || "file"}]`);
    const tag = node.tagName.toLowerCase();
    if (forPublication && tag === "code" && node.parentElement?.tagName !== "PRE") {
      return protect(`{{${extractCodeText(node)}}}`);
    }
    if ((tag === "span" && node.style.color) || (tag === "font" && node.getAttribute("color"))) {
      const content = childrenToWiki(node);
      if (!content.trim()) return content;
      if (/\{color(?::[^}]+)?\}/i.test(content)) return content;
      const color = node.style.color || node.getAttribute("color");
      return `{color:${cssColorToHex(color)}}${content}{color}`;
    }
    const content = childrenToWiki(node);
    if (tag === "strong" || tag === "b") return `*${content}*`;
    if (tag === "em" || tag === "i") return `_${content}_`;
    if (tag === "u") return `+${content}+`;
    if (tag === "s" || tag === "strike") return `-${content}-`;
    if (tag === "sup") return `^${content}^`;
    if (tag === "sub") return `~${content}~`;
    if (tag === "code" && node.parentElement?.tagName !== "PRE") return protect(`{{${extractCodeText(node)}}}`);
    if (tag === "a") return protect(`[${content}|${node.getAttribute("href") || ""}]`);
    if (tag === "pre") {
      return protect(`{code}\n${extractCodeText(node)}\n{code}`);
    }
    if (tag === "img") {
      const name = node.dataset.jiraName || node.dataset.fileName || node.alt || "image.png";
      if (isStoredObjectUrl(node.src)) return protect(`[${name}|${node.src}]`);
      const jiraOptions = node.dataset.jiraOptions;
      if (jiraOptions) return protect(`!${node.dataset.jiraExactUrl === "true" && node.dataset.jiraUrl ? node.dataset.jiraUrl : name}|${jiraOptions}!`);
      // Ссылка по имени вложения даёт Jira возможность открыть изображение
      // во встроенном просмотрщике, а параметр thumbnail оставляет его компактным.
      return protect(`!${node.dataset.jiraExactUrl === "true" && node.dataset.jiraUrl ? node.dataset.jiraUrl : name}|thumbnail!`);
    }
    if (tag === "figure") return content;
    if (tag === "br") return "\n";
    if (tag === "ul") return protect("\n" + [...node.children].map((item) => `* ${walk(item).trim()}`).join("\n") + "\n", "list");
    if (tag === "ol") return protect("\n" + [...node.children].map((item) => `# ${walk(item).trim()}`).join("\n") + "\n", "list");
    if (tag === "li") return content;
    if (/h[1-6]/.test(tag)) return `h${tag.slice(1)}. ${content}\n`;
    if (tag === "p" || tag === "div") return content;
    return content;
  }
  return normalizeJiraColorMarkup(
    childrenToWiki(container).trim(),
  );
}

function escapeWiki(value) {
  return htmlToWiki(value).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "\n\u00a0\n");
}

function normalizeJiraCellWhitespace(value) {
  const lines = String(value || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());

  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();

  return lines.join("\n");
}

function jiraCell(value, options = {}) {
  const protectedBlocks = [];
  const tokenPrefix = `@@JIRA_CELL_${crypto.randomUUID()}_`;
  // Generate syntax only after escaping text; never run a second escape over it.
  const escapeCellText = text => text.replace(/\\/g, "&#92;").replace(/\|/g, "\\|");
  let content = htmlToWiki(value, {...options, protect: (block, kind) => {
    const token = `${tokenPrefix}${protectedBlocks.length}@@`;
    protectedBlocks.push(kind === "list" ? escapeCellText(block) : block);
    return token;
  }});
  content = escapeCellText(normalizeJiraCellWhitespace(content))
    // Whitespace separates the break from !image!, {code} and the next break.
    .replace(/\n/g, "\\\\ ");
  // Lists/links may contain protected children, so restore parents first.
  for (let index = protectedBlocks.length - 1; index >= 0; index--) {
    content = content.split(`${tokenPrefix}${index}@@`).join(protectedBlocks[index]);
  }
  return content.trim() ? content : " ";
}

function normalizeJiraColorMarkup(value) {
  const protectedBlocks = [];
  let output = String(value || "").replace(/\{code(?::[^}]+)?\}[\s\S]*?\{code\}/gi, (block) => {
    const token = `@@JIRA_CODE_COLOR_${protectedBlocks.length}@@`;
    protectedBlocks.push(block);
    return token;
  });
  output = balanceJiraColorMarkup(output)
    .replace(/\{color:[^}]+\}\s*\{color\}/gi, "")
    .replace(/\{color\}\s*\{color\}/gi, "");
  let previous = "";
  while (output !== previous) {
    previous = output;
    output = output.replace(
      /\{color:(#[0-9a-f]{3,8})\}([\s\S]*?)\{color\}(\s*)\{color:\1\}([\s\S]*?)\{color\}/gi,
      "{color:$1}$2$3$4{color}",
    );
  }
  return output.replace(
    /@@JIRA_CODE_COLOR_(\d+)@@/g,
    (_, index) => protectedBlocks[Number(index)] || "",
  );
}

function balanceJiraColorMarkup(value) {
  const tokenPattern = /\{color(?::([^}]+))?\}/gi;
  const source = String(value || "");
  let output = "";
  let offset = 0;
  let activeColor = "";
  let activeStart = -1;
  let activeHasContent = false;
  for (const match of source.matchAll(tokenPattern)) {
    const text = source.slice(offset, match.index);
    output += text;
    if (activeColor && text.trim()) activeHasContent = true;
    offset = match.index + match[0].length;
    if (match[1]) {
      if (activeColor) {
        if (activeHasContent) output += "{color}";
        else output = output.slice(0, activeStart);
      }
      activeColor = cssColorToHex(match[1]).toLowerCase();
      activeStart = output.length;
      activeHasContent = false;
      output += `{color:${activeColor}}`;
      continue;
    }
    if (!activeColor) continue;
    if (activeHasContent) output += "{color}";
    else output = output.slice(0, activeStart);
    activeColor = "";
    activeStart = -1;
    activeHasContent = false;
  }
  const tail = source.slice(offset);
  output += tail;
  if (activeColor) {
    if (tail.trim()) output += "{color}";
    else output = output.slice(0, activeStart);
  }
  return output;
}

function sectionsForPublication(sectionIds = null, sourceDraft = draft, statuses = null, tagFilter = undefined, excludedRows = []) {
  const selectedIds = sectionIds == null ? null : new Set(sectionIds);
  const selectedStatuses = statuses == null ? null : new Set(statuses);
  let sections = sourceDraft.sections.filter((section) => !selectedIds || selectedIds.has(section.id));
  if (typeof window !== "undefined" && window.QaReportTags) sections = window.QaReportTags.filter(sections, tagFilter ?? window.QaReportTags.editorScope);
  const excluded = excludedRows.length ? window.QaReportExclusions.selectedSet(excludedRows) : null;
  if (!selectedStatuses && !excluded) return sections;
  return sections.map((section) => ({
    ...section,
    rows: section.rows.filter(row => (!selectedStatuses || (selectedStatuses.has(row.status) && hasRowContent(row)))
      && !excluded?.has(JSON.stringify([section.id, row.id]))),
  })).filter(section => section.rows.length > 0);
}

function jiraReportHeading({ environment, overallStatus }) {
  const heading = [];
  if (environment) heading.push({ text: `Проверено на ${environment}` });
  if (overallStatus) {
    const color = STATUS_META[overallStatus]?.jiraColor || STATUS_META["НЕ ПРОВЕРЕНО"].jiraColor;
    heading.push({ text: `ТЕСТ — ${overallStatus}`, color });
  }
  return heading;
}

function generateMarkup(options = {}) {
  const { sectionIds = null, statuses = null, forPublication = false } = options;
  const publicationText = value => forPublication
    ? window.QaReportJiraPublication.textForPublication(value, { wiki: true })
    : value;
  const source = options.source || draft;
  if (!options.source) collectDocumentFields();
  const rowNumbers = ChecklistNumbering.rowNumbers(source);
  const blocks = [];
  const heading = jiraReportHeading(source).map(({ text, color }) => {
    const bold = `*${escapeWikiNotEquals(publicationText(text))}*`;
    return color ? `{color:${color}}${bold}{color}` : bold;
  });
  if (heading.length) blocks.push(heading.join("\n"));
  const intro = htmlToWiki(source.intro, options);
  if (intro) blocks.push(intro);

  (options.publicationSections || sectionsForPublication(sectionIds, source, statuses, options.tagFilter, options.excludedRows)).forEach((section) => {
    const rows = section.rows.filter(hasRowContent);
    if (!rows.length) return;
    const lines = [`h2. ${escapeWikiNotEquals(publicationText(section.isRemark ? section.title : ChecklistNumbering.sectionTitle(source, section)))}`];
    lines.push(
      `||${["Номер", ...section.columns.map((column) => escapeWikiNotEquals(publicationText(column.title || "Без названия"))), "Статус"].join("||")}||`,
    );
    rows.forEach((row) => {
      const values = section.columns.map(column => {
        const value = row.cells[column.id] || "";
        if (column.type === "tags") {
          return window.QaReportTags.read(value).map(text => `{color:#505f79}${window.QaReportTags.wiki(text)}{color}`).join("\\\\ ");
        }
        const retestHistory = forPublication && window.QaReportRetest.isHistoryColumn(column);
        return jiraCell(value, retestHistory ? { ...options, retestHistory } : options);
      });
      const status = `{color:${STATUS_META[row.status]?.jiraColor || "#505f79"}}*${row.status}*{color}`;
      lines.push(`|${[jiraCell(escapeHtml(section.isRemark ? row.number : rowNumbers.get(row.id)), {forPublication}), ...values, status].join("|")}|`);
    });
    blocks.push(lines.join("\n"));
  });
  return blocks.join("\n\n");
}

function byId(items = []) {
  return new Map(items.filter((item) => item?.id).map((item) => [item.id, item]));
}

function generateVisualPreview(sourceDraft = draft, compareDraft = null, options = {}) {
  if (sourceDraft === draft) collectDocumentFields();
  const previewDraft = normalizeDraft(sourceDraft);
  const rowNumbers = ChecklistNumbering.rowNumbers(previewDraft);
  const oppositeDraft = compareDraft ? normalizeDraft(compareDraft) : null;
  const oppositeSections = byId(oppositeDraft?.sections || []);
  const wrapper = document.createElement("div");
  const heading = jiraReportHeading(options.remarkScope?.mode === "remarks" ? {} : previewDraft).map(({ text, color }) =>
    `<strong${color ? ` style="color:${color}"` : ""}>${escapeHtml(text)}</strong>`);
  wrapper.innerHTML = options.remarkScope?.mode === "remarks" ? "" : `<h1>Отчёт о тестировании</h1>${heading.length ? `<p>${heading.join("<br>")}</p>` : ""}`;
  if (htmlToText(previewDraft.intro) || /<img|<pre/i.test(previewDraft.intro)) {
    const intro = document.createElement("div");
    intro.className =
      oppositeDraft && cellText(previewDraft.intro) !== cellText(oppositeDraft.intro)
        ? "version-diff-changed"
        : "";
    intro.innerHTML = previewEditorHtml(previewDraft.intro);
    wrapper.append(intro);
  }
  (options.publicationSections || sectionsForPublication(options.sectionIds, previewDraft, options.statuses, options.tagFilter, options.excludedRows)).forEach((section) => {
    const oppositeSection = oppositeSections.get(section.id);
    const sectionOnlyHere = Boolean(oppositeDraft && !oppositeSection);
    const oppositeColumns = byId(oppositeSection?.columns || []);
    const oppositeRows = byId(oppositeSection?.rows || []);
    const rows = section.rows.filter(hasRowContent);
    if (!rows.length && !sectionOnlyHere) return;
    const heading = document.createElement("h2");
    heading.textContent = section.isRemark ? section.title : ChecklistNumbering.sectionTitle(previewDraft, section);
    if (sectionOnlyHere || (oppositeSection && (section.title || "") !== (oppositeSection.title || ""))) {
      heading.className = "version-diff-changed";
    }
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    thead.innerHTML = `<tr><th>Номер</th>${section.columns
      .map((column) => {
        const oppositeColumn = oppositeColumns.get(column.id);
        const changed =
          sectionOnlyHere || !oppositeColumn || (column.title || "") !== (oppositeColumn.title || "");
        return `<th class="${changed ? "version-diff-cell" : ""}">${escapeHtml(column.title || "Без названия")}</th>`;
      })
      .join("")}<th>Статус</th></tr>`;
    const tbody = document.createElement("tbody");
    rows.forEach((row) => {
      const tr = document.createElement("tr");
      const oppositeRow = oppositeRows.get(row.id);
      const rowOnlyHere = Boolean(oppositeDraft && !oppositeRow);
      if (sectionOnlyHere || rowOnlyHere) tr.classList.add("version-diff-row");
      tr.innerHTML = `<td>${escapeHtml(section.isRemark ? row.number : rowNumbers.get(row.id))}</td>${section.columns
        .map((column) => {
          const oppositeColumn = oppositeColumns.get(column.id);
          const columnOnlyHere = Boolean(oppositeDraft && !oppositeColumn);
          const changed =
            sectionOnlyHere ||
            rowOnlyHere ||
            columnOnlyHere ||
            (oppositeDraft && cellText(row.cells?.[column.id] || "") !== cellText(oppositeRow?.cells?.[column.id] || ""));
          return `<td class="${changed ? "version-diff-cell" : ""}">${column.type === "tags" ? window.QaReportTags.html(window.QaReportTags.entries(row.cells[column.id]), previewDraft.tagColors) : previewEditorHtml(row.cells[column.id] || "")}</td>`;
        })
        .join("")}<td class="${sectionOnlyHere || rowOnlyHere || (oppositeDraft && row.status !== oppositeRow?.status) ? "version-diff-cell" : ""}"><strong style="color:${STATUS_META[row.status]?.jiraColor || STATUS_META["НЕ ПРОВЕРЕНО"].jiraColor}">${row.status}</strong></td>`;
      tbody.append(tr);
    });
    table.append(thead, tbody);
    wrapper.append(heading, table);
  });
  return wrapper.innerHTML;
}

function wrapPortableUrls(container) {
  container.querySelectorAll("td").forEach((cell) => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const urlNodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (/https?:\/\//i.test(node.data) && !node.parentElement?.closest("pre, code")) urlNodes.push(node);
    }
    urlNodes.forEach((node) => {
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const match of node.data.matchAll(/https?:\/\/\S+/gi)) {
        fragment.append(document.createTextNode(node.data.slice(offset, match.index)));
        const url = document.createElement("span");
        url.style.overflowWrap = "anywhere";
        url.style.wordBreak = "break-word";
        url.style.whiteSpace = "normal";
        url.textContent = match[0];
        fragment.append(url);
        offset = match.index + match[0].length;
      }
      fragment.append(document.createTextNode(node.data.slice(offset)));
      node.replaceWith(fragment);
    });
  });
}

function generatePortableHtml(options = {}) {
  const container = document.createElement("div");
  container.innerHTML = generateVisualPreview(draft, null, options);
  removeExportAttachments(container, options);
  container.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  container.style.color = "#202124";
  container.style.background = "#ffffff";
  container.style.lineHeight = "1.5";
  container.querySelectorAll("h1").forEach((item) => {
    item.style.fontSize = "24px";
    item.style.margin = "0 0 16px";
  });
  container.querySelectorAll("h2").forEach((item) => {
    item.style.fontSize = "19px";
    item.style.margin = "24px 0 8px";
  });
  container.querySelectorAll("table").forEach((table) => {
    table.style.width = "100%";
    table.style.borderCollapse = "collapse";
    table.style.background = "#ffffff";
    table.style.fontSize = "14px";
  });
  container.querySelectorAll("th, td").forEach((cell) => {
    cell.style.padding = "10px";
    cell.style.border = "1px solid #cfd6dd";
    cell.style.verticalAlign = "top";
    cell.style.textAlign = "left";
    cell.style.overflowWrap = "normal";
    cell.style.wordBreak = "normal";
    cell.style.hyphens = "none";
  });
  container.querySelectorAll("td").forEach((cell) => {
    cell.style.overflowWrap = "break-word";
  });
  container.querySelectorAll("th").forEach((cell) => {
    cell.style.background = "#e9edf2";
    cell.style.fontWeight = "700";
  });
  container.querySelectorAll("table").forEach((table) => {
    const headers = [...table.querySelectorAll("thead tr:first-child th")];
    if (headers.length) {
      const rows = [...(table.tBodies[0]?.rows || [])];
      const widths = headers.map((cell, index) => {
        const titleLength = cell.textContent.replace(/\s+/g, " ").trim().length;
        let longestWord = 0;
        rows.forEach((row) => {
          const text = (row.cells[index]?.textContent || "").replace(/https?:\/\/\S+/gi, " ");
          for (const word of text.match(/\S+/g) || []) longestWord = Math.max(longestWord, word.length);
        });
        const minimumWidth = Math.min(240, Math.max(72, titleLength * 8 + 24, longestWord * 8 + 24));
        cell.style.width = `${minimumWidth}px`;
        cell.style.minWidth = `${minimumWidth}px`;
        cell.setAttribute("width", String(minimumWidth));
        return minimumWidth;
      });
      table.style.tableLayout = "fixed";
      table.style.minWidth = `${widths.reduce((sum, width) => sum + width, 0)}px`;
    }
  });
  container.querySelectorAll("tbody tr:nth-child(even)").forEach((row) => {
    row.style.background = "#fafbfc";
  });
  container.querySelectorAll("p").forEach((paragraph) => {
    paragraph.style.margin = "0";
  });
  container.querySelectorAll("figure").forEach((figure) => {
    figure.style.margin = "6px 0";
  });
  container.querySelectorAll("img").forEach((image) => {
    image.style.display = "block";
    image.style.maxWidth = "100%";
    image.style.height = "auto";
  });
  container.querySelectorAll("pre").forEach((block) => {
    block.style.padding = "10px";
    block.style.border = "1px solid #c7cdd4";
    block.style.borderRadius = "6px";
    block.style.background = "#f4f5f7";
    block.style.whiteSpace = "pre-wrap";
  });
  wrapPortableUrls(container);
  return container.outerHTML;
}

function previewEditorHtml(html) {
  const container = document.createElement("div");
  container.innerHTML = html || "";
  container.querySelectorAll("[data-editor-ui]").forEach((item) => item.remove());
  container.querySelectorAll(".cell-code-block").forEach((block) => {
    block.classList.remove("code-selected", "code-dragging", "code-expanded");
    block.removeAttribute("draggable");
    block.removeAttribute("tabindex");
  });
  container.querySelectorAll(".cell-image").forEach((figure) => {
    figure.classList.remove("image-selected");
    figure.removeAttribute("tabindex");
  });
  container.querySelectorAll(".cell-file").forEach((card) => {
    card.removeAttribute("tabindex");
  });
  return container.innerHTML;
}

function setSettingsSavedState(saved) {
  elements.saveJiraSettingsButton.classList.toggle("is-saved", saved);
  elements.settingsSaveCheck.hidden = !saved;
  elements.saveJiraSettingsButton.querySelector(".settings-save-label").textContent = saved ? "Сохранено" : "Сохранить";
}

function markSettingsDirty() {
  setSettingsSavedState(false);
}

function setSettingsSection(section) {
  const selected = ["checklist", "columns", "remarks", "tags", "projects", "environments", "connect", "jira", "appearance"].includes(section) ? section : "checklist";
  if (selected === "tags") showTagLibrarySettings();
  if (selected === "projects" && !projectSettingsLoaded) fillProjectSettingsForm();
  elements.jiraSettingsModal.querySelectorAll("[data-settings-section]").forEach((button) => {
    const active = button.dataset.settingsSection === selected;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  elements.jiraSettingsModal.querySelectorAll("[data-settings-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.settingsPanel !== selected;
    panel.classList.toggle("active", !panel.hidden);
  });
  if (selected === "connect") refreshDictationConnect();
  document.getElementById("settingsContent").scrollTop = 0;
  document.getElementById("themeMenu").hidden = true;
  elements.themeToggle.setAttribute("aria-expanded", "false");
}

function loadPinnedColumns() {
  try {
    const saved = JSON.parse(localStorage.getItem(PINNED_COLUMNS_KEY) || "{}");
    return { number: saved?.number === true, status: saved?.status === true };
  } catch {
    return { number: false, status: false };
  }
}

function fillPinnedColumnsForm() {
  const defaults = loadPinnedColumns();
  document.getElementById("pinNumberColumn").checked = defaults.number;
  document.getElementById("pinStatusColumn").checked = defaults.status;
}

function savePinnedColumns() {
  const next = {
    number: document.getElementById("pinNumberColumn").checked,
    status: document.getElementById("pinStatusColumn").checked,
  };
  localStorage.setItem(PINNED_COLUMNS_KEY, JSON.stringify(next));
  DEFAULT_DRAFT.pinnedColumns = next;
}

function applyPinnedColumns() {
  pinnedColumns = window.QaReportTable.normalizePinning(draft.pinnedColumns, loadPinnedColumns());
  elements.sections.querySelectorAll(".editor-column-pin").forEach(button => {
    const column = button.dataset.pinColumn;
    const pinned = pinnedColumns[column];
    const name = column === "number" ? "№" : "Статус";
    button.setAttribute("aria-pressed", String(pinned));
    button.title = `${pinned ? "Открепить" : "Закрепить"} столбец «${name}»`;
    button.setAttribute("aria-label", button.title);
  });
  document.body.classList.toggle("pin-number-columns", pinnedColumns.number);
  document.body.classList.toggle("pin-status-columns", pinnedColumns.status);
  scheduleStickySectionUpdate();
}

function updatePinnedColumnOffsets() {
  elements.sections.querySelectorAll(".check-section").forEach((section) => {
    const actionsWidth = section.querySelector(".section-header-table .actions-header")?.getBoundingClientRect().width || 40;
    const actionsOffset = `${actionsWidth}px`;
    if (section.style.getPropertyValue("--pinned-status-right") !== actionsOffset) {
      section.style.setProperty("--pinned-status-right", actionsOffset);
    }
    const checkboxCell = section.querySelector(".section-header-table .selection-cell");
    const offset = checkboxCell?.getBoundingClientRect().width || 0;
    const value = `${offset}px`;
    if (section.style.getPropertyValue("--pinned-number-left") !== value) {
      section.style.setProperty("--pinned-number-left", value);
    }
  });
}

function loadDefaultNumberingMode() {
  try {
    const mode = localStorage.getItem(DEFAULT_NUMBERING_KEY);
    return ["section", "continuous", "hierarchical", "manual"].includes(mode) ? mode : "hierarchical";
  } catch { return "hierarchical"; }
}

function fillChecklistSettingsForm() {
  defaultColumnsDraft = loadDefaultColumns();
  renderDefaultColumnsSettings();
  elements.jiraSettingsModal.querySelectorAll('[name="numberingMode"]').forEach((input) => {
    input.checked = input.value === loadDefaultNumberingMode();
  });
  elements.jiraSettingsModal.querySelectorAll('[name="sectionNumberingMode"]').forEach((input) => {
    input.checked = input.value === ChecklistNumbering.normalizeSectionMode(draft.sectionNumberingMode);
  });
}

function saveChecklistSettings() {
  const mode = ChecklistNumbering.normalizeMode(elements.jiraSettingsModal.querySelector('[name="numberingMode"]:checked')?.value);
  const sectionMode = ChecklistNumbering.normalizeSectionMode(elements.jiraSettingsModal.querySelector('[name="sectionNumberingMode"]:checked')?.value);
  localStorage.setItem(DEFAULT_NUMBERING_KEY, mode);
  DEFAULT_DRAFT.numberingMode = mode;
  if (draft.sectionNumberingMode === sectionMode) return;
  flushDraftFromDom();
  ChecklistNumbering.setSectionMode(draft, sectionMode);
  renderSections();
  saveLocalMutationNow();
}

async function authCsrfToken() {
  const response = await fetch("/api/auth/csrf", { cache: "no-store" });
  const payload = await response.json();
  return payload.csrfToken;
}

function renderJiraConnections(instances) {
  elements.jiraConnections.replaceChildren();
  if (!instances.length) {
    elements.jiraConnections.innerHTML = `
      <div class="jira-empty-state">
        <strong>Нет доступных подключений</strong>
        <span>Администратор ещё не добавил Jira для этого приложения.</span>
      </div>`;
    return;
  }
  for (const instance of instances) {
    const card = document.createElement("div");
    card.className = "jira-connection-card";
    const description = instance.connected
      ? `Подключено: ${instance.displayName || instance.jiraUsername || "ваша учётная запись"}`
      : `Jira ${instance.version || "Data Center"} · требуется одноразовое подтверждение`;
    card.innerHTML = `<div><strong>${escapeHtml(instance.name)}</strong><small>${escapeHtml(description)}</small></div>`;
    const actions = document.createElement("div");
    actions.className = "jira-connection-actions";
    const button = document.createElement("button");
    button.type = "button";
    button.className = instance.connected ? "button button-secondary" : "button button-primary";
    button.textContent = instance.connected ? "Отключить" : "Подключить";
    button.dataset.jiraConnectionAction = instance.connected ? "disconnect" : "connect";
    button.dataset.instanceId = instance.id;
    actions.append(button);
    card.append(actions);
    elements.jiraConnections.append(card);
  }
}

async function loadJiraConnections() {
  try {
    const response = await fetch("/api/jira/connections", { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    renderJiraConnections(payload.instances || []);
  } catch (error) {
    elements.jiraConnections.innerHTML = `
      <div class="jira-empty-state">
        <strong>Jira пока не настроена</strong>
        <span>${escapeHtml(friendlyJiraError(error))}</span>
      </div>`;
  }
}

async function connectJira(instanceId) {
  const csrfToken = await authCsrfToken();
  const response = await fetch("/api/jira/oauth/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instanceId, csrfToken, callbackUrl: `${location.pathname}${location.search}` }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  location.assign(payload.authorizeUrl);
}

async function disconnectJira(instanceId) {
  const csrfToken = await authCsrfToken();
  const response = await fetch(`/api/jira/connections/${encodeURIComponent(instanceId)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ csrfToken }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  await loadJiraConnections();
}

let settingsReturnFocus;
function maintainDialogTabOrder(event, dialog, initialFocus = null) {
  if (event.key !== "Tab") return;
  const items = [...dialog.querySelectorAll("a[href], button, input, select, textarea, summary, [tabindex]")]
    .filter(item => item.tabIndex >= 0 && !item.matches(":disabled, [aria-disabled='true']") &&
      item.getClientRects().length && getComputedStyle(item).visibility === "visible");
  const first = items[0], last = items.at(-1);
  if (!first) return;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === initialFocus || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function openJiraSettings() {
  if (elements.jiraSettingsModal.hidden) settingsReturnFocus = document.activeElement;
  tagLibrarySettings = null;
  fillChecklistSettingsForm();
  remarksUI?.fillSettings();
  fillEnvironmentSettingsForm();
  fillPinnedColumnsForm();
  resetProjectSettingsForm();
  setSettingsSection("checklist");
  setSettingsSavedState(false);
  elements.jiraSettingsModal.hidden = false;
  syncBodyModalOverflow();
  elements.jiraSettingsModal.querySelector(".settings-nav-item.active")?.focus({ preventScroll: true });
  loadJiraConnections();
}

elements.jiraSettingsModal.addEventListener("keydown", event => maintainDialogTabOrder(event, elements.jiraSettingsModal));

function closeJiraSettings() {
  projectSettingsRequestId++;
  elements.jiraSettingsModal.hidden = true;
  syncBodyModalOverflow();
  const target = settingsReturnFocus?.getClientRects().length ? settingsReturnFocus : document.getElementById("reportMenuButton");
  target?.focus({ preventScroll: true });
  settingsReturnFocus = null;
}

function saveJiraSettings() {
  try {
    saveProjectSettings();
    saveEnvironmentSettings();
    if (environmentSettingsWorkspace !== settingsWorkspaceKey) fillEnvironmentSettingsForm();
    renderEnvironmentOptions();
    saveDefaultColumnsSettings();
    saveChecklistSettings();
    savePinnedColumns();
    saveTagLibrarySettings();
    remarksUI?.saveSettings();
    setSettingsSavedState(true);
  } catch (error) {
    setSettingsSavedState(false);
    showToast(`Не удалось сохранить настройки: ${error.message}`, 9000);
  }
}

function parseIssueUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Укажите полную ссылку на задачу Jira");
  }
  const match = url.pathname.match(/\/browse\/([A-Z][A-Z0-9_]*-\d+)(?:\/|$)/i);
  if (!match) throw new Error("В ссылке не найден ключ задачи Jira");
  return { issueKey: match[1].toUpperCase(), issueUrl: url.toString() };
}

class JiraRequestError extends Error {
  constructor(message, { status = 0, path = "", payload = {}, retryAfter = 0, code = "" } = {}) {
    super(message);
    this.name = "JiraRequestError";
    this.status = status;
    this.path = path;
    this.payload = payload;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Запрос отменён", "AbortError"));
      return;
    }
    const timeout = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        reject(new DOMException("Запрос отменён", "AbortError"));
      },
      { once: true },
    );
  });
}

function friendlyJiraError(error) {
  if (error?.publicationLinkCleared) return error.message;
  if (error?.name === "AbortError") return "Публикация отменена";
  if (error?.code === "ATTACHMENT_LIMIT") return error.message;
  const message = String(error?.message || "");
  if (/JIRA_INSTANCES_JSON|не настроен список Jira/i.test(message)) {
    return "На этом стенде ещё не добавлены адреса Jira. После настройки администратором здесь появятся доступные подключения.";
  }
  if (/не удалось определить Jira|отсутствует в серверном allowlist|другому адресу Jira/i.test(message)) {
    return "Эта Jira пока не подключена к приложению. Обратитесь к администратору, чтобы добавить её адрес.";
  }
  if (/не найден идентификатор комментария/i.test(message)) {
    return "Это ссылка на задачу, а нужна ссылка именно на комментарий. В Jira откройте меню нужного комментария, выберите «Скопировать ссылку» и вставьте её сюда.";
  }
  if (error instanceof JiraRequestError) {
    if (error.status === 413) {
      if (error.code || error.payload?.error) return error.message;
      return "Прокси QA Report отклонил запрос по размеру (HTTP 413). Файл мог ещё не попасть в Jira. Передайте администратору QA Report: нужно увеличить лимит тела запроса на прокси с учётом размера файлов при передаче.";
    }
    if (error.status === 429) return "Jira временно ограничила частоту запросов. Повторите позже.";
    if (error.code === "JIRA_AUTH_REQUIRED" || error.status === 401) {
      return "Сначала откройте Настройки → Jira и подключите нужную Jira.";
    }
    if (error.status === 403) return "У вашей учётной записи Jira недостаточно прав для этого действия.";
    if (error.status === 404) return "Комментарий или задача не найдены. Проверьте ссылку и доступ к задаче.";
    if (error.status >= 500) return "Jira сейчас недоступна. Попробуйте ещё раз немного позже.";
  }
  return message || "Не удалось выполнить действие в Jira. Попробуйте ещё раз.";
}

function validateJiraCommentUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Вставьте полную ссылку на комментарий Jira.");
  }
  const commentId =
    url.searchParams.get("focusedCommentId") ||
    url.searchParams.get("commentId") ||
    url.searchParams.get("selectedItem")?.match(/comment-(\d+)/i)?.[1] ||
    url.hash.match(/comment-(\d+)/i)?.[1];
  if (!/^\d+$/.test(String(commentId || ""))) {
    throw new Error("Это ссылка на задачу, а нужна ссылка именно на комментарий. В Jira откройте меню нужного комментария, выберите «Скопировать ссылку» и вставьте её сюда.");
  }
  return url.toString();
}

function shouldOpenJiraSettings(error) {
  if (error instanceof JiraRequestError) return error.code === "JIRA_AUTH_REQUIRED" || error.status === 401 || error.status === 403;
  return /настро|токен|адрес|ключ/i.test(error?.message || "");
}

async function jiraRequest(path, body, options = {}) {
  const { signal, retries = 0, binary = false } = options;
  let attempt = 0;
  while (true) {
    try {
      const safeBody = { ...(body || {}) };
      for (const field of ["token", "password", "cookie", "authorization", "user", "baseUrl", "authMethod"]) delete safeBody[field];
      if (path === "/api/jira/attachments" || path === "/api/jira/attachment-manifest") {
        try { return await window.QaReportJiraUploads.send(path, safeBody, { signal, headers: reportIdentityHeaders(), limits: path.endsWith("/attachments") ? attachmentLimits : null, onStage: options.onStage }); }
        catch (error) { if (error.name === "AbortError") throw error; throw new JiraRequestError(error.message, { status: error.status || 502, path: path, payload: error.payload, code: error.code || "" }); }
      }
      const serializedBody = JSON.stringify(safeBody);
      if (path === "/api/jira/attachments") {
        const limitError = window.QaReportAttachmentLimits.requestError(serializedBody, attachmentLimits);
        if (limitError) throw new JiraRequestError(limitError, { status: 413, code: "APP_REQUEST_TOO_LARGE" });
      }
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serializedBody,
        signal,
      });
      if (binary && response.ok) return response.blob();
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const retryAfter = Number(response.headers.get("Retry-After") || 0);
        throw new JiraRequestError(result.error || `Ошибка подключения: HTTP ${response.status}`, {
          status: response.status,
          path,
          payload: result,
          retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0,
          code: result.errorCode || "",
        });
      }
      return result;
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      const retryable =
        error instanceof JiraRequestError
          ? error.status === 429 || error.status >= 500
          : true;
      if (!retryable || attempt >= retries) throw error;
      const delay =
        error instanceof JiraRequestError && error.retryAfter
          ? Math.min(error.retryAfter * 1000, 8000)
          : error instanceof JiraRequestError && error.status === 429
            ? 1200 * (attempt + 1)
            : 800;
      attempt += 1;
      await wait(delay, signal);
    }
  }
}

async function publishJiraRequest(path, body, options = {}) {
  const retries = path.includes("/attachments") ? 2 : path.endsWith("/comment") ? 0 : 1;
  return jiraRequest(path, body, { ...options, retries });
}

function assertCurrentBackend(result) {
  if (Number(result?.apiRevision) >= REQUIRED_API_REVISION) return;
  throw new Error(
    "Интерфейс обновлён, но сервер приложения запущен на старой версии. " +
      "Полностью перезапустите Node-процесс или пересоберите Docker-контейнер.",
  );
}

async function checkBackendCompatibility() {
  const response = await fetch("/api/health", { cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Backend приложения недоступен: HTTP ${response.status}`);
  assertCurrentBackend(result);
  objectStorageConfigured = Boolean(result.objectStorageConfigured);
  return result;
}

async function refreshObjectStorageUi() {
  try {
    await checkBackendCompatibility();
  } catch {
    objectStorageConfigured = false;
  }
  enhanceImageControls(elements.introEditor);
  enhanceImageControls(elements.sections);
  enhanceFileControls(elements.introEditor);
  enhanceFileControls(elements.sections);
}

const PUBLISH_STEPS = ["prepare", "attachments", "comment", "verify"];

function openPublishProgress() {
  elements.publishProgressModal.hidden = false;
  elements.publishCancelButton.removeAttribute("aria-busy");
  elements.publishCancelButton.textContent = "Отменить";
  elements.publishCancelButton.disabled = false;
  elements.publishErrorText.hidden = true;
  document.getElementById("publishAttachmentSummary").hidden = true;
  elements.publishErrorText.textContent = "";
  elements.publishProgressHint.textContent = "Не закрывайте страницу до завершения публикации.";
  syncBodyModalOverflow();
}

function closePublishProgress() {
  elements.publishProgressModal.hidden = true;
  syncBodyModalOverflow();
}

function setPublishProgress({ step = "prepare", percent = 0, status = "", error = "" } = {}) {
  elements.publishProgressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  elements.publishStatusText.textContent = status || "Публикация в Jira";
  elements.publishSteps.querySelectorAll("li").forEach((item) => {
    const index = PUBLISH_STEPS.indexOf(item.dataset.step);
    const current = PUBLISH_STEPS.indexOf(step);
    item.classList.toggle("done", index >= 0 && index < current && !error);
    item.classList.toggle("active", item.dataset.step === step && !error);
    item.classList.toggle("error", item.dataset.step === step && Boolean(error));
  });
  if (error) {
    elements.publishErrorText.textContent = error;
    elements.publishErrorText.hidden = false;
    setPublishProgressClose("Черновик сохранён. Уже созданные вложения или комментарии не откатываются.");
  }
}

function finishPublishProgress(status) {
  setPublishProgress({ step: "verify", percent: 100, status });
  elements.publishSteps.querySelectorAll("li").forEach((item) => {
    item.classList.remove("active", "error");
    item.classList.add("done");
  });
  setPublishProgressClose("Публикация завершена.");
}

function setPublishProgressClose(hint) {
  elements.publishCancelButton.removeAttribute("aria-busy");
  elements.publishCancelButton.textContent = "Закрыть";
  elements.publishCancelButton.disabled = false;
  elements.publishProgressHint.textContent = hint;
}

function finishCancelledPublishProgress() {
  elements.publishSteps.querySelector(".active")?.classList.remove("active");
  elements.publishStatusText.textContent = "Публикация отменена";
  setPublishProgressClose("Уже отправленный файл или комментарий может появиться в задаче.");
}

function cancelPublishProgress() {
  if (publishInProgress && publishAbortController) {
    if (publishAbortController.signal.aborted) return;
    elements.publishCancelButton.disabled = true;
    elements.publishCancelButton.setAttribute("aria-busy", "true");
    elements.publishCancelButton.textContent = "Отменяем…";
    elements.publishStatusText.textContent = "Останавливаем публикацию…";
    elements.publishProgressHint.textContent = "Завершаем текущий шаг.";
    publishAbortController.abort();
    return;
  }
  closePublishProgress();
}

async function uploadPendingImages(settings, issue, options = {}) {
  const { signal, onProgress = () => {}, sectionIds = null, statuses = null, tagFilter } = options;
  const { includeImages, includeFiles } = window.QaReportJiraPublication.attachmentOptions(options);
  const summary = document.getElementById("publishAttachmentSummary"); summary.hidden = true;
  if (!includeImages && !includeFiles) return [];
  const reuse = window.QaReportJiraReuse;
  const { source, publicationSections } = trackerComposition(options, draft);
  const publication = { ...source, sections: publicationSections };
  const assets = reuse.collect(publication).filter((asset) => asset.source.kind === "image" ? includeImages : includeFiles);
  if (!assets.length) return [];
  setPublishProgress({ step: "prepare", percent: 10, status: "Проверяем вложения в Jira…" });
  const manifest = await jiraRequest("/api/jira/attachment-manifest", { ...settings, ...issue }, { signal });
  if (!manifest.attachmentReuse) throw new Error("Обновите подключение Jira: проверка существующих вложений не поддерживается");
  if (reuse.issueIdentity(manifest.issueUrl) !== reuse.issueIdentity(issue.issueUrl)) throw new Error("Список вложений получен для другой задачи. Обновление отчёта остановлено.");
  const plan = await reuse.plan(assets, { issueUrl: manifest.issueUrl, attachments: manifest.attachments, signal,
    links: draft.jiraAttachmentLinks, stopOnUnlinked: Boolean(currentJiraPublication()),
    loadSource: async source => window.QaReportAttachments.dataUrl(await jiraRequest("/api/jira/import-attachment", {
      ...settings, commentUrl: source.issueUrl, attachmentId: source.id,
    }, { binary: true, signal })),
  });
  attachmentLimits = { ...window.QaReportAttachmentLimits.defaults, ...manifest.attachmentLimits };
  showAttachmentLimits(attachmentLimits);
  for (const file of plan.uploads) {
    const limitError = window.QaReportAttachmentLimits.fileError(file, attachmentLimits);
    if (limitError) throw new Error(limitError);
  }
  summary.textContent = `Используем повторно: ${plan.reused.length} · Загрузим: ${plan.uploads.length}`; summary.hidden = false;
  const persist = async entries => {
    const completedKeys = entries.map(entry => JSON.stringify([issue.issueUrl, entry.hash, entry.originals.map(item => item.attachmentId).sort()]));
    const clearPending = value => { for (const key of completedKeys) if (value.jiraUploadOperations) delete value.jiraUploadOperations[key]; };
    clearPending(draft);
    const changes = reuse.bindings(entries);
    reuse.apply(draft, changes); reuse.applyRoot(elements.introEditor, changes); reuse.applyRoot(elements.sections, changes);
    // Keep confirmed Jira metadata out of the published point edit comparison.
    if (publishedEditGuard?.before && publishedEditGuard.reportId === publication.reportId) {
      reuse.apply({ sections: publishedEditGuard.before.sections }, changes);
    }
    // Confirmed uploads are external facts, not an undoable edit. Only patch
    // matching bytes/source keys in snapshots for this report and target task.
    const preserve = serialized => {
      const value = JSON.parse(serialized);
      if (value.reportId !== publication.reportId || reuse.issueIdentity(value.issueUrl) !== reuse.issueIdentity(publication.issueUrl)) return serialized;
      reuse.apply(value, changes); clearPending(value);
      return JSON.stringify(value);
    };
    historyCurrent = preserve(historyCurrent);
    undoStack = undoStack.map(preserve); redoStack = redoStack.map(preserve);
    savedContentForHistory = null;
    updateHistoryButtons();
    if (await saveDraft() === false) throw new Error("Не удалось сохранить связь с вложениями. Проверьте текущую версию отчёта");
  };
  if (plan.reused.length) await persist(plan.reused);
  signal?.throwIfAborted();
  const uploaded = []; onProgress({done:0,total:plan.uploads.length});
  for (const [index, file] of plan.uploads.entries()) {
    signal?.throwIfAborted?.();
    const uploadKey = JSON.stringify([issue.issueUrl, file.hash, file.originals.map(item => item.attachmentId).sort()]);
    draft.jiraUploadOperations ||= {};
    const pending = draft.jiraUploadOperations[uploadKey] ||= { id: crypto.randomUUID(), name: file.name };
    file.attachmentId = pending.id; file.name = pending.name;
    if (await saveDraft() === false) throw new Error("Не удалось сохранить состояние загрузки. Повторите публикацию.");
    signal?.throwIfAborted();
    // Uploads are not retried automatically: a lost response may hide a successful upload.
    const result = await jiraRequest("/api/jira/attachments", {
      ...settings, ...issue,
      ...(true ? { operationId: file.attachmentId, uploadSession: manifest.uploadSession } : {}),
      files:[{attachmentId:file.attachmentId,name:file.name,type:file.type,dataBase64:file.dataBase64}],
    }, {signal, onStage: status => setPublishProgress({ step: "attachments", percent: 15 + Math.round(index / plan.uploads.length * 45), status })});
    const attachment = result.attachments?.find(item=>item.attachmentId===file.attachmentId);
    if (!attachment?.id) throw new Error(`Jira не подтвердила загрузку «${file.name}»`);
    if (uploadKey) delete draft.jiraUploadOperations[uploadKey];
    await persist([{...file,...attachment}]); uploaded.push(attachment);
    signal?.throwIfAborted();
    onProgress({done:index+1,total:plan.uploads.length,current:attachment.filename});
  }
  return uploaded;
}

function splitWikiComment(comment) {
  const body = String(comment.body || "");
  const blocks = body.split(/\n\n(?=h2\. )/);
  if (blocks.length <= 1) return [];
  return blocks.map((block, index) => ({
    format: "wiki",
    body: `*Часть ${index + 1} из ${blocks.length}*\n\n${block}`,
  }));
}

function splitJiraComment(comment) {
  return splitWikiComment(comment);
}

async function postJiraComment(settings, issue, comment, signal) {
  const result = await publishJiraRequest(
    "/api/jira/comment",
    {
      ...settings,
      ...issue,
      comment,
    },
    { signal },
  );
  if (!result.verified || !result.commentId) {
    throw new Error(
      `Backend ${result.appVersion || "неизвестной версии"} не вернул подтверждение комментария`,
    );
  }
  return result;
}

async function publishCommentWithFallback(settings, issue, comment, signal, onPublished = async () => {}) {
  try {
    const result = await postJiraComment(settings, issue, comment, signal);
    await onPublished(result, 1);
    return [result];
  } catch (error) {
    if (!(error instanceof JiraRequestError) || error.status !== 413) throw error;
    const parts = splitJiraComment(comment);
    if (!parts.length) throw error;
    const results = [];
    for (let index = 0; index < parts.length; index += 1) {
      setPublishProgress({
        step: "comment",
        percent: 72 + Math.round(((index + 1) / parts.length) * 16),
        status: `Публикация комментария: часть ${index + 1} из ${parts.length}`,
      });
      const result = await postJiraComment(settings, issue, parts[index], signal);
      results.push(result);
      await onPublished(result, parts.length);
    }
    return results;
  }
}

let readTrackerRemarks;
function updatePublishScopeState() {
  const checkboxes = [...elements.publishScopeList.querySelectorAll("input[type='checkbox']")];
  const selectedCount = checkboxes.filter((checkbox) => checkbox.checked).length;
  const allSelected = selectedCount === checkboxes.length;
  elements.publishScopeSelectAll.checked = allSelected;
  elements.publishScopeSelectAll.indeterminate = selectedCount > 0 && !allSelected;
  const statuses = [...document.querySelectorAll('#publishStatusList input')];
  const selectedStatuses = statuses.filter((input) => input.checked).map((input) => input.value);
  const allStatuses = document.getElementById("publishStatusSelectAll");
  allStatuses.checked = selectedStatuses.length === statuses.length;
  allStatuses.indeterminate = selectedStatuses.length > 0 && !allStatuses.checked;
  const excludedRows = publishExclusionPicker?.selected() || [];
  const exclusionBadge = document.getElementById("publishExclusionBadge");
  exclusionBadge.textContent = `Исключено: ${excludedRows.length}`;
  exclusionBadge.hidden = document.getElementById("publishExclusionReset").hidden = !excludedRows.length;
  document.getElementById("publishTagSummary").textContent = publicationTagSummary(tagScopes.publish);
  document.getElementById("publishScopeAttachmentSummary").textContent = publicationAttachmentSummary(
    document.getElementById("publishIncludeImages").checked, document.getElementById("publishIncludeFiles").checked,
  );
  const source = document.getElementById("publishIncludeRetest").checked ? draft : window.QaReportRetest.withoutServiceColumns(draft);
  const sections = sectionsForPublication(checkboxes.filter(input => input.checked).map(input => input.value), source, selectedStatuses, tagScopes.publish, excludedRows);
  const rowCount = sections.reduce((sum, section) => sum + section.rows.length, 0);
  elements.publishScopeSummary.textContent = `К отправке: разделов — ${sections.length}, строк — ${rowCount}`;
  const remarks = readTrackerRemarks?.();
  if (remarks) elements.publishScopeSummary.textContent = (remarks.mode === "both" ? "Пунктов: " + rowCount + " · " : "") +
    "Замечаний: " + remarks.ids.length;
  elements.acceptPublishScopeButton.disabled = (remarks?.mode !== "remarks" && !rowCount) || (remarks && !remarks.ids.length);
}

function askPublishScope(link = null, preset = null) {
  if (publishScopeResolver) return Promise.resolve(null);
  readTrackerRemarks = window.QaRemarksUI.publicationPicker(document.getElementById("publishContent"), draft,
    preset || link?.remarkScope, updatePublishScopeState);
  const hasRetestColumns = draft.sections.some(section => section.columns.some(window.QaReportRetest.serviceColumn));
  document.getElementById("publishRetestColumns").hidden = !hasRetestColumns;
  document.getElementById("publishIncludeRetest").checked = hasRetestColumns && link?.includeRetestColumns === true;
  const attachments = window.QaReportJiraPublication.attachmentOptions(link);
  document.getElementById("publishIncludeImages").checked = attachments.includeImages;
  document.getElementById("publishIncludeFiles").checked = attachments.includeFiles;
  document.getElementById("publishStatusFilterHint").hidden = reportStatusFilter === null;
  elements.publishScopeList.replaceChildren();
  const statusList = document.getElementById("publishStatusList");
  statusList.replaceChildren();
  Object.keys(STATUS_META).forEach((status) => {
    const label = document.createElement("label");
    label.className = "publish-scope-option";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = reportStatusFilter !== null ? reportStatusFilter.has(status) : !link || link.statuses.includes(status);
    checkbox.value = status;
    checkbox.addEventListener("change", updatePublishScopeState);
    const text = document.createElement("span");
    text.textContent = status;
    label.append(checkbox, text);
    statusList.append(label);
  });
  draft.sections.forEach((section, index) => {
    const label = document.createElement("label");
    label.className = "publish-scope-option";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = !link || link.sectionIds.includes(section.id);
    checkbox.value = section.id;
    checkbox.dataset.sectionId = section.id;
    checkbox.addEventListener("change", updatePublishScopeState);
    const title = document.createElement("span");
    title.textContent = section.title.trim() || `Раздел ${index + 1}`;
    label.append(checkbox, title);
    elements.publishScopeList.append(label);
  });
  document.getElementById("publishTagSettings").open = false;
  document.getElementById("publishAttachmentSettings").open = false;
  mountTagScope("publish", elements.publishScopeList, draft, link?.tagFilter, updatePublishScopeState);
  publishExclusionPicker = createPublicationExclusionPicker(
    document.getElementById("publishExclusionSummary"), link?.excludedRows, updatePublishScopeState, "publish",
  );
  updatePublishScopeState();
  elements.publishScopeModal.hidden = false;
  syncBodyModalOverflow();
  elements.publishScopeModal.querySelector(".publish-scope-body").scrollTop = 0;
  (document.querySelector("#publishContent:not([hidden]) input:checked") ||
    document.getElementById("publishStatusSelectAll")).focus({ preventScroll: true });
  const reportId = draft.reportId;
  return new Promise((resolve) => {
    publishScopeResolver = scope => resolve(scope && { ...scope, reportId });
  });
}

function resolvePublishScope(accepted) {
  if (!publishScopeResolver) return;
  const resolve = publishScopeResolver;
  publishScopeResolver = null;
  const sectionIds = accepted
    ? new Set(
        [...elements.publishScopeList.querySelectorAll("input[type='checkbox']:checked")]
          .map((checkbox) => checkbox.dataset.sectionId),
      )
    : null;
  const excludedRows = publishExclusionPicker.selected();
  publishExclusionPicker.destroy();
  publishExclusionPicker = null;
  elements.publishScopeModal.hidden = true;
  syncBodyModalOverflow();
  resolve(accepted ? {
    remarkScope: readTrackerRemarks(), sectionIds,
    statuses: new Set([...document.querySelectorAll('#publishStatusList input:checked')].map((input) => input.value)),
    tagFilter: window.QaReportTags.scope(tagScopes.publish),
    excludedRows,
    includeImages: document.getElementById("publishIncludeImages").checked,
    includeFiles: document.getElementById("publishIncludeFiles").checked,
    includeRetestColumns: document.getElementById("publishIncludeRetest").checked,
  } : null);
}

async function promptJiraSetup() {
  const accepted = await askConfirmation("Чтобы отправлять отчёты, настройте интеграцию с Jira в настройках.", {
    title: "Jira не подключена", confirmText: "Настроить Jira",
  });
  if (accepted) {
    openJiraSettings();
    setSettingsSection("jira");
  } else {
    elements.copyMenuButton.focus();
  }
  return false;
}

async function isJiraReadyToPublish() {
  try {
    const response = await fetch("/api/jira/connections", { cache: "no-store" });
    if (!response.ok) return true; // Let the existing publish flow explain server/auth errors.
    const payload = await response.json();
    const instances = payload.instances || [];
    const target = draft.issueUrl.trim();
    const matching = instances.filter(instance => target.startsWith(instance.baseUrl.replace(/\/$/, "") + "/"));
    if (!(matching.length ? matching : instances).some(instance => instance.connected)) return promptJiraSetup();
  } catch {
    // A failed status check must not block the existing error/retry flow.
  }
  return true;
}

function currentJiraPublication() {
  return window.QaReportJiraPublication.matching(draft.jiraPublication, draft.reportId, draft.issueUrl);
}

function compactPublicationDatesMarkup(publishedAt, updatedAt) {
  const parse = value => value && Number.isFinite(Date.parse(value)) ? new Date(value) : null;
  const published = parse(publishedAt);
  const updated = parse(updatedAt);
  const year = new Date().getFullYear();
  const time = { hour: "2-digit", minute: "2-digit" };
  const entry = (label, date, sameDay = false) => {
    const day = { day: "2-digit", month: "2-digit", ...(date.getFullYear() !== year && { year: "2-digit" }) };
    const short = date.toLocaleString("ru-RU", sameDay ? time : { ...day, ...time });
    const full = date.toLocaleString("ru-RU", { ...day, year: "numeric", ...time });
    return `<span>${label} <time datetime="${date.toISOString()}" title="${escapeHtml(full)}">${escapeHtml(short)}</time></span>`;
  };
  return (published ? entry("Опубликован", published) : "")
    + (updated && updated.getTime() !== published?.getTime()
      ? entry("Обновлён", updated, published?.toDateString() === updated.toDateString()) : "");
}

function publicationInfoMarkup(value, reportId, history = false) {
  const api = window.QaReportJiraPublication, link = api.normalize(value, reportId);
  if (!link) return "";
  const provider = "Jira";
  const multipart = link.parts.length > 1;
  const links = link.parts.flatMap((part, index) => {
    if (!part) return [];
    const label = multipart ? (history ? `${provider}: часть ${index + 1}` : `Открыть часть ${index + 1}`)
      : history ? `Комментарий в ${provider}` : `Открыть в ${provider}`;
    const attributes = history ? 'class="history-publication-link"' : 'class="header-dropdown-item" role="menuitem"';
    return `<a ${attributes} href="${escapeHtml(api.commentUrl(link.issueUrl, part.commentId))}" target="_blank" rel="noopener noreferrer"><svg class="ui-icon" aria-hidden="true"><use href="#icon-external"></use></svg><span>${label}</span></a>`;
  }).join("");
  if (!history) {
    const opening = multipart
      ? `<button class="header-dropdown-item publication-parts-toggle" type="button" role="menuitem" aria-expanded="false" aria-controls="publicationParts"><svg class="ui-icon" aria-hidden="true"><use href="#icon-external"></use></svg><span>Открыть в ${provider}</span><svg class="ui-icon chevron-icon" aria-hidden="true"><use href="#icon-chevron-down"></use></svg></button>
         <div class="publication-parts" id="publicationParts" role="group" aria-label="Части публикации" hidden>${links}</div>`
      : links;
    const dates = compactPublicationDatesMarkup(link.firstPublishedAt, link.lastPublishedAt);
    return opening + (dates ? `<div class="publication-dates">${dates}</div>` : "");
  }
  const time = (value, label) => value ? `<span>${label} <time datetime="${escapeHtml(value)}">${escapeHtml(new Date(value).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }))}</time></span>` : "";
  const dates = time(link.firstPublishedAt, "Опубликован")
    + (link.lastPublishedAt !== link.firstPublishedAt ? time(link.lastPublishedAt, "Обновлён") : "")
    + (link.parts.some(part => !part) ? '<span class="publication-incomplete">Опубликован частично</span>' : link.updateIncomplete ? '<span class="publication-incomplete">Обновлён частично</span>' : "");
  return `<div class="history-publication-links">${links}</div><div class="history-publication-dates">${dates}</div>`;
}

function historyPublication(report) {
  const api = window.QaReportJiraPublication;
  // The open report already knows a confirmed publication or its removal,
  // while the local history metadata is catching up.
  const value = report.id === draft.reportId && Object.hasOwn(draft, "jiraPublication")
    ? draft.jiraPublication : Object.hasOwn(report, "jiraPublication")
      ? report.jiraPublication : report.document?.jiraPublication;
  return api.normalize(value, report.id);
}

function validateTrackerSelection(scope) {
  const ids = new Set(draft.remarks?.map(item => item.id));
  const selected = scope.remarkScope?.ids;
  if (scope.reportId !== draft.reportId || (selected && (!selected.length || selected.some(id => !ids.has(id))))) {
    throw new Error("Чек-лист изменился. Проверьте состав публикации.");
  }
}

function trackerComposition(scope, draftValue) {
  const remarks = scope.remarkScope;
  const only = remarks?.mode === "remarks";
  let source = scope.includeRetestColumns ? draftValue : window.QaReportRetest.withoutServiceColumns(draftValue);
  if (only) source = { ...source, intro: "", environment: "", overallStatus: "" };
  const publicationSections = only ? [] : [...sectionsForPublication(scope.sectionIds, source, scope.statuses, scope.tagFilter, scope.excludedRows)];
  if (remarks) {
    const visible = new Set();
    for (const section of publicationSections) {
      for (const row of section.rows.filter(hasRowContent)) {
        visible.add("section:" + section.id);
        visible.add("row:" + row.id);
      }
    }
    const section = window.QaRemarks.trackerTable(
      window.QaRemarksUI.publicationSection(source, remarks, only ? null : visible));
    window.QaReportJiraReuse.applyPublicationLinks(section, source);
    publicationSections.push(section);
  }
  return { source, publicationSections };
}

function trackerPublicationBody(format, scope, source = draft) {
  const options = { ...scope, ...trackerComposition(scope, source), forPublication: true };

  return generateMarkup(options);
}

function publicationSnapshot(parts) {
  return Object.fromEntries(Object.entries(parts).map(([key, value]) =>
    [key, QaReportHistory.contentFingerprint({ value })]));
}

function trackerPublicationSnapshot(scope, body, source = draft) {
  const composition = trackerComposition(scope, source);
  source = composition.source;
  const attachments = [];
  const content = html => {
    if (!/<(?:a\b|figure\b|img\b|video\b|audio\b|[^>]+class=["'][^"']*(?:cell-file|jira-))/i.test(html)) return html;
    const template = document.createElement("template");
    template.innerHTML = html;
    removeExportAttachments(template.content, scope);
    const files = [];
    for (const node of template.content.querySelectorAll(".cell-file, .jira-image-placeholder, .jira-file-placeholder, .jira-attachment-reference, img, video, audio, a[href]")) {
      if (!template.content.contains(node)) continue;
      const kind = window.QaReportJiraReuse.attachmentKind(node);
      if (!kind) continue;
      files.push([kind, node.dataset.fileName || node.dataset.jiraName,
        node.dataset.jiraSourceHash || node.dataset.attachmentId || node.getAttribute("src") || node.getAttribute("href") || node.dataset.jiraId]);
      node.remove();
    }
    if (files.length) attachments.push(files);
    return template.innerHTML;
  };
  const numbers = ChecklistNumbering.rowNumbers(source);
  const sections = composition.publicationSections
    .map(section => ({ ...section, rows: section.rows.filter(hasRowContent) })).filter(section => section.rows.length);
  return publicationSnapshot({
    body,
    metadata: [source.environment, source.overallStatus],
    intro: content(source.intro),
    structure: sections.map(section => [section.isRemark ? section.title : ChecklistNumbering.sectionTitle(source, section),
      section.columns.map(column => column.title), section.rows.map(row => [row.id, section.isRemark ? row.number : numbers.get(row.id)])]),
    statuses: sections.flatMap(section => section.rows.map(row => row.status)),
    checks: sections.flatMap(section => section.rows.map(row => section.columns.map(column => content(row.cells[column.id] || "")))),
    attachments,
  });
}

let publicationStateTimer;
let legacyPublicationCheck;
let renderedTrackerPublicationInfo;

function schedulePublicationState() {
  clearTimeout(publicationStateTimer);
  publicationStateTimer = setTimeout(renderPublicationState, 180);
}

function trackerPublicationState(link, target, source = draft) {
  if (!target) return { state: "missing", label: source.issueUrl.trim() ? "Проверьте ссылку на задачу" : "Задача не указана", action: "Указать задачу" };
  const provider = target.provider === "eva" ? "EVA" : "Jira";
  if (publishInProgress && source.reportId === draft.reportId) return { state: "busy", label: "Отправляем…", action: "Отправляем…" };
  if (!link) return { state: "fresh", label: "Не опубликован", action: `Опубликовать в ${provider}` };
  if (link.updateIncomplete || link.parts.some(part => !part)) {
    const sent = link.parts.filter(Boolean).length;
    const detail = sent < link.parts.length ? `Отправлено ${sent} из ${link.parts.length} частей.` : "Обновлены не все комментарии.";
    return { state: "partial", label: "Публикация не завершена", action: "Продолжить отправку", details: [detail] };
  }
  const api = window.QaReportJiraPublication;
  const clean = { state: "current", label: "Нет изменений", action: `Открыть в ${provider}` };
  const unknown = { ...clean, state: "unknown", label: "Не удалось сравнить версии" };
  const dirty = { state: "dirty", label: "Есть изменения", action: `Обновить в ${provider}`, details: ["Содержимое отчёта"] };
  let body;
  try {
    body = trackerPublicationBody(link.format, link, source);
  } catch {
    if (link.format !== "html" || !link.contentSnapshot) return unknown;
    // EVA cannot render a new local attachment as a published link yet.
    const changes = api.contentChanges(link.contentSnapshot, trackerPublicationSnapshot(link, "", source));
    return changes.length ? { ...dirty, details: changes } : unknown;
  }
  const current = publicationSnapshot({ body }).body;
  if (link.contentSnapshot?.body) {
    if (current === link.contentSnapshot.body) return clean;
    const changes = api.contentChanges(link.contentSnapshot, trackerPublicationSnapshot(link, body, source));
    return { ...dirty, details: changes.length ? changes : dirty.details };
  }
  if (source !== draft) return unknown;
  if (!window.crypto.subtle || link.parts.some(part => !part.bodyHash)) return unknown;
  const key = JSON.stringify([link.reportId, link.issueUrl, link.format, current, link.parts.map(part => part.bodyHash)]);
  if (legacyPublicationCheck?.key !== key) {
    const check = legacyPublicationCheck = { key, result: "pending" };
    const comment = { format: link.format, body };
    const parts = link.split ? splitJiraComment(comment) : [comment];
    Promise.all(parts.map(part => api.browserFingerprint(part.body))).then(hashes => {
      check.result = hashes.length === link.parts.length && hashes.every((hash, index) => hash === link.parts[index].bodyHash)
        ? "current" : link.format === "html" ? "unknown" : "dirty";
    }).catch(() => { check.result = "unknown"; }).finally(() => {
      if (legacyPublicationCheck === check) renderPublicationState();
    });
  }
  if (legacyPublicationCheck.result === "pending") return { ...unknown, label: "Сравниваем версии…" };
  if (legacyPublicationCheck.result === "current") return clean;
  return legacyPublicationCheck.result === "dirty" ? dirty : unknown;
}

function renderPublicationChannel(channel, state, icon, hasPublication) {
  channel.dataset.state = state.state;
  const status = channel.querySelector("[data-publication-status]");
  if (status.textContent !== state.label) status.textContent = state.label;
  const action = channel.querySelector("[data-publication-action]");
  const busy = state.state === "busy";
  action.hidden = !icon;
  action.disabled = action.hidden || busy;
  if (icon) {
    action.querySelector(".primary-action-label").textContent = state.state === "dirty" ? "Обновить отчёт"
      : state.state === "partial" ? "Продолжить публикацию" : state.action;
    action.querySelector("use").setAttribute("href", `#icon-${icon}`);
  }
  for (const option of channel.querySelectorAll("[data-publication-option]")) {
    option.hidden = !hasPublication || (state.state === "partial" && option.hasAttribute("data-publication-scope"));
    option.disabled = option.hidden || busy;
  }
  const details = channel.querySelector(".publication-details");
  const items = state.details || [];
  details.hidden = !items.length;
  const key = JSON.stringify(items);
  if (key !== details.dataset.items) {
    details.dataset.items = key;
    details.replaceChildren(...items.map(text => Object.assign(document.createElement("li"), { textContent: text })));
  }
}

function publicationTrackerTarget() {
  return window.QaReportTrackerLinks.parse(draft.issueUrl, "jira");
}

function renderPublicationState() {
  renderRetestEntry(document.getElementById("editorRetestEntry"), draft.reportId);
  clearTimeout(publicationStateTimer);
  const link = currentJiraPublication();
  const target = publicationTrackerTarget();
  const state = trackerPublicationState(link, target);
  if (link?.remarkScope) state.details = [window.QaRemarks.publicationLabel(link.remarkScope), ...(state.details || [])];
  const channel = document.getElementById("trackerPublication");
  const provider = target?.provider === "eva" ? "EVA" : target ? "Jira" : "В задачу";
  channel.querySelector(".publication-channel-name").textContent = provider;
  const icons = { missing: "link", fresh: "send", dirty: "upload", partial: "history", busy: "upload" };
  renderPublicationChannel(channel, state, icons[state.state], Boolean(link));
  const exportButton = document.getElementById("publishExportButton");
  exportButton.querySelector(".primary-action-label").textContent = state.action;
  exportButton.disabled = publishInProgress;
  const info = document.getElementById("publicationInfo");
  const markup = publicationInfoMarkup(link, draft.reportId);
  if (renderedTrackerPublicationInfo !== markup) {
    renderedTrackerPublicationInfo = markup;
    info.innerHTML = markup;
    info.hidden = !markup;
  }
  renderSharePublicationState();
}

function runTrackerPublicationAction() {
  closeHeaderDropdowns();
  collectDocumentFields();
  const target = publicationTrackerTarget();
  if (!target) {
    if (draft.issueUrl.trim()) setReportMetadataError(elements.issueUrl, "Проверьте ссылку на задачу");
    setFocusMode(false);
    openContextPanel("taskDetailsPanel");
    elements.issueUrl.focus();
    return;
  }
  const link = currentJiraPublication();
  const state = trackerPublicationState(link, target);
  if (state.state === "current" || state.state === "unknown") {
    const first = link.parts.find(Boolean);
    window.open(window.QaReportJiraPublication.commentUrl(link.issueUrl, first.commentId), "_blank", "noopener");
    return;
  }
  publishToJira();
}

async function rememberJiraPublication(context, parts, split) {
  const api = window.QaReportJiraPublication;
  const now = context.lastPublishedAt || parts.filter(Boolean).at(-1)?.publishedAt || new Date().toISOString();
  context.firstPublishedAt ||= now;
  const link = api.normalize({ ...context, parts, split,
    firstPublishedAt: context.firstPublishedAt || now, lastPublishedAt: now }, context.reportId);
  if (!link) return;
  await writeJiraPublication(context, link);
}

async function writeJiraPublication(context, link, expected = null) {
  const api = window.QaReportJiraPublication;
  if (draft.reportId === context.reportId) {
    if (expected && !api.sameComments(draft.jiraPublication, expected)) return false;
    draft.jiraPublication = link;
    // Undo changes report content; it must not restore a deleted external comment.
    const preserve = text => { const value = JSON.parse(text); value.jiraPublication = api.normalize(link, value.reportId); return JSON.stringify(value); };
    historyCurrent = preserve(historyCurrent);
    undoStack = undoStack.map(preserve); redoStack = redoStack.map(preserve);
    hasUnsavedLocalChanges = true;
    clearTimeout(saveTimer);
    forceLocalDraftSave = true;
    renderPublicationState();
    if (!await saveDraft({ collect: false })) throw new Error(link ? "Отчёт отправлен в Jira, но связь не удалось сохранить. Ссылка доступна под кнопкой публикации — сохраните её перед закрытием страницы." : "Связь сброшена, но изменение не удалось сохранить. Сохраните отчёт перед закрытием страницы.");
    renderPublicationState();
  } else {
    // A response may arrive after switching reports. Patch only the original's metadata.
    const record = await getReportRecord(context.reportId);
    if (draft.reportId === context.reportId) return writeJiraPublication(context, link, expected);
    if (!record) throw new Error(link ? "Отчёт отправлен в Jira, но исходный отчёт уже недоступен в истории." : "Исходный отчёт уже недоступен в истории.");
    if (expected && !api.sameComments(record.document.jiraPublication, expected)) return false;
    record.document.jiraPublication = link;
    record.document.revision = (Number(record.document.revision) || 0) + 1;
    record.document.updatedAt = record.updatedAt = new Date().toISOString();
    record.document.lastSavedBy = tabId; record.document.lastSavedClientId = reportClientId;
    record.historyContentFingerprint = QaReportHistory.contentFingerprint(record.document);
    await dbTransaction("readwrite", store => store.put(record));
  }
  return true;
}

async function updatePublishedComment(link, request) {
  try { return await request(); }
  catch (error) {
    if (window.QaReportJiraPublication.missingComment(error)
      && await writeJiraPublication(link, null, link)) {
      error.publicationLinkCleared = true;
      error.message = "Связанный комментарий не найден. Связь и даты публикации удалены. Опубликуйте отчёт в задачу, чтобы создать новый комментарий.";
    }
    throw error;
  }
}

async function updateLinkedJiraComments(settings, issue, comment, link, signal, context) {
  if (link.format !== comment.format) throw new Error("Формат подключения Jira изменился. Опубликуйте отчёт заново.");
  const comments = link.split ? splitJiraComment(comment) : [comment];
  if (comments.length !== link.parts.length) throw new Error("Изменилось количество частей отчёта. Опубликуйте отчёт заново, чтобы сохранить прежние комментарии.");
  const parts = link.parts.map(part => part && { ...part }), results = [];
  // Check every existing part before changing any of them.
  for (let index = 0; index < comments.length; index++) {
    const part = parts[index];
    if (!part) continue;
    await updatePublishedComment(link, () => publishJiraRequest("/api/jira/update-comment", { ...settings, ...issue,
      token: typeof jiraSecret === "undefined" ? "" : jiraSecret, comment: comments[index],
      commentId: part.commentId, expectedBodyHash: part.bodyHash, checkOnly: true }, { signal }));
  }
  for (let index = 0; index < comments.length; index++) {
    const part = parts[index];
    const result = part ? await updatePublishedComment(link, () => publishJiraRequest("/api/jira/update-comment", { ...settings, ...issue,
      token: typeof jiraSecret === "undefined" ? "" : jiraSecret, comment: comments[index],
      commentId: part.commentId, expectedBodyHash: part.bodyHash }, { signal }))
      : await postJiraComment(settings, issue, comments[index], signal);
    if (!result.verified || !result.commentId) throw new Error("Jira не подтвердила обновление отчёта");
    results.push(result);
    context.lastPublishedAt = result.publishedAt || new Date().toISOString();
    context.updateIncomplete = index < comments.length - 1;
    parts[index] = { commentId: result.commentId, bodyHash: result.bodyHash || "", publishedAt: result.publishedAt || new Date().toISOString() };
    await rememberJiraPublication(context, parts, link.split);
  }
  return results;
}

async function publishToJira(mode = "auto", preset = null) {
  if (publishInProgress) return;
  publishInProgress = true;
  try {
    closeHeaderDropdowns();
    collectDocumentFields();
    if (!await validateReportPublication(!draft.remarks?.length)) return;
    const linked = mode === "new" ? null : currentJiraPublication();
    const actionLabel = linked ? "Обновить" : "Опубликовать";
    if (mode === "new" && currentJiraPublication() && !await askConfirmation("В Jira появится новый комментарий. Прежний останется в задаче, а этот отчёт будет связан с новым.", { title: "Создать новую публикацию?", confirmText: "Создать новую публикацию" })) return;
    if (!await isJiraReadyToPublish()) return;
    document.getElementById("publishScopeTitle").textContent = linked ? "Что обновить в Jira" : "Что опубликовать";
    elements.acceptPublishScopeButton.textContent = actionLabel;
    document.getElementById("publishProgressTitle").textContent = linked ? "Обновление отчёта в Jira" : "Публикация отчёта";
    const scope = await askPublishScope(linked, preset);
    if (!scope) return;
    collectDocumentFields();
    validateTrackerSelection(scope);
    if (!await validateReportPublication(scope.remarkScope?.mode !== "remarks")) return;
    const { sectionIds, statuses } = scope;
    const issue = parseIssueUrl(draft.issueUrl);
    if (linked && !window.QaReportJiraPublication.matching(linked, draft.reportId, issue.issueUrl)) throw new Error("Задача изменилась. Повторите публикацию для выбранной задачи.");
    const publicationReportId = draft.reportId;
    const settings = {};
    await checkBackendCompatibility();
    publishAbortController = new AbortController();
    openPublishProgress();
    setPublishProgress({ step: "prepare", percent: 8, status: "Подготовка отчёта" });
    renderPublicationState();
    await uploadPendingImages(settings, issue, {
      ...scope,
      signal: publishAbortController.signal,
      onProgress: ({ done, total }) => {
        const percent = total ? 15 + Math.round((done / total) * 45) : 55;
        setPublishProgress({
          step: "attachments",
          percent,
          status: total ? `Загрузка вложений: ${done} из ${total}` : "Используем существующие вложения",
        });
      },
    });
    publishAbortController.signal.throwIfAborted();
    if (draft.reportId !== publicationReportId) throw new Error("Открыт другой отчёт. Повторите публикацию из нужного отчёта.");
    collectDocumentFields();
    const comment = { format: "wiki", body: trackerPublicationBody("wiki", scope) };
    setPublishProgress({ step: "comment", percent: 68, status: "Публикация комментария" });
    const context = { reportId: publicationReportId, issueUrl: issue.issueUrl, format: comment.format,
      contentSnapshot: trackerPublicationSnapshot(scope, comment.body),
      sectionIds: [...(sectionIds || draft.sections.map(section => section.id))],
      statuses: [...(statuses || Object.keys(STATUS_META))], tagFilter: scope.tagFilter, excludedRows: scope.excludedRows, includeRetestColumns: scope.includeRetestColumns, remarkScope: scope.remarkScope,
      ...window.QaReportJiraPublication.attachmentOptions(scope), firstPublishedAt: linked?.firstPublishedAt || "" };
    const successfulParts = [];
    const results = linked ? await updateLinkedJiraComments(settings, issue, comment, linked, publishAbortController.signal, context)
      : await publishCommentWithFallback(settings, issue, comment, publishAbortController.signal, async (result, count) => {
        context.lastPublishedAt = result.publishedAt || new Date().toISOString();
        successfulParts.push({ commentId: result.commentId, bodyHash: result.bodyHash || "", publishedAt: result.publishedAt || new Date().toISOString() });
        const parts = [...successfulParts, ...Array.from({ length: count - successfulParts.length }, () => null)];
        await rememberJiraPublication(context, parts, count > 1);
      });
    if (!linked && !successfulParts.length) await rememberJiraPublication(context, results.map(result => ({ commentId: result.commentId, bodyHash: result.bodyHash || "", publishedAt: result.publishedAt || new Date().toISOString() })), results.length > 1);
    setPublishProgress({ step: "verify", percent: 96, status: "Проверка созданного комментария" });
    const result = results.at(-1);
    finishPublishProgress(
      results.length > 1
        ? `Опубликовано комментариев: ${results.length}`
        : linked ? "Отчёт обновлён в Jira" : "Отчёт опубликован",
    );
    showToast(`${linked ? "Обновлено" : "Опубликовано"} в ${issue.issueKey}`);
    if (result?.commentUrl) window.open(result.commentUrl, "_blank", "noopener");
  } catch (error) {
    if (error.name === "AbortError" && publishAbortController?.signal.aborted) {
      finishCancelledPublishProgress();
      return;
    }
    console.error("Ошибка публикации Jira:", error);
    const message = error.status === 413 && mode !== "new" && currentJiraPublication() ? "Обновлённый отчёт слишком большой для связанного комментария. Выберите «Создать новую публикацию»." : friendlyJiraError(error);
    setPublishProgress({
      step:
        error instanceof JiraRequestError && error.path.includes("/attachments")
          ? "attachments"
          : error instanceof JiraRequestError && error.path.includes("/comment")
            ? "comment"
            : "prepare",
      percent: 100,
      status: "Публикация остановлена",
      error: message,
    });
    showToast(message, 9000);
    if (shouldOpenJiraSettings(error)) { openJiraSettings(); setSettingsSection("jira"); }
  } finally {
    publishInProgress = false;
    publishAbortController = null;
    renderPublicationState();
  }
}

const showChecklistPreview = window.QaReportView.createPreview(
  elements.previewModal, openFileViewer, node => extractCodeText(node, { preserveWhitespace: true }),
);
elements.previewModal.addEventListener("close", syncBodyModalOverflow);

function openPreview() {
  const numbers = ChecklistNumbering.rowNumbers(draft);
  showChecklistPreview({
    title: window.QaReportTaskContext.label(window.QaReportTaskContext.forReport(draft)) || issueKeyFromUrl(draft.issueUrl) || "Отчёт о тестировании",
    issueUrl: draft.issueUrl,
    taskInfo: draft.taskInfo,
    environment: draft.environment,
    overallStatus: draft.overallStatus,
    intro: draft.intro,
    tagColors: draft.tagColors,
    sections: window.QaReportTags.filter(draft.sections, window.QaReportTags.editorScope).map(section => ({
      title: ChecklistNumbering.sectionTitle(draft, section),
      columns: section.columns,
      rows: section.rows.filter(row => hasRowContent(row) || row.bugs?.length)
        .map(row => ({ ...row, number: numbers.get(row.id) })),
    })).filter(section => section.rows.length),
  }, reportStatusFilter);
  syncBodyModalOverflow();
}

function selectImportSource(source) {
  importSource = source;
  document.querySelectorAll(".import-source-tab").forEach(tab => {
    const active = tab.dataset.importSource === source;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  elements.markupImportPane.hidden = source !== "markup";
  elements.commentImportPane.hidden = source !== "comment";
  document.getElementById("reportImportPane").hidden = source !== "report";
  resetImportPreview();
  reportDragDepth = 0;
  document.getElementById("reportDropZone").classList.remove("is-dragover");
  elements.importModal.querySelector(".import-body").scrollTop = 0;
}

function setSelectedReportFile(file, errorMessage = "") {
  selectedReportFile = file;
  document.getElementById("reportFileInput").value = "";
  document.getElementById("selectedReportFile").hidden = !file;
  document.getElementById("reportFileEmpty").hidden = Boolean(file);
  document.getElementById("reportDropZone").classList.toggle("has-file", Boolean(file));
  document.getElementById("selectedReportFileSize").textContent = file ? formatFileSize(file.size) : "";
  document.getElementById("chooseReportFileButton").textContent = file ? "Выбрать другой файл" : "Выбрать файл";
  const name = document.getElementById("selectedReportFileName");
  name.textContent = file?.name || ""; name.title = file?.name || "";
  document.getElementById("chooseReportFileButton").setAttribute("aria-label", file ? "Выбрать другой файл .report" : "Выбрать файл .report");
  const error = document.getElementById("reportImportError");
  error.textContent = errorMessage; error.hidden = !errorMessage;
  setImportBusy(importBusy);
}

function selectReportFiles(files) {
  if (importBusy || !files.length) return;
  if (files.length !== 1) return setSelectedReportFile(null, "Выберите один файл формата .report");
  const file = files[0];
  if (!/\.report$/i.test(file.name)) return setSelectedReportFile(null, "Выберите файл формата .report");
  setSelectedReportFile(file);
}

async function openSelectedReportFile() {
  if (!selectedReportFile || importBusy) return;
  const error = document.getElementById("reportImportError");
  if (reportFileBusy || pwaPendingOperations || publishInProgress) {
    error.textContent = "Дождитесь завершения текущей операции с отчётом."; error.hidden = false; return;
  }
  setImportBusy(true); reportFileBusy = true; pwaPendingOperations++;
  error.hidden = true;
  setImportProgress("Открываем отчёт…");
  let message;
  try {
    message = await openReportFile(selectedReportFile, ({ completed, total }) => {
      setImportProgress(total ? "Восстанавливаем вложения…" : "Восстанавливаем отчёт…", completed, total);
    });
  } catch (cause) {
    error.textContent = cause.message || "Не удалось прочитать файл .report."; error.hidden = false;
  } finally {
    reportFileBusy = false; pwaPendingOperations--; setImportBusy(false);
  }
  if (message) {
    closeImport(); showToast(message); elements.importButton.focus();
  } else {
    error.scrollIntoView({ block: "nearest" });
    elements.applyImportButton.focus();
  }
}

function openImport(source = "markup") {
  if (importBusy) return;
  setSelectedReportFile(null);
  selectImportSource(source);
  elements.importMarkup.value = "";
  elements.commentImportUrl.value = "";
  elements.importModal.hidden = false;
  syncBodyModalOverflow();
  (source === "report" ? document.getElementById("chooseReportFileButton") : source === "markup" ? elements.importMarkup : elements.commentImportUrl).focus();
}

function closeImport() {
  if (importBusy) return;
  elements.importModal.hidden = true;
  setSelectedReportFile(null);
  syncBodyModalOverflow();
}

function setFocusMode(enabled) {
  document.querySelector(".app-shell").classList.toggle("focus-mode", enabled);
  document.body.classList.toggle("focus-mode-active", enabled);
  elements.focusExitButton.hidden = !enabled;
  elements.focusModeButton.querySelector("span:last-child").textContent = enabled ? "Выйти" : "Фокус";
  requestAnimationFrame(scheduleStickySectionUpdate);
}

function historyHasFilters() {
  return Boolean(elements.historySearch.value.trim() || elements.historyProjectFilter.value
    || elements.historyParentFilter.value || elements.historyReleaseFilter.value);
}

function updateHistoryResetButton() {
  elements.historyResetFilters.disabled = historyDeleting || !historyHasFilters();
}

function updateHistorySelectionUi() {
  const busy = historyLoading || historyDeleting;
  elements.historySelectionToggle.setAttribute("aria-pressed", String(historySelectionMode));
  elements.historySelectionToggle.disabled = busy;
  elements.historySelectionToolbar.hidden = !historySelectionMode;
  elements.deleteSelectedHistoryButton.hidden = !historySelectionMode;
  elements.deleteSelectedHistoryButton.disabled = busy || !selectedHistoryReportIds.size;
  elements.deleteSelectedHistoryButton.textContent = historyDeleting ? "Удаляем…" : "Удалить выбранные";
  const visibleSelected = selectedHistoryReportIds.size
    ? historyFilteredReports.filter(report => selectedHistoryReportIds.has(report.id)).length : 0;
  const hiddenSelected = selectedHistoryReportIds.size - visibleSelected;
  elements.historySelectionCount.textContent = `Выбрано: ${selectedHistoryReportIds.size}${hiddenSelected > 0 ? ` · Скрыто фильтром: ${hiddenSelected}` : ""}`;
  elements.historySelectAll.checked = historyFilteredReports.length > 0 && visibleSelected === historyFilteredReports.length;
  elements.historySelectAll.indeterminate = visibleSelected > 0 && visibleSelected < historyFilteredReports.length;
  elements.historySelectAll.disabled = busy || !historyFilteredReports.length;
  elements.historySelectionExit.disabled = historyDeleting;
  elements.historySearch.disabled = historyDeleting;
  elements.historyProjectFilter.disabled = historyDeleting;
  elements.historyParentFilter.disabled = historyDeleting;
  elements.historyReleaseFilter.disabled = historyDeleting;
  window.QaReportTaskUI?.disableHistoryActions(historyLoading || historyDeleting);
  updateHistoryResetButton();
  elements.historyList.classList.toggle("history-selecting", historySelectionMode);
  elements.historySort.disabled = historyDeleting;
  elements.closeHistoryButton.disabled = historyDeleting;
  elements.historyList.querySelectorAll("[data-history-select]").forEach(checkbox => {
    checkbox.checked = selectedHistoryReportIds.has(checkbox.dataset.historySelect);
    checkbox.disabled = busy;
    checkbox.closest(".history-item").classList.toggle("selected", checkbox.checked);
  });
  elements.historyList.querySelectorAll(".history-publications").forEach(group => { group.inert = historyDeleting; });
  elements.historyList.querySelectorAll(".history-item-actions button, .history-comment-field, .history-note-edit, .history-cloud-button, [data-history-more]").forEach(control => {
    if (control.disabled !== historyDeleting) control.disabled = historyDeleting;
  });
}

async function setHistorySelectionMode(enabled) {
  if (historyDeleting || historyLoading) return;
  historySelectionMode = enabled;
  if (!enabled) selectedHistoryReportIds.clear();
  updateHistorySelectionUi();
  await flushVisibleHistoryComments();
  if (elements.historyModal.hidden) return;
  const cache = historyReportsCache;
  if (!cache?.visible || !cache.candidates) return renderHistoryList({ reuseReports: true });
  for (const report of cache.visible) syncHistoryCheckbox(cache.cards.get(report).item, report);
  updateHistorySelectionUi();
}

async function deleteHistoryReport(report) {
  if (report.id === draft.reportId) clearTimeout(saveTimer);
  await draftWriteQueue.catch(() => {});
  await deleteReportRecord(report.id);
  selectedHistoryReportIds.delete(report.id);
  if (report.id !== draft.reportId) return;
  clearTimeout(saveTimer);
  clearTimeout(historyTimer);
  draft = normalizeDraft({ ...clone(DEFAULT_DRAFT), draftId: crypto.randomUUID(), reportId: crypto.randomUUID(), publicId: createPublicId() });
  historyCurrent = serializeDraft();
  undoStack = [];
  redoStack = [];
  hasUnsavedLocalChanges = false;
  render();
  updateChecklistUrl(draft.publicId);
  updateHistoryButtons();
  try {
    localStorage.removeItem(DRAFT_LOCATION_KEY);
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
  writeLocalDraftCopy(draft);
}

async function deleteSelectedHistoryReports() {
  if (historyDeleting || historyLoading || !selectedHistoryReportIds.size) return;
  historyDeleting = true;
  updateHistorySelectionUi();
  try {
    await flushVisibleHistoryComments();
    const ids = await dbTransaction("readonly", store => store.getAllKeys());
    const reports = ids.filter(id => selectedHistoryReportIds.has(id)).map(id => ({ id }));
    if (!reports.length) {
      selectedHistoryReportIds.clear();
      await renderHistoryList();
      return;
    }
    const visibleIds = new Set(historyFilteredReports.map(report => report.id));
    const hiddenCount = reports.filter(report => !visibleIds.has(report.id)).length;
    const confirmed = await askConfirmation(`Удалить выбранные чек-листы (${reports.length})?${hiddenCount ? ` В том числе скрытых текущим фильтром: ${hiddenCount}.` : ""}`, {
      title: "Удаление чек-листов", confirmText: "Удалить выбранные", danger: true,
    });
    if (!confirmed) return;
    let deleted = 0;
    for (const report of reports) {
      try {
        await deleteHistoryReport(report);
        deleted++;
      } catch {
        // Keep failed entries selected so the user can retry them.
      }
    }
    await renderHistoryList();
    const failed = reports.length - deleted;
    showToast(failed ? `Удалено: ${deleted}. Не удалось удалить: ${failed}. Повторите удаление выбранных.` : `Удалено чек-листов: ${deleted}`, failed ? 9000 : 3500);
  } catch (error) {
    showToast(`Не удалось удалить выбранные чек-листы: ${error.message}`, 9000);
  } finally {
    historyDeleting = false;
    updateHistorySelectionUi();
  }
}

async function openHistory() {
  elements.historyModal.hidden = false;
  syncBodyModalOverflow();
  await renderHistoryList({ showLoading: true, saveSnapshot: true });
  if (!elements.historyModal.hidden) personalCloud.refreshHistory().catch(() => {});
}

async function saveHistoryCommentNow(report, commentField) {
  const key = `${report.source}:${report.id}`;
  clearTimeout(historyCommentTimers.get(key));
  historyCommentTimers.delete(key);
  if (commentField.__saving) await commentField.__saving;
  const value = commentField.value;
  if (value === (report.historyComment || "")) return;
  const cache = historyReportsCache;
  commentField.__saving = updateLocalReportComment(report.id, value);
  let saved;
  try { saved = await commentField.__saving; }
  finally { commentField.__saving = null; }
  report.historyComment = saved?.historyComment ?? value;
  if (saved?.updatedAt) report.updatedAt = saved.updatedAt;
  if (saved && !historyReportsCache && !elements.historyModal.hidden && cache?.revision + 1 === historyStoreRevision
    && cache.search?.has(report)) {
    cache.search.set(report, historySearchText(report, cache.names));
    cache.revision = historyStoreRevision;
    cache.candidates = null;
    historyReportsCache = cache;
  }
  const dates = commentField.closest(".history-item")?.querySelector(".history-dates");
  if (dates) dates.innerHTML = historyDatesMarkup(report);
  if (report.id === draft.reportId) setSaveStatus("Комментарий сохранён");
}

async function flushVisibleHistoryComments() {
  const fields = [...elements.historyList.querySelectorAll(".history-comment-field")];
  await Promise.allSettled(fields.map((field) => field.__saveHistoryComment?.()));
}

function closeHistory() {
  closeHistoryActionMenus();
  if (historyDeleting) return;
  historySelectionMode = false;
  selectedHistoryReportIds.clear();
  historyFilteredReports = [];
  historyCheckObserver?.disconnect();
  historyMoreObserver?.disconnect();
  flushVisibleHistoryComments().catch(() => setSaveStatus("Ошибка комментария"));
  historyRenderRequestId++;
  setHistoryLoading(false);
  elements.historyModal.hidden = true;
  elements.historyList.innerHTML = "";
  historyReportsCache = null;
  window.QaReportTaskUI.releaseHistory?.();
  syncBodyModalOverflow();
}

function setHistoryLoading(loading) {
  historyLoading = loading;
  elements.historyList.setAttribute("aria-busy", String(loading));
  if (loading) historyFilteredReports = [];
  updateHistorySelectionUi();
  if (!loading) return;
  elements.historyUsage.textContent = "";
  elements.historyList.scrollTop = 0;
  const card = `<div class="history-item history-skeleton" aria-hidden="true">
    <div class="history-item-info">
      <div class="history-skeleton-bar history-skeleton-title"></div>
      <div class="history-skeleton-bar history-skeleton-meta"></div>
    </div>
    <div class="history-skeleton-bar history-skeleton-comment"></div>
    <div class="history-item-actions">
      <div class="history-skeleton-bar history-skeleton-action"></div>
      <div class="history-skeleton-bar history-skeleton-action"></div>
    </div>
  </div>`;
  elements.historyList.innerHTML = `<div class="history-loading-status" role="status">Загружаем историю…</div>${card.repeat(3)}`;
}

async function openHistoryReport(report) {
  await flushVisibleHistoryComments();
  await saveReportSnapshot("before-open-history");
  if (report.id !== draft.reportId) {
    const fullReport = await getReportRecord(report.id);
    if (!fullReport?.document) throw new Error("Отчёт больше не доступен в истории");
    suppressHistory = true;
    try {
      draft = normalizeDraft(clone(fullReport.document));
      historyCurrent = serializeDraft();
      undoStack = [];
      redoStack = [];
      render();
      updateChecklistUrl(draft.publicId);
      saveDraft();
    } finally { suppressHistory = false; }
  }
  closeHistory();
}

function historyDate(value, label) {
  const date = new Date(value);
  const valid = value && Number.isFinite(date.getTime());
  return `<span><span class="history-date-label">${escapeHtml(label)}</span>${valid
    ? `<time datetime="${date.toISOString()}" title="${escapeHtml(date.toLocaleString("ru-RU"))}">${escapeHtml(date.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }))}</time>` : '<span>—</span>'}</span>`;
}

function positionHistoryPopover(panel, trigger) {
  const anchor = trigger.getBoundingClientRect();
  const dialog = elements.historyModal.querySelector(".history-modal").getBoundingClientRect();
  const gutter = 8;
  const gap = 6;
  const topLimit = Math.max(gutter, dialog.top + gutter);
  const bottomLimit = Math.min(innerHeight, dialog.bottom) - gutter;
  const leftLimit = Math.max(gutter, dialog.left + gutter);
  const rightLimit = Math.min(innerWidth, dialog.right) - gutter;
  const below = Math.max(0, bottomLimit - anchor.bottom - gap);
  const above = Math.max(0, anchor.top - gap - topLimit);
  panel.style.maxWidth = `${rightLimit - leftLimit}px`;
  panel.style.maxHeight = `${bottomLimit - topLimit}px`;
  const openBelow = panel.offsetHeight <= below || below >= above;
  panel.style.maxHeight = `${openBelow ? below : above}px`;
  const left = panel.matches(".history-filter-popover") ? anchor.left : anchor.right - panel.offsetWidth;
  panel.style.left = `${Math.max(leftLimit, Math.min(rightLimit - panel.offsetWidth, left))}px`;
  panel.style.top = `${openBelow ? anchor.bottom + gap : anchor.top - gap - panel.offsetHeight}px`;
  panel.dataset.popupSide = openBelow ? "below" : "above";
  panel.__anchorTop = anchor.top;
}

function createHistoryPopover(trigger, content, hover = false) {
  const panel = document.createElement("div");
  panel.className = "history-details-popover";
  panel.id = `history-details-${crypto.randomUUID()}`;
  panel.setAttribute("popover", "manual");
  panel.setAttribute("role", hover ? "tooltip" : "dialog");
  panel.setAttribute("aria-label", trigger.getAttribute("aria-label") || "Публикация отчёта");
  panel.append(content);
  panel.__trigger = trigger;
  trigger.setAttribute("aria-controls", panel.id);
  trigger.setAttribute("aria-expanded", "false");
  if (hover) trigger.setAttribute("aria-describedby", panel.id);
  let timer;
  const open = () => {
    clearTimeout(timer);
    if (panel.__closing || panel.matches(":popover-open")) return;
    closeHistoryActionMenus();
    panel.showPopover();
    trigger.setAttribute("aria-expanded", "true");
    positionHistoryPopover(panel, trigger);
  };
  const close = () => { timer = setTimeout(() => {
    if (document.activeElement !== trigger && panel.matches(":popover-open")) panel.hidePopover();
  }, 160); };
  trigger.addEventListener("click", () => {
    if (!hover && panel.matches(":popover-open")) closeHistoryActionMenus({ restoreFocus: true });
    else open();
  });
  if (hover) {
    trigger.addEventListener("pointerenter", () => { if (matchMedia("(hover: hover)").matches) open(); });
    trigger.addEventListener("pointerleave", close);
    trigger.addEventListener("focus", open);
    trigger.addEventListener("blur", close);
    panel.addEventListener("pointerenter", () => clearTimeout(timer));
    panel.addEventListener("pointerleave", close);
  }
  panel.addEventListener("toggle", event => trigger.setAttribute("aria-expanded", String(event.newState === "open")));
  return panel;
}

let historyActionBusy = false;

async function historyReportAction(report, action) {
  if (historyActionBusy || historyDeleting || publishInProgress || shareReportBusy) return;
  historyActionBusy = true;
  elements.historyList.inert = true;
  try {
    await openHistoryReport(report);
    await action();
  } catch (error) { showToast(`Не удалось выполнить действие: ${error.message}`, 9000); }
  finally { historyActionBusy = false; elements.historyList.inert = false; }
}

function updateHistoryCloudButton(button) {
  const status = personalCloud.historyStatus(button.__report.document, button.__content);
  button.dataset.state = status.state;
  button.title = status.label;
  button.setAttribute("aria-label", status.label);
  button.querySelector("use").setAttribute("href", status.state === "saved" ? "#icon-cloud-check" : "#icon-cloud-upload");
}

// Process visible cards one at a time. Only the comparison result lives as long
// as the card. A filtered out or closed card cannot start a new document read.
function queueHistoryCheck(item) {
  const button = item.querySelector("[data-history-cloud]");
  if (!button || button.__checking) return;
  button.__checking = true;
  historyCheckQueue = historyCheckQueue.then(async () => {
    if (!item.isConnected || !item.__inView) return;
    const report = button.__report;
    const group = item.querySelector(".history-publication-info[data-state=checking]")?.closest(".history-publications");
    if (!group && button.dataset.state !== "checking") return;
    const source = report.id === draft.reportId ? draft : (await getReportRecord(report.id).catch(() => null))?.document;
    if (!item.isConnected || !item.__inView) return;
    if (group) {
      let channels;
      try { channels = historyPublicationChannels(report, source || null); }
      catch { channels = historyPublicationChannels(report, null); }
      const updated = createHistoryPublications(report, channels);
      updated.inert = historyDeleting;
      group.replaceWith(updated);
    }
    if (button.dataset.state === "checking") {
      try { button.__content = source ? personalCloud.fingerprint(source) : null; }
      catch { button.__content = null; }
      updateHistoryCloudButton(button);
    }
  }).catch(() => {
    // One unreadable record must not block comparisons on subsequent cards.
    button.title = "Не удалось сравнить версии";
  }).finally(() => { button.__checking = false; });
}

function updateHistoryStorage(container = elements.historyList) {
  for (const button of container.querySelectorAll("[data-history-cloud]")) {
    updateHistoryCloudButton(button);
    const item = button.closest(".history-item");
    if (button.dataset.state !== "checking" && !item.querySelector(".history-publication-info[data-state=checking]")) continue;
    if (typeof IntersectionObserver !== "function") {
      item.__inView = true;
      queueHistoryCheck(item);
      continue;
    }
    historyCheckObserver ||= new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        target.__inView = isIntersecting;
        clearTimeout(target.__checkTimer);
        // Skip transient cards during a fast scroll or rapidly changing query.
        if (isIntersecting) target.__checkTimer = setTimeout(() => queueHistoryCheck(target), 100);
      }
    });
    clearTimeout(item.__checkTimer);
    item.__inView = false;
    historyCheckObserver.unobserve(item);
    historyCheckObserver.observe(item);
  }
}

function historyPublicationChannels(report, source = report.id === draft.reportId ? draft : undefined) {
  const metadata = source || report.document;
  if (!metadata) return [];
  const pending = source === null ? { state: "unknown", label: "Не удалось сравнить версии" }
    : { state: "checking", label: "Сравниваем версии…" };
  const tracker = historyPublication(report);
  const [shared] = sharedPublications(report.id);
  const channels = [];
  if (shared) channels.push({ type: "link", publication: shared,
    state: source ? sharePublicationState(shared, report.id, { source }) : pending });
  if (tracker) {
    const matches = window.QaReportJiraPublication.matching(tracker, report.id, metadata.issueUrl);
    let state = { state: "missing", label: "Задача изменена", details: ["Публикация связана с прежней задачей. Откройте отчёт, чтобы выбрать дальнейшее действие."] };
    if (matches) state = tracker.contentSnapshot
      ? (source ? trackerPublicationState(tracker, window.QaReportJiraPublication.target(source.issueUrl), source) : pending)
      : { state: "unknown", label: "Версия не сравнена", details: ["Откройте отчёт, чтобы сравнить и обновить публикацию."] };
    channels.push({ type: "tracker", publication: tracker, state });
  }
  return channels;
}

function createHistoryPublications(report, channels = historyPublicationChannels(report)) {
  const group = document.createElement("div");
  group.className = "history-publications";
  group.setAttribute("aria-label", "Публикации отчёта");
  for (const channel of channels) {
    const { type, publication, state } = channel;
    const provider = publication.provider === "eva" ? "EVA" : "Jira";
    const name = type === "link" ? "Отчёт по ссылке" : `Комментарий в ${provider}`;
    const row = document.createElement("section");
    row.className = `history-publication-info history-publication-${type === "link" ? "shared" : "tracker"}`;
    row.dataset.state = state.state;
    row.setAttribute("aria-label", name);
    const heading = document.createElement("div");
    const label = state.state === "dirty" ? "Есть правки" : state.state === "current" ? "Актуально" : state.label;
    heading.innerHTML = `<h4><svg class="ui-icon" aria-hidden="true"><use href="#icon-${type === "link" ? "link" : "comment"}"></use></svg>${escapeHtml(name)}</h4><div class="history-publication-status"><span>${escapeHtml(label)}</span></div>`;
    if (state.details?.length) {
      const details = createSmallButton("", () => {}, false, "info");
      details.className = "history-info-button";
      details.setAttribute("aria-label", state.state === "dirty" ? "Какие правки есть" : "Подробнее о публикации");
      const list = document.createElement("ul");
      for (const text of state.details) list.append(Object.assign(document.createElement("li"), { textContent: text }));
      heading.querySelector(".history-publication-status").append(details, createHistoryPopover(details, list, true));
    }
    const dates = document.createElement("div");
    dates.className = "history-publication-dates";
    const first = type === "link" ? publication.createdAt : publication.firstPublishedAt;
    const last = type === "link" ? publication.updatedAt : publication.lastPublishedAt;
    dates.innerHTML = historyDate(first, "Опубликован") + historyDate(last !== first ? last : null, "Обновлён");
    const actions = document.createElement("div");
    actions.className = "history-publication-actions";
    const comments = type === "tracker" ? publication.parts.flatMap((part, index) => part ? [{
      url: window.QaReportJiraPublication.commentUrl(publication.issueUrl, part.commentId), number: index + 1,
    }] : []) : [];
    const urls = type === "link" ? [sharedReportUrl(publication.id, publication.replyToken)] : comments.map(part => part.url);
    let open;
    if (type === "tracker" && urls.length === 1) {
      open = document.createElement("a");
      open.href = urls[0]; open.target = "_blank"; open.rel = "noopener noreferrer";
      open.setAttribute("aria-label", name);
      open.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#icon-external"></use></svg><span>Открыть</span>';
    } else {
      open = createSmallButton("Открыть", () => {
        if (type !== "link") return;
        const latest = sharedPublications(report.id).find(value => value.id === publication.id);
        if (latest) window.QaReportNavigation.openPage(sharedReportUrl(latest.id, latest.replyToken));
        else showToast("Эта публикация больше не доступна");
      }, false, "external");
      if (type === "tracker" && urls.length > 1) {
        const links = document.createElement("div");
        links.className = "history-publication-parts";
        urls.forEach((url, index) => {
          const link = document.createElement("a");
          link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
          link.textContent = `${provider} · часть ${comments[index].number}`;
          links.append(link);
        });
        open.setAttribute("aria-label", `Открыть части комментария в ${provider}`);
        actions.append(createHistoryPopover(open, links));
      }
      open.disabled = !urls.length;
    }
    open.className = "history-publication-link";
    const copy = createSmallButton("Ссылка", async () => {
      const latest = type === "link" ? sharedPublications(report.id).find(value => value.id === publication.id) : null;
      if (type === "link" && !latest) { showToast("Эта публикация больше не доступна"); return; }
      await writeClipboardText(type === "link" ? sharedReportUrl(latest.id, latest.replyToken) : urls.join("\n"), "Ссылка на публикацию скопирована");
    }, false, "copy");
    copy.className = "history-publication-link";
    copy.setAttribute("aria-label", type === "link" ? "Копировать ссылку на публикацию" : `Копировать ссылку на комментарий в ${provider}`);
    copy.title = copy.getAttribute("aria-label");
    copy.disabled = !urls.length;
    const update = createSmallButton("Обновить", () => historyReportAction(report, async () => {
      if (type === "tracker") {
        if (!window.QaReportJiraPublication.sameComments(currentJiraPublication(), publication)) throw new Error("Связь с комментарием изменилась. Проверьте публикацию в отчёте.");
        await publishToJira();
      } else {
        if (sharedPublications(report.id)[0]?.id !== publication.id) throw new Error("Ссылка изменилась. Откройте публикацию в отчёте.");
        await openShareReport({ currentTarget: document.getElementById("shareReportExportButton") }, state.state === "partial" ? "" : "update");
      }
    }), false, "upload");
    update.className = "history-publication-link history-publication-update";
    update.disabled = ["current", "busy", "missing", "checking"].includes(state.state);
    update.title = state.state === "current" ? "Публикация содержит все сохранённые правки" : "Открыть обновление этой публикации";
    actions.append(open, copy, update);
    row.append(heading, dates, actions);
    group.append(row);
  }
  return group;
}

async function renderHistoryList({ showLoading = false, saveSnapshot = false, reuseReports = false, searchOnly = false, more = false } = {}) {
  if (reuseReports && elements.historyModal.hidden) return;
  closeHistoryActionMenus();
  const requestId = ++historyRenderRequestId;
  if (showLoading) setHistoryLoading(true);
  let cache;
  try {
    if (saveSnapshot) {
      // Let the loading cards paint before collecting a potentially large report.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (requestId !== historyRenderRequestId) return;
      await saveReportSnapshot("open-history").catch(() => {});
    }
    if (requestId !== historyRenderRequestId) return;
    const revision = historyStoreRevision;
    cache = reuseReports && historyReportsCache?.revision === revision ? historyReportsCache : null;
    if (!cache) {
      // Share even an in-flight read when typing immediately after a save.
      cache = { revision, load: getAllHistoryReports(), cards: new Map(), limit: HISTORY_PAGE_SIZE,
        names: loadProjectNames(), colors: loadProjectColors() };
      if (!elements.historyModal.hidden) historyReportsCache = cache;
    }
    cache.reports ||= await cache.load;
  } catch {
    if (requestId !== historyRenderRequestId) return;
    historyReportsCache = null;
    setHistoryLoading(false);
    elements.historyUsage.textContent = "";
    elements.historyList.innerHTML = `<div class="history-empty" role="status"><p>Не удалось загрузить историю</p><button class="button button-secondary" type="button" data-retry-history>Повторить</button></div>`;
    elements.historyList.querySelector("[data-retry-history]")?.addEventListener("click", () => renderHistoryList({ showLoading: true }));
    return;
  }
  if (requestId !== historyRenderRequestId) return;
  if (historyLoading) setHistoryLoading(false);
  if (!cache.search) {
    cache.search = new Map(cache.reports.map(report => [report, historySearchText(report, cache.names)]));
    renderHistoryProjectFilter(cache.reports, cache.names);
    const availableIds = new Set(cache.reports.map(report => report.id));
    for (const id of selectedHistoryReportIds) if (!availableIds.has(id)) selectedHistoryReportIds.delete(id);
  }
  if (!searchOnly || !cache.candidates) cache.candidates = historyCandidates(cache.reports);
  renderHistoryResults(cache, searchOnly, more);
}

function historySearchText(report, names) {
  const projectKey = reportProjectKey(report);
  const taskInfo = window.QaReportTaskContext.forReport(report);
  const taskSearch = [window.QaReportTaskContext.label(taskInfo), window.QaReportTaskContext.label(taskInfo?.parent)].join(" ");
  return `${taskSearch} ${reportIssueLabel(report)} ${report.title} ${report.issueKey} ${report.document?.reportTitle || ""} ${historyReportRelease(report)} ${report.document?.issueUrl ?? report.issueUrl} ${report.historyComment || ""} ${names[projectKey] || projectKey}`.toLowerCase();
}

function historyCandidates(reports) {
  const selectedProject = elements.historyProjectFilter.value;
  const projectReports = selectedProject
    ? reports.filter(report => reportProjectKey(report) === (selectedProject === "none" ? "" : selectedProject)) : reports;
  window.QaReportTaskUI.historyParents(reports, selectedProject, projectReports);
  renderHistoryReleaseFilter(projectReports);
  window.QaReportTaskUI.historyRelease(projectReports);
  const selectedRelease = elements.historyReleaseFilter.value;
  return sortHistoryReports(projectReports.filter(report => {
    const release = historyReportRelease(report);
    if (selectedRelease && selectedRelease !== (release ? `release:${release}` : "none") && !window.QaReportTaskUI.matchesLoadedRelease(report)) return false;
    return window.QaReportTaskUI.historyMatches(report);
  }), elements.historySort.value);
}

function renderHistoryResults(cache, searchOnly, more) {
  const { reports, candidates, cards } = cache;
  const query = elements.historySearch.value.trim().toLowerCase();
  const filtered = query ? candidates.filter(report => cache.search.get(report).includes(query)) : candidates;
  const filter = JSON.stringify([query, elements.historyProjectFilter.value, elements.historyParentFilter.value,
    elements.historyReleaseFilter.value, elements.historySort.value]);
  if (cache.filter !== filter) {
    cache.limit = HISTORY_PAGE_SIZE;
    if (elements.historyList.scrollTop) elements.historyList.scrollTop = 0;
    cache.filter = filter;
  } else if (more) cache.limit += HISTORY_PAGE_SIZE;
  const visible = filtered.slice(0, cache.limit);
  historyFilteredReports = filtered;
  const usage = visible.length < filtered.length
    ? `Показано: ${visible.length} из ${filtered.length}${historyHasFilters() ? ` · Всего: ${reports.length}` : ""}`
    : historyHasFilters() ? `Показано: ${filtered.length} из ${reports.length}` : `Всего: ${reports.length}`;
  if (elements.historyUsage.textContent !== usage) elements.historyUsage.textContent = usage;
  if (searchOnly && !more && cache.visible?.length === visible.length && visible.every((report, i) => report === cache.visible[i])
    && cache.total === filtered.length) {
    // Later pages can contain different selected reports even if the first page is unchanged.
    if (selectedHistoryReportIds.size) updateHistorySelectionUi();
    return;
  }
  const appendFrom = more && cache.visible && cache.visible.every((report, i) => report === visible[i])
    ? cache.visible.length : 0;
  cache.visible = visible;
  cache.total = filtered.length;
  historyMoreObserver?.disconnect();
  if (appendFrom) elements.historyList.querySelector("[data-history-more]")?.remove();
  else {
    historyCheckObserver?.disconnect();
    elements.historyList.innerHTML = "";
  }
  if (!filtered.length) {
    updateHistorySelectionUi();
    const title = reports.length ? "Ничего не найдено" : "Отчётов пока нет";
    elements.historyList.innerHTML = `<div class="history-empty"><p>${title}</p><button class="button button-primary" type="button" data-create-empty-report>Создать</button></div>`;
    window.QaReportTaskUI.renderInventory(elements.historyList);
    elements.historyList.querySelector("[data-create-empty-report]")?.addEventListener("click", () => {
      closeHistory();
      resetDraft();
    });
    return;
  }
  for (const report of visible.slice(appendFrom)) {
    let card = cards.get(report);
    const fresh = !card;
    if (!card) {
      card = createHistoryCard(report, cache.names, cache.colors);
      cards.set(report, card);
    }
    const { item, retestEntry } = card;
    syncHistoryCheckbox(item, report);
    elements.historyList.append(item);
    if (fresh || retestEntry.dataset.retestPublication) renderRetestEntry(retestEntry, report.id, fresh);
    updateHistoryStorage(item);
    window.QaLocalImport?.updateHistoryButtons(item);
  }
  if (visible.length < filtered.length) {
    const next = document.createElement("button");
    next.type = "button";
    next.className = "button button-secondary";
    next.dataset.historyMore = "";
    next.textContent = `Показать ещё ${Math.min(HISTORY_PAGE_SIZE, filtered.length - visible.length)}`;
    const loadMore = async () => {
      if (historyDeleting || next.disabled || !next.isConnected) return;
      const restoreFocus = document.activeElement === next;
      next.disabled = true;
      await renderHistoryList({ reuseReports: true, searchOnly: true, more: true });
      if (restoreFocus) {
        const added = elements.historyList.querySelectorAll(".history-item")[visible.length];
        added?.querySelector("[data-history-select], .history-open-button")?.focus({ preventScroll: true });
      }
    };
    next.addEventListener("click", loadMore);
    elements.historyList.append(next);
    if (typeof IntersectionObserver === "function") {
      historyMoreObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) loadMore();
      }, { root: matchMedia("(max-height: 560px)").matches ? elements.historyList.parentElement : elements.historyList,
        rootMargin: "0px 0px 160px" });
      historyMoreObserver.observe(next);
    }
  }
  if (!appendFrom) {
    window.QaReportTaskUI.renderInventory(elements.historyList);
    updateHistorySelectionUi();
  }
}

function syncHistoryCheckbox(item, report) {
  const previous = item.querySelector("[data-history-select]");
  if (!historySelectionMode) {
    previous?.remove();
    item.classList.remove("selected");
    return;
  }
  item.classList.toggle("selected", selectedHistoryReportIds.has(report.id));
  if (previous) {
    previous.checked = selectedHistoryReportIds.has(report.id);
    return;
  }
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "history-select-checkbox";
  checkbox.dataset.historySelect = report.id;
  checkbox.checked = selectedHistoryReportIds.has(report.id);
  checkbox.setAttribute("aria-label", `Выбрать чек-лист ${reportIssueLabel(report)}, ${reportPublicId(report)}`);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) selectedHistoryReportIds.add(report.id);
    else selectedHistoryReportIds.delete(report.id);
    updateHistorySelectionUi();
  });
  item.querySelector(".history-item-heading").prepend(checkbox);
}

function createHistoryCard(report, names, colors) {
  const item = document.createElement("article");
  item.className = "history-item";
  if (report.id === draft.reportId) {
    item.classList.add("current");
    item.setAttribute("aria-current", "true");
  }
  item.addEventListener("click", event => {
    if (!historySelectionMode || historyDeleting || event.target.closest("input, textarea, button, a, .history-note")) return;
    item.querySelector("[data-history-select]")?.click();
  });
  const info = document.createElement("div");
  info.className = "history-item-info";
  const publicId = reportPublicId(report);
  const issueLabel = reportIssueLabel(report);
  const projectKey = reportProjectKey(report);
  const projectName = names[projectKey] || projectKey || "Без проекта";
  const projectStyle = colors[projectKey] ? ` style="--project-color:${colors[projectKey]}"` : "";
  info.innerHTML = `<div class="history-item-heading"><h3>${escapeHtml(issueLabel)}</h3><span class="history-project-label"${projectStyle} title="${escapeHtml(projectKey || "Без проекта")}">${escapeHtml(projectName)}</span></div><div class="history-item-meta"><div class="history-record-identity"><code>${escapeHtml(publicId)}</code><span class="history-storage"><svg class="ui-icon" role="img" aria-label="В этом браузере"><title>Сохранён в этом браузере</title><use href="#icon-monitor"></use></svg></span></div><span class="history-dates">${historyDatesMarkup(report)}</span></div>`;
  window.QaReportTaskUI.decorateHistory(info.querySelector(".history-item-heading"), report);
  if (report.document?.checklistRun) {
    const run = document.createElement("span");
    run.textContent = checklistRunLabel(report.environment, report.document.checklistRun.number);
    info.querySelector(".history-record-identity").append(run);
  }
  const cloudButton = createSmallButton("", () => historyReportAction(report, () => personalCloud.open()), false, "cloud-upload");
  cloudButton.className = "icon-button history-cloud-button";
  cloudButton.dataset.historyCloud = report.id;
  cloudButton.__report = report;
  info.querySelector(".history-storage").append(cloudButton);
  const commentField = document.createElement("textarea");
  commentField.className = "history-comment-field";
  commentField.rows = 2;
  commentField.maxLength = 1000;
  commentField.hidden = true;
  commentField.setAttribute("aria-label", `Заметка к отчёту ${issueLabel}`);
  const note = document.createElement("div");
  note.className = "history-note";
  const editNote = createSmallButton(report.historyComment || "Добавить заметку", () => {
    editNote.hidden = true;
    commentField.hidden = false;
    commentField.focus();
    commentField.setSelectionRange(commentField.value.length, commentField.value.length);
  }, false, "pencil");
  editNote.className = "button button-ghost history-note-edit";
  editNote.title = "Изменить заметку";
  commentField.addEventListener("input", () => {
    editNote.querySelector("span").textContent = commentField.value || "Добавить заметку";
  });
  commentField.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.stopPropagation(); commentField.blur(); }
  });
  note.append(editNote, commentField);
  commentField.placeholder = "Комментарий к отчёту";
  commentField.value = report.historyComment || "";
  commentField.__saveHistoryComment = () => saveHistoryCommentNow(report, commentField);
  commentField.addEventListener("input", () => {
    const key = `${report.source}:${report.id}`;
    clearTimeout(historyCommentTimers.get(key));
    historyCommentTimers.set(
      key,
      setTimeout(() => {
        saveHistoryCommentNow(report, commentField).catch(() => setSaveStatus("Ошибка комментария"));
      }, 500),
    );
  });
  commentField.addEventListener("blur", () => {
    commentField.hidden = true;
    editNote.hidden = false;
    saveHistoryCommentNow(report, commentField).catch(() => setSaveStatus("Ошибка комментария"));
  });
  const actions = document.createElement("div");
  actions.className = "history-item-actions";
  const openButton = createSmallButton("Редактор", async () => {
    openButton.disabled = true;
    try {
      await openHistoryReport(report);
      showToast("Отчёт восстановлен из истории");
    } catch (error) { showToast(`Не удалось открыть отчёт: ${error.message}`, 9000); }
    finally { openButton.disabled = false; }
  }, false, "eye");
  openButton.classList.add("history-open-button");
  const aiButton = createSmallButton("AI", () => {}, false, "robot");
  aiButton.classList.remove("button-ghost");
  aiButton.setAttribute("data-history-ai", report.id);
  aiButton.setAttribute("aria-label", `Приём результатов от ИИ для ${issueLabel}, ${publicId}`);
  aiButton.setAttribute("aria-haspopup", "dialog");
  const aiPanel = window.QaHistoryControls?.ai(report, aiButton);
  const copyButton = createSmallButton("Создать копию", async () => {
    copyButton.disabled = true;
    try {
      await flushVisibleHistoryComments();
      await saveReportSnapshot("before-copy-history");
      const fullReport = await getReportRecord(report.id);
      if (!fullReport?.document) throw new Error("Отчёт больше не доступен в истории");
      draft = normalizeDraft(clone(fullReport.document));
      delete draft.checklistRun;
      draft.draftId = crypto.randomUUID();
      draft.reportId = crypto.randomUUID();
      draft.jiraPublication = null;
      draft.publicId = createPublicId();
      historyCurrent = serializeDraft();
      undoStack = [];
      redoStack = [];
      render();
      updateChecklistUrl(draft.publicId);
      saveDraft();
      closeHistory();
      showToast("Создана копия отчёта");
    } catch (error) { showToast(`Не удалось создать копию: ${error.message}`, 9000); }
    finally { copyButton.disabled = false; }
  }, false, "copy");
  const deleteButton = createSmallButton("Удалить из браузера", async () => {
    const confirmed = await askConfirmation(`Удалить отчёт «${report.title}»?`, {
      title: "Удаление отчёта",
      confirmText: "Удалить",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await flushVisibleHistoryComments();
      await deleteHistoryReport(report);
    } catch (error) {
      showToast(`Не удалось удалить чек-лист: ${error.message}`, 9000);
    }
    await renderHistoryList();
  }, true, "trash");
  const linkButton = createSmallButton("Копировать локальную ссылку", async () => {
    const id = normalizePublicId(report.publicId || report.document?.publicId);
    if (!id) { showToast("У отчёта пока нет ссылки"); return; }
    await writeClipboardText(new URL(`/report/${id}`, window.location.origin).href,
      report.source === "local" ? "Ссылка скопирована — локальный отчёт доступен в этом браузере" : "Ссылка на отчёт скопирована");
  }, false, "link");
  linkButton.title = report.source === "local" ? "Локальный отчёт: ссылка работает в этом браузере" : "Скопировать ссылку на этот отчёт";
  const cloudMenuButton = createSmallButton("Сохранить в облако", () => historyReportAction(report, () => personalCloud.open()), false, "cloud-upload");
  actions.append(openButton, aiButton, ...(aiPanel ? [aiPanel] : []), createHistoryMoreMenu(report, [linkButton, copyButton, cloudMenuButton, deleteButton]));
  item.append(info, actions, note);
  const publications = createHistoryPublications(report);
  if (publications.children.length) item.append(publications);
  const retestEntry = document.createElement("div");
  retestEntry.className = "retest-entry";
  retestEntry.dataset.retestReport = report.id;
  retestEntry.setAttribute("aria-live", "polite");
  info.querySelector(".history-item-heading").append(retestEntry);
  return { item, retestEntry };
}

function createSmallButton(label, action, danger = false, icon = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button button-ghost history-action${danger ? " danger-text" : ""}`;
  button.innerHTML = `${icon ? `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${icon}"></use></svg>` : ""}<span>${escapeHtml(label)}</span>`;
  button.addEventListener("click", action);
  return button;
}

function closeHistoryActionMenus({ restoreFocus = false } = {}) {
  const menus = [...document.querySelectorAll(".history-action-menu:popover-open, .history-details-popover:popover-open")];
  for (const menu of menus) {
    menu.hidePopover();
    menu.__trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) { menu.__closing = true; menu.__trigger.focus(); menu.__closing = false; }
  }
  return menus.length > 0;
}

function createHistoryMoreMenu(report, controls) {
  const group = document.createElement("div"); group.className = "history-more";
  const trigger = document.createElement("button");
  trigger.type = "button"; trigger.className = "button history-more-button";
  trigger.title = "Другие действия";
  trigger.setAttribute("aria-label", `Другие действия с отчётом ${reportIssueLabel(report)}`);
  trigger.setAttribute("aria-haspopup", "menu"); trigger.setAttribute("aria-expanded", "false");
  trigger.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#icon-more"></use></svg>';
  const menu = document.createElement("div");
  menu.className = "history-action-menu"; menu.id = `history-actions-${report.id}`;
  menu.setAttribute("popover", "auto"); menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Действия с отчётом"); menu.__trigger = trigger;
  trigger.setAttribute("aria-controls", menu.id);
  for (const control of controls) {
    control.className = `history-menu-item${control.classList.contains("danger-text") ? " danger-text" : ""}`;
    control.setAttribute("role", "menuitem");
    control.addEventListener("click", () => closeHistoryActionMenus(), { capture: true });
    menu.append(control);
  }
  group.append(trigger, menu);
  trigger.addEventListener("click", () => {
    if (menu.matches(":popover-open")) { closeHistoryActionMenus(); return; }
    closeHistoryActionMenus(); menu.showPopover();
    positionHistoryPopover(menu, trigger);
    trigger.setAttribute("aria-expanded", "true"); controls[0].focus();
  });
  trigger.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); trigger.click(); }
  });
  menu.addEventListener("toggle", event => trigger.setAttribute("aria-expanded", String(event.newState === "open")));
  menu.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    const items = [...menu.querySelectorAll("button:not([hidden]):not(:disabled)")];
    if (!items.length) return;
    event.preventDefault();
    const next = items.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  });
  return group;
}


function insertHtmlAtCursor(html) {
  activeEditor.focus();
  document.execCommand("insertHTML", false, html);
  activeEditor.dispatchEvent(new Event("input", { bubbles: true }));
}

// Keep a paste separate from typing that has not reached the debounced history yet.
function recordClipboardInsertion(insert) {
  if (activeEditor?.matches(".rm-rich-editor")) { insert(); return; }
  collectDocumentFields();
  const before = serializeDraft();
  insert();
  collectDocumentFields();
  clearTimeout(historyTimer);
  const after = serializeDraft();
  if (after === before) return;
  if (historyCurrent !== before) undoStack.push(historyCurrent);
  undoStack.push(before);
  historyCurrent = after;
  redoStack = [];
  updateHistoryButtons();
}

function insertHtmlAtSelection(html, preferredRange = null) {
  const selection = window.getSelection();
  const preferredNode = preferredRange?.commonAncestorContainer;
  let range =
    preferredRange && preferredNode?.isConnected && activeEditor.contains(preferredNode)
      ? preferredRange.cloneRange()
      : selection?.rangeCount && activeEditor.contains(selection.anchorNode)
        ? selection.getRangeAt(0)
        : null;
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(activeEditor);
    range.collapse(false);
  }
  range.deleteContents();
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  const lastNode = fragment.lastChild;
  range.insertNode(fragment);
  if (lastNode) {
    range.setStartAfter(lastNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    savedEditorRange = range.cloneRange();
  }
  activeEditor.normalize();
  activeEditor.dispatchEvent(new Event("input", { bubbles: true }));
}

function cleanEditorHtml(editor) {
  const clone = editor.cloneNode(true);
  clone.querySelectorAll("[data-editor-ui]").forEach((item) => item.remove());
  clone.querySelectorAll(".cell-code-block").forEach((block) => {
    block.classList.remove("code-collapsed", "code-expanded", "code-selected", "code-dragging");
    delete block.dataset.previousColumnWidth;
    delete block.dataset.dragBound;
    block.removeAttribute("draggable");
    block.removeAttribute("tabindex");
  });
  clone.querySelectorAll(".cell-image").forEach((figure) => {
    figure.classList.remove("image-selected", "image-dragging");
    delete figure.dataset.dragBound;
    figure.removeAttribute("draggable");
    figure.removeAttribute("tabindex");
  });
  clone.querySelectorAll(".cell-file").forEach((card) => {
    card.classList.remove("file-selected");
    card.removeAttribute("tabindex");
  });
  return sanitizeRichHtml(clone.innerHTML);
}

function cssColorToHex(color) {
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color.toLowerCase();
  const match = String(color).match(/\d+(?:\.\d+)?/g);
  if (!match || match.length < 3) return color;
  return `#${match
    .slice(0, 3)
    .map((value) => Math.max(0, Math.min(255, Number(value))).toString(16).padStart(2, "0"))
    .join("")}`;
}

async function writeClipboardText(value, successMessage = "Скопировано") {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    document.body.append(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
  showToast(successMessage);
}

function codeSnippetHtml(language, code, width = "") {
  const widthStyle = width ? ` style="width:${escapeHtml(width)}"` : "";
  return `<pre class="cell-code-block" data-qa-code-snippet="true" data-language="${escapeHtml(language || "text")}"${widthStyle}><code>${escapeHtml(code)}</code></pre>`;
}

async function copyCodeSnippet(block, language, code) {
  const jiraCode = `{code}\n${code}\n{code}`;
  const html = codeSnippetHtml(language, code, block.style.width || "");
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error("Расширенный буфер обмена не поддерживается");
    }
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([jiraCode], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    showToast("Код скопирован: Jira-разметка и сниппет");
  } catch {
    await writeClipboardText(jiraCode, "Код скопирован в разметке Jira");
  }
}

function highlightJson(code) {
  const escaped = escapeHtml(code);
  return escaped.replace(
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"\s*:)|("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (match, key, string, literal, number) => {
      if (key) return `<span class="code-key">${key}</span>`;
      if (string) return `<span class="code-string">${string}</span>`;
      if (literal) return `<span class="code-literal">${literal}</span>`;
      if (number) return `<span class="code-number">${number}</span>`;
      return match;
    },
  );
}

function createObjectActionButton({ icon, title, className = "", action }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `object-action-button ${className}`.trim();
  button.title = title;
  button.setAttribute("aria-label", title);
  button.append(createUiIcon(icon));
  button.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    await action(event, button);
  });
  return button;
}

function createImageResizeHint() {
  const hint = document.createElement("span");
  hint.className = "image-resize-hint";
  hint.dataset.editorUi = "true";
  hint.contentEditable = "false";
  hint.title = "Потяните угол, чтобы изменить размер";
  hint.setAttribute("aria-hidden", "true");
  hint.innerHTML =
    '<svg viewBox="0 0 20 20" focusable="false">' +
    '<path d="M6 14 14 6" />' +
    '<path d="M10.5 6H14v3.5" />' +
    '<path d="M9.5 14H6v-3.5" />' +
    "</svg>";
  return hint;
}

function highlightCodeBlock(block) {
  const code = extractCodeText(block);
  let codeElement = block.querySelector(":scope > code");
  if (!codeElement) {
    codeElement = document.createElement("code");
    block.replaceChildren(codeElement);
  }
  codeElement.innerHTML = escapeHtml(code);
  block.querySelectorAll(":scope > [data-editor-ui]").forEach((item) => item.remove());
  const lines = code.split("\n").length;
  block.classList.remove("code-collapsed", "code-expanded");
  block.classList.add("code-preview");
  block.tabIndex = 0;
  block.setAttribute("aria-label", `Код, ${lines} ${pluralizeLines(lines)}. Открыть код`);

  const meta = document.createElement("span");
  meta.className = "code-preview-meta";
  meta.dataset.editorUi = "true";
  meta.contentEditable = "false";
  meta.textContent = `Код · ${lines} ${pluralizeLines(lines)}`;

  const controls = document.createElement("span");
  controls.className = "object-action-panel code-controls";
  controls.dataset.editorUi = "true";
  controls.contentEditable = "false";

  const copyButton = createObjectActionButton({
    icon: "copy",
    title: "Копировать код",
    className: "code-copy",
    action: () => copyCodeSnippet(block, block.dataset.language || "text", code),
  });
  const menuButton = createObjectActionButton({
    icon: "more",
    title: "Действия с кодом",
    className: "code-menu",
    action: (_event, button) =>
      showFloatingMenu(button, [
        {
          label: "Преобразовать в текст",
          icon: "code",
          action: () => convertCodeSnippetToText(block),
        },
      ]),
  });
  const deleteButton = createObjectActionButton({
    icon: "trash",
    title: "Удалить фрагмент кода",
    className: "object-action-danger code-delete",
    action: () => deleteEditorObject(block, "Фрагмент кода удалён — отменить можно через Ctrl/Cmd+Z"),
  });
  controls.append(copyButton, deleteButton, menuButton);
  block.prepend(meta, controls);
  enableCodeObject(block);
}

function pluralizeLines(count) {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return "строк";
  if (mod10 === 1) return "строка";
  if (mod10 >= 2 && mod10 <= 4) return "строки";
  return "строк";
}

function highlightCodeBlocks(root = document) {
  root.querySelectorAll("pre.cell-code-block").forEach((block) => {
    ensureCodeBlockBoundaries(block);
    highlightCodeBlock(block);
  });
}

function ensureCodeBlockBoundaries(block) {
  ensureMediaBoundaries(block);
}

function getCodeColumnContext(block) {
  const editor = block.closest(".cell-editor");
  const sectionElement = block.closest(".check-section");
  if (!editor || !sectionElement) return null;
  const section = draft.sections.find((item) => item.id === sectionElement.dataset.sectionId);
  const column = section?.columns.find((item) => item.id === editor.dataset.columnId);
  if (!column) return null;
  const header = sectionElement.querySelector(`th[data-column-id="${column.id}"]`);
  const columnIndex = header ? [...header.parentElement.children].indexOf(header) : -1;
  if (columnIndex < 0) return null;
  return { editor, sectionElement, section, column, columnIndex };
}

function applyColumnWidth(context, width) {
  context.column.width = Math.max(140, Math.min(1000, Math.round(width)));
  updateSectionColumnLayout(
    context.sectionElement,
    context.columnIndex,
    context.column.width,
    getSectionTableWidth(context.section),
  );
  scheduleSave();
}

function expandColumnForCode(block) {
  const context = getCodeColumnContext(block);
  if (!context) return;
  if (!block.dataset.previousColumnWidth) {
    block.dataset.previousColumnWidth = String(Number(context.column.width) || 240);
  }
  const desiredWidth = Math.min(
    1000,
    Math.max(Number(context.column.width) || 240, block.scrollWidth + 44),
  );
  if (desiredWidth > (Number(context.column.width) || 240)) {
    applyColumnWidth(context, desiredWidth);
  }
}

function restoreColumnAfterCode(block) {
  const context = getCodeColumnContext(block);
  const previousWidth = Number(block.dataset.previousColumnWidth);
  if (!context || !previousWidth) return;
  const anotherExpandedBlock = context.sectionElement.querySelector(
    `.cell-editor[data-column-id="${context.column.id}"] .cell-code-block.code-expanded`,
  );
  delete block.dataset.previousColumnWidth;
  if (!anotherExpandedBlock) applyColumnWidth(context, previousWidth);
}

function selectCodeBlock(block) {
  document.querySelectorAll(".cell-code-block.code-selected").forEach((item) => {
    if (item !== block) item.classList.remove("code-selected");
  });
  document.querySelectorAll(".cell-image.image-selected").forEach((item) => item.classList.remove("image-selected"));
  block.classList.add("code-selected");
  block.tabIndex = 0;
  block.focus({ preventScroll: true });
}

function commitCodeChange(block) {
  const editor = block.closest(".cell-editor, .intro-editor");
  editor?.dispatchEvent(new Event("input", { bubbles: true }));
}

function startCodeResize(event, block) {
  event.preventDefault();
  event.stopPropagation();
  selectCodeBlock(block);
  suppressObjectOpenUntil.set(block, Date.now() + 500);
  const editor = block.closest(".cell-editor, .intro-editor");
  const startX = event.clientX;
  const startWidth = block.getBoundingClientRect().width;
  const maxWidth = Math.max(160, editor?.clientWidth || startWidth);
  document.body.classList.add("resizing-code");
  const onMove = (moveEvent) => {
    const width = Math.max(160, Math.min(maxWidth, startWidth + moveEvent.clientX - startX));
    block.style.width = `${Math.round(width)}px`;
  };
  const onEnd = () => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onEnd);
    document.removeEventListener("pointercancel", onEnd);
    document.body.classList.remove("resizing-code");
    suppressObjectOpenUntil.set(block, Date.now() + 300);
    commitCodeChange(block);
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onEnd);
  document.addEventListener("pointercancel", onEnd);
}

function rangeFromPoint(x, y, editor) {
  const nativeRange =
    document.caretRangeFromPoint?.(x, y) ||
    document.caretPositionFromPoint?.(x, y);
  if (nativeRange?.offsetNode) {
    if (!editor.contains(nativeRange.offsetNode)) return null;
    const converted = document.createRange();
    converted.setStart(nativeRange.offsetNode, nativeRange.offset);
    converted.collapse(true);
    return converted;
  }
  return nativeRange && editor.contains(nativeRange.startContainer) ? nativeRange : null;
}

function enableCodeObject(block) {
  block.draggable = true;
  if (block.dataset.dragBound === "true") return;
  block.dataset.dragBound = "true";
  block.addEventListener("dragstart", (event) => {
    if (event.target.closest("[data-editor-ui]")) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    const language = block.dataset.language || "text";
    const code = extractCodeText(block);
    draggedCodeBlock = block;
    suppressObjectOpenUntil.set(block, Date.now() + 500);
    block.classList.add("code-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `{code}\n${code}\n{code}`);
    event.dataTransfer.setData("text/html", codeSnippetHtml(language, code, block.style.width || ""));
  });
  block.addEventListener("dragend", () => {
    block.classList.remove("code-dragging");
    suppressObjectOpenUntil.set(block, Date.now() + 300);
    draggedCodeBlock = null;
    document.querySelectorAll(".code-drop-target").forEach((item) => item.classList.remove("code-drop-target"));
  });
}

function parseCodeFromClipboard(html, plainText) {
  if (html) {
    const container = document.createElement("div");
    container.innerHTML = html;
    const block = container.querySelector("pre[data-qa-code-snippet], pre.cell-code-block");
    if (block) {
      return {
        language: block.dataset.language || detectCodeLanguage(block.textContent || ""),
        code: block.textContent || "",
        width: block.style.width || "",
      };
    }
  }
  const fenced = String(plainText || "").match(/^\s*```([a-z0-9_-]*)[^\n]*\n([\s\S]*?)\n```\s*$/i);
  if (fenced) {
    return {
      language: (fenced[1] || detectCodeLanguage(fenced[2])).trim().toLowerCase(),
      code: fenced[2],
      width: "",
    };
  }
  const match = String(plainText || "").match(/^\s*\{code(?::([^}]+))?\}\r?\n?([\s\S]*?)\r?\n?\{code\}\s*$/i);
  if (!match) return null;
  return {
    language: (match[1] || detectCodeLanguage(match[2])).trim().toLowerCase(),
    code: match[2],
    width: "",
  };
}

function insertCodeSnippet(editor, snippet, range = null) {
  activeEditor = editor;
  const code = formatCode(snippet.code);
  const language = String(snippet.language || detectCodeLanguage(code) || "text").toLowerCase();
  const html = `${codeSnippetHtml(language, code, snippet.width)}<p><br></p>`;
  insertHtmlAtSelection(html, range);
  highlightCodeBlocks(editor);
}

function textToEditorHtml(value) {
  return escapeHtml(String(value || "")).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>");
}

function stripInlineColors(root) {
  root.querySelectorAll?.("span[style], font[color]").forEach((node) => {
    if (node.matches("span[style]")) node.style.color = "";
    if (node.matches("font[color]")) node.removeAttribute("color");
    const element = node;
    if (element.getAttribute("style") === "") element.removeAttribute("style");
    if (
      element.tagName === "FONT" ||
      (element.tagName === "SPAN" && !element.getAttribute("style") && !element.attributes.length)
    ) {
      element.replaceWith(...element.childNodes);
    }
  });
}

function wrapSelectionWithColor(range, color) {
  const fragment = range.extractContents();
  stripInlineColors(fragment);
  const span = document.createElement("span");
  span.style.color = color;
  span.append(fragment);
  range.insertNode(span);
  range.setStartAfter(span);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  savedEditorRange = range.cloneRange();
}

function convertCodeSnippetToText(block) {
  const editor = block.closest(".cell-editor, .intro-editor");
  if (!editor) return;
  if (block.matches(".cell-code-block.code-expanded")) restoreColumnAfterCode(block);
  const code = extractCodeText(block);
  const replacement = document.createElement("p");
  replacement.innerHTML = textToEditorHtml(code) || "<br>";
  block.replaceWith(replacement);
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  showToast("Код преобразован в текст — отменить можно через Ctrl/Cmd+Z");
}

function deleteEditorObject(object, message) {
  const editor = object.closest(".cell-editor, .intro-editor");
  if (object.matches(".cell-code-block.code-expanded")) restoreColumnAfterCode(object);
  object.remove();
  editor?.dispatchEvent(new Event("input", { bubbles: true }));
  showToast(message);
}

function openCodeEditor(block) {
  editingCodeBlock = block;
  codeEditorInitialValue = extractCodeText(block);
  codeEditorTextViews = window.QaReportFilePreview.textViews(codeEditorInitialValue, readableCodeText);
  elements.codeEditorReadable.checked = true;
  elements.codeEditorTextarea.value = codeEditorTextViews.value(true);
  elements.codeEditorModal.hidden = false;
  updateCodeEditorState();
  setCodeEditorBackgroundInert(true);
  syncBodyModalOverflow();
  requestAnimationFrame(() => elements.codeEditorTextarea.focus());
}

function readableCodeText(value) {
  return window.QaReportFilePreview.readableCode(value);
}

function updateCodeEditorState() {
  updateCodeEditorLineNumbers();
  const lineCount = Math.max(1, elements.codeEditorTextarea.value.split("\n").length);
  elements.codeEditorLanguage.textContent = `${lineCount} ${pluralizeLines(lineCount)}`;
  const dirty = codeEditorIsDirty();
  elements.codeEditorState.textContent = dirty ? "Есть несохранённые изменения" : "Изменений нет";
  // Saving the readable representation is optional; displaying it is not an edit.
  elements.saveCodeButton.disabled = !dirty &&
    elements.codeEditorTextarea.value === codeEditorInitialValue.replace(/\r\n?/g, "\n");
}

function setCodeEditorBackgroundInert(inert) {
  document.querySelectorAll(".topbar, .workspace, #focusExitButton, #feedbackButton").forEach((element) => {
    element.inert = inert;
  });
}

function updateCodeEditorLineNumbers() {
  const lineCount = Math.max(1, elements.codeEditorTextarea.value.split("\n").length);
  elements.codeEditorLineNumbers.textContent = Array.from(
    { length: lineCount },
    (_, index) => index + 1,
  ).join("\n");
  elements.codeEditorLineNumbers.scrollTop = elements.codeEditorTextarea.scrollTop;
}

function codeEditorIsDirty() {
  return (
    !elements.codeEditorModal.hidden &&
    Boolean(editingCodeBlock) &&
    (codeEditorTextViews?.hasEdits() || elements.codeEditorTextarea.value !==
      (codeEditorTextViews?.value(elements.codeEditorReadable.checked) ?? codeEditorInitialValue).replace(/\r\n?/g, "\n"))
  );
}

function saveCodeChanges() {
  if (!editingCodeBlock?.isConnected) return closeCodeEditor(true);
  const code = elements.codeEditorReadable.checked ? readableCodeText(elements.codeEditorTextarea.value) : elements.codeEditorTextarea.value;
  let codeElement = editingCodeBlock.querySelector(":scope > code");
  if (!codeElement) {
    codeElement = document.createElement("code");
    editingCodeBlock.append(codeElement);
  }
  codeElement.textContent = code;
  codeEditorInitialValue = code;
  highlightCodeBlock(editingCodeBlock);
  commitCodeChange(editingCodeBlock);
  closeCodeEditor(true);
  showToast("Изменения кода сохранены");
}

async function closeCodeEditor(force = false) {
  if (!force && codeEditorIsDirty()) {
    const confirmed = await askConfirmation(
      "Изменения кода не сохранены. Закрыть редактор и потерять их?",
      { title: "Несохранённый код", confirmText: "Закрыть без сохранения", danger: true },
    );
    if (!confirmed) return false;
  }
  elements.codeEditorModal.hidden = true;
  setCodeEditorBackgroundInert(false);
  syncBodyModalOverflow();
  editingCodeBlock = null;
  codeEditorInitialValue = "";
  codeEditorTextViews = null;
  return true;
}

function openMediaViewer(image) {
  elements.mediaViewerImage.src = image.src;
  elements.mediaViewerImage.alt = image.dataset.fileName || "Вложение";
  elements.mediaViewerModal.hidden = false;
  syncBodyModalOverflow();
}

function closeMediaViewer() {
  elements.mediaViewerModal.hidden = true;
  elements.mediaViewerImage.removeAttribute("src");
  syncBodyModalOverflow();
}

function detectCodeLanguage(code) {
  const source = String(code || "").trim();
  if (!source) return "text";
  try {
    const parsed = JSON.parse(source);
    if (parsed && typeof parsed === "object") return "json";
  } catch {}
  if (/^(?:<!doctype|<\?xml|<[\w:-]+[\s>])/i.test(source)) return "html";
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+/m.test(source)) return "http";
  if (/\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\b/i.test(source)) return "sql";
  if (/^\s*(?:#!\/.*\b(?:bash|sh)|(?:npm|yarn|pnpm|git|curl|docker)\s+)/m.test(source)) return "bash";
  if (/\b(?:interface|type)\s+\w+\s*[={]|:\s*(?:string|number|boolean)\b/.test(source)) return "typescript";
  if (/\b(?:const|let|var|function|=>|console\.log|import\s.+from|export\s+(?:default|const|function))\b/.test(source)) return "javascript";
  if (/^\s*(?:def|class)\s+\w+|^\s*(?:from\s+\S+\s+import|import\s+\S+)|\bprint\(/m.test(source)) return "python";
  if (/\b(?:public|private|protected)\s+(?:static\s+)?(?:class|void|String|int|boolean)\b/.test(source)) return "java";
  if (/[.#][\w-]+\s*\{[^}]*:[^}]*\}/s.test(source)) return "css";
  if (source.includes("\n") && /^[\w.-]+:\s+\S+/m.test(source) && !/[{};]/.test(source)) return "yaml";
  return "text";
}

function formatCode(code) {
  const source = String(code || "").replace(/\r\n?/g, "\n").replace(/\t/g, "  ").trim();
  if (!source) return "";
  try {
    return JSON.stringify(JSON.parse(source), null, 2);
  } catch {
    return source;
  }
}

function looksLikeCode(value) {
  const source = String(value || "").trim();
  if (!source) return false;
  const hasCyrillic = /[а-яё]/i.test(source);
  const detectedLanguage = detectCodeLanguage(source);
  if (detectedLanguage !== "text") {
    if (!hasCyrillic) return true;
    return /[{}()[\];]|^\s*(?:const|let|var|function|import|export|class|def|SELECT|INSERT|UPDATE|DELETE)\b/im.test(source);
  }
  if (!source.includes("\n")) return false;

  const lines = source.split("\n").map((line) => line.trimEnd());
  const meaningfulLines = lines.filter((line) => line.trim());
  if (!meaningfulLines.length) return false;
  if (hasCyrillic) return false;

  const jsonishStart = /^[\s]*[{\[]/.test(source);
  const indentedLines = meaningfulLines.filter((line) => /^(?:\s{2,}|\t)\S/.test(line)).length;
  const structuralLines = meaningfulLines.filter((line) =>
    /(?:=>|[{}[\];]|\)\s*[,;]?$)/.test(line),
  ).length;
  const codeAssignmentLines = meaningfulLines.filter((line) =>
    /^\s*(?:const|let|var|return|await|this\.|[\w$.[\]'"]+)\s*(?:=|\+=|-=|=>)\s*/.test(line),
  ).length;
  const objectLikeLines = meaningfulLines.filter((line) =>
    /^\s*["']?[\w$.-]+["']?\s*:\s*.+,?\s*$/.test(line),
  ).length;
  const commandLines = meaningfulLines.filter((line) =>
    /^\s*(?:npm|yarn|pnpm|git|curl|docker|kubectl|ssh|cd|mkdir|rm|cp|mv)\b/.test(line),
  ).length;
  const codeScore =
    (jsonishStart ? 3 : 0) +
    indentedLines +
    structuralLines +
    codeAssignmentLines * 2 +
    objectLikeLines +
    commandLines * 2;

  return (
    (jsonishStart && structuralLines >= 1) ||
    codeScore >= 4 ||
    codeAssignmentLines >= 2 ||
    commandLines >= 2
  );
}

function isPlainUrl(value) {
  return /^(?:https?:\/\/|www\.)[^\s]+$/i.test(String(value || "").trim());
}

function normalizeLinkUrl(value) {
  const url = String(value || "").trim();
  return /^www\./i.test(url) ? `https://${url}` : url;
}

function linkifyPlainText(value) {
  const source = String(value || "");
  const pattern = /(?:https?:\/\/|www\.)[^\s]+/gi;
  let output = "";
  let offset = 0;
  for (const match of source.matchAll(pattern)) {
    output += escapeHtml(source.slice(offset, match.index));
    output += `<a href="${escapeHtml(normalizeLinkUrl(match[0]))}" target="_blank" rel="noopener noreferrer">${escapeHtml(match[0])}</a>`;
    offset = match.index + match[0].length;
  }
  return `${output}${escapeHtml(source.slice(offset))}`.replace(/\r?\n/g, "<br>");
}

function insertCodeBlock() {
  if (!activeEditor?.matches(".cell-editor, .intro-editor")) return;
  const rangeNode = savedEditorRange?.commonAncestorContainer;
  const range =
    savedEditorRange && rangeNode?.isConnected && activeEditor.contains(rangeNode)
      ? savedEditorRange.cloneRange()
      : null;
  const selection = range && !range.collapsed ? range.toString() : "";
  const code = formatCode(selection);
  const language = detectCodeLanguage(code);
  const marker = crypto.randomUUID();
  const html = `<pre class="cell-code-block" data-new-code="${marker}" data-language="${language}"><code>${escapeHtml(code)}</code></pre><p><br></p>`;
  insertHtmlAtSelection(html, range);
  highlightCodeBlocks(activeEditor);
  const inserted = activeEditor.querySelector(`pre[data-new-code="${marker}"]`);
  inserted?.removeAttribute("data-new-code");
  if (inserted) openCodeEditor(inserted);
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function openFeedback() {
  elements.feedbackModal.hidden = false;
  syncBodyModalOverflow();
  requestAnimationFrame(() => elements.cancelFeedbackButton.focus());
}

function closeFeedback() {
  elements.feedbackModal.hidden = true;
  syncBodyModalOverflow();
}

let attachmentLimits = { ...window.QaReportAttachmentLimits.defaults };

function showAttachmentLimits() {
  const hint = document.getElementById("attachmentLimitsHint");
  hint.textContent = "";
  hint.hidden = true;
  elements.imageButton.title = "Добавить вложение";
}

// Local insertion uses an advisory cache; publication still fetches fresh limits.
let localAttachmentLimitCache = null;
let localAppAttachmentLimits = { ...window.QaReportAttachmentLimits.defaults };

function attachmentLimitContext() {
  const issueUrl = elements.issueUrl.value.trim();
  let request = null;
  try {
    const issue = parseIssueUrl(issueUrl);
    const settings = {};
    request = { ...settings, ...issue, limitsOnly: true };
  } catch { /* A local report does not need a Jira connection. */ }
  return {
    key: JSON.stringify([draft.reportId, issueUrl, request?.baseUrl, request?.transport]),
    request,
  };
}

function getLocalAttachmentLimits() {
  const context = attachmentLimitContext();
  if (localAttachmentLimitCache?.key !== context.key) {
    localAttachmentLimitCache = {
      key: context.key, limits: { ...localAppAttachmentLimits }, checkedAt: 0, pending: null,
    };
    showAttachmentLimits(localAttachmentLimitCache.limits);
  }
  const entry = localAttachmentLimitCache;
  if (!entry.pending && (!entry.checkedAt || Date.now() - entry.checkedAt >= 60000)) {
    entry.pending = refreshAttachmentLimits(context, entry)
      .catch(() => {})
      .finally(() => { entry.pending = null; });
  }
  return { ...entry.limits };
}

async function refreshAttachmentLimits(context, entry) {
  const isCurrent = () => localAttachmentLimitCache === entry && attachmentLimitContext().key === context.key;
  await Promise.all([
    (async () => {
      try {
        const response = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(8000) });
        if (!response.ok) return;
        const limits = (await response.json()).attachmentLimits || {};
        // Only app-wide limits can carry over to a different report or Jira.
        for (const key of ["appMaxFileBytes", "requestMaxBytes"]) {
          if (Number.isSafeInteger(limits[key]) && limits[key] >= 0) {
            localAppAttachmentLimits[key] = limits[key];
            entry.limits[key] = limits[key];
          }
        }
      } catch { /* Offline editing retains the last known local limits. */ }
    })(),
    (async () => {
      if (!context.request) return;
      try {
        const result = await jiraRequest("/api/jira/attachment-manifest", context.request,
          { signal: AbortSignal.timeout(10000) });
        entry.limits = { ...entry.limits, ...result.attachmentLimits };
      } catch { /* Unknown Jira limits are checked again before publication. */ }
    })(),
  ]);
  entry.checkedAt = Date.now();
  if (isCurrent()) showAttachmentLimits(entry.limits);
  return entry.limits;
}

async function insertImages(files) {
  pwaPendingOperations++;
  try { return await insertImagesForPwa(files); }
  finally { pwaPendingOperations--; }
}

async function insertImagesForPwa(files) {
  if (!activeEditor?.matches(".cell-editor, .intro-editor")) return;
  const targetEditor = activeEditor;
  const limits = getLocalAttachmentLimits();
  if (activeEditor !== targetEditor || !targetEditor.isConnected) {
    showToast("Выбранная ячейка изменилась. Выберите файлы ещё раз.");
    return;
  }
  for (const file of [...files]) {
    if (!isImageLikeFile(file)) continue;
    const limitError = window.QaReportAttachmentLimits.fileError(file, limits);
    if (limitError) {
      showToast(limitError, 9000);
      continue;
    }
    const dataUrl = await readFileAsDataUrl(file);
    if (activeEditor !== targetEditor || !targetEditor.isConnected) {
      showToast("Выбранная ячейка изменилась. Выберите файлы ещё раз.");
      return;
    }
    const attachmentId = crypto.randomUUID();
    insertHtmlAtCursor(
      `<figure class="cell-image" contenteditable="false" data-align="left"><img src="${dataUrl}" alt="" data-attachment-id="${attachmentId}" data-file-name="${escapeHtml(file.name)}" data-mime-type="${escapeHtml(file.type)}"></figure><p><br></p>`,
    );
  }
  enhanceImageControls(activeEditor);
}

function getFileExtension(name = "", mimeType = "") {
  const extension = String(name || "").split(".").pop();
  if (extension && extension !== name) return extension.slice(0, 8).toUpperCase();
  const subtype = String(mimeType || "").split("/")[1] || "FILE";
  return subtype.replace(/[^a-z0-9]+/gi, "").slice(0, 8).toUpperCase() || "FILE";
}

function isImageLikeFile(file) {
  if (file.type?.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(file.name || "");
}

function formatFileSize(size) {
  const bytes = Number(size) || 0;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} МБ`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${bytes} Б`;
}

function createFileCardHtml({ id, name, type, size, dataUrl }) {
  const extension = getFileExtension(name, type);
  return (
    `<figure class="cell-file" contenteditable="false" tabindex="0" ` +
    `data-attachment-id="${escapeHtml(id)}" ` +
    `data-file-name="${escapeHtml(name)}" ` +
    `data-file-extension="${escapeHtml(extension)}" ` +
    `data-mime-type="${escapeHtml(type || "application/octet-stream")}" ` +
    `data-file-size="${escapeHtml(String(size || 0))}" ` +
    `data-data-url="${escapeHtml(dataUrl)}">` +
    `<span class="file-type-badge">${escapeHtml(extension)}</span>` +
    `<span class="file-card-body">` +
    `<strong class="file-card-name" title="${escapeHtml(name)}">${escapeHtml(name)}</strong>` +
    `<span class="file-card-meta">${escapeHtml(formatFileSize(size))}</span>` +
    `</span>` +
    `</figure><p><br></p>`
  );
}

async function insertFiles(files) {
  pwaPendingOperations++;
  try { return await insertFilesForPwa(files); }
  finally { pwaPendingOperations--; }
}

async function insertFilesForPwa(files) {
  if (!activeEditor?.matches(".cell-editor, .intro-editor")) return;
  const targetEditor = activeEditor;
  const limits = getLocalAttachmentLimits();
  if (activeEditor !== targetEditor || !targetEditor.isConnected) {
    showToast("Выбранная ячейка изменилась. Выберите файлы ещё раз.");
    return;
  }
  for (const file of [...files]) {
    if (isImageLikeFile(file)) continue;
    const limitError = window.QaReportAttachmentLimits.fileError(file, limits);
    if (limitError) {
      showToast(limitError, 9000);
      continue;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (activeEditor !== targetEditor || !targetEditor.isConnected) {
        showToast("Выбранная ячейка изменилась. Выберите файлы ещё раз.");
        return;
      }
      insertHtmlAtCursor(
        createFileCardHtml({
          id: crypto.randomUUID(),
          name: file.name || `file-${Date.now()}`,
          type: file.type || "application/octet-stream",
          size: file.size,
          dataUrl,
        }),
      );
    } catch {
      showToast(`Не удалось прочитать файл «${file.name || "без названия"}»`);
    }
  }
  enhanceFileControls(activeEditor);
}

async function insertAttachments(files) {
  const targetEditor = activeEditor;
  const insert = async () => {
    const list = [...files];
    const images = list.filter(isImageLikeFile);
    const ordinaryFiles = list.filter((file) => !isImageLikeFile(file));
    if (images.length) await insertImages(images);
    if (activeEditor !== targetEditor || !targetEditor?.isConnected) return;
    if (ordinaryFiles.length) await insertFiles(ordinaryFiles);
  };
  if (targetEditor?.classList?.contains("rm-rich-editor")) {
    return remarksUI.withFiles(targetEditor, insert);
  }
  return insert();
}

function fileCardToWiki(card) {
  const name = card.dataset.jiraName || card.dataset.fileName || "file";
  const storageUrl = isStoredObjectUrl(card.dataset.dataUrl) ? card.dataset.dataUrl : "";
  const url = card.dataset.jiraUrl || storageUrl;
  if (card.dataset.jiraKind === "image") return `!${card.dataset.jiraExactUrl === "true" && url ? url : name}|thumbnail!`;
  if (card.dataset.jiraExactUrl === "true" && url) return `[${name}|${url}]`;
  if (card.dataset.jiraName) return `[^${name}]`;
  return url ? `[${name}|${url}]` : `[Файл: ${name}]`;
}

function extractFileCardHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = html || "";
  const card = template.content.querySelector(".cell-file");
  if (!card) return "";
  card.querySelectorAll("[data-editor-ui]").forEach((item) => item.remove());
  card.classList.remove("file-selected");
  card.contentEditable = "false";
  card.removeAttribute("tabindex");
  return `${card.outerHTML}<p><br></p>`;
}

async function loadJiraReference(card) {
  if (card.classList.contains("is-loading")) return;
  const reportId = draft.reportId;
  const source = { issueUrl: card.dataset.jiraSourceIssue, id: card.dataset.jiraId,
    name: card.dataset.jiraName || card.dataset.fileName, url: card.dataset.jiraUrl, kind: card.dataset.jiraKind };
  const meta = card.querySelector(".file-card-meta");
  card.classList.add("is-loading"); if (meta) meta.textContent = "Скачиваем из Jira…"; pwaPendingOperations++;
  try {
    const blob = await jiraRequest("/api/jira/import-attachment", {
      commentUrl: source.issueUrl, attachmentId: source.id,
    }, {binary:true});
    if (blob.size > 50 * 1048576) throw new Error("Вложение больше 50 МБ");
    const file = {id:card.dataset.attachmentId,name:source.name,type:blob.type || "application/octet-stream",size:blob.size,
      dataUrl:await window.QaReportAttachments.dataUrl(blob),source:{...source,hash:await window.QaReportAttachments.hashBlob(blob)}};
    if (draft.reportId !== reportId || !card.isConnected) throw new Error("Открыт другой отчёт. Повторите загрузку");
    const template = document.createElement("template"); template.innerHTML = window.QaReportAttachments.render(file);
    card.replaceWith(template.content);
    if (await saveDraft() === false) throw new Error("Не удалось сохранить файл в текущем отчёте");
    await saveReportSnapshot("jira-reference-download"); render(); showToast("Файл сохранён в браузере");
  } catch(error) {showToast(`Не удалось скачать вложение: ${error.message}`,9000);}
  finally {pwaPendingOperations--;card.classList.remove("is-loading");if(meta)meta.textContent="В Jira · не скачан в браузер";}
}

async function downloadFileCard(card) {
  if (card.classList.contains("jira-attachment-reference")) return loadJiraReference(card);
  try {
    const dataUrl = card.dataset.dataUrl || card.dataset.jiraUrl || "";
    if (!dataUrl) throw new Error("У файла нет локальных данных");
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = card.dataset.fileName || card.dataset.jiraName || "file";
    document.body.append(link);
    link.click();
    link.remove();
  } catch {
    showToast("Не удалось скачать файл");
  }
}

async function copyFileLink(card) {
  const clone = card.cloneNode(true);
  clone.querySelectorAll("[data-editor-ui]").forEach((item) => item.remove());
  clone.classList.remove("file-selected");
  clone.removeAttribute("tabindex");
  const html = `${clone.outerHTML}<p><br></p>`;
  const plain = card.dataset.fileName || card.dataset.jiraName || "Файл";
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error("Расширенный буфер обмена не поддерживается");
    }
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([plain], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    showToast("Файл скопирован");
  } catch {
    await writeClipboardText(plain, "Имя файла скопировано");
  }
}

async function uploadEditorObjectToStorage(object, kind) {
  pwaPendingOperations++;
  try { return await uploadEditorObjectToStorageForPwa(object, kind); }
  finally { pwaPendingOperations--; }
}

async function uploadEditorObjectToStorageForPwa(object, kind) {
  const isImage = kind === "image";
  const source = isImage ? object.querySelector("img")?.src : object.dataset.dataUrl;
  if (!source) return showToast("У объекта нет данных для загрузки");
  try {
    const backend = await checkBackendCompatibility();
    if (!backend.objectStorageConfigured) throw new Error("корпоративное хранилище не настроено на сервере");
    const sourceResponse = await fetch(source);
    const blob = await sourceResponse.blob();
    const dataUrl = await readFileAsDataUrl(new File([blob], "upload", { type: blob.type }));
    const name = isImage
      ? object.querySelector("img")?.dataset.fileName || `image.${blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png"}`
      : object.dataset.fileName || "file";
    showToast("Загружаем в корпоративное хранилище…", 3500);
    const response = await fetch("/api/storage/upload", {
      method: "POST",
      headers: { ...reportIdentityHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        reportId: draft.reportId,
        file: { name, type: blob.type || object.dataset.mimeType, dataBase64: dataUrl.split(",")[1] || "" },
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if (isImage) {
      const image = object.querySelector("img");
      image.src = result.url;
      image.dataset.fileName = name;
      image.dataset.storageKey = result.key;
    } else {
      object.dataset.dataUrl = result.url;
      object.dataset.storageKey = result.key;
    }
    object.closest(".cell-editor, .intro-editor")?.dispatchEvent(new Event("input", { bubbles: true }));
    if (isImage) enhanceImageControls(object.closest(".cell-editor, .intro-editor") || document);
    else enhanceFileControls(object.closest(".cell-editor, .intro-editor") || document);
    showToast("Файл загружен в корпоративное хранилище");
  } catch (error) {
    showToast(`Не удалось загрузить: ${error.message}`, 6500);
  }
}

function createStorageStatusBadge(stored) {
  const badge = document.createElement("span");
  badge.className = `storage-object-status ${stored ? "stored" : "pending"}`;
  badge.dataset.editorUi = "true";
  badge.contentEditable = "false";
  badge.title = stored ? "Сохранено в корпоративном хранилище" : "Ожидает загрузки в корпоративное хранилище";
  badge.textContent = stored ? "☁" : "";
  return badge;
}

function replaceStoredObjectWithLink(object, kind) {
  const isImage = kind === "image";
  const image = isImage ? object.querySelector("img") : null;
  const url = isImage ? image?.src : object.dataset.dataUrl;
  if (!isStoredObjectUrl(url)) return showToast("Объект ещё не загружен в хранилище");
  const name = isImage
    ? image.dataset.fileName || image.alt || "Изображение"
    : object.dataset.fileName || "Файл";
  const paragraph = document.createElement("p");
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = name;
  paragraph.append(link);
  const editor = object.closest(".cell-editor, .intro-editor");
  object.replaceWith(paragraph);
  editor?.dispatchEvent(new Event("input", { bubbles: true }));
  showToast("Объект заменён ссылкой");
}

let viewingFileCard = null;
let fileViewerTextContent = "";
const fileViewer = Object.fromEntries([
  "Dialog", "Title", "Meta", "Encoding", "Wrap", "Readable", "ReadableHint", "Message", "Text", "State",
].map(name => [name, document.getElementById(`fileViewer${name}`)]));
const copyFileViewerButton = document.getElementById("copyFileViewerButton");

function updateFileViewer() {
  fileViewer.Text.value = "";
  fileViewerTextContent = "";
  fileViewer.Message.hidden = true;
  fileViewer.ReadableHint.hidden = true;
  fileViewer.Readable.disabled = true;
  fileViewer.Text.hidden = true;
  copyFileViewerButton.disabled = true;
  copyFileViewerButton.textContent = "Копировать текст";
  fileViewer.State.textContent = "Только просмотр";
  const name = viewingFileCard.dataset.fileName || viewingFileCard.dataset.jiraName || "Файл";
  fileViewer.Meta.textContent = `${getFileExtension(name, viewingFileCard.dataset.mimeType)} · ${formatFileSize(viewingFileCard.dataset.fileSize)}`;
  try {
    const preview = window.QaReportFilePreview.decode({
      name, type: viewingFileCard.dataset.mimeType || "",
      dataUrl: viewingFileCard.dataset.dataUrl || "",
    }, fileViewer.Encoding.value);
    const readable = window.QaReportFilePreview.formatJson(window.QaReportFilePreview.readableText(preview.text));
    const hasReadableText = readable !== preview.text;
    fileViewer.Readable.disabled = !hasReadableText;
    fileViewer.ReadableHint.hidden = !hasReadableText;
    fileViewerTextContent = fileViewer.Readable.checked ? readable : preview.text;
    fileViewer.Text.value = fileViewerTextContent;
    fileViewer.Text.hidden = false;
    fileViewer.Text.scrollTop = 0; fileViewer.Text.scrollLeft = 0;
    copyFileViewerButton.disabled = !preview.text;
    fileViewer.Meta.textContent = `${getFileExtension(name, viewingFileCard.dataset.mimeType)} · ${formatFileSize(preview.size)} · ${preview.encoding.toUpperCase()}`;
    const lineCount = fileViewerTextContent.split(/\r\n|\r|\n/).length;
    const viewMode = hasReadableText ? (fileViewer.Readable.checked ? " · Читаемый текст" : " · Исходный текст") : "";
    fileViewer.State.textContent = fileViewerTextContent ? `${lineCount} ${pluralizeLines(lineCount)} · Только просмотр${viewMode}` : "Пустой файл";
  } catch (error) {
    fileViewer.Message.textContent = error.message;
    fileViewer.Message.hidden = false;
  }
}

function openFileViewer(card) {
  if (card.classList.contains("jira-attachment-reference")) {
    showToast("Сначала сохраните файл в браузере через меню «Ещё действия».");
    return;
  }
  closeFloatingMenu();
  viewingFileCard = card;
  fileViewer.Title.textContent = card.dataset.fileName || card.dataset.jiraName || "Файл";
  fileViewer.Title.title = fileViewer.Title.textContent;
  fileViewer.Meta.textContent = `${getFileExtension(fileViewer.Title.textContent, card.dataset.mimeType)} · ${formatFileSize(card.dataset.fileSize)}`;
  fileViewer.Encoding.value = "auto";
  fileViewer.Wrap.checked = true;
  fileViewer.Readable.checked = true;
  fileViewer.Text.setAttribute("wrap", "soft");
  fileViewer.Encoding.disabled = !window.QaReportFilePreview.isText(fileViewer.Title.textContent, card.dataset.mimeType);
  updateFileViewer();
  fileViewer.Dialog.showModal();
  syncBodyModalOverflow();
  if (!fileViewer.Text.hidden) fileViewer.Text.focus();
}

function closeFileViewer() {
  fileViewer.Dialog.close();
}

fileViewer.Dialog.addEventListener("close", () => {
  const card = viewingFileCard;
  viewingFileCard = null;
  fileViewerTextContent = "";
  fileViewer.Text.value = "";
  fileViewer.Message.textContent = "";
  syncBodyModalOverflow();
  if (card?.isConnected) card.focus({ preventScroll: true });
});
fileViewer.Dialog.addEventListener("cancel", event => {
  event.preventDefault(); closeFileViewer();
});
fileViewer.Dialog.addEventListener("keydown", event => {
  event.stopPropagation();
  if (event.key !== "Tab") return;
  const targets = [...fileViewer.Dialog.querySelectorAll("button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled)")]
    .filter(node => node.getClientRects().length);
  const first = targets[0], last = targets.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
fileViewer.Dialog.addEventListener("click", event => {
  if (event.target !== fileViewer.Dialog) return;
  const rect = fileViewer.Dialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeFileViewer();
});
document.getElementById("closeFileViewerButton").addEventListener("click", closeFileViewer);
fileViewer.Encoding.addEventListener("change", updateFileViewer);
fileViewer.Readable.addEventListener("change", updateFileViewer);
fileViewer.Wrap.addEventListener("change", () => fileViewer.Text.setAttribute("wrap", fileViewer.Wrap.checked ? "soft" : "off"));
document.getElementById("downloadFileViewerButton").addEventListener("click", () => {
  if (viewingFileCard) downloadFileCard(viewingFileCard);
});
copyFileViewerButton.addEventListener("click", async () => {
  const card = viewingFileCard;
  const text = fileViewerTextContent;
  if (!text) return;
  try {
    try { await navigator.clipboard.writeText(text); }
    catch {
      // The fallback must be inside the modal: the rest of the page is inert.
      const textarea = document.createElement("textarea");
      textarea.value = text;
      fileViewer.Dialog.append(textarea);
      textarea.select();
      try { if (!document.execCommand("copy")) throw new Error("copy"); }
      finally { textarea.remove(); copyFileViewerButton.focus(); }
    }
    if (viewingFileCard === card && fileViewerTextContent === text) copyFileViewerButton.textContent = "Скопировано";
  } catch { fileViewer.State.textContent = "Не удалось скопировать. Выделите текст и нажмите Ctrl/⌘+C."; }
});

function showFileMenu(card, anchor = card) {
  const stored = isStoredObjectUrl(card.dataset.dataUrl);
  const storageAction = stored
      ? { label: "Заменить на ссылку", icon: "link", action: () => replaceStoredObjectWithLink(card, "file") }
      : objectStorageConfigured
        ? { label: "Загрузить в хранилище", icon: "download", action: () => uploadEditorObjectToStorage(card, "file") }
        : null;
  const items = [
    storageAction,
    ...(!card.classList.contains("jira-attachment-reference") ? [{ label: "Просмотреть файл", icon: "eye", action: () => openFileViewer(card) }] : []),
    { label: card.classList.contains("jira-attachment-reference") ? "Скачать в браузер" : "Скачать файл", icon: "download", action: () => downloadFileCard(card) },
  ].filter(Boolean);
  // Focusing a card action may scroll its table; position the menu afterwards.
  requestAnimationFrame(() => {
    if (card.isConnected && anchor.isConnected && !fileViewer.Dialog.open) showFloatingMenu(anchor, items);
  });
}

function enhanceFileControls(root = document) {
  root.querySelectorAll(".cell-file").forEach((card) => {
    const inRetestHistory = card.closest(".retest-history-cell");
    if (!inRetestHistory) ensureMediaBoundaries(card);
    card.querySelectorAll(":scope > [data-editor-ui]").forEach((item) => item.remove());
    const name = card.dataset.fileName || card.dataset.jiraName || "Файл";
    card.tabIndex = 0;
    card.setAttribute("aria-label", `Файл ${name}`);
    const nameNode = card.querySelector(".file-card-name");
    if (nameNode) nameNode.title = name;
    const stored = isStoredObjectUrl(card.dataset.dataUrl);
    if (stored) card.append(createStorageStatusBadge(stored));
    if (inRetestHistory) return;
    const controls = document.createElement("span");
    controls.className = "object-action-panel file-controls";
    controls.dataset.editorUi = "true";
    controls.contentEditable = "false";
    controls.append(
      createObjectActionButton({
        icon: "copy",
        title: "Копировать файл",
        action: () => copyFileLink(card),
      }),
      createObjectActionButton({
        icon: "trash",
        title: "Удалить файл",
        className: "object-action-danger",
        action: () => deleteEditorObject(card, "Файл удалён — отменить можно через Ctrl/Cmd+Z"),
      }),
      createObjectActionButton({
        icon: "more",
        title: "Ещё действия",
        action: (_event, button) => showFileMenu(card, button),
      }),
    );
    card.append(controls);
  });
}

async function imageToPngBlob(image) {
  const response = await fetch(image.src);
  const sourceBlob = await response.blob();
  if (sourceBlob.type === "image/png") return sourceBlob;
  const bitmap = await createImageBitmap(sourceBlob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Не удалось преобразовать изображение"))),
      "image/png",
    );
  });
}

function imageFallbackMarkup(image) {
  const filename = image.dataset.jiraName || image.dataset.fileName || "";
  if (filename) return `!${filename}|thumbnail!`;
  return image.dataset.jiraUrl || image.src;
}

async function copyImageToClipboard(image) {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error("Копирование изображений не поддерживается");
    }
    const png = await imageToPngBlob(image);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    showToast("Изображение скопировано");
  } catch {
    await writeClipboardText(
      imageFallbackMarkup(image),
      image.dataset.jiraName || image.dataset.fileName
        ? "Скопирована Jira-разметка изображения"
        : "Скопирована ссылка на изображение",
    );
  }
}

async function downloadImage(image) {
  try {
    const response = await fetch(image.src);
    const blob = await response.blob();
    const extension = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
    const filename =
      image.dataset.fileName ||
      image.dataset.jiraName ||
      `screenshot.${extension}`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  } catch {
    showToast("Не удалось скачать изображение");
  }
}

function enhanceImageControls(root = document) {
  root.querySelectorAll(".cell-image").forEach((figure) => {
    const inRetestHistory = figure.closest(".retest-history-cell");
    if (!inRetestHistory) ensureMediaBoundaries(figure);
    figure.querySelectorAll(":scope > [data-editor-ui]").forEach((item) => item.remove());
    const image = figure.querySelector("img");
    if (!image) return;
    figure.tabIndex = 0;
    figure.setAttribute("aria-label", "Открыть изображение");
    const stored = isStoredObjectUrl(image.src);
    if (stored) figure.append(createStorageStatusBadge(stored));
    const controls = document.createElement("span");
    controls.className = "object-action-panel image-controls";
    controls.dataset.editorUi = "true";
    controls.contentEditable = "false";
    const copyButton = createObjectActionButton({
      icon: "copy",
      title: "Копировать изображение",
      action: () => copyImageToClipboard(image),
    });
    if (inRetestHistory) {
      image.draggable = false;
      controls.append(copyButton, createObjectActionButton({
        icon: "download",
        title: "Скачать изображение",
        action: () => downloadImage(image),
      }));
      figure.append(controls);
      return;
    }
    const deleteButton = createObjectActionButton({
      icon: "trash",
      title: "Удалить изображение",
      className: "object-action-danger",
      action: () => deleteEditorObject(figure, "Изображение удалено — отменить можно через Ctrl/Cmd+Z"),
    });
    const moreButton = createObjectActionButton({
      icon: "more",
      title: "Ещё действия",
      action: (_event, button) => showImageMenu(figure, button),
    });
    controls.append(copyButton, deleteButton, moreButton);
    figure.append(controls, createImageResizeHint());
    enableImageObject(figure);
  });
}

function focusObjectBoundary(object, side = "before") {
  const editor = object.closest(".cell-editor, .intro-editor");
  if (!editor) return false;
  editor.focus({preventScroll:true});
  const range = document.createRange();
  if (side === "after") range.setStartAfter(object); else range.setStartBefore(object);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges(); selection.addRange(range);
  activeEditor = editor; savedEditorRange = range.cloneRange();
  return true;
}

function objectAtEditorCaret() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const parent = range.startContainer;
  const editor = document.activeElement?.closest(".cell-editor, .intro-editor");
  if (!editor || parent.nodeType !== Node.ELEMENT_NODE || !editor.contains(parent)) return null;
  const next = parent.childNodes[range.startOffset];
  const previous = parent.childNodes[range.startOffset-1];
  const selector = ".cell-image, .cell-code-block, .cell-file";
  if (next?.matches?.(selector)) return {object:next, side:"before"};
  if (previous?.matches?.(selector)) return {object:previous, side:"after"};
  return null;
}

function insertLineBesideObject(object, side = "before", text = "") {
  const editor = object.closest(".cell-editor, .intro-editor");
  if (!editor) return;
  const line = document.createElement("div");
  if (text) line.textContent = text; else line.append(document.createElement("br"));
  if (side === "after") object.after(line); else object.before(line);
  editor.focus({preventScroll:true});
  const range = document.createRange();
  if (text) { range.selectNodeContents(line); range.collapse(false); }
  else { range.setStart(line,0); range.collapse(true); }
  const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  activeEditor = editor; savedEditorRange = range.cloneRange();
  editor.dispatchEvent(new Event("input",{bubbles:true}));
}

function isObjectLeadingEdge(event, object) {
  const rect = object.getBoundingClientRect();
  return object.closest(".cell-editor, .intro-editor") && event.clientX >= rect.left && event.clientX <= rect.left+12;
}

function ensureMediaBoundaries(figure) {
  const createParagraph = () => {
    const paragraph = document.createElement("p");
    paragraph.innerHTML = "<br>";
    return paragraph;
  };
  if (!figure.nextSibling) figure.after(createParagraph());
}

function commitImageChange(figure) {
  const editor = figure.closest(".cell-editor, .intro-editor");
  editor?.dispatchEvent(new Event("input", { bubbles: true }));
}

function selectImage(figure) {
  document.querySelectorAll(".cell-image.image-selected").forEach((item) => {
    if (item !== figure) item.classList.remove("image-selected");
  });
  document.querySelectorAll(".cell-code-block.code-selected").forEach((item) => item.classList.remove("code-selected"));
  document.querySelectorAll(".cell-file.file-selected").forEach((item) => item.classList.remove("file-selected"));
  figure.classList.add("image-selected");
  figure.tabIndex = 0;
  figure.focus({ preventScroll: true });
}

function setImageAlignment(figure, alignment) {
  figure.dataset.align = alignment;
  commitImageChange(figure);
}

function showImageMenu(figure, anchor = figure) {
  selectImage(figure);
  const stored = isStoredObjectUrl(figure.querySelector("img")?.src);
  const storageAction = stored
      ? { label: "Заменить на ссылку", icon: "link", action: () => replaceStoredObjectWithLink(figure, "image") }
      : objectStorageConfigured
        ? { label: "Загрузить в хранилище", icon: "download", action: () => uploadEditorObjectToStorage(figure, "image") }
        : null;
  showFloatingMenu(anchor, [
    storageAction,
    { label: "Скачать изображение", icon: "download", action: () => downloadImage(figure.querySelector("img")) },
    { label: "Выровнять слева", icon: "align-left", action: () => setImageAlignment(figure, "left") },
    { label: "Выровнять по центру", icon: "align-center", action: () => setImageAlignment(figure, "center") },
    { label: "Выровнять справа", icon: "align-right", action: () => setImageAlignment(figure, "right") },
    {
      label: "По ширине ячейки",
      icon: "stretch",
      action: () => {
        figure.style.width = "100%";
        commitImageChange(figure);
      },
    },
  ].filter(Boolean));
}

function enableImageObject(figure) {
  figure.draggable = true;
  if (figure.dataset.dragBound === "true") return;
  figure.dataset.dragBound = "true";
  figure.addEventListener("dragstart", (event) => {
    if (event.target.closest("[data-editor-ui]")) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    const clone = figure.cloneNode(true);
    clone.querySelectorAll("[data-editor-ui]").forEach((item) => item.remove());
    clone.classList.remove("image-selected", "image-dragging");
    clone.removeAttribute("draggable");
    delete clone.dataset.dragBound;
    draggedImageFigure = figure;
    suppressObjectOpenUntil.set(figure, Date.now() + 500);
    figure.classList.add("image-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/html", clone.outerHTML);
    event.dataTransfer.setData("text/plain", imageFallbackMarkup(figure.querySelector("img")));
  });
  figure.addEventListener("dragend", () => {
    figure.classList.remove("image-dragging");
    suppressObjectOpenUntil.set(figure, Date.now() + 300);
    draggedImageFigure = null;
    document.querySelectorAll(".code-drop-target").forEach((item) => item.classList.remove("code-drop-target"));
  });
}

function startImageResize(event, figure) {
  event.preventDefault();
  event.stopPropagation();
  closeFloatingMenu();
  selectImage(figure);
  suppressObjectOpenUntil.set(figure, Date.now() + 500);
  const editor = figure.closest(".cell-editor, .intro-editor");
  const startX = event.clientX;
  const startWidth = figure.getBoundingClientRect().width;
  const maxWidth = Math.max(80, editor?.clientWidth || startWidth);
  document.body.classList.add("resizing-image");

  const onMove = (moveEvent) => {
    const width = Math.max(80, Math.min(maxWidth, startWidth + moveEvent.clientX - startX));
    figure.style.width = `${Math.round(width)}px`;
  };
  const onEnd = () => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onEnd);
    document.removeEventListener("pointercancel", onEnd);
    document.body.classList.remove("resizing-image");
    suppressObjectOpenUntil.set(figure, Date.now() + 300);
    commitImageChange(figure);
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onEnd);
  document.addEventListener("pointercancel", onEnd);
}

function collectCurrentAttachments() {
  const attachments = [];
  const seen = new Set();
  const collectFromHtml = (html) => {
    const container = document.createElement("div");
    container.innerHTML = html || "";
    container.querySelectorAll("img").forEach((image) => {
      const filename = image.dataset.jiraName || image.dataset.fileName || image.alt || "image.png";
      if (seen.has(filename)) return;
      seen.add(filename);
      attachments.push({
        filename,
        id: image.dataset.jiraId || image.dataset.attachmentId || "",
        content: image.dataset.jiraUrl || image.src || "",
        thumbnail: image.dataset.jiraThumbnail || image.src || "",
      });
    });
    container.querySelectorAll(".cell-file").forEach((card) => {
      const filename = card.dataset.jiraName || card.dataset.fileName || "file";
      if (seen.has(filename)) return;
      seen.add(filename);
      attachments.push({
        filename,
        id: card.dataset.jiraId || card.dataset.attachmentId || "",
        content: card.dataset.jiraUrl || "",
        thumbnail: "",
      });
    });
  };
  collectFromHtml(draft.intro);
  draft.sections.forEach((section) => {
    section.rows.forEach((row) => {
      Object.values(row.cells).forEach(collectFromHtml);
    });
  });
  return attachments;
}

function applyUploadedAttachmentsToRoot(root, byLocalId) {
  let changed = false;
  root.querySelectorAll("img[data-attachment-id]").forEach((image) => {
    const uploadedFile = byLocalId.get(image.dataset.attachmentId);
    if (!uploadedFile) return;
    image.dataset.jiraName = uploadedFile.filename || image.dataset.fileName || "";
    image.dataset.jiraId = uploadedFile.id || "";
    image.dataset.jiraUrl = uploadedFile.content || "";
    if (uploadedFile.thumbnail) image.dataset.jiraThumbnail = uploadedFile.thumbnail;
    changed = true;
  });
  root.querySelectorAll(".cell-file[data-attachment-id]").forEach((card) => {
    const uploadedFile = byLocalId.get(card.dataset.attachmentId);
    if (!uploadedFile) return;
    card.dataset.jiraName = uploadedFile.filename || card.dataset.fileName || "";
    card.dataset.jiraId = uploadedFile.id || "";
    card.dataset.jiraUrl = uploadedFile.content || "";
    changed = true;
  });
  return changed;
}

function applyUploadedAttachments(uploaded) {
  const byLocalId = new Map(uploaded.map((item) => [item.attachmentId, item]));
  const updateHtml = (html) => {
    const container = document.createElement("div");
    container.innerHTML = html || "";
    const changed = applyUploadedAttachmentsToRoot(container, byLocalId);
    return changed ? container.innerHTML : html;
  };
  draft.intro = updateHtml(draft.intro);
  for (const section of draft.sections) {
    for (const row of section.rows) {
      for (const column of section.columns) {
        row.cells[column.id] = updateHtml(row.cells[column.id] || "");
      }
    }
  }
  applyUploadedAttachmentsToRoot(elements.introEditor, byLocalId);
  applyUploadedAttachmentsToRoot(elements.sections, byLocalId);
}

function setImportBusy(busy) {
  importBusy = busy;
  elements.applyImportButton.disabled = busy || (importSource === "report" ? !selectedReportFile : Boolean(preparedImport && !importPlanSummary?.valid));
  elements.applyImportButton.setAttribute("aria-busy", String(busy));
  elements.applyImportButton.querySelector(".button-spinner").hidden = !busy;
  elements.applyImportButton.querySelector(".button-label").textContent = importSource === "report" ? (busy ? "Открываем…" : "Открыть отчёт") : busy ? (preparedImport ? "Импортируем…" : "Проверяем…")
    : preparedImport ? `${importPlanSummary?.mode === "replace" ? "Заменить чек-лист" : `Добавить ${importPlanSummary?.count || 0} ${window.QaReportImportOptions.itemWord(importPlanSummary?.count || 0)}`}` : "Продолжить";
  for (const control of elements.importModal.querySelectorAll(".import-source-tab, .import-pane input, .import-pane textarea, .import-pane button, #importWithAttachments, #closeImportButton, #changeImportSource")) control.disabled = busy;
  importWizard?.setBusy(busy);
  if (!busy) document.getElementById("importProgress").hidden = true;
}

function setImportProgress(label, completed, total) {
  const progress = document.getElementById("importProgress");
  const bar = document.getElementById("importProgressBar");
  const determinate = Number.isFinite(total) && total > 0;
  progress.hidden = false;
  document.getElementById("importProgressLabel").textContent = label;
  document.getElementById("importProgressCount").textContent = determinate ? `${completed} из ${total}` : "";
  bar.classList.toggle("is-indeterminate", !determinate);
  if (determinate) {
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(completed));
    bar.firstElementChild.style.width = `${completed / total * 100}%`;
  } else {
    bar.removeAttribute("aria-valuemax");
    bar.removeAttribute("aria-valuenow");
    bar.firstElementChild.style.width = "";
  }
}

function resetImportPreview() {
  preparedImport = null; pendingImportedDraft = null; importWizard = null; importPlanSummary = null; importContext = null; pendingImportErrors = [];
  elements.importModal.querySelector(".modal-footer > span").classList.remove("import-footer-warning");
  elements.importModal.querySelector(".modal-footer > span").textContent = importSource === "report" ? "Текущий отчёт сохранится в истории." : importSource === "comment" ? "Далее — выбор пунктов и вложений." : "Далее — выбор пунктов и настроек.";
  elements.importModal.classList.remove("has-import-preview");
  document.getElementById("importSourceSummary").hidden = true;
  document.getElementById("importTitle").textContent = "Импорт чек-листа";
  const configurator = document.getElementById("importConfigurator"); configurator.hidden = true; configurator.replaceChildren();
  document.getElementById("importPreviewMeta").hidden = true;
  document.getElementById("importWithAttachments").closest("label").hidden = importSource !== "comment";
  elements.importSummary.hidden = true; elements.importWarning.hidden = true;
  if (!importBusy) setImportBusy(false);
}

function renderImportChoices() {
  flushDraftFromDom();
  importContext = { reportId: draft.reportId, snapshot: serializeDraft() };
  elements.importModal.classList.add("has-import-preview");
  document.getElementById("importTitle").textContent = "Настроить импорт";
  document.getElementById("importSourceSummary").hidden = false;
  const sourceTitle = document.getElementById("importSourceTitle");
  sourceTitle.textContent = importSource === "comment" ? `Комментарий Jira · ${preparedImport.document.issueUrl.split("/").pop()}` : "Из вставленной разметки";
  sourceTitle.title = importSource === "comment" ? elements.commentImportUrl.value : "";
  const rows = preparedImport.document.sections.reduce((sum, section) => sum + section.rows.length, 0);
  const meta = document.getElementById("importPreviewMeta"); meta.hidden = false;
  meta.textContent = `Найдено разделов: ${preparedImport.document.sections.length} · Пунктов: ${rows}`;
  const master = document.getElementById("importWithAttachments"); master.closest("label").hidden = true;
  const configurator = document.getElementById("importConfigurator"); configurator.hidden = false;
  importWizard = window.QaReportImportWizard.mount(configurator, preparedImport.document, {
    attachments: preparedImport.attachments, comment: importSource === "comment", download: master.checked, currentMode: draft.numberingMode,
    currentDocument: draft, defaultMode: preparedImport.document.sections.some(section => section.headerless) ? "rows" : hasReportDataToReplace() ? "sections" : "replace",
    onChange: summary => {
      importPlanSummary = summary; pendingImportedDraft = null; pendingImportErrors = [];
      const footer = elements.importModal.querySelector(".modal-footer > span");
      footer.textContent = summary.issue || (summary.mode === "replace"
        ? `К импорту: ${summary.count} ${window.QaReportImportOptions.itemWord(summary.count)}` : summary.destinationText);
      footer.classList.toggle("import-footer-warning", !summary.valid);
      footer.title = footer.textContent;
      elements.importWarning.hidden = true;
      setImportBusy(importBusy);
    },
  });
  configurator.closest(".import-body").scrollTop = 0;
}

async function analyzeImport() {
  const reportIdAtStart = draft.reportId;
  setImportBusy(true); pwaPendingOperations++;
  elements.importWarning.hidden = true;
  setImportProgress(importSource === "comment" ? "Разбираем комментарий Jira…" : "Разбираем чек-лист…");
  try {
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const includeAttachments = importSource === "comment" && document.getElementById("importWithAttachments").checked;
    let attachmentRequest = {}, imported, importFiles = [];
    if (importSource === "markup") {
      imported = parseJiraMarkup(elements.importMarkup.value, [], { allowHeaderlessRows: true });
    } else {
      const commentUrl = validateJiraCommentUrl(elements.commentImportUrl.value);
      attachmentRequest = { commentUrl };
      const result = await jiraRequest("/api/jira/import-comment", attachmentRequest);
      imported = parseJiraMarkup(result.body, result.attachments || []);
      imported.issueUrl = result.issueUrl || "";
      importFiles = result.attachments || [];
    }
    if (draft.reportId !== reportIdAtStart) throw new Error("Открыт другой отчёт. Повторите импорт в нужном отчёте.");
    preparedImport = {document:imported,attachments:importFiles,attachmentRequest};
    renderImportChoices();
  } catch(error) {
    elements.importWarning.textContent = friendlyJiraError(error); elements.importWarning.hidden = false;
    preparedImport = null;
  } finally {
    setImportBusy(false); pwaPendingOperations--;
    if (preparedImport) document.getElementById("importStatusHeading")?.focus({ preventScroll: true });
  }
}

async function prepareImport() {
  const {attachments,attachmentRequest} = preparedImport;
  const source = importWizard.getDocument();
  const localized = await window.QaReportAttachments.localize(source, {
    attachments, policy:importWizard.getPolicy(), sourceIssueUrl:source.issueUrl || "",
    load:attachment=>jiraRequest("/api/jira/import-attachment",{...attachmentRequest,attachmentId:attachment.id},{binary:true}),
    onProgress:({completed,total})=>setImportProgress("Загрузка вложений",completed,total),
  });
  pendingImportedDraft = localized.document; pendingImportErrors = localized.errors;
  elements.importWarning.hidden = !localized.errors.length; elements.importWarning.textContent = localized.errors.join("\n");
  return localized.document;
}

function hasReportDataToReplace() {
  const hasHtml = (html) => {
    const root = document.createElement("div");
    root.innerHTML = html || "";
    return Boolean(root.textContent.replace(/\u00a0/g, " ").trim() ||
      root.querySelector("img, a, pre, table, video, audio, iframe, [data-file-id], .cell-file, .file-attachment"));
  };
  if (draft.remarks?.length || hasHtml(draft.intro) || draft.issueUrl || draft.environment !== DEFAULT_DRAFT.environment ||
      draft.overallStatus !== DEFAULT_DRAFT.overallStatus) return true;
  if (!draft.sections.length) return false;
  if (draft.sections.length !== 1) return true;
  const section = draft.sections[0];
  if (section.title !== "Основные проверки" || section.rows.length !== 2 ||
      section.columns.length !== loadDefaultColumns().length || section.columns.some((column, index) =>
        column.title !== loadDefaultColumns()[index].title)) return true;
  return section.rows.some((row) => row.status !== "НЕ ПРОВЕРЕНО" || Object.values(row.cells || {}).some(hasHtml));
}

async function confirmImportReplacement() {
  flushDraftFromDom();
  return !hasReportDataToReplace() || await askConfirmation(
    "Существующие данные этого чек-листа будут заменены импортируемыми. Продолжить?", {
      title: "Замена данных чек-листа", confirmText: "Заменить данные", danger: true,
    });
}

function importedDraftInCurrentReport(imported, current = draft) {
  return normalizeDraft({
    ...current, ...imported, remarks: imported.remarks, remarkSource: undefined,
    draftId: current.draftId, reportId: current.reportId, publicId: current.publicId,
    revision: current.revision, updatedAt: current.updatedAt,
    lastSavedBy: current.lastSavedBy, lastSavedClientId: current.lastSavedClientId,
    issueUrl: imported.issueUrl || current.issueUrl,
    taskInfo: imported.taskInfo || (!imported.issueUrl || imported.issueUrl === current.issueUrl ? current.taskInfo : null),
  });
}

function checkImportContext() {
  if (!importContext) return;
  flushDraftFromDom();
  if (draft.reportId !== importContext.reportId) throw new Error("Открыт другой отчёт. Закройте импорт и повторите его в нужном отчёте.");
  if (serializeDraft() !== importContext.snapshot) {
    importContext.snapshot = serializeDraft();
    importWizard.refreshCurrent(draft);
    throw new Error("Чек-лист изменился. Предпросмотр обновлён — проверьте место вставки, столбцы и номера перед импортом.");
  }
}

function recordImportHistory(before) {
  clearTimeout(historyTimer);
  if (historyCurrent !== before) undoStack.push(historyCurrent);
  undoStack.push(before);
  historyCurrent = serializeDraft();
  redoStack = [];
  updateHistoryButtons();
}

function showImportResult(message, rowIds) {
  const ids = new Set(rowIds);
  const rows = [...elements.sections.querySelectorAll("tr[data-row-id]")].filter(row => ids.has(row.dataset.rowId));
  rows.forEach(row => row.classList.add("import-added"));
  rows[0]?.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => rows.forEach(row => row.classList.remove("import-added")), 3500);
  showToast(message, 8000);
  const reportId = draft.reportId, snapshot = serializeDraft();
  const button = document.createElement("button"); button.type = "button"; button.textContent = "Отменить";
  button.addEventListener("click", () => {
    flushDraftFromDom();
    if (draft.reportId !== reportId || serializeDraft() !== snapshot) {
      showToast("После импорта появились изменения. Используйте «Отменить» в хедере, чтобы отменить их по порядку.", 7000); return;
    }
    undo(); showToast("Импорт отменён");
  });
  elements.toast.append(button);
}

async function applyImport() {
  if (elements.applyImportButton.disabled) return;
  if (importSource === "report") return openSelectedReportFile();
  if (!pendingImportedDraft && !preparedImport) return analyzeImport();
  const reportIdAtStart = draft.reportId;
  let applied = false;
  setImportBusy(true);
  elements.importSummary.hidden = true;
  if (!pendingImportedDraft) elements.importWarning.hidden = true;
  setImportProgress("Подготавливаем чек-лист…");
  pwaPendingOperations++;
  try {
    checkImportContext();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const imported = pendingImportedDraft || (await prepareImport());
    document.getElementById("importProgress").hidden = true;
    if (pendingImportErrors.length && !await askConfirmation(
      pendingImportErrors.join("\n") + "\nСсылки на остальные вложения сохранятся без скачивания. Продолжить импорт?", { title: "Часть вложений недоступна", confirmText: "Продолжить" },
    )) return;
    const placement = importWizard.getPlacement();
    if (placement.mode === "replace" && !await confirmImportReplacement()) return;
    checkImportContext();
    if (draft.reportId !== reportIdAtStart) throw new Error("Открыт другой отчёт. Повторите импорт в нужном отчёте");
    setImportProgress("Сохраняем в браузере…");
    await saveReportSnapshot("before-import");
    checkImportContext();
    flushDraftFromDom();
    const before = serializeDraft();
    let candidate, rowIds;
    if (placement.mode === "replace") {
      ChecklistNumbering.configureImport(imported, importWizard.preserveNumbers(), draft.numberingMode, placement.preserveSectionNumbers ?? importWizard.preserveNumbers());
      candidate = importedDraftInCurrentReport(imported);
      rowIds = candidate.sections.flatMap(s => s.rows.map(r => r.id));
    } else {
      const plan = window.QaReportImportOptions.planAddition(draft, imported, placement, () => crypto.randomUUID());
      candidate = plan.document; rowIds = plan.rowIds;
    }
    const confirmation = guardPublishedEdit(candidate, () => {});
    if (confirmation && !await confirmation) return;
    clearTimeout(saveTimer); clearTimeout(historyTimer);
    draft = candidate; applied = true;
    render();
    flushDraftFromDom();
    draft = normalizeDraft(draft);
    recordImportHistory(before);
    hasUnsavedLocalChanges = true;
    if (await saveDraft() === false) {
      showToast("Чек-лист изменился при сохранении. Проверьте открытую версию перед повторным импортом.", 9000); return;
    }
    await saveReportSnapshot("import-complete");
    renderEnvironmentOptions();
    updateChecklistUrl(draft.publicId);
    showImportResult(placement.mode === "replace" ? `Чек-лист заменён · Пунктов: ${rowIds.length}`
      : `Добавлено пунктов: ${rowIds.length}${placement.mode === "sections" ? ` · Разделов: ${imported.sections.length}` : ""}`, rowIds);
  } catch (error) {
    if (applied) showToast(`Импорт применён, но сохранить его полностью не удалось: ${error.message}. Проверьте сохранение; импорт можно отменить.`, 12000);
    else {
      elements.importWarning.textContent = error.message; elements.importWarning.hidden = false;
    }
  } finally {
    setImportBusy(false);
    if (applied) {
      closeImport();
      pendingImportedDraft = null; preparedImport = null;
    }
    pwaPendingOperations--;
  }
}

async function chooseImportedNumbering(imported) {
  let preserve = true;
  if ((ChecklistNumbering.hasSourceNumbers(imported) || ChecklistNumbering.hasSourceSectionNumbers(imported))) {
    const choice = await askConfirmation("Сохранить номера разделов и пунктов из исходного чек-листа для ретеста? Их можно будет редактировать вручную, удаление строк не изменит остальные номера.", {
      title: "Нумерация импортируемых пунктов", confirmText: "Сохранить номера", alternativeText: "Пересчитать",
    });
    if (choice === false) return false;
    preserve = choice === true;
  }
  ChecklistNumbering.configureImport(imported, preserve, draft.numberingMode);
  return true;
}

async function applyImportedChecklist(imported, metadata = {}) {
  if (!await confirmImportReplacement()) return false;
  if (!await chooseImportedNumbering(imported)) return false;
  await saveReportSnapshot("before-inbound-import");
  const nextDraft = importedDraftInCurrentReport(imported);
  const title = String(metadata.title || "").trim();
  if (title && nextDraft.sections[0]) nextDraft.sections[0].title = stripSectionNumber(title);
  const issueUrl = String(metadata.issueKey || "").trim();
  if (issueUrl) nextDraft.issueUrl = issueUrl;
  const confirmation = guardPublishedEdit(nextDraft, () => {});
  if (confirmation && !await confirmation) return false;
  draft = nextDraft;
  historyCurrent = serializeDraft();
  undoStack = [];
  redoStack = [];
  render();
  updateChecklistUrl(draft.publicId);
  updateHistoryButtons();
  forceLocalDraftSave = true;
  await saveDraft();
  await saveReportSnapshot("inbound-import");
  renderEnvironmentOptions();
  return true;
}

async function handleInboundChecklistImport() {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("importToken");
  if (!token) return;
  try {
    setSaveStatus("Импортируем чек-лист…", { saving: true });
    const response = await fetch(`/api/checklists/import/${encodeURIComponent(token)}`);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (payload.format !== "jira") throw new Error("Ссылка содержит неподдерживаемый формат импорта");
    const imported = parseJiraMarkup(payload.content);
    if (!await applyImportedChecklist(imported, payload)) {
      updateChecklistUrl(draft.publicId);
      setSaveStatus("Импорт отменён");
      return;
    }
    window.history.replaceState({}, "", `/report/${draft.publicId}`);
    showToast("Чек-лист импортирован из QA Assistant", 5000);
  } catch (error) {
    setSaveStatus("Ошибка импорта");
    showToast(`Не удалось импортировать чек-лист: ${error.message}`, 9000);
  }
}

async function copyMarkup() {
  const markup = generateMarkup({ statuses: reportStatusFilter });
  if (!draft.sections.some((section) => section.rows.some(row => matchesReportStatusFilter(row) && hasRowContent(row)))) {
    showToast("Добавьте хотя бы одну заполненную строку");
    return;
  }
  await writeClipboardText(markup, "Разметка скопирована — можно вставлять в Jira");
}

let htmlCopyScopeSession = null;

function htmlCopyScopeOptions() {
  return {
    sectionIds: [...document.querySelectorAll('#htmlCopySectionList input:checked')].map((input) => input.value),
    statuses: [...document.querySelectorAll('#htmlCopyStatusList input:checked')].map((input) => input.value),
    tagFilter: tagScopes.html,
  };
}

function updateHtmlCopyScopeState(resetFeedback = true) {
  for (const type of ["Status", "Section"]) {
    const inputs = [...document.querySelectorAll(`#htmlCopy${type}List input`)];
    const count = inputs.filter((input) => input.checked).length;
    const all = document.getElementById(`htmlCopy${type}SelectAll`);
    all.checked = inputs.length > 0 && count === inputs.length;
    all.indeterminate = count > 0 && count < inputs.length;
  }
  const { sectionIds, statuses, tagFilter } = htmlCopyScopeOptions();
  const sections = sectionsForPublication(sectionIds, draft, statuses, tagFilter);
  const count = sections.reduce((sum, section) => sum + section.rows.length, 0);
  document.getElementById("htmlCopyScopeSummary").textContent = `К копированию: разделов — ${sections.length}, пунктов — ${count}`;
  document.getElementById("acceptHtmlCopyScopeButton").disabled = !count || Boolean(htmlCopyScopeSession?.busy);
  if (resetFeedback) {
    document.getElementById("acceptHtmlCopyScopeButton").textContent = "Копировать HTML";
    document.getElementById("htmlCopyScopeFeedback").hidden = true;
  }
}

function openHtmlCopyScope(event) {
  if (htmlCopyScopeSession) return;
  flushDraftFromDom();
  if (!draft.sections.some((section) => section.rows.some(hasRowContent))) {
    showToast("Добавьте хотя бы одну заполненную строку");
    return;
  }
  document.getElementById("htmlCopyStatusFilterHint").hidden = reportStatusFilter === null;
  htmlCopyScopeSession = { documentId: draft.draftId, busy: false, trigger: event?.currentTarget || elements.copyVisualButton };
  closeHeaderDropdowns();
  const populate = (type, options) => {
    const list = document.getElementById(`htmlCopy${type}List`);
    list.replaceChildren();
    for (const [value, title] of options) {
      const label = document.createElement("label");
      label.className = "publish-scope-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = type !== "Status" || reportStatusFilter === null || reportStatusFilter.has(value);
      input.value = value;
      input.addEventListener("change", updateHtmlCopyScopeState);
      const text = document.createElement("span");
      text.textContent = title;
      label.append(input, text);
      list.append(label);
    }
  };
  populate("Status", Object.keys(STATUS_META).map((status) => [status, status]));
  populate("Section", draft.sections.map((section, index) => [section.id, section.title.trim() || `Раздел ${index + 1}`]));
  document.querySelectorAll('#htmlCopyScopeModal input').forEach((input) => { input.disabled = false; });
  mountTagScope("html", document.getElementById("htmlCopySectionList"), draft, null, updateHtmlCopyScopeState);
  updateHtmlCopyScopeState();
  document.getElementById("htmlCopyScopeModal").hidden = false;
  syncBodyModalOverflow();
  document.getElementById("htmlCopyStatusSelectAll").focus();
}

function closeHtmlCopyScope() {
  if (!htmlCopyScopeSession) return;
  const trigger = htmlCopyScopeSession.trigger;
  htmlCopyScopeSession = null;
  document.getElementById("htmlCopyScopeModal").hidden = true;
  syncBodyModalOverflow();
  (trigger === elements.copyVisualButton ? elements.copyMenuButton : trigger).focus();
}

async function copyVisualReport() {
  const session = htmlCopyScopeSession;
  if (!session || session.busy) return;
  flushDraftFromDom();
  if (draft.draftId !== session.documentId) {
    closeHtmlCopyScope();
    showToast("Отчёт изменился. Откройте копирование HTML заново.");
    return;
  }
  const options = htmlCopyScopeOptions();
  if (!sectionsForPublication(options.sectionIds, draft, options.statuses, options.tagFilter).length) return;
  session.busy = true;
  updateHtmlCopyScopeState();
  document.getElementById("acceptHtmlCopyScopeButton").textContent = "Копирование…";
  document.querySelectorAll('#htmlCopyScopeModal input').forEach((input) => { input.disabled = true; });
  try {
    const html = generatePortableHtml(options);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("Расширенный буфер обмена недоступен");
      }
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([html], { type: "text/plain" }),
        }),
      ]);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = html;
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.append(textarea);
      textarea.select();
      try {
        if (!document.execCommand("copy")) throw new Error("Не удалось скопировать HTML. Разрешите доступ к буферу обмена и повторите.");
      } finally { textarea.remove(); }
    }
    if (htmlCopyScopeSession === session) {
      document.getElementById("acceptHtmlCopyScopeButton").textContent = "Скопировано в буфер обмена";
      document.getElementById("htmlCopyScopeFeedback").hidden = true;
    }
  } catch (error) {
    if (htmlCopyScopeSession === session) {
      document.getElementById("acceptHtmlCopyScopeButton").textContent = "Копировать HTML";
      document.getElementById("htmlCopyScopeFeedback").textContent = error.message || "Не удалось скопировать HTML";
      document.getElementById("htmlCopyScopeFeedback").hidden = false;
    }
  } finally {
    if (htmlCopyScopeSession === session) {
      session.busy = false;
      document.querySelectorAll('#htmlCopyScopeModal input').forEach((input) => { input.disabled = false; });
      updateHtmlCopyScopeState(false);
      document.getElementById("acceptHtmlCopyScopeButton").focus();
    }
  }
}

const XLSX_STATUS_STYLES = {
  OK: 5,
  "НЕ ОК": 6,
  "ПОЧТИ ОК": 7,
  "НЕ ПРОВЕРЕНО": 8,
  "ЧАСТИЧНО ПРОВЕРЕНО": 9,
  "ТРЕБУЕТ УТОЧНЕНИЯ": 10,
  "ЗАБЛОКИРОВАНО": 15,
};

function xlsxEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function columnName(index) {
  let value = "";
  let current = index;
  while (current > 0) {
    const mod = (current - 1) % 26;
    value = String.fromCharCode(65 + mod) + value;
    current = Math.floor((current - mod) / 26);
  }
  return value;
}

function createSharedStringStore() {
  const values = [];
  const indexByValue = new Map();
  return {
    add(value) {
      const text = String(value ?? "");
      if (!indexByValue.has(text)) {
        indexByValue.set(text, values.length);
        values.push(text);
      }
      return indexByValue.get(text);
    },
    xml() {
      const items = values.map((value) => `<si><t xml:space="preserve">${xlsxEscape(value)}</t></si>`).join("");
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${values.length}" uniqueCount="${values.length}">${items}</sst>`;
    },
  };
}

function xlsxCell(ref, value, styleId, sharedStrings) {
  const style = styleId ? ` s="${styleId}"` : "";
  return `<c r="${ref}" t="s"${style}><v>${sharedStrings.add(value)}</v></c>`;
}

function xlsxRow(index, cells, options = {}) {
  const height = options.height ? ` ht="${options.height}" customHeight="1"` : "";
  return `<row r="${index}"${height}>${cells.join("")}</row>`;
}

function estimateXlsxRowHeight(values, columns) {
  const maxLines = values.reduce((max, value, index) => {
    const width = Math.max(10, columns[index]?.width || 18);
    const explicitLines = String(value || "").split("\n");
    const estimated = explicitLines.reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.max(12, width * 1.05))),
      0,
    );
    return Math.max(max, estimated);
  }, 1);
  return Math.min(360, Math.max(22, 17 + (maxLines - 1) * 15));
}

function getXlsxStatusStyle(status) {
  return XLSX_STATUS_STYLES[status] || XLSX_STATUS_STYLES["НЕ ПРОВЕРЕНО"];
}

function buildXlsxWorksheet(options = {}) {
  collectDocumentFields();
  const sharedStrings = createSharedStringStore();
  const rows = [];
  const merges = [];
  let rowIndex = 1;
  const maxDynamicColumns = draft.sections.reduce((max, section) => Math.max(max, section.columns.length), 0);
  const exportDynamicColumns = Math.max(4, maxDynamicColumns);
  const totalColumns = exportDynamicColumns + 2;
  const lastColumn = columnName(totalColumns);
  const bodyColumns = [
    { width: Math.max(7, Math.ceil(ChecklistNumbering.columnWidth(draft) / 7)) },
    ...Array.from({ length: exportDynamicColumns }, (_, index) => {
      const widths = draft.sections
        .map((section) => Number(section.columns[index]?.width) || 240)
        .filter(Boolean);
      const px = widths.length ? Math.max(...widths) : 240;
      return { width: Math.max(20, Math.min(56, Math.round(px / 7))) };
    }),
    { width: 24 },
  ];
  const columnXml = bodyColumns
    .map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width}" customWidth="1"/>`)
    .join("");

  rows.push(xlsxRow(rowIndex, [xlsxCell("A1", "QA Report — чек-лист", 1, sharedStrings)], { height: 28 }));
  merges.push(`A${rowIndex}:${lastColumn}${rowIndex}`);
  rowIndex += 1;

  rows.push(
    xlsxRow(
      rowIndex,
      [
        xlsxCell(`A${rowIndex}`, "Задача", 12, sharedStrings),
        xlsxCell(`B${rowIndex}`, draft.issueUrl || "Не указана", 13, sharedStrings),
        xlsxCell(`D${rowIndex}`, "Окружение", 12, sharedStrings),
        xlsxCell(`E${rowIndex}`, draft.environment || "Не указано", 13, sharedStrings),
        xlsxCell(`F${rowIndex}`, draft.overallStatus || "Не указан", draft.overallStatus ? getXlsxStatusStyle(draft.overallStatus) : 13, sharedStrings),
      ],
      { height: 22 },
    ),
  );
  merges.push(`B${rowIndex}:C${rowIndex}`);
  rowIndex += 1;

  const intro = htmlToSpreadsheetText(draft.intro);
  if (intro) {
    rowIndex += 1;
    rows.push(xlsxRow(rowIndex, [xlsxCell(`A${rowIndex}`, "Вводный текст", 2, sharedStrings)]));
    merges.push(`A${rowIndex}:${lastColumn}${rowIndex}`);
    rowIndex += 1;
    rows.push(
      xlsxRow(rowIndex, [xlsxCell(`A${rowIndex}`, intro, 3, sharedStrings)], {
        height: estimateXlsxRowHeight([intro], [{ width: totalColumns * 18 }]),
      }),
    );
    merges.push(`A${rowIndex}:${lastColumn}${rowIndex}`);
    rowIndex += 1;
  }

  const rowNumbers = ChecklistNumbering.rowNumbers(draft);
  sectionsForPublication(options.sectionIds, draft, options.statuses, options.tagFilter).forEach((section) => {
    const contentRows = section.rows.filter(hasRowContent);
    if (!contentRows.length) return;
    rowIndex += 2;
    rows.push(xlsxRow(rowIndex, [xlsxCell(`A${rowIndex}`, ChecklistNumbering.sectionTitle(draft, section), 4, sharedStrings)], { height: 24 }));
    merges.push(`A${rowIndex}:${lastColumn}${rowIndex}`);
    rowIndex += 1;

    const headers = [
      "№",
      ...Array.from({ length: exportDynamicColumns }, (_, index) => section.columns[index]?.title || ""),
      "Статус",
    ];
    rows.push(
      xlsxRow(
        rowIndex,
        headers.map((header, index) => xlsxCell(`${columnName(index + 1)}${rowIndex}`, header, 2, sharedStrings)),
        { height: 22 },
      ),
    );
    rowIndex += 1;

    contentRows.forEach((row) => {
      const cellContent = Array.from({ length: exportDynamicColumns }, (_, columnIndex) => {
        const column = section.columns[columnIndex];
        const html = column ? row.cells[column.id] || "" : "";
        return {
          value: column ? htmlToSpreadsheetText(html) : "",
          code: /<pre[\s>]/i.test(html),
        };
      });
      const values = [
        rowNumbers.get(row.id),
        ...cellContent.map((cell) => cell.value),
        row.status || "НЕ ПРОВЕРЕНО",
      ];
      const cells = values.map((value, cellIndex) => {
        const ref = `${columnName(cellIndex + 1)}${rowIndex}`;
        const isStatus = cellIndex === values.length - 1;
        const isCode = cellIndex > 0 && cellIndex < values.length - 1 && cellContent[cellIndex - 1]?.code;
        return xlsxCell(
          ref,
          value,
          isStatus ? getXlsxStatusStyle(row.status) : cellIndex === 0 ? 11 : isCode ? 14 : 3,
          sharedStrings,
        );
      });
      rows.push(xlsxRow(rowIndex, cells, { height: estimateXlsxRowHeight(values, bodyColumns) }));
      rowIndex += 1;
    });
  });

  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`
    : "";
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="18"/><cols>${columnXml}</cols><sheetData>${rows.join("")}</sheetData>` +
    `${mergeXml}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  return { sheetXml, sharedStringsXml: sharedStrings.xml() };
}

function xlsxStylesXml() {
  const fillColors = [
    "FFFFFF",
    "1F4E78",
    "D9EAF7",
    "263238",
    "D9EAD3",
    "F4CCCC",
    "D9EAF7",
    "EADCF8",
    "FCE5CD",
    "FFF2CC",
    "F6F8FA",
    "E9EDF2",
  ];
  const fills = fillColors
    .map((color) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="5"><font><sz val="11"/><color rgb="FF172B4D"/><name val="Calibri"/></font><font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF172B4D"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF172B4D"/><name val="Consolas"/></font></fonts><fills count="${fillColors.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD0D7DE"/></left><right style="thin"><color rgb="FFD0D7DE"/></right><top style="thin"><color rgb="FFD0D7DE"/></top><bottom style="thin"><color rgb="FFD0D7DE"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="16"><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="3" fillId="5" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="6" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="7" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="8" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="9" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="10" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="11" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"><alignment horizontal="center" vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"><alignment vertical="center" shrinkToFit="1"/></xf><xf numFmtId="0" fontId="4" fillId="12" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="13" borderId="1" xfId="0" applyFill="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

function writeUint16(output, value) {
  output.push(value & 0xff, (value >>> 8) & 0xff);
}

function writeUint32(output, value) {
  output.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function createZip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  files.forEach((file) => {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const checksum = crc32(dataBytes);
    const local = [];
    writeUint32(local, 0x04034b50);
    writeUint16(local, 20);
    writeUint16(local, 0);
    writeUint16(local, 0);
    writeUint16(local, 0);
    writeUint16(local, 0);
    writeUint32(local, checksum);
    writeUint32(local, dataBytes.length);
    writeUint32(local, dataBytes.length);
    writeUint16(local, nameBytes.length);
    writeUint16(local, 0);
    chunks.push(new Uint8Array(local), nameBytes, dataBytes);
    const centralEntry = [];
    writeUint32(centralEntry, 0x02014b50);
    writeUint16(centralEntry, 20);
    writeUint16(centralEntry, 20);
    writeUint16(centralEntry, 0);
    writeUint16(centralEntry, 0);
    writeUint16(centralEntry, 0);
    writeUint16(centralEntry, 0);
    writeUint32(centralEntry, checksum);
    writeUint32(centralEntry, dataBytes.length);
    writeUint32(centralEntry, dataBytes.length);
    writeUint16(centralEntry, nameBytes.length);
    writeUint16(centralEntry, 0);
    writeUint16(centralEntry, 0);
    writeUint16(centralEntry, 0);
    writeUint16(centralEntry, 0);
    writeUint32(centralEntry, 0);
    writeUint32(centralEntry, offset);
    central.push(new Uint8Array(centralEntry), nameBytes);
    offset += local.length + nameBytes.length + dataBytes.length;
  });
  const centralSize = central.reduce((sum, item) => sum + item.length, 0);
  const end = [];
  writeUint32(end, 0x06054b50);
  writeUint16(end, 0);
  writeUint16(end, 0);
  writeUint16(end, files.length);
  writeUint16(end, files.length);
  writeUint32(end, centralSize);
  writeUint32(end, offset);
  writeUint16(end, 0);
  return new Blob([...chunks, ...central, new Uint8Array(end)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function buildChecklistXlsxBlob(options = {}) {
  const { sheetXml, sharedStringsXml } = buildXlsxWorksheet(options);
  const now = new Date().toISOString();
  return createZip([
    { name: "[Content_Types].xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>` },
    { name: "_rels/.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>` },
    { name: "docProps/app.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>QA Report</Application></Properties>` },
    { name: "docProps/core.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>QA Report</dc:creator><cp:lastModifiedBy>QA Report</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>` },
    { name: "xl/workbook.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Чек-лист" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml },
    { name: "xl/styles.xml", content: xlsxStylesXml() },
    { name: "xl/sharedStrings.xml", content: sharedStringsXml },
  ]);
}

// Portable report files only read existing attachment transports; opening is local.
let reportFileBusy = false;
const REPORT_FILE_DISMISS_KEY = "qa-report-hide-export-success-v1";
let reportFileSuccessHidden = false;
try { reportFileSuccessHidden = localStorage.getItem(REPORT_FILE_DISMISS_KEY) === "true"; } catch {}
function closeReportFileDialog() {
  if (reportFileBusy) return;
  const modal = document.getElementById("reportFileModal");
  if (modal.classList.contains("is-success")) {
    reportFileSuccessHidden = document.getElementById("reportFileDismissCheckbox").checked;
    try { localStorage.setItem(REPORT_FILE_DISMISS_KEY, String(reportFileSuccessHidden)); } catch {}
  }
  modal.hidden = true;
  syncBodyModalOverflow(); elements.copyMenuButton.focus();
}
async function runReportFileOperation(title, action) {
  if (reportFileBusy) return;
  if (pwaPendingOperations || publishInProgress || importBusy) {
    showToast("Дождитесь завершения текущей операции с отчётом."); return;
  }
  reportFileBusy = true; pwaPendingOperations++;
  const modal = document.getElementById("reportFileModal");
  const status = document.getElementById("reportFileStatus");
  const error = document.getElementById("reportFileError");
  const close = document.getElementById("closeReportFileButton");
  const progress = document.getElementById("reportFileProgress");
  modal.classList.remove("is-success");
  document.getElementById("reportFileSuccessIcon").hidden = true;
  document.getElementById("reportFileDismissOption").hidden = true;
  document.getElementById("reportFileDismissCheckbox").checked = reportFileSuccessHidden;
  const closeIcon = document.getElementById("closeReportFileIcon");
  closeIcon.hidden = true;
  progress.hidden = false;
  document.getElementById("reportFileTitle").textContent = title;
  status.textContent = "Подготовка отчёта…"; error.hidden = true; error.textContent = "";
  close.disabled = true; progress.removeAttribute("value"); modal.hidden = false;
  closeHeaderDropdowns(); syncBodyModalOverflow(); status.focus();
  const onProgress = ({ completed, total }) => {
    progress.max = Math.max(1, total); progress.value = completed;
    status.textContent = total ? `Обработано вложений: ${completed} из ${total}` : "Подготовка отчёта без вложений…";
  };
  try {
    status.textContent = await action(onProgress);
    progress.hidden = true;
    if (reportFileSuccessHidden) {
      modal.hidden = true;
      syncBodyModalOverflow();
    } else {
      modal.classList.add("is-success");
      document.getElementById("reportFileTitle").textContent = "Копия отчёта скачана";
      document.getElementById("reportFileSuccessIcon").hidden = false;
      document.getElementById("reportFileDismissOption").hidden = false;
    }
  }
  catch (cause) {
    status.textContent = "Операция не завершена";
    error.textContent = cause.message || "Не удалось обработать файл .report."; error.hidden = false;
  } finally {
    reportFileBusy = false; pwaPendingOperations--; close.disabled = false;
    closeIcon.hidden = false;
    if (modal.hidden) elements.copyMenuButton.focus(); else close.focus();
  }
}
function reportAttachmentLoader(operationSignal) {
  const manifests = new Map();
  return async item => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    const signal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
    try {
      let url;
      try { if (item.url) url = new URL(item.url, location.origin); } catch {}
      if (url?.origin === location.origin && url.pathname.startsWith("/api/storage/object/")) {
        const response = await fetch(url.href, { headers: reportIdentityHeaders(), credentials: "same-origin", redirect: "error", signal });
        if (!response.ok) throw new Error(`Хранилище: HTTP ${response.status}`);
        if (Number(response.headers.get("content-length")) > window.QaReportFile.MAX_BYTES) throw new Error("Файл больше 250 МиБ");
        const blob = await response.blob();
        if (blob.type.includes("text/html") && item.type !== "text/html") throw new Error("Хранилище вернуло страницу вместо файла");
        return blob;
      }
      if (item.jiraId || item.jiraName || (!item.url && item.issueUrl)) {
        if (!item.issueUrl) throw new Error("Не указана исходная задача Jira");
        let attachmentId = item.jiraId;
        if (!attachmentId) {
          if (!manifests.has(item.issueUrl)) manifests.set(item.issueUrl, jiraRequest("/api/jira/attachment-manifest", {
            issueUrl: item.issueUrl,
          }, { signal }));
          const manifest = await manifests.get(item.issueUrl);
          const matches = (manifest.attachments || []).filter(file => file.filename === (item.jiraName || item.name));
          if (matches.length !== 1) throw new Error(matches.length ? "В Jira несколько файлов с таким именем" : "Вложение не найдено в Jira");
          attachmentId = matches[0].id;
        }
        return await jiraRequest("/api/jira/import-attachment", {
          commentUrl: item.issueUrl, attachmentId,
        }, { binary: true, signal });
      }
      if (!url || !["https:", "http:", "blob:"].includes(url.protocol) || url.username || url.password) throw new Error("Нет доступной локальной копии вложения");
      const response = await fetch(url.href, { credentials: "omit", redirect: "error", signal });
      if (!response.ok) throw new Error(`Не удалось скачать файл: HTTP ${response.status}`);
      if (Number(response.headers.get("content-length")) > window.QaReportFile.MAX_BYTES) throw new Error("Файл больше 250 МиБ");
      return await response.blob();
    } finally { clearTimeout(timeout); }
  };
}
async function exportReportFile() {
  await runReportFileOperation("Сохранить полную копию", async onProgress => {
    flushDraftFromDom();
    const snapshot = clone(draft);
    const result = await window.QaReportFile.pack(snapshot, { load: reportAttachmentLoader(), onProgress });
    const url = URL.createObjectURL(result.blob), link = document.createElement("a");
    const stamp = new Date().toLocaleString("sv-SE").replace(/[ :]/g, "-");
    link.href = url; link.download = `${issueKeyFromUrl(snapshot.issueUrl) || "report"}_${stamp}.report`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return "Файл .report содержит отчёт и все вложения.\nПозже его можно открыть через «Импорт» →\n«Файл .report».";
  });
}
const shareReport = Object.fromEntries([
  "Modal", "Title", "Hint", "State", "Spinner", "Status", "Stage", "Detail", "Error", "UploadError", "Resume", "Options", "Images", "Files", "Statuses",
  "TagSettings", "TagSummary", "AttachmentSettings", "AttachmentSummary",
  "Exclusions", "ExclusionSummary", "ExclusionBadge", "ExclusionReset",
  "Meta", "Manage", "More", "Management", "Preview", "RetryPreview",
  "Links", "Latest", "CreatedAt", "UpdatedAt", "Author", "TargetAuthor", "Access", "Update", "Revoke", "Attempts", "AttemptList", "Open", "Copy", "CopyJira", "ChooseLink", "LinkSelect",
  "Close", "Minimize", "Dock", "DockStatus", "DockSpinner", "DockProgress", "Restore",
  "Footer", "Background", "CancelUpdate", "ReplacePending", "Publish", "PublishLabel", "AvailabilityStatus", "SignOut",
].map(name => [name, document.getElementById(`shareReport${name}`)]));
const sharedTagCount = document.getElementById("sharedTagCount");
const SHARED_REPORT_ACCESS_HINT = "Просмотр отчёта и ответы доступны после корпоративного входа.";
const SHARED_PUBLICATION_DENIED = "У вашего аккаунта нет доступа к публикации по ссылке. Обратитесь к администратору.";
const SHARED_REPORTS_KEY = "qa-report-corporate-shared-publications-v1:";
const sharedReportMemory = new Map();
let shareReportContext = null;
let pendingShareBody = null;
let shareReportBusy = false;
let shareReportOperation = null;
let sharedExclusionPicker = null;

function updateSharedAttachmentSummary() {
  const images = shareReport.Images.checked, files = shareReport.Files.checked;
  shareReport.AttachmentSummary.textContent = publicationAttachmentSummary(images, files);
}

function publicationAttachmentSummary(images, files) {
  return images && files ? "Все"
    : images ? "Только изображения" : files ? "Только другие файлы" : "Без вложений";
}

function setSharedOptions(publication, preset = publication?.remarkScope) {
  shareReportContext.readRemarks = window.QaRemarksUI.publicationPicker(
    document.getElementById("shareContent"), draft, preset, updateSharedTagCount,
    Boolean(publication?.remarkScope && isShareRetestUpdate(shareReportContext, publication)));
  const { includeImages, includeFiles } = window.QaReportJiraPublication.attachmentOptions(publication);
  shareReport.TagSettings.open = false;
  shareReport.AttachmentSettings.open = false;
  shareReport.Images.checked = includeImages;
  shareReport.Files.checked = includeFiles;
  updateSharedAttachmentSummary();
  const statuses = publication?.defaultStatuses;
  const selected = new Set(statuses);
  shareReport.Statuses.replaceChildren(...[...window.QaReportView.statuses.keys()].map(status => {
    const label = document.createElement("label");
    label.className = "publish-scope-option";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = status;
    input.checked = selected.has(status);
    const text = document.createElement("span");
    text.textContent = status;
    label.append(input, text);
    return label;
  }));
}

function sharedExcludedRows(value) {
  return Array.isArray(value?.excludedRows) ? value.excludedRows.filter(row =>
    typeof row?.sectionId === "string" && typeof row.rowId === "string") : [];
}

function selectedSharedExclusions() {
  return sharedExclusionPicker?.selected() || [];
}

function updateSharedExclusionCount() {
  const count = selectedSharedExclusions().length;
  shareReport.ExclusionBadge.hidden = count === 0;
  shareReport.ExclusionBadge.textContent = count ? `Исключено: ${count}` : "";
  shareReport.ExclusionReset.hidden = count === 0;
  updateSharedTagCount();
}

function publicationTagSummary(scope) {
  return window.QaReportTags.active(scope) ? "Есть отбор" : scope.showTags ? "Без отбора" : "Скрыты";
}

function updateSharedTagCount() {
  const scope = window.QaReportTags.scope(tagScopes.share);
  shareReport.TagSummary.textContent = publicationTagSummary(scope);
  const excluded = new Set(selectedSharedExclusions().map(row => JSON.stringify([row.sectionId, row.rowId])));
  let total = 0, count = 0;
  for (const section of draft.sections) for (const row of section.rows) {
    if (!hasRowContent(row)) continue; total++;
    const content = row.status !== "НЕ ПРОВЕРЕНО" || row.bugs?.length || section.columns.some(column => (scope.showTags || column.type !== "tags") && (htmlToSpreadsheetText(row.cells[column.id] || "") || /<img|cell-file|jira-image|jira-file/i.test(row.cells[column.id] || "")));
    if (content && window.QaReportTags.matches(row, scope) && !excluded.has(JSON.stringify([section.id, row.id]))) count++;
  }
  const remarks = shareReportContext?.readRemarks?.();
  const only = remarks?.mode === "remarks";
  sharedTagCount.textContent = only ? "Замечаний: " + remarks.ids.length
    : "К публикации: " + count + " из " + total + " пунктов" + (remarks ? " · Замечаний: " + remarks.ids.length : "");
  if (shareReportContext) {
    shareReportContext.emptySelection = (!only && !count) || (remarks && !remarks.ids.length);
    updateShareReportControls();
  }
}

function renderSharedExclusions(excludedRows = []) {
  mountTagScope("share", shareReport.Exclusions, draft, shareReportContext?.latest?.tagFilter, updateSharedTagCount);
  sharedExclusionPicker?.destroy();
  sharedExclusionPicker = createPublicationExclusionPicker(shareReport.ExclusionSummary, excludedRows, updateSharedExclusionCount, "share");
  updateSharedExclusionCount();
}

function createPublicationExclusionPicker(returnFocus, excludedRows, onChange, channel) {
  const reportId = draft.draftId;
  const valid = new Set(draft.sections.flatMap(section => section.rows.map(row => JSON.stringify([section.id, row.id]))));
  return window.QaReportExclusions.create({
    channel,
    selected: sharedExcludedRows({ excludedRows }).filter(row => valid.has(JSON.stringify([row.sectionId, row.rowId]))),
    returnFocus, notify: showToast, icon: createUiIcon,
    enhanceSelect: select => enhanceReportSelect(select).sync,
    getSource: async cancelled => {
      const source = draft, numbers = ChecklistNumbering.rowNumbers(source), sections = [];
      let count = 0;
      for (const section of source.sections) {
        const rows = [];
        for (const row of section.rows) {
          if (cancelled()) return [];
          const values = section.columns.map(column => ({ title: column.title, type: column.type, text: htmlToSpreadsheetText(row.cells[column.id] || "").replace(/\s+/g, " ").trim() }));
          rows.push({ rowId: row.id, number: numbers.get(row.id) || "Без номера", status: row.status,
            title: (values.find(value => value.type !== "tags" && value.text)?.text || "Без текста").slice(0, 300),
            content: values.filter(value => value.text).map(value => `${value.title}: ${value.text}`).join(" · "),
            tags: window.QaReportTags.rowNames(row) });
          if (++count % 150 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (rows.length) sections.push({ id: section.id, title: ChecklistNumbering.sectionTitle(source, section), rows });
      }
      return sections;
    },
    onApply: () => {
      if (draft.draftId !== reportId) { showToast("Открыт другой чек-лист. Закройте выбор пунктов и откройте его заново."); return false; }
      // The picker commits its staged values immediately after this callback.
      queueMicrotask(onChange);
    },
  });
}

function sharedReportPrefix(reportId) {
  return `${SHARED_REPORTS_KEY}${encodeURIComponent(reportId)}:`;
}

function sharedReportPending(reportId) {
  try {
    const key = localStorage.getItem(`${sharedReportPrefix(reportId)}pending`);
    return /^[A-Za-z0-9_-]{43}$/.test(key || "") ? key : "";
  } catch { return ""; }
}

function priorSharedAttempts(reportId, publications) {
  const prefix = `${sharedReportPrefix(reportId)}attempt:`;
  const latestCompleted = publications.find(publication => !publication.attachmentsPending);
  const cutoff = latestCompleted ? Date.parse(latestCompleted.updatedAt || latestCompleted.createdAt) : 0;
  const publishedAttempts = new Set(publications.map(publication => publication.uploadKey));
  const attempts = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const publishKey = key.slice(prefix.length);
      if (!/^[A-Za-z0-9_-]{43}$/.test(publishKey) || publishedAttempts.has(publishKey)) continue;
      const startedAt = Date.parse(sharedAttemptScope(reportId, publishKey)?.startedAt) || 0;
      if (cutoff && startedAt <= cutoff) continue;
      attempts.push({ publishKey, startedAt });
    }
  } catch {}
  return attempts.sort((a, b) => b.startedAt - a.startedAt);
}

function forgetSharedAttempt(reportId, publishKey) {
  const prefix = sharedReportPrefix(reportId);
  localStorage.removeItem(`${prefix}upload:${publishKey}`);
  localStorage.removeItem(`${prefix}attempt:${publishKey}`);
  if (sharedReportPending(reportId) === publishKey) localStorage.removeItem(`${prefix}pending`);
}

async function reserveSharedAttempt(reportId, expected, next, scope) {
  const prefix = sharedReportPrefix(reportId);
  const write = () => {
    const current = sharedReportPending(reportId);
    if (current !== expected) throw new Error("Другая вкладка уже начала публикацию. Восстановите её ссылки или повторите действие.");
    try {
      if (current) localStorage.setItem(`${prefix}attempt:${current}`, "");
      localStorage.setItem(`${prefix}upload:${next}`, JSON.stringify({ ...scope, startedAt: new Date().toISOString() }));
      localStorage.setItem(`${prefix}pending`, next);
    } catch {
      throw new Error("Браузер не смог сохранить данные для восстановления ссылок. Разрешите хранение данных для этого сайта.");
    }
  };
  if (navigator.locks) await navigator.locks.request(`${prefix}reserve`, write);
  else write();
}

function sharedAttemptScope(reportId, publishKey) {
  try {
    const scope = JSON.parse(localStorage.getItem(`${sharedReportPrefix(reportId)}upload:${publishKey}`));
    if (typeof scope?.includeImages === "boolean" && typeof scope.includeFiles === "boolean") return scope;
  } catch {}
  return null;
}

function validSharedPublication(value) {
  return value && /^[a-f0-9]{32}$/.test(value.id || "") && Number.isFinite(Date.parse(value.createdAt))
    && [value.replyToken, value.ownerToken].every(token => /^[A-Za-z0-9_-]{43}$/.test(token || ""));
}

function sharedPublications(reportId, { includeRevoked = false } = {}) {
  const prefix = sharedReportPrefix(reportId);
  const list = new Map();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix) || !/^[a-f0-9]{32}$/.test(key.slice(prefix.length))) continue;
      try {
        const value = JSON.parse(localStorage.getItem(key));
        if (validSharedPublication(value)) {
          if (value.remarkScope) value.remarkScope = window.QaReportJiraPublication.remarkScope(value.remarkScope);
          list.set(key, value);
        }
      } catch {}
    }
  } catch {}
  for (const [key, value] of sharedReportMemory) {
    if (!key.startsWith(prefix)) continue;
    if (!list.get(key)?.revokedAt) list.set(key, value);
  }
  return [...list.values()].filter(value => includeRevoked || !value.revokedAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

function rememberSharedPublication(reportId, publication) {
  if (!validSharedPublication(publication)) throw new Error("Сервер не вернул ссылку. Повторите попытку.");
  const key = sharedReportPrefix(reportId) + publication.id;
  historyReportsCache = null;
  retestEntries.delete(publication.id);
  try {
    const existing = JSON.parse(localStorage.getItem(key));
    if (!publication.revokedAt && (existing?.revokedAt ||
      Date.parse(existing?.updatedAt) > Date.parse(publication.updatedAt || publication.createdAt))) return true;
    localStorage.setItem(key, JSON.stringify(publication));
    sharedReportMemory.delete(key);
    if (reportId === draft.reportId) resetPublishedEditGuard();
    return true;
  } catch {
    sharedReportMemory.set(key, publication);
    if (reportId === draft.reportId) resetPublishedEditGuard();
    setShareReportError("Браузер не смог запомнить ссылку. Скопируйте её перед закрытием окна.");
    return false;
  }
}

// Keep consent and publication membership local to the editor, outside the shared document.
const acceptedPublishedEdits = new Set();
let publishedEditGuard;
function publishedPointId(sectionId, rowId) {
  return JSON.stringify([sectionId, rowId]);
}

function publishedPointIds(snapshot) {
  const checks = snapshot.publicationKind === "remarks" ? snapshot.referenceSections || [] : snapshot.sections;
  return checks.flatMap(section => section.rows.map(row => publishedPointId(section.id, row.id)));
}

function resetPublishedEditGuard() {
  const reportId = draft.reportId, prefix = sharedReportPrefix(reportId);
  const state = publishedEditGuard = { reportId, points: new Set() };
  try { if (localStorage.getItem(prefix + "edit-consent") === "yes") acceptedPublishedEdits.add(reportId); } catch {}
  if (acceptedPublishedEdits.has(reportId)) return;
  const links = sharedPublications(reportId);
  if (!links.length) return;
  // Compare the same rendered values that autosave reads on blur, including
  // empty manual numbers and the markup added when preparing media and code.
  collectSectionsFromDom();
  state.before = publishedEditSnapshot();
  const localPoints = new Set(publishedPointIds(draft));
  const lookups = [];
  for (const link of links) {
    const cacheKey = prefix + "points:" + link.id;
    const stamp = link.updatedAt || link.createdAt;
    let points = link.publishedPoints;
    if (!Array.isArray(points)) {
      try {
        const cache = JSON.parse(localStorage.getItem(cacheKey));
        if (cache?.stamp === stamp) points = cache.points;
      } catch {}
    }
    if (Array.isArray(points)) { for (const key of points) state.points.add(key); continue; }
    // Older editor records only kept a fingerprint. Read their actual published membership.
    lookups.push(requestSharedReport("/" + link.id, { method: "GET", token: link.replyToken, timeout: 8000 }).then(({ report }) => {
      const points = publishedPointIds(report);
      for (const key of points) state.points.add(key);
      try { localStorage.setItem(cacheKey, JSON.stringify({ stamp, points })); } catch {}
    }).catch(error => {
      if (error.status === 404 || error.status === 410) return;
      const excluded = new Set(sharedExcludedRows(link).map(({ sectionId, rowId }) => publishedPointId(sectionId, rowId)));
      for (const key of localPoints) if (!excluded.has(key)) state.points.add(key);
    }));
  }
  if (lookups.length) {
    state.unverified = localPoints;
    state.loading = Promise.all(lookups).then(() => { state.unverified = null; });
  }
}

function publishedEditSnapshot(source = draft) {
  return { sections: copyDraftValue(source.sections), numberingMode: source.numberingMode, sectionNumberingMode: source.sectionNumberingMode };
}

function changedPublishedPoints(before, after, points) {
  const scoped = value => value.sections.map(section => ({
    section, rows: section.rows.filter(row => points.has(publishedPointId(section.id, row.id))),
  })).filter(group => group.rows.length);
  const oldGroups = scoped(before), groups = scoped(after);
  if (!oldGroups.length && !groups.length) return false;
  if (oldGroups.length !== groups.length || before.numberingMode !== after.numberingMode || before.sectionNumberingMode !== after.sectionNumberingMode) return true;
  return groups.some(({ section, rows }, index) => {
    const { section: old, rows: oldRows } = oldGroups[index];
    if (old.id !== section.id || old.title !== section.title || old.manualNumber !== section.manualNumber || rows.length !== oldRows.length) return true;
    const columns = section.columns.filter(col => !window.QaReportRetest.serviceColumn(col));
    const oldColumns = old.columns.filter(col => !window.QaReportRetest.serviceColumn(col));
    if (columns.length !== oldColumns.length || columns.some((col, i) => col.id !== oldColumns[i].id || col.title !== oldColumns[i].title)) return true;
    return rows.some((row, i) => {
      const previous = oldRows[i];
      return row.id !== previous.id || row.status !== previous.status || row.manualNumber !== previous.manualNumber ||
        columns.some(col => (row.cells[col.id] || "") !== (previous.cells[col.id] || "")) ||
        JSON.stringify(row.bugs || []) !== JSON.stringify(previous.bugs || []);
    });
  });
}

function guardPublishedHistory(serialized, resume) {
  return serialized && publishedEditGuard?.before && guardPublishedEdit(JSON.parse(serialized), resume);
}

function publishedEditFocus() {
  const active = document.activeElement;
  const section = active?.closest(".check-section[data-section-id]");
  if (!section) return;
  const selector = "input, .cell-editor, select";
  const index = [...section.querySelectorAll(selector)].indexOf(active);
  if (index < 0) return;
  const selection = getSelection();
  const path = [];
  let node = selection?.focusNode;
  const offset = active.isContentEditable ? selection?.focusOffset : active.selectionStart;
  if (active.isContentEditable && active.contains(node)) {
    while (node !== active) {
      path.unshift([...node.parentNode.childNodes].indexOf(node));
      node = node.parentNode;
    }
  }
  return () => {
    const current = elements.sections.querySelector(`.check-section[data-section-id="${CSS.escape(section.dataset.sectionId)}"]`)?.querySelectorAll(selector)[index];
    if (!current || current.className !== active.className) return;
    current.focus({ preventScroll: true });
    if (current.isContentEditable && offset != null) {
      const target = path.reduce((node, index) => node?.childNodes[index], current) || current;
      getSelection().collapse(target, Math.min(offset, target.length ?? target.childNodes.length));
    } else if (current.setSelectionRange && offset != null) current.setSelectionRange(offset, offset);
  };
}

function guardPublishedEdit(next = draft, resume, movedPoints, confirmChange) {
  const state = publishedEditGuard;
  if (!state?.before || state.reportId !== draft.reportId || applyingRemoteDraft || acceptedPublishedEdits.has(state.reportId)) return false;
  const before = state.before;
  // A reorder can look identical whether the published point or its unpublished neighbor was moved.
  const affectsPublishedPoints = (candidate, points) => movedPoints
    ? movedPoints.some(key => points.has(key))
    : changedPublishedPoints(before, candidate, points);
  const knownChange = affectsPublishedPoints(next, state.points);
  if (!knownChange && !(state.unverified && affectsPublishedPoints(next, state.unverified))) {
    if (!resume) state.before = publishedEditSnapshot();
    return false;
  }
  // While looking up an older link, keep typed text in the live editor. Saves see
  // the last accepted model. Recollect the whole input when membership is known.
  if (!resume && !movedPoints && state.unverified && !knownChange && document.activeElement?.matches(".cell-editor, .section-title, .row-number-input")) {
    Object.assign(draft, copyDraftValue(before));
    if (!state.pendingInput) state.pendingInput = state.loading.then(() => {
      if (publishedEditGuard !== state) return false;
      collectSectionsFromDom();
      const decision = guardPublishedEdit();
      if (decision) return decision;
      scheduleSave({ collect: false });
      return true;
    });
    return state.pendingInput;
  }
  const candidate = publishedEditSnapshot(next);
  const restoreFocus = publishedEditFocus();
  // Roll back before opening the dialog so autosave, background sync and pagehide only see accepted edits.
  if (!resume) {
    Object.assign(draft, copyDraftValue(before));
    renderSections();
    renderSummary();
  }
  const generation = localEditGeneration;
  // Destructive actions compare the draft contents in confirmChange, so an autosave alone does not invalidate them.
  const stillCurrent = () => publishedEditGuard === state && (
    Boolean(confirmChange) || (!movedPoints && localEditGeneration === generation) ||
    (before.numberingMode === draft.numberingMode && before.sectionNumberingMode === draft.sectionNumberingMode &&
      JSON.stringify(before.sections) === JSON.stringify(draft.sections)));

  return (async () => {
    if (state.unverified) await state.loading;
    if (!stillCurrent()) return false;
    const affectsPublication = affectsPublishedPoints(candidate, state.points);
    if (affectsPublication || confirmChange) {
      const accepted = confirmChange ? await confirmChange(affectsPublication)
        : await askConfirmation("Правка сохранится в редакторе. Читатели увидят её после обновления отчёта по ссылке. Прежние ответы могут относиться к предыдущей версии пункта.", {
          title: "Изменить опубликованный чек-лист?", confirmText: "Продолжить", focusTitle: true,
        });
      if (!stillCurrent()) return false;
      if (!accepted) { restoreFocus?.(); return false; }
    }
    if (affectsPublication) {
      acceptedPublishedEdits.add(state.reportId);
      try { localStorage.setItem(sharedReportPrefix(state.reportId) + "edit-consent", "yes"); } catch {}
      state.before = null;
    }
    if (resume) resume();
    else commitSelectionMutation(() => Object.assign(draft, candidate), movedPoints);
    restoreFocus?.();
    return true;
  })().catch(error => { showToast(error.message); return false; });
}

window.addEventListener("storage", event => {
  const prefix = sharedReportPrefix(draft.reportId);
  if (event.key === null || event.key?.startsWith(SHARED_REPORTS_KEY)
    || event.key === HISTORY_PROJECT_NAMES_KEY || event.key === HISTORY_PROJECT_COLORS_KEY) historyReportsCache = null;
  if (event.key?.startsWith(prefix) && (/^[a-f0-9]{32}$/.test(event.key.slice(prefix.length)) || event.key === prefix + "edit-consent")) resetPublishedEditGuard();
});

function sharedReportUrl(id, token) {
  return new URL(`/shared-report/${id}#${token}`, location.origin).href;
}

const retestEntries = new Map();
const retestStageLabels = {
  corrections: "На доработке", ready: "Готов к ретесту", retest: "На ретесте", finished: "Ретест пройден",
};

const retestStageActions = {
  ready: "Начать ретест", retest: "Продолжить ретест", finished: "Открыть результаты",
};

function renderEditorRetestStage(label, title = "", actionLabel = "", onAction = null) {
  const stage = document.getElementById("editorRetestStage");
  const trigger = document.getElementById("editorRetestButton");
  const menu = document.getElementById("editorRetestMenu");
  const action = document.getElementById("editorRetestAction");
  if (!actionLabel && !menu.hidden) openContextPanel(null);
  stage.textContent = label;
  stage.title = title;
  stage.parentElement.hidden = Boolean(actionLabel);
  document.getElementById("editorRetestButtonStage").textContent = label;
  trigger.title = title;
  trigger.hidden = !actionLabel;
  action.textContent = actionLabel;
  action.onclick = onAction;
}

function renderRetestEntry(holder, reportId, refresh = false) {
  if (!holder) return;
  const editor = holder.id === "editorRetestEntry";
  const publication = sharedPublications(reportId)[0];
  const bound = holder.dataset.retestPublication;
  if ((publication?.id || "") !== (bound || "")) {
    holder.dataset.retestPublication = publication?.id || "";
    if (!editor) holder.replaceChildren();
    else if (!publication) renderEditorRetestStage("Тестирование");
  }
  if (!publication) {
    if (!editor && !holder.firstChild) {
      const stage = document.createElement("span");
      stage.className = "retest-stage";
      stage.textContent = "Тестирование";
      holder.append(stage);
    }
    return;
  }
  const draw = state => {
    if (!holder.isConnected || holder.dataset.retestPublication !== publication.id) return;
    if (!state?.phase) {
      if (editor) renderEditorRetestStage(state ? "Тестирование" : "Не удалось загрузить");
      else holder.replaceChildren();
      return;
    }
    const label = state.outcome === "qualified" ? "Принято с замечаниями" : retestStageLabels[state.phase];
    const title = (state.phase === "corrections" ? "Доработка № " : "Ретест № ") + state.round;
    const actionLabel = state.author && (editor && state.phase === "corrections"
      ? "Продолжить доработку" : retestStageActions[state.phase]);
    const openStage = async ({ currentTarget: button }) => {
      button.disabled = true;
      try {
        if (state.phase === "ready") await requestSharedReport(`/${publication.id}/start-retest`, {
          token: publication.ownerToken, forRetest: true, round: state.round, body: "{}",
        });
        location.assign(sharedReportUrl(publication.id, publication.replyToken));
      } catch (error) {
        showToast(error.message);
        renderRetestEntry(holder, reportId, true);
      } finally { button.disabled = false; }
    };
    if (editor) {
      const menuLabel = state.phase === "finished" ? "Открыть результаты ретеста" : actionLabel;
      renderEditorRetestStage(label, title, actionLabel ? menuLabel + " № " + state.round : "", actionLabel ? openStage : null);
      return;
    }
    const chip = document.createElement("span");
    chip.className = "retest-stage";
    chip.dataset.stage = state.phase;
    chip.textContent = label;
    chip.title = title;
    holder.replaceChildren(chip);
    if (!actionLabel) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary retest-entry-action";
    button.textContent = actionLabel;
    button.addEventListener("click", openStage);
    holder.append(button);
  };
  let cached = retestEntries.get(publication.id);
  if (!cached || refresh && !cached.pending) {
    const pending = requestSharedReport(`/${publication.id}/author?workflow=1&phaseOnly=1`, {
      method: "GET", token: publication.ownerToken, forRetest: true, timeout: 8000,
    }).catch(() => null).then(state => {
      if (retestEntries.get(publication.id)?.pending === pending) retestEntries.set(publication.id, { state });
      return state;
    });
    cached = { state: cached?.state, pending };
    retestEntries.set(publication.id, cached);
  }
  if (editor && cached.pending && !cached.state) renderEditorRetestStage("Загрузка…");
  else if (cached.state !== undefined) draw(cached.state);
  cached.pending?.then(state => {
    if (retestEntries.get(publication.id)?.state === state) draw(state);
  });
}

function refreshRetestEntries() {
  if (document.hidden) return;
  renderRetestEntry(document.getElementById("editorRetestEntry"), draft.reportId, true);
  for (const entry of document.querySelectorAll("#historyList [data-retest-report]")) {
    renderRetestEntry(entry, entry.dataset.retestReport, true);
  }
}
window.addEventListener("focus", refreshRetestEntries);
window.addEventListener("pageshow", refreshRetestEntries);
document.addEventListener("visibilitychange", refreshRetestEntries);

function sharedSnapshotOptions(source, scope) {
  const excluded = new Set(sharedExcludedRows(scope).map(row => JSON.stringify([row.sectionId, row.rowId])));
  return {
    remarkScope: scope.remarkScope,
    buildRemarks: visible => window.QaRemarksUI.publicationSection(source, scope.remarkScope, visible),
    tagFilter: scope.tagFilter,
    includeRow: (section, row) => !excluded.has(JSON.stringify([section.id, row.id])) && window.QaReportTags.matches(row, scope.tagFilter ?? window.QaReportTags.editorScope),
    title: scope.remarkScope?.mode === "remarks" ? "Замечания" : window.QaReportTaskContext.label(window.QaReportTaskContext.forReport(source)) || issueKeyFromUrl(source.issueUrl) || "Отчёт о тестировании",
    toText: htmlToSpreadsheetText,
    toCode: node => extractCodeText(node, { preserveWhitespace: true }),
    rowNumbers: ChecklistNumbering.rowNumbers(source),
    sectionTitle: section => ChecklistNumbering.sectionTitle(source, section),
    ...window.QaReportJiraPublication.attachmentOptions(scope),
  };
}

function retestFingerprint(row, columns) {
  return QaReportHistory.contentFingerprint({ cells: columns.map(column => [column.id, htmlToSpreadsheetText(row.cells[column.id] || "")]) });
}

// Keep link credentials in the current tab, out of editor URLs and local documents.
const editorHandoff = new URLSearchParams(location.search);
const incomingRetestId = editorHandoff.get("retest") || "";
const incomingSharedCopyId = editorHandoff.get("sharedCopy") || "";
const incomingLocalSource = routeChecklistPublicId();

function takeSharedHandoff(key, id) {
  const raw = sessionStorage.getItem(key);
  if (!raw) return null;
  sessionStorage.removeItem(key);
  const handoff = JSON.parse(raw);
  return handoff?.id === id && typeof handoff.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(handoff.token) ? handoff : null;
}

function sharedCopyContent(content, files) {
  const container = document.createElement("div");
  const remaining = new Set(content?.attachments || []);
  const appendFile = (target, id) => {
    if (!files.has(id)) return;
    remaining.delete(id);
    target.insertAdjacentHTML("beforeend", files.get(id));
  };
  const format = window.QaReportTextFormat;
  const appendFragments = (target, fragments, rich = false) => {
    for (const { type, text, tag, children, href, styles, language, id } of fragments) {
      if (type === "text") {
        if (rich) target.append(text);
        else target.insertAdjacentHTML("beforeend", textToEditorHtml(text));
      } else if (type === "attachment") appendFile(target, id);
      else if (type === "code") target.insertAdjacentHTML("beforeend", codeSnippetHtml(language, text));
      else if (type === "rich-text") appendFragments(target, children, true);
      else if (type === "link") target.append(window.QaReportView.externalLink(href, text) || text);
      else if (type === "inline-code") {
        const code = document.createElement("code");
        code.textContent = text;
        target.append(code);
      } else if (type === "element" && format.tags.has(tag)) {
        const node = tag === "a" ? window.QaReportView.externalLink(href, "") : document.createElement(tag);
        if (node) {
          format.applyStyles(node, format.normalizeStyles(styles));
          appendFragments(node, children, true);
          target.append(node);
        } else appendFragments(target, children, true);
      }
    }
  };
  if (content?.fragments?.length) appendFragments(container, content.fragments);
  else container.innerHTML = textToEditorHtml(content?.text);
  for (const id of remaining) appendFile(container, id);
  for (const paragraph of container.querySelectorAll("p:has(figure)")) {
    const block = document.createElement("div");
    block.style.cssText = paragraph.style.cssText;
    block.append(...paragraph.childNodes);
    paragraph.replaceWith(block);
  }
  return container.innerHTML;
}

async function buildSharedChecklist(report, handoff) {
  const attachments = report.files || [];
  const pending = attachments.find(file => file.pending);
  if (pending) throw new Error(`«${pending.name}» ещё загружается в публикацию. Повторите после завершения загрузки.`);
  const files = new Map();
  if (attachments.length) showToast("Копируем вложения отчёта…", 60000);
  const round = handoff.round && report.workflow?.archived ? "?round=" + handoff.round : "";
  for (const file of attachments) {
    try {
      const blob = await requestSharedReport(`/${handoff.id}/files/${encodeURIComponent(file.id)}${round}`, {
        method: "GET", token: handoff.token, binary: true, timeout: 60000,
      });
      if (blob.size !== file.size) throw new Error("Размер вложения изменился.");
      const type = file.type || "application/octet-stream";
      const url = await window.QaReportAttachments.dataUrl(blob.slice(0, blob.size, type));
      files.set(file.id, window.QaReportAttachments.render({ ...file, id: crypto.randomUUID(), type, dataUrl: url }));
    } catch {
      throw new Error(`Не удалось загрузить «${file.name}». Повторите копирование из отчёта по ссылке.`);
    }
  }
  const snapshotStatus = (value, fallback) => {
    const status = window.QaReportView.statusKey(value);
    return Object.hasOwn(STATUS_META, status) ? status : fallback;
  };
  const remarks = report.publicationKind === "remarks";
  const sections = (remarks ? report.referenceSections || [] : report.sections).map(section => {
    const numberedTitle = /^(\d+(?:\.\d+)*)\. (.+)$/.exec(section.title);
    const columns = section.columns.map(({ id, label, type }) => ({ id, title: label, ...(type === "tags" && { type }) }));
    return {
      id: section.id, title: numberedTitle?.[2] ?? section.title, manualNumber: numberedTitle?.[1] ?? "", columns,
      rows: section.rows.map(row => ({
        id: row.id, manualNumber: row.number, status: snapshotStatus(row.status, "НЕ ПРОВЕРЕНО"),
        cells: Object.fromEntries(columns.map(({ id }) => [id, sharedCopyContent(row.cells[id], files)])),
        bugs: (row.bugs || []).flatMap(bug => {
          const link = window.QaReportTrackerLinks.parse(bug.issueUrl);
          return link ? [{ key: bug.key || link.key, issueUrl: link.issueUrl, provider: link.provider }] : [];
        }),
      })),
    };
  });
  const copiedRemarks = remarks && report.sections[0].rows.map(row => {
    const { check, details, severity, assignee, context } = row.cells;
    const label = !row.ref && context.text ? context.text : "";
    const body = sharedCopyContent(details, files) + (label ? "<p>" + escapeHtml(label) + "</p>" : "");
    const keyFor = (choices, value) => Object.keys(choices).find(key => choices[key] === value);
    return { id: row.id.slice(3), ref: row.ref || "", text: check.text,
      details: [details.text, label].filter(Boolean).join("\n"), assignee: assignee.text,
      severity: keyFor(window.QaRemarks.severities, severity.text), state: keyFor(window.QaRemarks.states, row.status),
      evidence: '<div data-remark-field="details" data-remark-content>' + body + '</div>', createdAt: report.createdAt };
  });
  return createBlankChecklist({
    ...(copiedRemarks && { remarks: copiedRemarks }),
    issueUrl: report.issueUrl, taskInfo: report.taskInfo, reportTitle: report.title, environment: report.environment,
    overallStatus: snapshotStatus(report.overallStatus, ""), intro: sharedCopyContent(report.intro, files),
    ...(sections.length && { numberingMode: "manual", sectionNumberingMode: "manual", sections }),
    revision: 1, updatedAt: new Date().toISOString(), lastSavedBy: tabId, lastSavedClientId: reportClientId,
  });
}

function sharedRecoveryKey(id) {
  return "qa-shared-recovery:" + id;
}

async function openRecoveredChecklist(id) {
  let reportId;
  try { reportId = localStorage.getItem(sharedRecoveryKey(id)); } catch {}
  if (!reportId) return null;
  const saved = await getReportRecord(reportId);
  if (!saved?.document) return null;
  applyDraftLocally(saved.document);
  return reportId;
}

async function recoverSharedChecklist(report, handoff, options) {
  const openOrRestore = async () => {
    const restoredId = !report.workflow?.archived && await openRecoveredChecklist(handoff.id);
    if (restoredId) return restoredId;
    await saveSharedChecklist(report, handoff, { ...options, missingSource: true });
    return null;
  };
  return navigator.locks ? navigator.locks.request(sharedRecoveryKey(handoff.id), openOrRestore) : openOrRestore();
}

async function saveSharedChecklist(report, handoff, { missingSource = false, retest = false } = {}) {
  const returnToReport = () => {
    if (report.workflow?.archived) sessionStorage.setItem("qa-retest-view:" + handoff.id, String(handoff.round));
    location.replace(sharedReportUrl(handoff.id, handoff.token));
  };
  const remarks = report.publicationKind === "remarks";
  const title = remarks ? "Скопировать замечания в редактор?" : missingSource ? "Восстановить чек-лист?" : "Скопировать чек-лист?";
  const detail = missingSource ? "Исходный чек-лист в этом браузере не найден. " : "";
  const results = !retest ? "" : remarks ? " Перед переносом результатов проверьте статусы замечаний." : " Результаты и история ретеста тоже перенесутся.";
  const confirmText = retest ? "Восстановить и перенести" : missingSource ? "Восстановить" : "Создать копию";
  const description = remarks ? "В новой локальной копии замечания откроются в ленте. В копию попадёт только опубликованная часть отчёта."
    : "В редакторе появится новая локальная копия с пунктами и вложениями из публикации.";
  if (!await askConfirmation(detail + description + results,
    { title, confirmText })) {
    returnToReport();
    return;
  }
  pwaPendingOperations++;
  try {
    const openedReportId = draft.reportId;
    const copy = await buildSharedChecklist(report, handoff);
    let affectedSections;
    if (retest && remarks) {
      const changes = await confirmRemarkRetest(copy, report);
      if (!changes) return;
      applyRemarkRetest(changes);
    } else if (retest) {
      const plan = window.QaReportRetest.planMerge(copy, report);
      const renderComment = await prepareRetestComments(plan.changes, handoff);
      window.QaReportRetest.applyMerge(plan, report, textToEditorHtml, sharedPublicationDate, renderComment);
      affectedSections = new Set(plan.changes.map(change => change.section.id));
    }
    if (draft.reportId !== openedReportId) throw new Error("Открыт другой чек-лист. Повторите копирование из отчёта по ссылке.");
    if (hasUnsavedLocalChanges && !await saveDraft()) throw new Error("Не удалось сохранить открытый чек-лист.");
    if (draft.reportId !== openedReportId) throw new Error("Открыт другой чек-лист. Повторите копирование из отчёта по ссылке.");
    copy.updatedAt = new Date().toISOString();
    const editGeneration = localEditGeneration;
    await saveReportSnapshot("shared-report-copy", copy);
    if (missingSource && !report.workflow?.archived) {
      try { localStorage.setItem(sharedRecoveryKey(handoff.id), copy.reportId); } catch {}
    }
    if (draft.reportId !== openedReportId || localEditGeneration !== editGeneration) {
      showToast("Копия сохранена в истории отчётов.");
      return;
    }
    applyDraftLocally(copy);
    try { localStorage.setItem(DRAFT_LOCATION_KEY, JSON.stringify(draftSaveMetadata(copy))); } catch {}
    if (remarks) {
      remarksUI.open(document.getElementById("remarksShortcut"));
      showToast("Копия замечаний открыта в редакторе.");
      return;
    }
    if (affectedSections?.size) revealRetestHistory(affectedSections);
    showToast(retest ? "Чек-лист восстановлен. Результаты ретеста перенесены." :
      missingSource ? "Чек-лист восстановлен из публикации." : "Копия чек-листа открыта в редакторе.");
  } catch (error) {
    if (await askConfirmation(error.message || "Повторите копирование из отчёта по ссылке.",
      { title: "Не удалось перенести чек-лист", confirmText: "Вернуться к отчёту", cancelText: "Закрыть" })) {
      returnToReport();
    }
  } finally { pwaPendingOperations--; }
}

async function importSharedChecklist(localSourceOpened) {
  if (!/^[a-f0-9]{32}$/.test(incomingSharedCopyId)) return;
  try {
    const handoff = takeSharedHandoff("qa-shared-copy", incomingSharedCopyId);
    if (!handoff || (localSourceOpened && incomingLocalSource)) return;
    const suffix = Number.isSafeInteger(handoff.round) && handoff.round > 0 ? "?round=" + handoff.round : "";
    const { report } = await requestSharedReport("/" + handoff.id + suffix, { method: "GET", token: handoff.token });
    if (incomingLocalSource) await recoverSharedChecklist(report, handoff);
    else await saveSharedChecklist(report, handoff);
  } catch (error) {
    showToast(error.message || "Не удалось открыть опубликованный чек-лист.", 9000);
  }
}

function revealRetestHistory(sectionIds) {
  const revision = renderSectionsRevision;
  requestAnimationFrame(() => {
    if (revision !== renderSectionsRevision) return;
    const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
    let first;
    for (const section of elements.sections.querySelectorAll(".check-section")) {
      if (!sectionIds.has(section.dataset.sectionId)) continue;
      const scroll = section.querySelector(".table-scroll");
      const header = section.querySelector(".retest-history-header");
      if (!header) continue;
      section.classList.add("retest-history-revealed");
      setTimeout(() => section.classList.remove("retest-history-revealed"), 4200);
      scroll.scrollTo({ left: scroll.scrollWidth, behavior });
      first ||= section;
    }
    first?.scrollIntoView({ block: "start", behavior });
  });
}

function retestFilePath(entry, file, round) {
  const id = encodeURIComponent(file.id);
  return entry.role === "tester" ? `/retest-files/${id}` : `/answer-files/${id}?round=${round}`;
}

async function prepareRetestComments(changes, transfer) {
  const files = new Map();
  for (const { rounds } of changes) {
    for (const { round, entries } of rounds) {
      for (const entry of entries) {
        for (const file of entry.files || []) files.set(retestFilePath(entry, file, round), file);
      }
    }
  }
  if (files.size) showToast("Загружаем вложения ретеста…", 60000);
  const markup = new Map();
  for (const [path, file] of files) {
    try {
      const blob = await requestSharedReport("/" + transfer.id + path, {
        method: "GET", token: transfer.token, binary: true, timeout: 60000,
      });
      if (blob.size !== file.size) throw new Error("Размер вложения изменился.");
      const type = file.type || "application/octet-stream";
      const dataUrl = await window.QaReportAttachments.dataUrl(blob.slice(0, blob.size, type));
      markup.set(path, window.QaReportAttachments.render({
        id: crypto.randomUUID(), name: file.name, type, size: blob.size, dataUrl,
      }));
    } catch {
      throw new Error(`Не удалось загрузить «${file.name}». Повторите перенос из отчёта по ссылке.`);
    }
  }
  return (entry, round) => {
    const comment = document.createElement("div");
    comment.className = "retest-event-comment";
    const remaining = new Map((entry.files || []).map(file => [file.id, file]));
    const attachment = ({ id, align, width }) => {
      const file = remaining.get(id);
      if (!file) return null;
      remaining.delete(id);
      const template = document.createElement("template");
      template.innerHTML = markup.get(retestFilePath(entry, file, round));
      const figure = template.content.firstElementChild;
      if (figure.classList.contains("cell-image")) {
        if (align === "center" || align === "right") figure.dataset.align = align;
        if (Number.isFinite(width) && width >= 25 && width <= 100) figure.style.width = width + "%";
      }
      return figure;
    };
    if (entry.commentDocument?.length) window.QaReportSharedComment.render(comment, entry.comment, entry.commentDocument, attachment);
    else comment.innerHTML = textToEditorHtml(entry.comment);
    for (const id of remaining.keys()) comment.append(attachment({ id }));
    for (const paragraph of comment.querySelectorAll("p:has(figure)")) {
      const block = document.createElement("div");
      block.append(...paragraph.childNodes);
      paragraph.replaceWith(block);
    }
    return comment.hasChildNodes() ? comment.outerHTML : "";
  };
}

function buildRetestTransferSummary(preview, statusCount) {
  const summary = document.createElement("div");
  summary.className = "retest-transfer-summary";
  const description = document.createElement("div");
  description.id = "retestTransferDescription";
  description.className = "retest-transfer-description";
  if (statusCount) {
    const count = document.createElement("p");
    count.className = "retest-transfer-status-count";
    count.textContent = `Пунктов с новым статусом: ${statusCount}.`;
    description.append(count);
  }
  const history = document.createElement("p");
  history.textContent = "Результаты и ответы сохранятся в «Истории проверки».";
  description.append(history);
  summary.append(description);

  const groups = [
    {
      title: "Изменены после публикации",
      items: preview.changed,
      pointNumbers: true,
      hint: "Правки в ячейках сохранятся.",
    },
    { title: "Пропущенные пункты", items: preview.skipped },
  ];
  for (const { title, items, pointNumbers, hint } of groups) {
    if (!items.length) continue;
    const group = document.createElement("div");
    group.className = "retest-transfer-group";
    const heading = document.createElement("h3");
    heading.textContent = title;
    const list = document.createElement("ul");
    if (pointNumbers) {
      list.className = "retest-transfer-point-numbers";
      list.setAttribute("role", "list");
    }
    for (const label of items) {
      const item = document.createElement("li");
      item.textContent = label;
      list.append(item);
    }
    group.append(heading, list);
    if (hint) {
      const note = document.createElement("p");
      note.className = "retest-transfer-hint";
      note.textContent = hint;
      group.append(note);
    }
    summary.append(group);
  }
  return summary;
}

async function confirmRemarkRetest(source, report) {
  // Handed-off results belong to earlier rounds and must not overwrite another link's retest.
  const { changes, skipped } = window.QaRemarks.retestPlan(source, report, report.workflow.results);
  if (!changes.length) {
    showToast(skipped.length ? "В ленте нет замечаний с этими результатами." : "Новых результатов для переноса нет.");
    return [];
  }
  const summary = document.createElement("div");
  summary.className = "retest-transfer-summary";
  const description = document.createElement("p");
  description.textContent = "Выберите замечания для обновления. Результат и комментарий тестировщика сохранятся в карточке. Статусы проверок останутся прежними.";
  summary.append(description);
  const controls = changes.map(({ item, state, entry, changed, otherLink }) => {
    const label = document.createElement("label");
    label.className = "publish-scope-option";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !changed;
    const text = document.createElement("span");
    text.textContent = item.text + " · " + entry.status + " · " + window.QaRemarks.states[item.state] +
      " → " + window.QaRemarks.states[state] + (otherLink ? " (есть результат по другой ссылке)" : changed ? " (изменено после публикации)" : "");
    label.append(box, text);
    summary.append(label);
    return box;
  });
  if (skipped.length) {
    const note = document.createElement("p");
    note.textContent = "Нет в исходной ленте — " + skipped.join(", ");
    summary.append(note);
  }
  if (!await askConfirmation(summary, { title: "Результаты ретеста замечаний", confirmText: "Перенести выбранные", focusTitle: true })) return null;
  return changes.filter((change, index) => controls[index].checked);
}

function applyRemarkRetest(changes) {
  for (const { item, state, entry } of changes) {
    item.state = state;
    (item.retests ||= []).push(entry);
  }
}

async function importCompletedRetest(localSourceOpened = false) {
  if (!/^[a-f0-9]{32}$/.test(incomingRetestId)) return;
  let transfer;
  const returnToReport = async (title, message) => {
    if (!await askConfirmation(message, { title, confirmText: "Вернуться к отчёту", cancelText: "Закрыть" })) return;
    location.assign(`/shared-report/${transfer.id}#${transfer.token}`);
  };
  try {
    const cloud = window.QaReportCloud.routeId();
    if (cloud && document.documentElement.dataset.cloudAccess !== "granted") return;
    transfer = takeSharedHandoff("qa-retest-transfer", incomingRetestId);
    if (!transfer) return;
    const { report } = await requestSharedReport("/" + transfer.id, { method: "GET", token: transfer.token, forRetest: true });
    const validRetest = report.workflow?.phase === "finished" && !report.workflow.archived && report.workflow.round === transfer.round;
    let recoveredReportId;
    const sourceMatches = () => validRetest &&
      (cloud ? report.workflow.editorPath === "/cloud-report/" + window.QaReportCloud.routeId() &&
          document.documentElement.dataset.cloudAccess === "granted"
        : (localSourceOpened && report.workflow.publicId === draft.publicId) || recoveredReportId === draft.reportId);
    if (!report.workflow?.author) {
      await returnToReport("Войдите как автор", "Откройте отчёт под аккаунтом, из которого он был опубликован.");
      return;
    }
    if (!sourceMatches()) {
      const expectedLocalSource = incomingLocalSource ? report.workflow.editorPath === "/report/" + incomingLocalSource : !report.workflow.editorPath;
      if (!cloud && validRetest && !localSourceOpened && expectedLocalSource) {
        recoveredReportId = await recoverSharedChecklist(report, transfer, { retest: true });
        if (!recoveredReportId) return;
      } else {
        await returnToReport("Перенос недоступен", "Откройте актуальный этап отчёта и начните перенос снова.");
        return;
      }
    }
    await checkStoredDraftFreshness();
    flushDraftFromDom();
    if (report.publicationKind === "remarks") {
      const before = serializeDraft(), revision = draft.revision;
      const changes = await confirmRemarkRetest(draft, report);
      if (!changes?.length) return;
      await checkStoredDraftFreshness();
      if (!sourceMatches() || draft.revision !== revision || serializeDraft() !== before) {
        throw new Error("Чек-лист изменился. Откройте перенос ещё раз из отчёта по ссылке.");
      }
      const byId = new Map(draft.remarks.map(item => [item.id, item]));
      commitSelectionMutation(() => applyRemarkRetest(changes.map(change => ({ ...change, item: byId.get(change.item.id) }))),
        undefined, { publishedChangeConfirmed: true });
      await draftWriteQueue;
      remarksUI.open(document.getElementById("remarksShortcut"));
      showToast("Обновлено замечаний: " + changes.length);
      return;
    }
    const plan = () => window.QaReportRetest.planMerge(draft, report, retestFingerprint);
    const preview = plan();
    if (!preview.changes.length) {
      const skipped = preview.skipped.length ? " Пропущено: " + preview.skipped.length + " (" + preview.skipped.slice(0, 5).join(", ") + ")." : "";
      showToast((preview.applied ? "Результаты уже внесены." : "Нет пунктов для переноса.") + skipped);
      return;
    }
    const statusCount = preview.changes.filter(({ row, result }) => result && result.status !== row.status).length;
    const confirmText = statusCount ? "Обновить статусы" : "Сохранить историю";
    const id = draft.reportId, revision = draft.revision, before = serializeDraft();
    if (!await askConfirmation(buildRetestTransferSummary(preview, statusCount), {
      title: "Результаты ретеста", confirmText, focusTitle: true, descriptionId: "retestTransferDescription",
    })) return;
    pwaPendingOperations++;
    let renderComment;
    try { renderComment = await prepareRetestComments(preview.changes, transfer); }
    finally { pwaPendingOperations--; }
    await checkStoredDraftFreshness();
    if (!sourceMatches() || draft.reportId !== id || draft.revision !== revision || serializeDraft() !== before) {
      throw new Error("Чек-лист изменился. Откройте перенос ещё раз из отчёта по ссылке.");
    }
    const current = plan();
    const affectedSections = new Set(current.changes.map(change => change.section.id));
    const merged = await commitSelectionMutation(() => {
      window.QaReportRetest.applyMerge(current, report, textToEditorHtml, sharedPublicationDate, renderComment);
      const revealsFilteredRows = current.changes.every(({ section, row }) => !checklistRows(section).includes(row));
      if (revealsFilteredRows) reportStatusFilter = null;
      current.changes.forEach(({ section }) => { section.collapsed = false; });
    }, undefined, { publishedChangeConfirmed: true });
    if (!merged) return;
    revealRetestHistory(affectedSections);
    await draftWriteQueue;
    showToast("Чек-лист обновлён. Можно переходить к публикации.");
  } catch (error) { showToast(error.message || "Не удалось перенести результаты ретеста.", 9000); }
}

function sharedContentSnapshot(source, options) {
  const fingerprints = new Map();
  const attachmentFingerprint = value => {
    if (!fingerprints.has(value)) fingerprints.set(value, QaReportHistory.contentFingerprint({ value }));
    return fingerprints.get(value);
  };
  return publicationSnapshot(window.QaReportFile.inspectSharedSnapshot(source, { ...options, attachmentFingerprint }));
}

let sharedContentCheck;

function sharePublicationState(publication, reportId = draft.reportId, { checkPending = true, source = draft } = {}) {
  if (checkPending && shareReportBusy && shareReportContext?.reportId === reportId) {
    return { state: "busy", label: "Отправляем…", action: "Отправляем…" };
  }
  if (checkPending && (sharedReportPending(reportId) || publication?.attachmentsPending)) {
    const detail = publication?.attachmentsPending ? "Отчёт доступен по ссылке. Загрузка вложений не завершена."
      : publication ? "Прежний отчёт доступен по ссылке. Можно продолжить отправку."
      : "Продолжите загрузку или восстановите ссылку.";
    return { state: "partial", label: "Публикация не завершена", action: "Продолжить публикацию", details: [detail] };
  }
  if (!publication) return { state: "fresh", label: "Не опубликован", action: "Создать ссылку" };
  const unknown = { state: "unknown", label: "Не удалось сравнить версии" };
  const before = window.QaReportJiraPublication.normalizeContent(publication.contentSnapshot);
  if (!before || reportId !== source.reportId) return unknown;
  const scope = { ...window.QaReportJiraPublication.attachmentOptions(publication), remarkScope: publication.remarkScope, tagFilter: publication.tagFilter, excludedRows: sharedExcludedRows(publication) };
  const key = JSON.stringify([localEditGeneration, scope]);
  let check = sharedContentCheck;
  if (check?.source !== source || check?.key !== key) {
    let snapshot;
    try {
      const checklist = window.QaReportRetest.withoutServiceColumns(source);
      snapshot = sharedContentSnapshot(checklist, sharedSnapshotOptions(checklist, scope));
    } catch {}
    check = { source, key, snapshot };
    if (source === draft) sharedContentCheck = check;
  }
  if (!check.snapshot) return unknown;
  const changes = window.QaReportJiraPublication.contentChanges(before, check.snapshot);
  return changes.length
    ? { state: "dirty", label: "Есть изменения", action: "Обновить по ссылке", details: changes }
    : { state: "current", label: "Нет изменений" };
}

function renderSharePublicationState() {
  const [publication] = sharedPublications(draft.reportId);
  const state = sharePublicationState(publication);
  if (publication?.remarkScope) state.details = [window.QaRemarks.publicationLabel(publication.remarkScope), ...(state.details || [])];
  const icons = { fresh: "send", dirty: "upload", partial: "history", busy: "upload" };
  renderPublicationChannel(document.getElementById("linkPublication"), state, icons[state.state], Boolean(publication));
  const openLink = document.getElementById("shareReportOpenLink");
  openLink.hidden = !publication;
  if (publication) openLink.href = sharedReportUrl(publication.id, publication.replyToken);
  else openLink.removeAttribute("href");
  const copy = document.getElementById("shareReportCopyLink");
  copy.hidden = copy.disabled = !publication;
  const dates = document.getElementById("shareReportPublicationDates");
  const markup = compactPublicationDatesMarkup(publication?.createdAt, publication?.updatedAt);
  if (dates.innerHTML !== markup) dates.innerHTML = markup;
  dates.hidden = !markup;
  document.querySelector("#shareReportExportButton span").textContent = publication ? "Отчёт по ссылке" : "Поделиться по ссылке";
}

function runSharePublicationAction(event) {
  closeHeaderDropdowns();
  flushDraftFromDom();
  const [publication] = sharedPublications(draft.reportId);
  const state = sharePublicationState(publication);
  return openShareReport(event, state.state === "dirty" ? "update" : "");
}

function sharedPublicationDate(date) {
  return new Date(date).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" });
}

function renderSharedAuthor(context, publication) {
  const show = text => {
    shareReport.Author.textContent = text;
    shareReport.TargetAuthor.textContent = text;
  };
  if (!publication) { show(""); return; }
  const { id, ownerToken } = publication;
  const accounts = context.publicationAccounts;
  if (!accounts.has(id)) {
    accounts.set(id, "Определяем аккаунт публикации…");
    requestSharedReport(`/${id}/author?workflow=1`, { method: "GET", token: ownerToken, timeout: 8000 })
      .then(({ email, phase, round }) => {
        if (round) context.publicationRounds.set(id, round);
        if (phase) context.publicationPhases.set(id, phase);
        // The author endpoint can respond after the editor has already opened a direct update.
        if (shareReportContext === context && context.latest?.id === id && publication.remarkScope &&
            isShareRetestUpdate(context) && context.editingSnapshot === "update" && !shareReportBusy) {
          editSharedSnapshot("update");
        }
        if (shareReportContext === context && context.latest?.id === id && phase === "finished" && context.editingSnapshot === "update" && !shareReportBusy) {
          context.editingSnapshot = "";
          setShareReportStatus();
        }
        return email ? `Аккаунт публикации: ${email}` : "Аккаунт публикации не указан.";
      })
      .catch(() => "Не удалось определить аккаунт публикации.")
      .then(text => {
        accounts.set(id, text);
        if (shareReportContext === context && context.latest?.id === id) {
          renderSharedLinks();
          updateShareReportControls();
        }
      });
  }
  show(accounts.get(id));
}

function sharedJiraComment(report, url) {
  const overallStatus = report.overallStatus?.trim();
  const fields = jiraReportHeading({ environment: report.environment?.trim(), overallStatus });
  if (!fields.length) {
    fields.push({ text: report.title?.trim() || issueKeyFromUrl(report.issueUrl) || "Отчёт о тестировании" });
  }
  const { statusKey, reportStatusSummary, reportCommentHtml } = window.QaReportView;
  const summary = reportStatusSummary(report.sections.flatMap(section => section.rows.map(row =>
    (report.publicationKind === "remarks" ? row.status : statusKey(row.status)) || "Статус не указан")));
  const detail = report.publicationKind === "remarks"
    ? (report.referenceSections?.length ? "Ответить на замечания и посмотреть чек-лист можно по ссылке." : "Ответить на замечания можно по ссылке.")
    : overallStatus === "НЕ ОК" ? "Пункты, требующие внимания, доступны по ссылке:"
    : "Подробности проверки — в отчёте по ссылке ниже:";
  const label = report.publicationKind === "remarks" ? "Замечания" : "Пункты";
  const html = reportCommentHtml({ heading: fields, summary: summary ? [label + ": " + summary] : [], detail, url });
  return { html, wiki: htmlToWiki(html, { forPublication: true }) };
}

async function prepareSharedJiraComment(context, key) {
  const { id, replyToken } = context.latest;
  const entry = { key };
  context.jiraComment = entry;
  shareReport.Preview.textContent = "Загружаем комментарий…";
  shareReport.CopyJira.hidden = false;
  shareReport.CopyJira.disabled = true;
  shareReport.RetryPreview.hidden = true;
  try {
    const { report } = await requestSharedReport(`/${id}`, { method: "GET", token: replyToken, timeout: 8000 });
    entry.content = sharedJiraComment(report, sharedReportUrl(id, replyToken));
  } catch {
    if (shareReportContext !== context || context.jiraComment !== entry) return;
    shareReport.Preview.textContent = "Не удалось загрузить комментарий.";
    shareReport.CopyJira.hidden = true;
    shareReport.RetryPreview.hidden = false;
    return;
  }
  if (shareReportContext !== context || context.jiraComment !== entry) return;
  shareReport.Preview.innerHTML = entry.content.html;
  shareReport.Preview.querySelector("a").addEventListener("click", window.QaReportNavigation.followLink);
  shareReport.CopyJira.disabled = false;
}

async function copySharedJiraComment() {
  const entry = shareReportContext?.jiraComment;
  if (!entry?.content || shareReport.Latest.hidden) return;
  const { html, wiki } = entry.content;
  const success = "Комментарий для отчёта скопирован";
  try {
    await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([wiki], { type: "text/plain" }),
    })]);
  } catch {
    await writeClipboardText(wiki, success);
    return;
  }
  showToast(success);
}

function renderSharedLinks() {
  const context = shareReportContext;
  if (!context) return;
  const publications = sharedPublications(context.reportId, { includeRevoked: true });
  const active = publications.filter(publication => !publication.revokedAt);
  const latest = active.find(publication => publication.id === context.selectedPublicationId) || active[0];
  const attempts = priorSharedAttempts(context.reportId, publications);
  context.latest = latest;
  context.selectedPublicationId = latest?.id;
  document.getElementById("shareReportContentLabel").textContent = latest ? window.QaRemarks.publicationLabel(latest.remarkScope) : "";
  shareReport.ChooseLink.hidden = active.length < 2;
  shareReport.LinkSelect.replaceChildren(...active.map((publication, index) => new Option(
    `${index === 0 ? "Текущая" : "Предыдущая"} · ${window.QaRemarks.publicationLabel(publication.remarkScope)} · ${sharedPublicationDate(publication.createdAt)}`, publication.id,
  )));
  shareReport.LinkSelect.value = latest?.id || "";
  for (const [time, date] of [[shareReport.CreatedAt, latest?.createdAt], [shareReport.UpdatedAt, latest?.updatedAt]]) {
    time.dateTime = date || "";
    time.textContent = date ? sharedPublicationDate(date) : "";
    time.parentElement.hidden = !time.textContent;
  }
  renderSharedAuthor(context, latest);
  shareReport.Access.hidden = !latest?.attachmentsPending;
  if (latest) shareReport.Open.href = sharedReportUrl(latest.id, latest.replyToken);
  else shareReport.Open.removeAttribute("href");
  shareReport.AttemptList.replaceChildren();
  for (const { publishKey, startedAt } of attempts) {
    const entry = document.createElement("div");
    entry.className = "share-report-attempt";
    const date = document.createElement(startedAt ? "time" : "span");
    if (startedAt) date.dateTime = new Date(startedAt).toISOString();
    date.textContent = startedAt ? sharedPublicationDate(startedAt) : "Дата не сохранена";
    const recover = document.createElement("button");
    recover.type = "button";
    recover.className = "share-report-text-action";
    recover.textContent = "Восстановить ссылку";
    recover.setAttribute("aria-label", `Восстановить ссылку · ${date.textContent}`);
    recover.addEventListener("click", () => {
      context.archivedPending = publishKey;
      updateShareReportControls();
      publishSharedReport({ recoverKey: publishKey });
    });
    entry.append(date, recover);
    shareReport.AttemptList.append(entry);
  }
}

function setShareReportError(message = "", { upload = false } = {}) {
  shareReport.Error.textContent = upload ? "" : message;
  shareReport.Error.hidden = !shareReport.Error.textContent;
  shareReport.UploadError.textContent = upload ? message : "";
  shareReport.UploadError.hidden = !shareReport.UploadError.textContent;
}

function sharedReportErrorMessage(error, fallback) {
  const code = error?.code || error?.errors?.[0]?.code;
  if (code === "REPORT_USER_PUBLICATION_DENIED") return SHARED_PUBLICATION_DENIED;
  if (error?.name === "TimeoutError") return "Сервер не ответил вовремя. Проверьте подключение и попробуйте ещё раз.";
  if (error?.name === "TypeError") return "Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.";
  if (code === "REPORT_SIGN_IN_REQUIRED") {
    return "Не удалось подтвердить текущий вход. Повторите действие. Если ошибка останется, выйдите из аккаунта и войдите снова.";
  }
  return error?.message || fallback;
}

function syncShareReportDock() {
  const context = shareReportContext;
  shareReport.Dock.hidden = !context?.minimized;
  if (!shareReport.Dock.hidden) {
    const stage = shareReport.Stage.textContent ||
      (shareReport.Error.hidden && shareReport.UploadError.hidden ? "Отчёт опубликован" : "Публикация не завершена");
    const detail = shareReport.Detail.textContent;
    shareReport.DockStatus.textContent = detail ? `${stage} · ${detail}` : stage;
    shareReport.DockSpinner.hidden = !shareReportBusy;
    shareReport.DockProgress.hidden = context.progress == null;
    shareReport.DockProgress.value = context.progress ?? 0;
  }
  syncOperationDock();
}

function updateShareReportState() {
  const stage = shareReportContext?.stage || "";
  shareReport.Stage.textContent = stage || (shareReport.Resume.hidden ? "" : "Загрузка вложений");
  shareReport.State.hidden = !shareReport.Stage.textContent;
}

function setShareReportStatus(stage = "", detail = "", progress = null) {
  if (shareReportContext) {
    shareReportContext.stage = stage;
    shareReportContext.progress = progress;
  }
  shareReport.Detail.textContent = detail;
  shareReport.Detail.hidden = !detail;
  updateShareReportState();
  syncShareReportDock();
}

function nextShareReportRound(context) {
  const target = context?.latest;
  if (!target || target.attachmentsPending || !["update", "replacement"].includes(context.editingSnapshot)) return null;
  const round = context.publicationRounds.get(target.id);
  return context.publicationPhases.get(target.id) === "finished" && Number.isSafeInteger(round) ? round + 1 : null;
}

function isShareRetestUpdate(context, target = context?.latest) {
  return target && ["ready", "retest"].includes(context.publicationPhases.get(target.id));
}

function updateShareReportControls() {
  const context = shareReportContext;
  const checkingAvailability = context?.checkingAvailability === true;
  const waiting = shareReportBusy || Boolean(context?.accountBusy);
  const pending = context && (context.archivedPending || sharedReportPending(context.reportId));
  const editing = Boolean(context?.editingSnapshot);
  const hasLatest = Boolean(context?.latest);
  const creatingNew = context?.editingSnapshot === "new";
  const nextRound = nextShareReportRound(context);
  const recovering = pending && !creatingNew && context.editingSnapshot !== "replacement";
  const publishing = !recovering && (editing || !hasLatest);
  const hasAction = Boolean(recovering || publishing);
  const updating = context?.editingSnapshot === "update" ||
    (context?.editingSnapshot === "replacement" && hasLatest && !context.latest.attachmentsPending);
  const addingRetestPoints = updating && isShareRetestUpdate(context);
  const addingRemarks = addingRetestPoints && context.latest.remarkScope;
  const selectedRemarks = addingRemarks && new Set(context.readRemarks()?.ids);
  const missingAdditions = addingRemarks && (selectedRemarks.size <= addingRemarks.ids.length ||
    addingRemarks.ids.some(id => !selectedRemarks.has(id)));
  const showLatest = hasLatest && !editing && (!shareReportBusy || (shareReportOperation && context.uploadPublicationId === context.latest.id));
  shareReport.Title.textContent = context?.publicationAccountMismatch ? "Нужен аккаунт автора" :
    creatingNew ? "Создать новую публикацию" : addingRemarks ? "Добавить замечания в ретест" : addingRetestPoints ? "Добавить пункты в ретест" : nextRound ? "Следующий раунд доработки" : updating ? "Обновить отчёт по ссылке"
    : hasLatest ? "Отчёт по ссылке" : "Поделиться по ссылке";
  shareReport.Hint.textContent = creatingNew ? "Прежняя ссылка останется доступной." : nextRound ? "Получатели откроют новую доработку по прежней ссылке. Предыдущий раунд сохранится в истории." : updating
    ? addingRemarks ? "Выберите новые замечания. Во время ретеста уже опубликованные данные должны остаться прежними."
      : addingRetestPoints ? "Новые пункты появятся в текущем раунде по той же ссылке." : "Изменения и вложения будут видны по прежней ссылке. Для другой аудитории создайте новую ссылку."
    : SHARED_REPORT_ACCESS_HINT;
  shareReport.Hint.hidden = waiting || showLatest;
  shareReport.Title.closest('[role="dialog"]').setAttribute("aria-describedby", showLatest ? shareReport.Meta.id : shareReport.Hint.id);
  shareReport.TargetAuthor.hidden = !updating || !hasLatest;
  shareReport.Latest.hidden = !showLatest;
  shareReport.Meta.hidden = !showLatest;
  shareReport.Open.hidden = shareReport.Copy.hidden = !showLatest;
  shareReport.Modal.classList.toggle("is-published", Boolean(showLatest));
  if (showLatest) {
    const { id, updatedAt, createdAt } = context.latest;
    const key = `${id}:${updatedAt || createdAt}`;
    if (context.jiraComment?.key !== key) prepareSharedJiraComment(context, key);
  }
  shareReport.Attempts.hidden = waiting || !shareReport.AttemptList.childElementCount;
  shareReport.Links.hidden = editing || (!showLatest && shareReport.Attempts.hidden);
  const configuring = publishing && !shareReportBusy && !context?.paused;
  shareReport.Modal.classList.toggle("is-configuring", configuring);
  shareReport.Options.classList.toggle("adding-remarks", Boolean(addingRemarks));
  shareReport.Options.hidden = waiting || !configuring || (addingRetestPoints && !addingRemarks) || !(checkingAvailability || context?.enabled);
  shareReport.Options.inert = checkingAvailability;
  sharedTagCount.hidden = shareReport.Options.hidden;
  shareReport.Spinner.hidden = !waiting;
  shareReport.LinkSelect.disabled = waiting;
  shareReport.Update.hidden = waiting || !showLatest || Boolean(pending) || !context?.enabled || context.publicationPaused || context.publicationDenied || context.latest.attachmentsPending;
  if (!shareReport.Update.hidden) {
    const state = sharePublicationState(context.latest, context.reportId, { checkPending: false });
    shareReport.Update.textContent = context.publicationPhases.get(context.latest.id) === "finished" ? "Отправить на новую доработку" : isShareRetestUpdate(context) ? (context.latest.remarkScope ? "Добавить замечания в ретест" : "Добавить пункты в ретест") : state.state === "current" ? "Изменить состав публикации" : "Обновить отчёт по ссылке";
  }
  shareReport.Revoke.hidden = waiting || !showLatest;
  shareReport.CancelUpdate.hidden = !editing && !context?.archivedPending;
  shareReport.ReplacePending.hidden = !recovering || !context.allowNew || Boolean(context.archivedPending);
  shareReport.ReplacePending.textContent = hasLatest && !context.latest.attachmentsPending
    ? "Начать обновление заново" : "Создать новую публикацию";
  shareReport.CancelUpdate.disabled = waiting;
  shareReport.ReplacePending.disabled = waiting;
  const resumeUpload = context?.paused || (recovering && !context.archivedPending && sharedAttemptScope(context.reportId, pending));
  shareReport.Resume.hidden = !hasAction || shareReportBusy || !resumeUpload;
  shareReport.Open.classList.toggle("button-primary", shareReport.Resume.hidden);
  shareReport.Open.classList.toggle("button-secondary", !shareReport.Resume.hidden);
  shareReport.Publish.hidden = !hasAction || shareReportBusy || Boolean(resumeUpload);
  shareReport.Publish.setAttribute("aria-busy", String(checkingAvailability));
  shareReport.AvailabilityStatus.textContent = checkingAvailability && hasAction ? "Проверяем доступность публикации" : "";
  shareReport.PublishLabel.textContent = recovering ? "Восстановить ссылку"
    : creatingNew ? "Создать ссылку" : addingRemarks ? "Добавить замечания" : addingRetestPoints ? "Добавить пункты" : nextRound ? "Начать доработку " + nextRound : updating ? "Обновить отчёт" : "Опубликовать отчёт";
  shareReport.Publish.disabled = shareReportBusy || context?.accountBusy || !context?.enabled || (publishing && (missingAdditions || (!addingRetestPoints && context?.emptySelection))) || context.publicationDenied || (context.publicationPaused && !recovering);
  shareReport.Resume.disabled = shareReport.Publish.disabled;
  updateShareReportState();
  shareReport.SignOut.hidden = shareReportBusy || !context?.accountSignedIn;
  shareReport.SignOut.disabled = Boolean(context?.accountBusy);
  const signOutInMenu = !shareReport.SignOut.hidden && showLatest && !recovering && !context.publicationAccountMismatch;
  if (!signOutInMenu) {
    if (shareReport.Manage.contains(document.activeElement)) shareReport.Close.focus();
    shareReport.Manage.open = false;
  }
  shareReport.Manage.hidden = !signOutInMenu;
  if (signOutInMenu && shareReport.SignOut.parentElement !== shareReport.Management) {
    shareReport.SignOut.className = "header-dropdown-item";
    shareReport.Management.append(shareReport.SignOut);
  } else if (!signOutInMenu && shareReport.SignOut.parentElement === shareReport.Management) {
    shareReport.SignOut.className = "share-report-text-action";
    shareReport.State.after(shareReport.SignOut);
  }
  shareReport.Minimize.hidden = !shareReportOperation && !context?.paused;
  shareReport.Background.hidden = !shareReportOperation || !shareReportBusy;
  shareReport.Close.disabled = shareReportBusy && (!shareReportOperation || shareReportOperation.controller.signal.aborted);
  shareReport.Footer.hidden = [shareReport.Open, shareReport.Background,
    shareReport.CancelUpdate, shareReport.ReplacePending, shareReport.Publish].every(control => control.hidden);
  for (const control of shareReport.AttemptList.querySelectorAll("button")) {
    control.disabled = waiting || !context?.enabled;
  }
  syncShareReportDock();
}

async function openShareReport(event, mode = "", preset = null) {
  const trigger = event.currentTarget;
  if (shareReportContext?.minimized) {
    closeHeaderDropdowns();
    restoreShareReport();
    return;
  }
  if (shareReportBusy) return;
  flushDraftFromDom();
  const returnFocus = trigger.id === "shareReportExportButton"
    ? elements.copyMenuButton : document.getElementById("publicationMenuButton");
  const context = { reportId: draft.reportId, returnFocus, enabled: false, checkingAvailability: true,
    allowNew: false, editingSnapshot: "", archivedPending: "", publicationAccounts: new Map(), publicationPhases: new Map(), publicationRounds: new Map() };
  shareReportContext = context;
  shareReport.Manage.open = false;
  closeHeaderDropdowns();
  shareReport.Modal.hidden = false;
  setSharedOptions(null, preset);
  renderSharedExclusions();
  setShareReportError();
  renderSharedLinks();
  if (mode === "new" || (preset && context.latest)) editSharedSnapshot("new", preset);
  if (mode === "update" && context.latest && !context.latest.attachmentsPending && !sharedReportPending(context.reportId)) {
    editSharedSnapshot("update");
  }
  const showingPublished = context.latest && !context.editingSnapshot && !sharedReportPending(context.reportId);
  setShareReportStatus();
  updateShareReportControls();
  syncBodyModalOverflow();
  shareReport.Close.focus();
  try {
    const response = await fetch("/api/shared-reports/availability", { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) });
    const data = response.ok ? await response.json() : null;
    if (shareReportContext !== context) return;
    context.accountKey = data?.publishableKey || "";
    context.enabled = data?.ok === true && data.enabled === true && (data.requiresPublishToken === false || Boolean(context.accountKey));
    context.publicationPaused = data?.publicationPaused === true;
    context.publicationDenied = data?.publicationDenied === true;
    if (context.publicationDenied && !context.publicationPaused) setShareReportError(SHARED_PUBLICATION_DENIED);
    setShareReportStatus(context.publicationPaused ? "Публикация и обновление по ссылке приостановлены" :
      context.publicationDenied ? "" :
      data?.uploadsPaused && context.enabled && !showingPublished ? "Загрузка новых вложений приостановлена" :
      context.enabled || showingPublished ? "" : data?.enabled ? "Откройте приглашение автора в этом браузере"
      : "Публикация по ссылке пока недоступна на этом сервере");
  } catch {
    if (shareReportContext !== context) return;
    if (!showingPublished) setShareReportError("Не удалось проверить доступность публикации. Откройте окно ещё раз при подключении к сети.");
    setShareReportStatus();
  } finally {
    if (shareReportContext === context) {
      context.checkingAvailability = false;
      updateShareReportControls();
    }
  }
}

function minimizeShareReport() {
  if (!shareReportContext || shareReport.Modal.hidden) return;
  shareReportContext.minimized = true;
  shareReport.Modal.hidden = true;
  syncBodyModalOverflow();
  syncShareReportDock();
  shareReport.Restore.focus();
}

function restoreShareReport() {
  if (!shareReportContext?.minimized) return;
  shareReportContext.minimized = false;
  shareReport.Modal.hidden = false;
  syncBodyModalOverflow();
  syncShareReportDock();
  if (shareReportBusy) shareReport.Status.focus();
  else if (!shareReport.Resume.hidden && !shareReport.Resume.disabled) shareReport.Resume.focus();
  else if (!shareReport.Publish.hidden) shareReport.Publish.focus();
  else if (!shareReport.Latest.hidden) shareReport.Open.focus();
  else shareReport.Close.focus();
}

async function closeShareReport() {
  const context = shareReportContext;
  if (shareReportBusy) {
    const operation = shareReportOperation;
    if (!operation || operation.controller.signal.aborted || operation.confirmingPause) return;
    if (!operation.canPause) {
      minimizeShareReport();
      return;
    }
    operation.confirmingPause = true;
    const choice = await askConfirmation("Загрузка может идти в фоне. Если её остановить, загруженные файлы сохранятся.", {
      title: "Загрузка вложений", confirmText: "Остановить загрузку", cancelText: "Оставить открытым",
      alternativeText: "Свернуть",
    });
    operation.confirmingPause = false;
    if (choice === "alternative" && shareReportContext === context) {
      minimizeShareReport();
      return;
    }
    if (shareReportContext !== context || shareReportOperation !== operation) {
      if (shareReportContext === context && !shareReport.Modal.hidden) shareReport.Close.focus();
      return;
    }
    if (choice === true) {
      if (operation.canPause) {
        operation.controller.abort();
        setShareReportStatus("Останавливаем загрузку", context.uploadProgress, context.progress);
      }
      minimizeShareReport();
    } else shareReport.Close.focus();
    return;
  }
  shareReportContext = null;
  shareReport.Modal.hidden = true;
  syncBodyModalOverflow();
  syncShareReportDock();
  context?.returnFocus.focus();
}

function setSharedReportBusy(busy) {
  if (shareReportBusy !== busy) pwaPendingOperations += busy ? 1 : -1;
  shareReportBusy = busy;
  renderSharePublicationState();
  updateShareReportControls();
}

async function requestSharedReport(path, { method = "POST", body, token, timeout = 150_000, signal, round, headers = {}, binary = false } = {}) {
  const csrfToken = method === "GET" ? "" : await authCsrfToken();
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(`/api/shared-reports${path}`, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { ...(round && { "X-QA-Report-Round": String(round) }), ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { "X-QA-Report-Token": token, Authorization: `Bearer ${token}` } : {}),
      ...headers, ...(csrfToken ? { "X-QA-CSRF-Token": csrfToken } : {}) }, body,
  });
  if (binary && response.ok) return response.blob();
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    const message = data?.error || (response.status === 413
      ? "Сервер отклонил размер загрузки. Попробуйте опубликовать отчёт с меньшим объёмом вложений."
      : `Сервер вернул ошибку (${response.status}).`);
    throw Object.assign(new Error(message), { status: response.status, code: data?.errorCode, hasServerError: Boolean(data?.error) });
  }
  return data;
}

function recoverSharedLink(publishKey, signal) {
  return requestSharedReport("/recover", { body: JSON.stringify({ publishKey, allowPending: true }), timeout: 15_000, signal });
}

function uncertainSharedPublication(error) {
  return ["TimeoutError", "TypeError"].includes(error.name) ||
    (!error.hasServerError && [502, 503, 504].includes(error.status));
}

function newSharedPublicationKey() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function uploadSharedFiles(publishKey, { files, body }, retrying, operation) {
  const { signal } = operation.controller;
  const prepared = await requestSharedReport("/prepare", { body, signal });
  signal.throwIfAborted();
  if (prepared.publication && !prepared.publication.attachmentsPending) return prepared;
  if (prepared.publication) showUploadLink(publishKey, prepared.publication);
  const fileById = new Map(files.map(file => [file.id, file]));
  let completed = files.length - prepared.uploads.length;
  const progress = () => {
    shareReportContext.uploadProgress = `Загружено ${completed} из ${files.length}`;
    setShareReportStatus(shareReportContext.uploadProgress, "", completed / files.length);
  };
  if (files.length) progress();
  const fileError = (id, message) => new Error(`«${fileById.get(id).name}»: ${message}`);
  const transfers = new AbortController();
  const transferSignal = AbortSignal.any([signal, transfers.signal]);
  const uploadTimeout = 15 * 60_000;
  const fallback = [];

  function checkResults(uploads, results, pendingStatuses = []) {
    signal.throwIfAborted();
    if (!Array.isArray(results) || results.length !== uploads.length || results.some((item, index) => item?.id !== uploads[index].id)) {
      throw new Error("Сервер не подтвердил загрузку вложений. Продолжите публикацию.");
    }
    completed += results.filter(({ status }) => status === 200).length;
    progress();
    const error = results.find(({ status }) => status !== 200 && !pendingStatuses.includes(status));
    if (error?.status === 502) throw new Error(`Не удалось загрузить «${fileById.get(error.id).name}».`);
    if (error) throw fileError(error.id, error.error);
    return uploads.filter((_, index) => results[index].status !== 200);
  }

  async function confirm(upload, allowMissing = false) {
    signal.throwIfAborted();
    const { results } = await requestSharedReport("/confirm-file", {
      body: JSON.stringify({ publishKey, fileIds: [upload.id] }),
    });
    const pendingStatuses = prepared.serverUploadFallback === true ? [404, 422, 502] : allowMissing ? [404, 422] : [];
    return checkResults([upload], results, pendingStatuses).length === 0;
  }

  async function tryDirectUpload({ id, url }) {
    let response;
    try {
      response = await fetch(url, { method: "PUT", body: fileById.get(id).bytes, credentials: "omit",
        redirect: "error", signal: AbortSignal.any([transferSignal, AbortSignal.timeout(uploadTimeout)]) });
    } catch (error) {
      transferSignal.throwIfAborted();
      if (!["TypeError", "TimeoutError"].includes(error.name)) throw error;
    }
    if (response?.ok) return true;
    if (prepared.serverUploadFallback === true) return false;
    if (response) throw fileError(id, `Хранилище вернуло HTTP ${response.status}.`);
    throw new Error(`Не удалось отправить «${fileById.get(id).name}» в хранилище.`);
  }

  const batches = [];
  const direct = [];
  const batchUploadFiles = prepared.batchUploadFiles ?? 3;
  let batch = [];
  let batchBytes = 0;
  for (const pending of prepared.uploads) {
    if (!pending.viaServer) {
      direct.push(pending);
      continue;
    }
    const size = fileById.get(pending.id).size;
    if (batch.length >= batchUploadFiles || batchBytes + size > prepared.batchUploadBytes) {
      batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(pending);
    batchBytes += size;
  }
  if (batch.length) batches.push(batch);

  async function uploadBatch(group) {
    const payload = group.map(({ id }) => {
      const { bytes } = fileById.get(id);
      let data;
      if (typeof bytes.toBase64 === "function") {
        data = bytes.toBase64();
      } else {
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 32768) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
        }
        data = btoa(binary);
      }
      return { id, data };
    });
    const { results } = await requestSharedReport("/upload-batch", {
      body: JSON.stringify({ publishKey, files: payload }),
    });
    checkResults(group, results);
  }

  let directUnavailable = false;
  async function uploadDirect(pending) {
    if (retrying && await confirm(pending, true)) return;
    transferSignal.throwIfAborted();
    if (!directUnavailable && await tryDirectUpload(pending) && await confirm(pending)) return;
    directUnavailable = true;
    fallback.push(pending);
  }

  async function uploadViaServer(pending) {
    const { results } = await requestSharedReport("/upload-file", {
      body: fileById.get(pending.id).bytes,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-QA-Report-Publish-Key": publishKey,
        "X-QA-Report-File-Id": pending.id,
      },
      timeout: uploadTimeout,
      signal: transferSignal,
    });
    checkResults([pending], results);
  }

  let firstError;
  async function work(queue, action) {
    while (!signal.aborted && !firstError && queue.length) {
      try {
        await action(queue.shift());
      } catch (error) {
        if (!firstError) firstError = error;
        transfers.abort();
      }
    }
  }
  // Each server batch processes up to three files in parallel. Share six slots with
  // direct uploads so small batches and large files can progress independently.
  const batchWorkers = Math.min(batches.length, direct.length ? 1 : 2);
  const directWorkers = Math.min(direct.length, 6 - batchWorkers * 3);
  await Promise.all([
    ...Array.from({ length: batchWorkers }, () => work(batches, uploadBatch)),
    ...Array.from({ length: directWorkers }, () => work(direct, uploadDirect)),
  ]);
  if (fallback.length && !firstError) {
    await Promise.all(Array.from({ length: Math.min(fallback.length, 2) }, () => work(fallback, uploadViaServer)));
  }
  signal.throwIfAborted();
  if (firstError) throw firstError;
  operation.canPause = false;
  setShareReportStatus("Завершаем загрузку");
  return requestSharedReport("/complete", { body: JSON.stringify({ publishKey }), timeout: 15_000 });
}

function showUploadLink(publishKey, publication) {
  rememberSharedPublication(shareReportContext.reportId, { ...publication, uploadKey: publishKey, remarkScope: sharedAttemptScope(shareReportContext.reportId, publishKey)?.remarkScope, publishedPoints: sharedAttemptScope(shareReportContext.reportId, publishKey)?.publishedPoints });
  shareReportContext.uploadPublicationId = publication.id;
  shareReportContext.selectedPublicationId = publication.id;
  renderSharedLinks();
  updateShareReportControls();
}

async function checkSharedPublisher() { return true; }

async function publishSharedReport({ startNew = false, recoverKey = "" } = {}) {
  const context = shareReportContext;
  if (!context?.enabled || shareReportBusy) return;
  if (pwaPendingOperations || publishInProgress || importBusy) {
    setShareReportError("Дождитесь завершения текущей операции с отчётом.");
    return;
  }
  const mode = context.editingSnapshot;
  const nextRound = nextShareReportRound(context);
  if (!await checkSharedPublisher(context, !startNew && Boolean(recoverKey || sharedReportPending(context.reportId))) ||
      shareReportContext !== context || shareReportBusy || mode !== context.editingSnapshot || nextRound !== nextShareReportRound(context)) return;
  const previousPending = sharedReportPending(context.reportId);
  let publishKey = startNew ? "" : recoverKey || previousPending;
  const attemptedScope = sharedAttemptScope(context.reportId, publishKey);
  const resumeScope = !recoverKey && attemptedScope;
  const updatesExisting = ["update", "replacement"].includes(context.editingSnapshot) && !context.latest?.attachmentsPending;
  const updateId = resumeScope?.updateId || (updatesExisting ? context.latest?.id : "");
  const scope = attemptedScope || context.preparation?.scope || {
    includeImages: shareReport.Images.checked,
    includeFiles: shareReport.Files.checked,
    remarkScope: context.readRemarks(),
    defaultStatuses: context.readRemarks() ? [] : [...shareReport.Statuses.querySelectorAll("input:checked")].map(input => input.value),
    tagFilter: window.QaReportTags.scope(tagScopes.share),
    excludedRows: selectedSharedExclusions(),
    ...(updateId && { updateId, round: context.publicationRounds.get(updateId) || 1 }),
    ...(updateId && nextRound && { nextRound }),
    ...(updateId && isShareRetestUpdate(context) && { additionsOnly: true }),
  };
  let contentSnapshot = attemptedScope?.contentSnapshot;
  let publishedPoints = attemptedScope?.publishedPoints;
  const retry = Boolean(publishKey);
  const recovery = retry && !resumeScope;
  if (!retry) {
    context.uploadPublicationId = "";
    context.uploadProgress = "";
  }
  const operation = { controller: new AbortController(), canPause: true, confirmingPause: false };
  const { signal } = operation.controller;
  shareReportOperation = operation;
  context.paused = false;
  setShareReportError();
  if (publishKey) setShareReportStatus("Ищем готовую ссылку", "Проверяем результат прежней публикации на сервере.");
  else setShareReportStatus("Готовим отчёт");
  setSharedReportBusy(true);
  shareReport.Status.focus();
  try {
    let result;
    if (retry) {
      try {
        result = await recoverSharedLink(publishKey, signal);
        if (result.publication?.attachmentsPending) {
          showUploadLink(publishKey, result.publication);
          if (resumeScope) result = undefined;
          else {
            context.archivedPending = "";
            context.allowNew = !recoverKey;
            setShareReportStatus("Вложения ещё не опубликованы");
            return;
          }
        }
      } catch (error) {
        if (recovery || error.status !== 404) throw error;
      }
    }
    if (!result && (!publishKey || pendingShareBody?.publishKey !== publishKey)) {
      setShareReportStatus("Готовим отчёт");
      if (!context.preparation) {
        if (context.reportId !== draft.reportId) throw new Error("Текущий отчёт сменился. Откройте публикацию из нужного отчёта.");
        flushDraftFromDom();
        const source = copyDraftValue(draft);
        const capturedAt = new Date().toISOString();
        const saved = await getReportMetadata(source.reportId).catch(() => null);
        const updatedAt = saved?.updatedAt && saved.historyContentFingerprint === QaReportHistory.contentFingerprint(source)
          ? saved.updatedAt : capturedAt;
        context.preparation = { source, scope, updatedAt };
      }
      const { updatedAt } = context.preparation;
      const source = window.QaReportRetest.withoutServiceColumns(context.preparation.source);
      const snapshotOptions = sharedSnapshotOptions(source, scope);
      const payload = await window.QaReportFile.prepareSharedSnapshot(source, {
        ...snapshotOptions,
        load: reportAttachmentLoader(signal),
        signal,
        onAttachment: name => setShareReportStatus("Готовим отчёт", `Обрабатываем «${name}»`),
      });
      signal.throwIfAborted();
      const sourceSections = new Map(source.sections.map(section => [section.id, section]));
      for (const section of scope.remarkScope ? payload.snapshot.referenceSections || [] : payload.snapshot.sections) {
        const originals = new Map(sourceSections.get(section.id).rows.map(row => [row.id, row]));
        for (const row of section.rows) row.sourceHash = retestFingerprint(originals.get(row.id), section.columns);
      }
      publishedPoints = publishedPointIds(payload.snapshot);
      const nextKey = publishKey || newSharedPublicationKey();
      const target = updateId && sharedPublications(context.reportId).find(publication => publication.id === updateId);
      if (updateId && !target) throw new Error("Ссылка для обновления недоступна в этом браузере.");
      const reuseFrom = payload.files.length ? sharedPublications(context.reportId, { includeRevoked: true })
        .filter(({ revokedAt }) => !revokedAt || Date.now() - Date.parse(revokedAt) < 7 * 24 * 60 * 60 * 1000)
        .slice(0, 32)
        .map(({ id, ownerToken }) => ({ id, ownerToken })) : [];
      const body = JSON.stringify({
        publishKey: nextKey, reportId: source.publicId, sourceCloudId: window.QaReportCloud.routeId(), earlyLink: true, batchUploads: true,
        snapshot: { ...payload.snapshot, updatedAt, ...(scope.defaultStatuses?.length && { defaultStatuses: scope.defaultStatuses }) },
        files: payload.files.map(({ bytes, ...file }) => file), reuseFrom,
        ...(target && { update: { id: target.id, ownerToken: target.ownerToken, round: scope.round,
          ...(scope.nextRound && { nextRound: scope.nextRound }), ...(scope.additionsOnly && { additionsOnly: true }) } }),
      });
      if (!publishKey) {
        contentSnapshot = sharedContentSnapshot(source, snapshotOptions);
        await reserveSharedAttempt(context.reportId, previousPending, nextKey, { ...scope, contentSnapshot, publishedPoints });
      }
      pendingShareBody = { publishKey: nextKey, body, files: payload.files };
      publishKey = nextKey;
      context.preparation = null;
      context.allowNew = false;
      context.editingSnapshot = "";
      renderSharedLinks();
      updateShareReportControls();
    }
    if (!result) {
      signal.throwIfAborted();
      setShareReportStatus("Отправляем данные отчёта");
      try {
        result = await uploadSharedFiles(publishKey, pendingShareBody, retry, operation);
      } catch (error) {
        if (signal.aborted || !uncertainSharedPublication(error)) throw error;
        setShareReportStatus("Проверяем загрузку", context.uploadProgress, context.progress);
        try {
          result = await recoverSharedLink(publishKey, signal);
          if (result.publication?.attachmentsPending) {
            showUploadLink(publishKey, result.publication);
            throw error;
          }
        } catch {
          throw error;
        }
      }
    }
    signal.throwIfAborted();
    let { publication } = result;
    const updated = Boolean(publication.updatedAt && !publication.ownerToken);
    if (updated) {
      const target = sharedPublications(context.reportId).find(value => value.id === publication.id);
      if (!target) throw new Error("Ссылка для обновления недоступна в этом браузере.");
      publication = { ...target, ...publication };
    }
    publication = { ...publication, ...window.QaReportJiraPublication.attachmentOptions(scope),
      tagFilter: scope.tagFilter,
      remarkScope: scope.remarkScope ?? null,
      defaultStatuses: scope.defaultStatuses ?? publication.defaultStatuses ?? [],
      excludedRows: sharedExcludedRows(scope), publishedPoints, contentSnapshot: contentSnapshot || null };
    context.selectedPublicationId = publication.id;
    if (scope.nextRound) {
      context.publicationRounds.set(publication.id, scope.nextRound);
      context.publicationPhases.set(publication.id, "corrections");
    }
    if (rememberSharedPublication(context.reportId, publication)) {
      try { forgetSharedAttempt(context.reportId, publishKey); }
      catch { setShareReportError("Не удалось очистить данные завершённой загрузки в браузере."); }
    }
    if (pendingShareBody?.publishKey === publishKey) pendingShareBody = null;
    context.allowNew = false;
    context.editingSnapshot = "";
    context.archivedPending = "";
    context.uploadPublicationId = "";
    const uploadedFiles = Boolean(context.uploadProgress);
    context.uploadProgress = "";
    setShareReportStatus(uploadedFiles ? "Все вложения загружены" : "");
    renderSharedLinks();
    if (updated) showToast("Отчёт по ссылке обновлён");
  } catch (error) {
    if (signal.aborted) {
      context.paused = true;
      setShareReportStatus("Загрузка остановлена", context.uploadProgress || "Публикацию можно продолжить.", context.progress);
      return;
    }
    context.preparation = null;
    context.publicationAccountMismatch = error.code === "SHARE_PUBLICATION_ACCOUNT_MISMATCH";
    if (error.code === "REPORT_PUBLICATION_PAUSED") context.publicationPaused = true;
    if (error.code === "REPORT_USER_PUBLICATION_DENIED") context.publicationDenied = true;
    const uploadFailed = Boolean(context.uploadPublicationId || context.uploadProgress);
    if (uploadFailed) setShareReportStatus("Загрузка прервана", context.uploadProgress, context.progress);
    else setShareReportStatus();
    if (recovery && error.status === 404) {
      if (!recoverKey) context.allowNew = true;
      setShareReportError(recoverKey ? "У этой попытки пока нет готовой ссылки. Повторите восстановление позже."
        : "Готовая ссылка пока не найдена. Можно повторить восстановление или начать публикацию заново.");
    } else {
      if (error.code === "SHARE_SNAPSHOT_CHANGED" && retry && !recoverKey) {
        context.allowNew = true;
      }
      if (error.code === "SHARE_UPDATE_SUPERSEDED" || error.status === 410 || (!recovery && [400, 413].includes(error.status))) {
        if (error.status === 410) {
          const revoked = sharedPublications(context.reportId).find(value => value.uploadKey === publishKey);
          if (revoked) rememberSharedPublication(context.reportId, { ...revoked, revokedAt: new Date().toISOString() });
        }
        try { forgetSharedAttempt(context.reportId, publishKey); } catch {}
        if (pendingShareBody?.publishKey === publishKey) pendingShareBody = null;
        context.allowNew = false;
        if (context.archivedPending === publishKey) context.archivedPending = "";
        renderSharedLinks();
      }
      const message = uncertainSharedPublication(error) && publishKey
        ? "Не удалось получить подтверждение от сервера. При повторе сначала проверим, готова ли ссылка."
        : sharedReportErrorMessage(error, "Публикация не удалась. Попробуйте ещё раз.");
      setShareReportError(message, { upload: uploadFailed });
    }
  } finally {
    shareReportOperation = null;
    setSharedReportBusy(false);
    if (!shareReport.Modal.hidden && elements.confirmModal.hidden) {
      if (document.activeElement === shareReport.Status && !shareReport.Resume.hidden && !shareReport.Resume.disabled) {
        shareReport.Resume.focus();
      } else if (!shareReport.Latest.hidden && shareReport.Publish.hidden && shareReport.Resume.hidden &&
          shareReport.Error.hidden && shareReport.UploadError.hidden) {
        shareReport.Open.focus();
      }
    }
  }
}

async function revokeSharedPublication(publication, context) {
  if (shareReportBusy || shareReportContext !== context) return;
  if (!await askConfirmation("Доступ к этой публикации закроется для всех получателей.", {
    title: "Отозвать ссылку?", confirmText: "Отозвать", danger: true,
  }) || shareReportBusy || shareReportContext !== context) return;
  setShareReportError();
  setShareReportStatus("Отзываем ссылку");
  setSharedReportBusy(true);
  try {
    await requestSharedReport(`/${publication.id}`, { method: "DELETE", token: publication.ownerToken });
    rememberSharedPublication(context.reportId, { ...publication, revokedAt: new Date().toISOString() });
    if (publication.uploadKey) {
      try { forgetSharedAttempt(context.reportId, publication.uploadKey); } catch {}
      if (pendingShareBody?.publishKey === publication.uploadKey) pendingShareBody = null;
    }
    context.uploadPublicationId = "";
    context.uploadProgress = "";
    context.paused = false;
    setShareReportStatus();
    showToast("Ссылка отозвана");
    renderSharedLinks();
  } catch (error) {
    setShareReportStatus();
    setShareReportError(sharedReportErrorMessage(error, "Не удалось отозвать ссылку. Попробуйте ещё раз."));
  } finally {
    setSharedReportBusy(false);
    shareReport.Close.focus();
  }
}

document.getElementById("shareReportButton").addEventListener("click", runSharePublicationAction);
document.getElementById("shareReportExportButton").addEventListener("click", event => openShareReport(event));
document.getElementById("shareReportManageLink").addEventListener("click", event => openShareReport(event));
document.getElementById("shareReportNewLink").addEventListener("click", event => openShareReport(event, "new"));
document.getElementById("shareReportScopeAction").addEventListener("click", event => openShareReport(event, "update"));
document.getElementById("shareReportCopyLink").addEventListener("click", () => {
  const [publication] = sharedPublications(draft.reportId);
  if (publication) writeClipboardText(sharedReportUrl(publication.id, publication.replyToken), "Ссылка скопирована");
});
shareReport.LinkSelect.addEventListener("change", () => {
  const context = shareReportContext;
  if (!context || shareReportBusy) return;
  context.selectedPublicationId = shareReport.LinkSelect.value;
  renderSharedLinks();
  updateShareReportControls();
});
shareReport.Close.addEventListener("click", closeShareReport);
shareReport.Open.addEventListener("click", window.QaReportNavigation.followLink);
document.getElementById("shareReportOpenLink").addEventListener("click", window.QaReportNavigation.followLink);
shareReport.Minimize.addEventListener("click", minimizeShareReport);
shareReport.Background.addEventListener("click", minimizeShareReport);
shareReport.Restore.addEventListener("click", restoreShareReport);
shareReport.Copy.addEventListener("click", () => writeClipboardText(shareReport.Open.href, "Ссылка скопирована"));
shareReport.CopyJira.addEventListener("click", copySharedJiraComment);
shareReport.RetryPreview.addEventListener("click", () => {
  const context = shareReportContext;
  if (context?.jiraComment && !shareReport.Latest.hidden) prepareSharedJiraComment(context, context.jiraComment.key);
});
shareReport.Modal.addEventListener("pointerdown", event => {
  if (!shareReport.Manage.contains(event.target)) shareReport.Manage.open = false;
});
shareReport.Manage.addEventListener("focusout", event => {
  if (event.relatedTarget && !shareReport.Manage.contains(event.relatedTarget)) shareReport.Manage.open = false;
});
shareReport.Management.addEventListener("click", event => {
  if (!event.target.closest("button")) return;
  shareReport.Manage.open = false;
  shareReport.More.focus();
}, true);
shareReport.Revoke.addEventListener("click", () => {
  const context = shareReportContext;
  if (context?.latest) revokeSharedPublication(context.latest, context);
});
for (const button of [shareReport.Publish, shareReport.Resume]) {
  button.addEventListener("click", () => {
    const context = shareReportContext;
    if (context) publishSharedReport({ startNew: ["new", "replacement"].includes(context.editingSnapshot), recoverKey: context.archivedPending });
  });
}
function editSharedSnapshot(mode, preset) {
  const context = shareReportContext;
  if (!context || shareReportBusy) return;
  context.editingSnapshot = mode;
  context.archivedPending = "";
  context.paused = false;
  context.preparation = null;
  setSharedOptions(mode === "new" ? null : context.latest, preset);
  flushDraftFromDom();
  renderSharedExclusions(mode === "new" ? [] : sharedExcludedRows(context.latest));
  setShareReportStatus();
  setShareReportError();
  updateShareReportControls();
  if (context.enabled) (isShareRetestUpdate(context) && mode !== "new" ? document.querySelector("#shareContent .rm-scope-list input:enabled") || shareReport.Publish :
    document.querySelector("#shareContent:not([hidden]) input:checked") || shareReport.Statuses.querySelector("input")).focus();
}
for (const disclosure of [shareReport.TagSettings, shareReport.AttachmentSettings]) {
  disclosure.addEventListener("toggle", () => {
    if (disclosure.open && !shareReport.Options.hidden) disclosure.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}
shareReport.Images.addEventListener("change", updateSharedAttachmentSummary);
shareReport.Files.addEventListener("change", updateSharedAttachmentSummary);
shareReport.ExclusionSummary.addEventListener("click", () => sharedExclusionPicker?.open());
shareReport.ExclusionReset.addEventListener("click", () => {
  shareReport.ExclusionSummary.focus();
  sharedExclusionPicker?.clear(); updateSharedExclusionCount();
});
shareReport.Update.addEventListener("click", () => {
  editSharedSnapshot("update");
});
shareReport.ReplacePending.addEventListener("click", () => editSharedSnapshot("replacement"));
shareReport.CancelUpdate.addEventListener("click", () => {
  if (!shareReportContext || shareReportBusy) return;
  shareReportContext.editingSnapshot = "";
  shareReportContext.archivedPending = "";
  shareReportContext.paused = false;
  shareReportContext.preparation = null;
  setShareReportStatus();
  setShareReportError();
  updateShareReportControls();
  (shareReport.Update.hidden ? shareReport.Close : shareReport.Update).focus();
});
shareReport.Modal.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (shareReport.Manage.open) {
      shareReport.Manage.open = false;
      shareReport.More.focus();
      return;
    }
    closeShareReport();
  }
  if (event.key !== "Tab") return;
  const controls = [...shareReport.Modal.querySelectorAll("button, input, select, a, summary")].filter(node =>
    !node.disabled && !node.closest("[inert], details:not([open]) > :not(summary)") && node.getClientRects().length);
  if (!controls.includes(document.activeElement)) {
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
  } else if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus(); }
  else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
});

function portableHistoryRecord(value, reason, existing = {}) {
  const now = new Date().toISOString();
  return { ...existing, id: value.reportId, publicId: value.publicId,
    title: `${reportIssueLabel(value)} — ${value.environment}`, issueUrl: value.issueUrl,
    issueKey: issueKeyFromUrl(value.issueUrl), environment: value.environment, overallStatus: value.overallStatus,
    createdAt: existing.createdAt || now, updatedAt: now, lastOpenedAt: now,
    reason, historyComment: existing.historyComment || "", document: clone(value), schemaVersion: 3 };
}
async function openReportFile(file, onProgress) {
  if (!file) return;
  const imported = await window.QaReportFile.unpack(file, { onProgress });
  await openPortableDocument(imported.document);

  return `Открыта отдельная копия: ${imported.count} вложений. Предыдущий отчёт сохранён в истории. Новые правки сохраняются в браузере; для обновления резервного файла скачайте полную копию ещё раз.`;
}
async function openPortableDocument(document) {
  const next = normalizeDraft({ ...document, draftId: crypto.randomUUID(), reportId: crypto.randomUUID(),
    publicId: createPublicId(), jiraPublication: null, revision: 1, updatedAt: new Date().toISOString(), lastSavedBy: tabId, lastSavedClientId: reportClientId });
  const db = await openDatabase();
  clearTimeout(saveTimer); clearTimeout(historyTimer); flushDraftFromDom();
  const before = clone(draft), beforeContent = serializeDraft();
  // Save both documents atomically before changing the editor or localStorage.
  await new Promise((resolve, reject) => {
    const transaction = db.transaction([REPORT_STORE, HISTORY_STORE], "readwrite"), store = reportWriteStore(transaction);
    const request = store.get(before.reportId);
    request.onsuccess = () => {
      try {
        store.put(portableHistoryRecord(before, "before-file-import", request.result));
        store.put(portableHistoryRecord(next, "file-import"));
      } catch { transaction.abort(); }
    };
    transaction.oncomplete = resolve;
    transaction.onerror = transaction.onabort = () => reject(new Error("Не удалось сохранить копию в браузере. Возможно, недостаточно места. Текущий отчёт остаётся открытым."));
  });
  flushDraftFromDom();
  if (draft.reportId !== before.reportId || serializeDraft() !== beforeContent) {
    throw new Error("Текущий отчёт изменился во время открытия. Импортированная копия сохранена в истории; текущий отчёт остаётся открытым.");
  }
  applyDraftLocally(next); broadcastDraftUpdate();
  return next;
}

document.getElementById("exportReportButton").addEventListener("click", exportReportFile);
document.getElementById("reportFileInput").addEventListener("change", event => selectReportFiles(event.target.files));
document.getElementById("chooseReportFileButton").addEventListener("click", () => {
  if (!importBusy) document.getElementById("reportFileInput").click();
});
document.getElementById("removeReportFileButton").addEventListener("click", () => {
  if (importBusy) return;
  setSelectedReportFile(null); document.getElementById("chooseReportFileButton").focus();
});
const reportDropZone = document.getElementById("reportDropZone");
reportDropZone.addEventListener("click", event => {
  if (!importBusy && event.target === reportDropZone) document.getElementById("reportFileInput").click();
});
for (const type of ["dragenter", "dragover", "dragleave", "drop"]) {
  reportDropZone.addEventListener(type, event => {
    event.preventDefault(); event.stopPropagation();
    if (importBusy) return;
    if (type === "dragenter") reportDragDepth++;
    if (type === "dragover" && event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (type === "dragleave") reportDragDepth = Math.max(0, reportDragDepth - 1);
    if (type === "drop") { reportDragDepth = 0; selectReportFiles(event.dataTransfer?.files || []); }
    reportDropZone.classList.toggle("is-dragover", type === "dragover" || reportDragDepth > 0);
  });
}
document.getElementById("closeReportFileButton").addEventListener("click", closeReportFileDialog);
document.getElementById("closeReportFileIcon").addEventListener("click", closeReportFileDialog);
document.getElementById("reportFileModal").addEventListener("keydown", event => {
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeReportFileDialog(); }
  if (event.key === "Tab") {
    if (reportFileBusy) { event.preventDefault(); document.getElementById("reportFileStatus").focus(); return; }
    const controls = [...event.currentTarget.querySelectorAll("button, input")].filter(node => !node.disabled && node.getClientRects().length);
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});

function safeExportFilename() {
  const issueKey = issueKeyFromUrl(draft.issueUrl) || "checklist";
  return `${issueKey}-${new Date().toISOString().slice(0, 10)}.xlsx`
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-");
}

function exportChecklistXlsx() {
  flushDraftFromDom();
  if (!draft.sections.some((section) => section.rows.some(row => matchesReportStatusFilter(row) && hasRowContent(row)))) {
    showToast("Добавьте хотя бы одну заполненную строку");
    return;
  }
  try {
    const blob = buildChecklistXlsxBlob({ statuses: reportStatusFilter });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = safeExportFilename();
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("XLSX-файл сформирован");
  } catch (error) {
    console.error("Ошибка экспорта XLSX:", error);
    showToast(`Не удалось экспортировать XLSX: ${error.message}`, 5000);
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function showToast(message, duration = 2500, action) {
  clearTimeout(toastTimer);
  elements.toast.title = action ? "" : message;
  if (action) {
    const text = document.createElement("span");
    text.className = "toast-message";
    text.textContent = message;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary toast-action";
    if (action.icon) button.append(createUiIcon(action.icon));
    button.append(action.label);
    button.addEventListener("click", () => {
      clearTimeout(toastTimer);
      elements.toast.classList.remove("visible");
      action.run();
    }, { once: true });
    elements.toast.replaceChildren(text, button);
  } else {
    elements.toast.textContent = message;
  }
  elements.toast.classList.add("visible");
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), duration);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const themeColor = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
  if (themeColor) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor);
  if (!elements.themeToggle) return;
  const iconMap = { light: "#icon-sun", graphite: "#icon-contrast", dark: "#icon-moon" };
  elements.themeToggle.querySelector(".theme-icon use")?.setAttribute(
    "href",
    iconMap[theme] || "#icon-moon",
  );
  document.querySelectorAll(".header-theme-option").forEach((item) => {
    const isActive = item.dataset.theme === theme;
    item.classList.toggle("current", isActive);
    item.setAttribute("aria-checked", String(isActive));
  });
  document.querySelectorAll(".theme-menu-item").forEach((item) => {
    const isActive = item.dataset.theme === theme;
    item.classList.toggle("current", isActive);
    item.setAttribute("aria-current", isActive ? "true" : "false");
  });
}

function closeHeaderDropdowns(exceptMenu = null) {
  [
    [elements.reportMenuButton, elements.reportMenu],
    [elements.copyMenuButton, elements.copyMenu],
    [document.getElementById("publicationMenuButton"), document.getElementById("publicationMenu")],
  ].forEach(([button, menu]) => {
    if (!button || !menu || menu === exceptMenu) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    button.closest(".header-dropdown")?.classList.remove("open");
  });
}

function enabledHeaderMenuItems(menu) {
  return [...menu.querySelectorAll('[role^="menuitem"]:not(:disabled)')].filter(item => !item.closest("[hidden]"));
}

function toggleHeaderDropdown(button, menu) {
  const willOpen = menu.hidden;
  if (willOpen) openContextPanel(null);
  closeHeaderDropdowns(menu);
  menu.hidden = !willOpen;
  button.setAttribute("aria-expanded", String(willOpen));
  button.closest(".header-dropdown")?.classList.toggle("open", willOpen);
  if (willOpen) enabledHeaderMenuItems(menu)[0]?.focus();
}

let confirmationReturnFocus;
function askConfirmation(message, options = {}) {
  if (confirmResolver) confirmResolver(false);
  if (elements.confirmModal.hidden) confirmationReturnFocus = document.activeElement;
  elements.confirmModalTitle.textContent = options.title || "Подтвердите действие";
  const body = elements.confirmModalMessage;
  if (message instanceof Node) body.replaceChildren(message);
  else body.textContent = message;
  body.parentElement.setAttribute("aria-describedby", options.descriptionId || body.id);
  body.removeAttribute("tabindex");
  elements.acceptConfirmButton.textContent = options.confirmText || "Подтвердить";
  elements.cancelConfirmButton.textContent = options.cancelText || "Отмена";
  elements.alternativeConfirmButton.hidden = !options.alternativeText;
  elements.alternativeConfirmButton.textContent = options.alternativeText || "";
  elements.acceptConfirmButton.className =
    `button ${options.danger ? "button-danger" : "button-primary"}`;
  elements.confirmModal.hidden = false;
  syncBodyModalOverflow();
  body.scrollTop = 0;
  if (body.scrollHeight > body.clientHeight) body.tabIndex = 0;
  const action = options.danger ? elements.cancelConfirmButton : elements.acceptConfirmButton;
  const initialFocus = options.focusTitle ? elements.confirmModalTitle : action;
  initialFocus.focus({ preventScroll: true });
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

elements.confirmModal.addEventListener("keydown", event =>
  maintainDialogTabOrder(event, elements.confirmModal, elements.confirmModalTitle));

function resolveConfirmation(value) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  elements.confirmModal.hidden = true;
  syncBodyModalOverflow();
  if (confirmationReturnFocus?.getClientRects().length) confirmationReturnFocus.focus({ preventScroll: true });
  confirmationReturnFocus = null;
  resolve(value);
}

function createBlankChecklist(metadata = {}) {
  return normalizeDraft({
    ...clone(DEFAULT_DRAFT), draftId: crypto.randomUUID(), reportId: crypto.randomUUID(), publicId: createPublicId(),
    jiraPublication: null, sections: [createSection("Основные проверки", loadDefaultColumns(), 2)], ...metadata,
  });
}

async function resetDraft() {
  try {
    await saveReportSnapshot("before-new");
  } catch (error) {
    showToast(`Не удалось сохранить текущий отчёт: ${error.message}`, 9000);
    return;
  }
  hideDraftSyncBanner();
  draft = createBlankChecklist();
  historyCurrent = serializeDraft();
  undoStack = [];
  redoStack = [];
  render();
  updateHistoryButtons();
  forceLocalDraftSave = true;
  await saveDraft();
  updateChecklistUrl(draft.publicId);
  showToast("Создан новый отчёт");
}

function checklistRunKey(section, column) {
  return JSON.stringify([section.id, column.id]);
}

function isChecklistRunResult(column) {
  if (column.id === "actual") return true;
  if (["check", "expected", "comment"].includes(column.id)) return false;
  return /^(фр|факт|фактический результат|фактические результаты|actual|actual results?)$/i.test(column.title.trim());
}

function checklistRunLabel(environment, number) {
  return [environment, `Прогон ${number}`].filter(Boolean).join(" · ");
}

function checklistRunRange(groupId, number) {
  return IDBKeyRange.bound([groupId, number || 1], [groupId, number || Number.MAX_SAFE_INTEGER, []]);
}

function checklistRunError() {
  return new Error("Чек-лист изменился. Откройте окно прогонов ещё раз.");
}

function recordChecklistRun(source, choices, store, done, failed) {
  const sourceRequest = store.get(source.reportId);
  sourceRequest.onsuccess = () => {
    const existing = sourceRequest.result;
    if (!existing?.document || existing.document.revision !== source.revision ||
        existing.document.lastSavedBy !== source.lastSavedBy) {
      failed(checklistRunError());
      return;
    }
    const run = existing.document.checklistRun || { groupId: source.reportId, number: 1 };
    const latest = store.index("checklistRuns").openKeyCursor(checklistRunRange(run.groupId), "prev");
    latest.onsuccess = () => {
      const number = (latest.result?.key[1] || run.number) + 1;
      const { environment, resetStatuses, columns } = choices;
      const next = normalizeDraft({
        ...source, remarks: undefined, remarkSource: undefined, reportId: crypto.randomUUID(), draftId: crypto.randomUUID(), publicId: createPublicId(),
        revision: 1, updatedAt: new Date().toISOString(), lastSavedBy: tabId, lastSavedClientId: reportClientId,
        environment, overallStatus: "", jiraPublication: null,
        checklistRun: { groupId: run.groupId, number, sourceId: source.reportId, columns: [...columns] },
      });
      for (const section of next.sections) {
        const history = section.columns.find(window.QaReportRetest.isHistoryColumn);
        const removeHistory = history && section.columns.length > 1;
        if (removeHistory) section.columns = section.columns.filter(column => column !== history);
        section.statusSort = false;
        for (const row of section.rows) {
          if (removeHistory) delete row.cells[history.id];
          for (const column of section.columns) {
            if (column === history || columns.get(checklistRunKey(section, column))) row.cells[column.id] = "";
          }
          const previousStatus = row.status;
          delete row.runStatus;
          delete row.bugs;
          delete row.pendingBug;
          row.status = "НЕ ПРОВЕРЕНО";
          if (!resetStatuses && previousStatus !== row.status && Object.hasOwn(STATUS_META, previousStatus)) {
            row.runStatus = { value: previousStatus, label: checklistRunLabel(source.environment, run.number) };
          }
        }
      }
      if (!existing.document.checklistRun) {
        store.put({ ...existing, document: { ...existing.document, checklistRun: run } });
      }
      store.add(portableHistoryRecord(next, "checklist-run"));
      done(next);
    };
  };
}

async function saveChecklistRun(source, choices) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([REPORT_STORE, HISTORY_STORE], "readwrite");
    let next, failure;
    recordChecklistRun(source, choices, reportWriteStore(transaction), value => { next = value; }, error => {
      failure = error;
      transaction.abort();
    });
    transaction.oncomplete = () => {
      historyReportsCache = null;
      historyStoreRevision++;
      resolve(next);
    };
    transaction.onabort = () => reject(failure || transaction.error || new Error("Не удалось сохранить прогон в браузере."));
  });
}

async function getChecklistRuns(groupId) {
  const runs = [];
  await dbTransaction("readonly", store => {
    // The index supplies labels without reading checkpoint images and files.
    const request = store.index("checklistRuns").openKeyCursor(checklistRunRange(groupId), "prev");
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const [, number, environment] = cursor.key;
      runs.push({ id: cursor.primaryKey, number, environment });
      cursor.continue();
    };
    return request;
  });
  return runs;
}

function openChecklistRunInEditor(next) {
  if (selectionMode) setSelectionMode(false);
  applyDraftLocally(next);
  broadcastDraftUpdate();
  document.getElementById("checklistRunsButton").focus();
}

function initChecklistRuns() {
  const button = document.getElementById("checklistRunsButton");
  const listDialog = document.getElementById("checklistRunsDialog");
  const list = document.getElementById("checklistRunsList");
  const form = document.getElementById("checklistRunForm");
  const createDialog = form.closest("dialog");
  const environment = document.getElementById("checklistRunEnvironment");
  const environmentToggle = document.getElementById("checklistRunEnvironmentToggle");
  const runEnvironmentPicker = createEnvironmentPicker(environment, { toggle: environmentToggle });
  const columns = document.getElementById("checklistRunColumns");
  const error = document.getElementById("checklistRunError");
  const submit = document.getElementById("createChecklistRun");
  const resetStatuses = document.getElementById("checklistRunResetStatuses");
  let sourceId, workspace, busy = false;
  const current = () => sourceId === draft.reportId && workspace === settingsWorkspaceKey;
  const blocked = () => document.documentElement.dataset.cloudAccess === "locked" ||
    publishInProgress || importBusy || reportFileBusy || pwaPendingOperations;
  const reportError = error => showToast(error.message || "Не удалось открыть прогон.", 9000);

  async function loadRuns() {
    sourceId = draft.reportId;
    workspace = settingsWorkspaceKey;
    const runs = await getChecklistRuns(draft.checklistRun?.groupId || draft.reportId);
    if (!current()) throw checklistRunError();
    return runs;
  }

  async function createForm() {
    if (busy || blocked()) return;
    busy = true;
    try {
      flushDraftFromDom();
      const runs = await loadRuns();
      const latest = runs[0];
      const reference = !latest ? null : latest.id === draft.reportId ? draft : (await getReportRecord(latest.id))?.document;
      if (!current()) throw checklistRunError();
      const savedColumns = new Map(reference?.checklistRun?.columns || []);
      document.getElementById("checklistRunSource").textContent =
        `Из ${checklistRunLabel(draft.environment, draft.checklistRun?.number || 1)}`;
      form.reset();
      error.textContent = "";
      environment.setCustomValidity("");
      columns.replaceChildren();
      for (const section of draft.sections) {
        const fields = section.columns.filter(column => column.type !== "tags" && !window.QaReportRetest.isHistoryColumn(column));
        if (!fields.length) continue;
        const group = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = section.title;
        group.open = draft.sections.length === 1;
        group.append(summary);
        for (const column of fields) {
          const key = checklistRunKey(section, column);
          const label = document.createElement("label");
          const input = document.createElement("input");
          input.type = "checkbox";
          input.value = key;
          input.checked = savedColumns.get(key) ?? isChecklistRunResult(column);
          const text = document.createElement("span");
          text.textContent = column.title;
          if (!["actual", "check", "expected", "comment"].includes(column.id)) {
            let example = "";
            for (const row of section.rows) {
              example = cellText(String(row.cells[column.id] || "").slice(0, 1600));
              if (example) break;
            }
            if (example) {
              const sample = document.createElement("small");
              sample.textContent = example.length > 100 ? example.slice(0, 100) + "…" : example;
              text.append(sample);
            }
          }
          label.append(input, text);
          group.append(label);
        }
        const options = [...group.querySelectorAll("input")];
        const updateCount = () => { summary.textContent = `${section.title} · ${options.filter(option => option.checked).length} из ${options.length}`; };
        group.addEventListener("change", updateCount);
        updateCount();
        columns.append(group);
      }
      if (listDialog.open) listDialog.close();
      createDialog.showModal();
      environment.focus();
    } catch (error) { reportError(error); }
    finally { busy = false; }
  }

  button.addEventListener("click", async () => {
    if (busy || blocked()) return;
    if (!draft.checklistRun) { await createForm(); return; }
    busy = true;
    try {
      const runs = await loadRuns();
      list.replaceChildren(...runs.map(record => {
        const option = createSmallButton(checklistRunLabel(record.environment, record.number), async () => {
          if (busy || !current() || blocked()) return;
          busy = true;
          pwaPendingOperations++;
          try {
            clearTimeout(saveTimer);
            if (await saveDraft() === false || !current()) throw checklistRunError();
            const next = await getReportRecord(record.id);
            if (!next?.document || !current()) throw checklistRunError();
            listDialog.close();
            openChecklistRunInEditor(next.document);
          } catch (error) { reportError(error); }
          finally { busy = false; pwaPendingOperations--; }
        }, false);
        if (record.id === sourceId) {
          option.setAttribute("aria-current", "true");
          option.disabled = true;
        }
        return option;
      }));
      listDialog.showModal();
    } catch (error) { reportError(error); }
    finally { busy = false; }
  });

  document.getElementById("newChecklistRun").addEventListener("click", createForm);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || blocked()) return;
    environment.setCustomValidity(environment.value.trim() ? "" : "Укажите окружение.");
    if (!form.reportValidity()) return;
    if (!current()) { error.textContent = checklistRunError().message; return; }
    const choices = { environment: environment.value.trim(), resetStatuses: resetStatuses.checked,
      columns: new Map([...columns.querySelectorAll("input")].map(input => [input.value, input.checked])) };
    busy = true;
    pwaPendingOperations++;
    submit.disabled = true;
    error.textContent = "";
    try {
      clearTimeout(saveTimer);
      if (await saveDraft() === false || !current()) throw checklistRunError();
      const before = serializeDraft();
      const next = await saveChecklistRun(draft, choices);
      flushDraftFromDom();
      createDialog.close();
      if (!current() || serializeDraft() !== before) {
        showToast("Прогон создан. Откройте его в истории.");
        return;
      }
      openChecklistRunInEditor(next);
      showToast(`Открыт ${checklistRunLabel(next.environment, next.checklistRun.number)}`);
    } catch (failure) { error.textContent = failure.message; }
    finally { submit.disabled = false; pwaPendingOperations--; busy = false; }
  });
  environment.addEventListener("input", () => environment.setCustomValidity(""));
  environment.addEventListener("click", () => runEnvironmentPicker.open());
  document.querySelectorAll(".checklist-run-dialog [data-close-run]").forEach(control => {
    control.addEventListener("click", () => {
      if (!busy) control.closest("dialog").close();
    });
  });
  for (const dialog of [listDialog, createDialog]) {
    dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  }
  createDialog.addEventListener("close", () => {
    runEnvironmentPicker.close();
    if (current()) button.focus();
  });
}

async function compareChecklistRunPoint(section, row) {
  const sourceId = draft.checklistRun?.sourceId;
  if (!sourceId) return;
  const reportId = draft.reportId;
  try {
    const source = (await getReportRecord(sourceId))?.document;
    if (draft.reportId !== reportId) return;
    const dialog = document.getElementById("checklistRunCompareDialog");
    const content = document.getElementById("checklistRunCompareContent");
    content.replaceChildren();
    const previousSection = source?.sections.find(item => item.rows.some(point => point.id === row.id));
    const previousRow = previousSection?.rows.find(point => point.id === row.id);
    if (!previousRow) {
      content.textContent = "Исходный прогон или пункт больше недоступен.";
    } else {
      const parts = new Map(draft.checklistRun.columns);
      const subtitle = document.createElement("p");
      subtitle.textContent = checklistRunLabel(source.environment, source.checklistRun?.number || 1);
      content.append(subtitle);
      const add = (title, html) => {
        const heading = document.createElement("h3");
        heading.textContent = title;
        const value = document.createElement("div");
        value.className = "checklist-run-previous-value";
        value.innerHTML = html || "Пусто";
        value.querySelectorAll(".cell-file").forEach(card => {
          const name = card.dataset.fileName || card.dataset.jiraName || "Файл";
          if (card.classList.contains("jira-attachment-reference")) {
            const url = normalizeLinkUrl(card.dataset.jiraUrl);
            if (!url) return;
            const link = document.createElement("a");
            link.href = url;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = name;
            card.replaceWith(link);
          } else {
            card.replaceWith(createSmallButton(`Скачать ${name}`, () => downloadFileCard(card)));
          }
        });
        highlightCodeBlocks(value);
        content.append(heading, value);
      };
      add("Статус", escapeHtml(previousRow.status));
      for (const column of previousSection.columns) {
        if (isChecklistRunResult(column) || parts.get(checklistRunKey(section, column))) {
          add(column.title, previousRow.cells[column.id]);
        }
      }
    }
    dialog.showModal();
  } catch (error) { showToast(error.message, 9000); }
}

initChecklistRuns();

const contextPanels = ["taskDetailsPanel", "editorRetestMenu", "environmentPanel", "overallStatusPanel"];
function openContextPanel(id) {
  if (id && reportHeaderToggle.getAttribute("aria-expanded") === "false") setReportHeaderCollapsed(false);
  if (id !== "environmentPanel") environmentPicker.close();
  for (const name of contextPanels) {
    const panel = document.getElementById(name), button = document.querySelector(`[aria-controls="${name}"]`);
    panel.hidden = name !== id;
    button.setAttribute("aria-expanded", String(name === id));
  }
  if (id) updateContextPanelLayout();
}

function setReportHeaderCollapsed(collapsed, animate = false) {
  if (collapsed) {
    closeHeaderDropdowns();
    openContextPanel(null);
    if (reportHeaderAreas.some(area => area.contains(document.activeElement))) {
      reportHeaderToggle.focus({ preventScroll: true });
    }
  }
  const frames = animate ? reportHeaderAreas.map(area => ({
    height: `${area.getBoundingClientRect().height}px`,
    opacity: getComputedStyle(area).opacity,
    overflow: "clip",
  })) : [];

  const label = collapsed ? "Показать шапку отчёта" : "Свернуть шапку отчёта";
  reportHeaderToggle.classList.toggle("is-animated", animate);
  reportHeaderToggle.setAttribute("aria-expanded", String(!collapsed));
  reportHeaderToggle.setAttribute("aria-label", label);
  reportHeaderToggle.title = label;
  for (const area of reportHeaderAreas) {
    area.getAnimations().forEach(animation => animation.cancel());
    area.inert = collapsed;
  }

  if (animate) {
    reportHeaderAreas.forEach((area, index) => {
      area.animate([frames[index], {
        height: `${area.getBoundingClientRect().height}px`,
        opacity: collapsed ? 0 : 1,
        overflow: "clip",
      }], { duration: 200, easing: "cubic-bezier(.23, 1, .32, 1)" });
    });
  }
  scheduleStickySectionUpdate();
}

reportHeaderToggle.addEventListener("click", event => {
  const animate = event.detail > 0 && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  setReportHeaderCollapsed(reportHeaderToggle.getAttribute("aria-expanded") === "true", animate);
});

for (const id of contextPanels) {
  const panel = document.getElementById(id), button = document.querySelector(`[aria-controls="${id}"]`);
  if (id === "editorRetestMenu") {
    const stage = button.parentElement;
    const open = () => {
      closeHeaderDropdowns();
      openContextPanel(id);
      panel.firstElementChild.focus({ preventScroll: true });
    };
    button.addEventListener("click", () => panel.hidden ? open() : openContextPanel(null));
    stage.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      if (panel.hidden) open();
      else panel.firstElementChild.focus({ preventScroll: true });
    });
    stage.addEventListener("focusout", event => {
      if (!panel.hidden && event.relatedTarget && !stage.contains(event.relatedTarget)) openContextPanel(null);
    });
    continue;
  }
  button.addEventListener("click", () => {
    const opening = panel.hidden;
    openContextPanel(opening ? id : null);
    if (!opening) return;
    if (id === "environmentPanel") {
      environmentPicker.open();
      elements.environment.focus({ preventScroll: true });
    } else if (id === "overallStatusPanel") {
      updateOverallStatusChoices();
      (panel.querySelector('[role="option"][aria-selected="true"]') || panel.querySelector('[role="option"]')).focus({ preventScroll: true });
    } else panel.querySelector("input")?.focus({ preventScroll: true });
  });
}
const overallStatusOptions = document.getElementById("overallStatusOptions");
for (const [value, meta] of [["", null], ...Object.entries(STATUS_META)]) {
  const option = document.createElement("button");
  option.type = "button";
  option.className = "overall-status-option";
  option.setAttribute("role", "option");
  option.dataset.value = value;
  if (meta) {
    const dot = document.createElement("span");
    dot.className = "overall-status-dot";
    dot.style.backgroundColor = meta.color;
    option.append(dot);
  }
  const label = document.createElement("span");
  label.className = "overall-status-label";
  label.textContent = value || "Не выбран";
  option.append(label, createUiIcon("check"));
  option.addEventListener("click", () => {
    elements.overallStatus.value = value;
    elements.overallStatus.dispatchEvent(new Event("change", { bubbles: true }));
    updateOverallStatusChoices();
    openContextPanel(null);
    document.getElementById("reportStatusButton").focus({ preventScroll: true });
  });
  overallStatusOptions.append(option);
}
function updateOverallStatusChoices() {
  overallStatusOptions.querySelectorAll('[role="option"]').forEach(option => {
    const selected = option.dataset.value === elements.overallStatus.value;
    option.setAttribute("aria-selected", String(selected));
    option.tabIndex = selected ? 0 : -1;
  });
}
overallStatusOptions.addEventListener("keydown", event => {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const options = [...overallStatusOptions.querySelectorAll('[role="option"]')];
  const current = options.indexOf(document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
    : (Math.max(0, current) + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
  options.forEach((option, index) => { option.tabIndex = index === next ? 0 : -1; });
  options[next].focus();
});
function closeTaskDetailsPanel() {
  openContextPanel(null);
  document.getElementById("reportContextEdit").focus({ preventScroll: true });
}
document.querySelectorAll("#taskDetailsPanel [data-close-context]").forEach(button => {
  button.addEventListener("click", closeTaskDetailsPanel);
});
document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".report-context-task, .report-context-stage, .report-context-environment, .report-context-status")) openContextPanel(null);
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  const open = contextPanels.find(id => !document.getElementById(id).hidden);
  if (open) { event.stopPropagation(); openContextPanel(null); document.querySelector(`[aria-controls="${open}"]`).focus(); }
});
const reportTitleButton = document.getElementById("reportTitleButton");
const reportTitleInput = document.getElementById("reportTitleInput");
const reportTitleHeading = reportTitleButton.closest("h1");

function resizeReportTitleInput() {
  if (reportTitleInput.hidden) return;
  reportTitleInput.style.height = "auto";
  const borderHeight = reportTitleInput.offsetHeight - reportTitleInput.clientHeight;
  reportTitleInput.style.height = `${reportTitleInput.scrollHeight + borderHeight}px`;
}

reportTitleButton.addEventListener("click", () => {
  reportTitleInput.value = draft.reportTitle || window.QaReportTaskContext.forReport(draft)?.summary || "";
  reportTitleHeading.hidden = true;
  reportTitleInput.hidden = false;
  resizeReportTitleInput();
  reportTitleInput.focus();
  reportTitleInput.select();
});

function finishReportTitle(save) {
  if (reportTitleInput.hidden) return;
  if (save) {
    draft.reportTitle = reportTitleInput.value.replace(/\s*\n\s*/g, " ").trim();
    scheduleSave({ collect: false });
  }
  reportTitleInput.hidden = true;
  reportTitleHeading.hidden = false;
  renderReportContext();
}
reportTitleInput.addEventListener("input", resizeReportTitleInput);
reportTitleInput.addEventListener("keydown", event => {
  if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
  event.preventDefault();
  event.stopPropagation();
  finishReportTitle(event.key === "Enter");
  reportTitleButton.focus();
});
reportTitleInput.addEventListener("blur", () => finishReportTitle(true));
document.getElementById("reportRelease").addEventListener("input", event => { draft.releaseVersion = event.target.value.trim(); scheduleSave({ collect: false }); });
const introHome = document.getElementById("introHome");
const introPanel = document.getElementById("introPanel");
const introQuickPanel = document.getElementById("introQuickPanel");
const introQuickToggle = document.getElementById("introQuickToggle");
const introResize = document.getElementById("introResize");
const INTRO_HEIGHT_KEY = "qa-report-intro-height";
const introDockStyle = getComputedStyle(editorDock);
const introCoverOverhang = parseFloat(introDockStyle.getPropertyValue("--editor-dock-cover-overhang"));
const introScrollFadeDepth = parseFloat(introDockStyle.getPropertyValue("--intro-scroll-fade-depth"));

function closeIntroQuickPanel(restoreFocus = false) {
  if (introQuickPanel.hidden) return;
  const scrollTop = window.scrollY;
  introHome.append(introPanel);
  introQuickPanel.hidden = true;
  introQuickToggle.setAttribute("aria-expanded", "false");
  introQuickToggle.setAttribute("aria-label", "Открыть вводный текст");
  introQuickToggle.title = "Открыть вводный текст";
  if (restoreFocus) {
    if (!introQuickToggle.hidden) introQuickToggle.focus({ preventScroll: true });
    // Moving the panel back changes the document height above the checklist.
    window.scrollTo({ top: scrollTop, behavior: "instant" });
  }
  scheduleStickySectionUpdate();
}

function updateIntroQuickVisibility(stickyTravel, inFocusMode) {
  const toolbarBottom = editorToolbar.getBoundingClientRect().bottom;
  const inlineIntro = introHome.getBoundingClientRect();
  const quickOpen = !introQuickPanel.hidden;
  const hasInlineIntro = !quickOpen && inlineIntro.height > 0;
  const coverProgress = Math.min(1, stickyTravel / 24);
  const overhang = introCoverOverhang * coverProgress;
  const fadeLimit = introScrollFadeDepth * coverProgress;
  const handleClearance = hasInlineIntro ? introResize.getBoundingClientRect().top - toolbarBottom - overhang : 0;
  const fade = hasInlineIntro ? Math.max(0, Math.min(fadeLimit, handleClearance)) : fadeLimit;
  const coverStart = quickOpen ? editorDock.getBoundingClientRect().bottom : toolbarBottom;
  const overlap = coverStart + overhang + fade - inlineIntro.top;
  const covered = inlineIntro.width > 0 && overlap > 0;
  const showToggle = inFocusMode || covered;
  const tabProgress = inFocusMode || quickOpen ? 1 : Math.min(1, Math.max(0, overlap / 8));

  // Move the checklist into the covered space as the handle approaches the dock.
  const sectionOffset = hasInlineIntro ? 32 * Math.min(1, Math.max(0, 1 - handleClearance / 40)) : 0;
  reportWorkspace.style.setProperty("--covered-intro-offset", `${sectionOffset}px`);
  editorDock.style.setProperty("--intro-quick-available", `${Math.max(120, innerHeight - toolbarBottom - 100)}px`);
  editorDock.style.setProperty("--editor-dock-cover-extension", `${quickOpen ? 4 : overhang + (covered ? fade : 0)}px`);
  editorDock.style.setProperty("--intro-cover-fade", `${fade}px`);
  editorDock.classList.toggle("is-covering-intro", hasInlineIntro && covered && fade > 0);
  introHome.classList.toggle("is-resize-covered", hasInlineIntro && handleClearance <= 0);
  if (!showToggle) closeIntroQuickPanel();
  introQuickToggle.hidden = !showToggle;
  introQuickToggle.style.setProperty("--intro-tab-progress", String(tabProgress));
  return introQuickPanel.hidden ? 8 + (showToggle ? 8 * tabProgress : 0) : 4;
}

introQuickToggle.addEventListener("click", () => {
  if (!introQuickPanel.hidden) { closeIntroQuickPanel(true); return; }
  introQuickPanel.hidden = false;
  introQuickPanel.append(introPanel);
  introQuickToggle.setAttribute("aria-expanded", "true");
  introQuickToggle.setAttribute("aria-label", "Закрыть вводный текст");
  introQuickToggle.title = "Закрыть вводный текст";
  elements.introEditor.focus({ preventScroll: true });
  scheduleStickySectionUpdate();
});
introQuickPanel.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  event.stopPropagation();
  closeIntroQuickPanel(true);
});
document.querySelector(".editor-toolbar").addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || introQuickPanel.hidden || !elements.textColorMenu.hidden) return;
  event.stopPropagation();
  closeIntroQuickPanel(true);
});
new ResizeObserver(scheduleStickySectionUpdate).observe(introPanel);

try {
  const savedHeight = Number(localStorage.getItem(INTRO_HEIGHT_KEY));
  if (savedHeight >= 80 && savedHeight <= 1600) elements.introEditor.style.height = `${savedHeight}px`;
} catch { /* Keep the editor usable if local preferences are unavailable. */ }
function setIntroHeight(height) {
  const next = Math.round(Math.max(80, Math.min(1600, height)));
  elements.introEditor.style.height = `${next}px`;
  introResize.setAttribute("aria-valuenow", String(next));
  scheduleStickySectionUpdate();
}
let introResizeDrag = null;
introResize.addEventListener("focus", () => {
  introResize.setAttribute("aria-valuenow", String(Math.round(elements.introEditor.getBoundingClientRect().height)));
});
introResize.addEventListener("pointerdown", event => {
  if (event.button !== 0) return;
  event.preventDefault();
  introResizeDrag = { pointerId: event.pointerId, y: event.clientY, height: elements.introEditor.getBoundingClientRect().height };
  introResize.setPointerCapture(event.pointerId);
});
introResize.addEventListener("pointermove", event => {
  if (introResizeDrag?.pointerId === event.pointerId) setIntroHeight(introResizeDrag.height + event.clientY - introResizeDrag.y);
});
function rememberIntroHeight() {
  try { localStorage.setItem(INTRO_HEIGHT_KEY, String(Math.round(elements.introEditor.getBoundingClientRect().height))); }
  catch { /* Resizing still works for this session. */ }
}
introResize.addEventListener("lostpointercapture", () => { introResizeDrag = null; rememberIntroHeight(); });
introResize.addEventListener("keydown", event => {
  const height = elements.introEditor.getBoundingClientRect().height;
  const next = event.key === "ArrowDown" ? height + 16 : event.key === "ArrowUp" ? height - 16 : event.key === "Home" ? 80 : event.key === "End" ? 1600 : null;
  if (next !== null) { event.preventDefault(); setIntroHeight(next); rememberIntroHeight(); }
});
selectionUi.Toggle.addEventListener("click", () => setSelectionMode(!selectionMode));
selectionUi.Exit.addEventListener("click", () => setSelectionMode(false));
selectionUi.All.addEventListener("change", () => {
  selectedRowIds = selectionUi.All.checked ? new Set(draft.sections.flatMap(checklistRows).map((row) => row.id)) : new Set();
  updateSelectionUi();
});
function createStatusOption(status, color) {
  const label = document.createElement("label");
  const checkbox = createSelectionCheckbox(status);
  checkbox.value = status;
  const dot = document.createElement("span");
  dot.className = "summary-color";
  dot.style.background = color;
  label.append(checkbox, dot, document.createTextNode(status));
  return label;
}
for (const [status, meta] of Object.entries(STATUS_META)) {
  selectionUi.StatusOptions.append(createStatusOption(status, meta.color));
  selectionUi.FilterOptions.append(createStatusOption(status, meta.color));
}
selectionUi.StatusOptions.addEventListener("change", updateSelectionStatusCount);
function updateSelectionStatusCount() {
  selectionUi.StatusCount.textContent = `Статусов: ${selectionUi.StatusOptions.querySelectorAll("input:checked").length}`;
}
updateSelectionStatusCount();
selectionUi.FilterButton.addEventListener("click", () => openSelectionMenu("Filter"));
function closeReportStatusFilter() {
  closeSelectionMenus();
  selectionUi.FilterButton.focus({ preventScroll: true });
}
selectionUi.FilterClose.addEventListener("click", closeReportStatusFilter);
selectionUi.FilterMenu.addEventListener("focusout", event => {
  if (event.relatedTarget && !selectionUi.FilterMenu.contains(event.relatedTarget) &&
      event.relatedTarget !== selectionUi.FilterButton) closeSelectionMenus();
});
selectionUi.FilterOptions.addEventListener("change", updateReportStatusFilterOptions);
selectionUi.FilterAll.addEventListener("change", () => {
  selectionUi.FilterOptions.querySelectorAll("input").forEach(input => { input.checked = selectionUi.FilterAll.checked; });
  updateReportStatusFilterOptions();
});
selectionUi.FilterApply.addEventListener("click", () => {
  setReportStatusFilter(new Set([...selectionUi.FilterOptions.querySelectorAll("input:checked")].map(input => input.value)));
  selectionUi.FilterButton.focus();
});
selectionUi.FilterReset.addEventListener("click", () => {
  selectionUi.FilterOptions.querySelectorAll("input").forEach(input => { input.checked = true; });
  updateReportStatusFilterOptions();
});
document.getElementById("resetReportStatusFilter").addEventListener("click", () => {
  const tags = window.QaReportTags;
  tags.editorScope = tags.scope({ showTags: tags.editorScope.showTags });
  closeTagFilter();
  setReportStatusFilter(null);
  selectionUi.FilterButton.focus();
});
selectionUi.StatusButton.addEventListener("click", () => openSelectionMenu("Status"));
selectionUi.MoveButton.addEventListener("click", () => openSelectionMenu("Move"));
function closeRowSelectionMenu(name) {
  closeSelectionMenus();
  selectionUi[`${name}Button`].focus({ preventScroll: true });
}
document.getElementById("selectionMoveClose").addEventListener("click", () => closeRowSelectionMenu("Move"));
document.getElementById("selectionStatusClose").addEventListener("click", () => closeRowSelectionMenu("Status"));
selectionUi.StatusApply.addEventListener("click", () => {
  flushDraftFromDom();
  appliedSelectionStatuses = new Set([...selectionUi.StatusOptions.querySelectorAll("input:checked")].map((input) => input.value));
  selectedRowIds = window.QaReportSelection.selectByStatus(draft.sections, appliedSelectionStatuses);
  updateSelectionUi();
  closeSelectionMenus();
  selectionUi.StatusButton.focus();
});
selectionUi.Search.addEventListener("input", renderSelectionDestinations);
document.querySelectorAll('[name="selectionTransferAction"]').forEach(input => input.addEventListener("change", updateSelectionTransferAction));
function setSelectionCreateExpanded(expanded) {
  selectionUi.CreateForm.hidden = !expanded;
  selectionUi.NewSection.setAttribute("aria-expanded", String(expanded));
  selectionUi.NewSection.textContent = `${expanded ? "−" : "＋"} Создать новый раздел`;
  // Fit newly shown actions before the next frame can expose clipped controls.
  updateSelectionMenuLayout();
  scheduleStickySectionUpdate();
}
selectionUi.NewSection.addEventListener("click", () => {
  const expanded = selectionUi.CreateForm.hidden;
  setSelectionCreateExpanded(expanded);
  if (!expanded) return;
  if (!selectionUi.NewTitle.value) {
    selectionUi.NewTitle.value = selectionUi.Search.value.trim() || `Новый раздел ${draft.sections.length + 1}`;
  }
  selectionUi.NewTitle.focus({ preventScroll: true });
  selectionUi.NewTitle.select();
});
selectionUi.CreateForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const title = selectionUi.NewTitle.value.trim();
  if (title) transferSelectedRows(null, title);
  else selectionUi.NewTitle.focus();
});
selectionUi.CopyButton.addEventListener("click", copySelectedRowsToNewChecklist);
document.querySelectorAll('[name="selectionCopyGrouping"]').forEach(input => input.addEventListener("change", updateSelectionCopyOptions));
document.getElementById("closeSelectionCopyOptions").addEventListener("click", () => resolveSelectionCopyOptions(false));
document.getElementById("cancelSelectionCopyOptions").addEventListener("click", () => resolveSelectionCopyOptions(false));
document.getElementById("acceptSelectionCopyOptions").addEventListener("click", () => resolveSelectionCopyOptions(true));
selectionUi.Delete.addEventListener("click", deleteSelectedRows);
// Dismiss on the start of an outside interaction, not the click produced when
// a text-selection gesture starts inside an input and ends outside the popover.
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest(".selection-menu-wrap")) closeSelectionMenus();
});
document.getElementById("reportStatusFilterBar").addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const tagPanel = document.getElementById("tagFilterPanel").firstElementChild;
  if (tagPanel?.open) { event.stopPropagation(); tagPanel.open = false; return; }
  if (!selectionUi.FilterMenu.hidden) {
    event.stopPropagation();
    closeReportStatusFilter();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing) return;
  const openName = ["Status", "Move"].find((name) => !selectionUi[`${name}Menu`].hidden);
  if (!openName) return;
  event.preventDefault();
  event.stopPropagation();
  closeRowSelectionMenu(openName);
}, true);
selectionUi.Toolbar.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing) return;
  event.stopPropagation();
  setSelectionMode(false);
});
const editorDockObserver = new ResizeObserver(scheduleStickySectionUpdate);
editorDockObserver.observe(editorDock);
editorDockObserver.observe(editorTopbar);

elements.addSectionButton.addEventListener("click", () => {
  flushDraftFromDom();
  const section = createSectionForDraft(`Новый раздел ${draft.sections.length + 1}`);
  draft.sections.push(section);
  renderSections();
  saveLocalMutationNow();
});

const DEFAULT_ENVIRONMENTS = ["DEV", "STAGE", "PROD"];
let environmentSettingsDraft = [];
let environmentSettingsWorkspace = "";

function environmentSettingsKey() {
  return "qa-report-environment-settings-v1:" + (settingsWorkspaceKey || "local");
}

function normalizeEnvironments(values) {
  if (!Array.isArray(values)) return [];
  return values.filter(value => typeof value === "string").map(value => value.trim())
    .filter((value, index, all) => value && all.findIndex(other => other.toLocaleLowerCase() === value.toLocaleLowerCase()) === index);
}

function loadEnvironments() {
  try {
    const saved = JSON.parse(localStorage.getItem(environmentSettingsKey()));
    if (Array.isArray(saved)) return normalizeEnvironments(saved);
  } catch {}
  let previous = [];
  try { previous = normalizeEnvironments(JSON.parse(localStorage.getItem("qa-report-environments-v1:" + (settingsWorkspaceKey || "local")))); } catch {}
  return normalizeEnvironments([...DEFAULT_ENVIRONMENTS, ...previous]);
}

function createEnvironmentPicker(input, { onComplete, onTab, toggle } = {}) {
  const menu = document.getElementById(input.getAttribute("aria-controls"));
  const field = input.closest(".environment-field");
  let query = "", values = [], activeIndex = -1, selecting = false;
  const isOpen = () => !menu.hidden;
  function activate(index, scroll = true) {
    activeIndex = index;
    menu.querySelectorAll("[data-value]").forEach((option, i) => option.classList.toggle("is-active", i === index));
    const option = menu.querySelectorAll("[data-value]")[index];
    if (option && isOpen()) {
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  }
  function refresh() {
    values = loadEnvironments().filter(value => value.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    menu.replaceChildren();
    values.forEach((value, index) => {
      const option = document.createElement("div"); option.className = "environment-option";
      option.id = `${menu.id}-option-${index}`; option.dataset.value = value; option.setAttribute("role", "option");
      const selected = value.toLocaleLowerCase() === input.value.trim().toLocaleLowerCase();
      option.setAttribute("aria-selected", String(selected));
      const label = document.createElement("div"); label.className = "environment-option-label"; label.textContent = value;
      option.append(label); if (selected) option.append(createUiIcon("check"));
      option.addEventListener("pointerdown", event => event.preventDefault());
      option.addEventListener("pointermove", event => { if (event.pointerType === "mouse") activate(index, false); });
      option.addEventListener("click", () => choose(index));
      menu.append(option);
    });
    if (!values.length) {
      const empty = document.createElement("div"); empty.className = "environment-options-empty";
      empty.textContent = query ? "Нет совпадений. Можно оставить свой текст." : "Список пуст. Добавьте окружения в настройках.";
      empty.setAttribute("role", "option"); empty.setAttribute("aria-disabled", "true"); menu.append(empty);
    }
    const selected = values.findIndex(value => value.toLocaleLowerCase() === input.value.trim().toLocaleLowerCase());
    activate(selected, false);
    if (isOpen()) activate(selected);
  }
  function close() {
    const filtered = Boolean(query); query = ""; menu.hidden = true; activeIndex = -1;
    input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant");
    toggle?.setAttribute("aria-expanded", "false");
    if (filtered) refresh();
  }
  function open(all = true) {
    query = all ? "" : input.value.trim(); menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    toggle?.setAttribute("aria-expanded", "true");
    refresh();
  }
  function complete() {
    close();
    onComplete?.();
  }
  function choose(index) {
    if (index < 0 || index >= values.length) return;
    input.value = values[index];
    selecting = true;
    try {
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } finally { selecting = false; }
    complete();
  }
  toggle?.addEventListener("pointerdown", event => event.preventDefault());
  toggle?.addEventListener("click", () => {
    if (isOpen()) close();
    else {
      input.focus({ preventScroll: true });
      open();
    }
  });
  input.addEventListener("input", event => { if (!selecting && !event.isComposing) open(false); });
  input.addEventListener("compositionend", () => { if (!selecting) open(false); });
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      if (!isOpen()) { open(); if (activeIndex < 0 && values.length) activate(event.key === "ArrowDown" ? 0 : values.length - 1); }
      else if (values.length) activate(activeIndex < 0 ? (event.key === "ArrowDown" ? 0 : values.length - 1) : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + values.length) % values.length);
    } else if (isOpen() && ["Home", "End"].includes(event.key)) {
      event.preventDefault(); activate(event.key === "Home" ? 0 : values.length - 1);
    } else if (isOpen() && event.key === "Enter") {
      event.preventDefault();
      if (activeIndex >= 0) choose(activeIndex);
      else complete();
    } else if (isOpen() && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      complete();
    } else if (event.key === "Tab") {
      close();
      onTab?.();
    }
  });
  field.addEventListener("focusout", () => queueMicrotask(() => { if (!field.contains(document.activeElement)) close(); }));
  document.addEventListener("pointerdown", event => { if (!field.contains(event.target)) close(); });
  return { refresh, close, open };
}

const environmentPicker = createEnvironmentPicker(elements.environment, {
  onComplete() {
    openContextPanel(null);
    document.getElementById("reportEnvironmentButton").focus({ preventScroll: true });
  },
  onTab: () => openContextPanel(null),
});

function renderEnvironmentOptions() {
  environmentPicker.refresh();
}

function setEnvironmentSettingsError(message = "", input) {
  const error = document.getElementById("environmentSettingsError");
  error.textContent = message;
  error.hidden = !message;
  document.querySelectorAll("#environmentSettingsList input, #newEnvironmentName").forEach(node => node.removeAttribute("aria-invalid"));
  if (message && input) { input.setAttribute("aria-invalid", "true"); input.focus(); }
}

function renderEnvironmentSettings() {
  const list = document.getElementById("environmentSettingsList");
  list.replaceChildren();
  if (!environmentSettingsDraft.length) {
    const empty = document.createElement("p");
    empty.className = "settings-note environment-empty";
    empty.textContent = "Список пуст. Добавьте окружение ниже.";
    list.append(empty);
  }
  environmentSettingsDraft.forEach((value, index) => {
    const row = document.createElement("div"); row.className = "environment-settings-row";
    const input = document.createElement("input"); input.type = "text"; input.value = value;
    input.setAttribute("aria-label", "Окружение " + (index + 1));
    input.setAttribute("aria-describedby", "environmentSettingsError");
    const remove = document.createElement("button"); remove.type = "button";
    remove.className = "environment-remove"; remove.append(createUiIcon("trash"));
    const describeRemove = () => { remove.title = "Удалить " + (input.value.trim() || "окружение"); remove.setAttribute("aria-label", remove.title); };
    describeRemove();
    input.addEventListener("input", () => { environmentSettingsDraft[index] = input.value; describeRemove(); setEnvironmentSettingsError(); markSettingsDirty(); });
    remove.addEventListener("click", () => {
      environmentSettingsDraft.splice(index, 1); renderEnvironmentSettings(); setEnvironmentSettingsError(); markSettingsDirty();
      const remaining = list.querySelectorAll("input");
      (remaining[Math.min(index, remaining.length - 1)] || document.getElementById("newEnvironmentName")).focus();
    });
    row.append(input, remove); list.append(row);
  });
}

function fillEnvironmentSettingsForm() {
  environmentSettingsDraft = loadEnvironments();
  environmentSettingsWorkspace = settingsWorkspaceKey;
  document.getElementById("newEnvironmentName").value = "";
  setEnvironmentSettingsError(); renderEnvironmentSettings();
}

function addEnvironmentSetting() {
  const input = document.getElementById("newEnvironmentName"), value = input.value.trim();
  if (!value) { setEnvironmentSettingsError("Введите название окружения.", input); return; }
  if (environmentSettingsDraft.some(other => other.trim().toLocaleLowerCase() === value.toLocaleLowerCase())) {
    setEnvironmentSettingsError("Такое окружение уже есть в списке.", input); return;
  }
  environmentSettingsDraft.push(value); input.value = "";
  setEnvironmentSettingsError(); renderEnvironmentSettings(); markSettingsDirty(); input.focus();
}

function saveEnvironmentSettings() {
  const pending = document.getElementById("newEnvironmentName");
  if (pending.value.trim()) {
    addEnvironmentSetting();
    if (pending.value.trim()) { setSettingsSection("environments"); throw new Error("Такое окружение уже есть в списке."); }
  }
  const values = environmentSettingsDraft.map(value => value.trim());
  const invalid = values.findIndex((value, index) => !value || values.findIndex(other => other.toLocaleLowerCase() === value.toLocaleLowerCase()) !== index);
  if (invalid >= 0) {
    setSettingsSection("environments");
    const message = values[invalid] ? "Названия окружений не должны повторяться." : "Введите название окружения или удалите пустую строку.";
    setEnvironmentSettingsError(message, document.querySelectorAll("#environmentSettingsList input")[invalid]);
    throw new Error(message);
  }
  localStorage.setItem(environmentSettingsKey(), JSON.stringify(values));
  environmentSettingsDraft = values; renderEnvironmentSettings(); renderEnvironmentOptions(); setEnvironmentSettingsError();
}

document.getElementById("addEnvironment").addEventListener("click", addEnvironmentSetting);
document.getElementById("newEnvironmentName").addEventListener("input", () => { setEnvironmentSettingsError(); markSettingsDirty(); });
document.getElementById("newEnvironmentName").addEventListener("keydown", event => {
  if (event.key === "Enter") { event.preventDefault(); addEnvironmentSetting(); }
});

elements.issueUrl.addEventListener("change", () => getLocalAttachmentLimits());
elements.environment.addEventListener("change", () => renderEnvironmentOptions());
elements.environment.addEventListener("focus", () => renderEnvironmentOptions());
renderEnvironmentOptions();

["input", "change"].forEach((eventName) => {
  [elements.issueUrl, elements.environment, elements.overallStatus].forEach((control) => {
    control.addEventListener(eventName, () => {
      draft.issueUrl = elements.issueUrl.value;
      draft.taskInfo = window.QaReportTaskContext.normalize(draft.taskInfo, draft.issueUrl);
      draft.environment = elements.environment.value.trim();
      draft.overallStatus = elements.overallStatus.value;
      if (control === elements.issueUrl) { renderPublicationState(); window.QaReportTaskUI.render(); }
      if (control === elements.overallStatus) setStatusClass(control, draft.overallStatus);
      renderReportContext();
      if (control.hasAttribute("aria-invalid")) setReportMetadataError(control, reportMetadataError(control));
      scheduleSave({ collect: false });
    });
  });
});

elements.introEditor.addEventListener("input", () => {
  draft.intro = cleanEditorHtml(elements.introEditor);
  scheduleSave({ collect: false });
});

document.querySelectorAll("[data-command]").forEach((button) => {
  button.addEventListener("click", () => {
    document.execCommand(button.dataset.command, false);
    activeEditor.focus();
  });
});
const { trigger: blockFormatTrigger, sync: syncBlockFormat } = enhanceReportSelect(elements.blockFormat);
blockFormatTrigger.addEventListener("pointerdown", () => {
  const selection = window.getSelection();
  if (selection?.rangeCount && activeEditor.contains(selection.anchorNode)) savedEditorRange = selection.getRangeAt(0).cloneRange();
});
elements.blockFormat.addEventListener("change", () => {
  if (!activeEditor?.isConnected) return;
  const range = savedEditorRange?.cloneRange();
  activeEditor.focus({ preventScroll: true });
  if (range && activeEditor.contains(range.commonAncestorContainer)) {
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  document.execCommand("formatBlock", false, elements.blockFormat.value);
});
elements.linkButton.addEventListener("pointerdown", () => {
  const selection = window.getSelection();
  if (selection?.rangeCount && activeEditor.contains(selection.anchorNode)) {
    savedEditorRange = selection.getRangeAt(0).cloneRange();
  }
});
function anchorFromRange(range) {
  if (!range || !activeEditor?.contains(range.startContainer) || !activeEditor.contains(range.endContainer)) return null;
  const parentAnchor = (node) =>
    (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest?.("a") || null;
  const start = parentAnchor(range.startContainer);
  const end = parentAnchor(range.endContainer);
  if (start && start === end) return start;
  // Selecting a whole anchor can put both range boundaries in its parent.
  const anchors = [...activeEditor.querySelectorAll("a")].filter(anchor => range.intersectsNode(anchor));
  return anchors.length === 1 && range.toString() === anchors[0].textContent ? anchors[0] : null;
}

function validLinkUrl(value) {
  const url = normalizeLinkUrl(value);
  if (!/^https?:\/\/\S+$/i.test(url)) return "";
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) && parsed.hostname ? url : "";
  } catch { return ""; }
}

function positionLinkPopover() {
  const anchor = linkPopoverAnchor?.isConnected ? linkPopoverAnchor : elements.linkButton;
  const anchorRect = anchor.getBoundingClientRect();
  const popoverWidth = Math.min(300, window.innerWidth - 24);
  const left = Math.max(12, Math.min(anchorRect.left, window.innerWidth - popoverWidth - 12));
  elements.linkPopover.style.width = `${popoverWidth}px`;
  elements.linkPopover.style.left = `${left}px`;
  const height = elements.linkPopover.offsetHeight;
  const below = anchorRect.bottom + 8;
  const placeAbove = below + height > window.innerHeight - 12;
  const top = placeAbove ? anchorRect.top - height - 8 : below;
  elements.linkPopover.dataset.popupSide = placeAbove ? "above" : "below";
  elements.linkPopover.style.top = `${Math.max(12, Math.min(top, window.innerHeight - height - 12))}px`;
}

function closeLinkPopover(restoreFocus = false) {
  const range = linkEditorRange?.cloneRange();
  elements.linkPopover.hidden = true;
  elements.linkPopoverError.hidden = true;
  elements.linkButton.setAttribute("aria-expanded", "false");
  linkEditorRange = null;
  editingLink = null;
  linkPopoverAnchor = null;
  if (restoreFocus && activeEditor?.isConnected) {
    activeEditor.focus({ preventScroll: true });
    if (range && activeEditor.contains(range.commonAncestorContainer)) {
      const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      savedEditorRange = range.cloneRange();
    }
  }
}

function openLinkPopover(anchor = null, focusInputs = true) {
  if (anchor) {
    const editor = anchor.closest(".cell-editor, .intro-editor");
    if (!editor || !anchor.isConnected) return;
    activeEditor = editor;
    linkEditorRange = document.createRange();
    linkEditorRange.selectNode(anchor);
    editingLink = anchor;
  } else {
    const selection = window.getSelection();
    const range = selection?.rangeCount && activeEditor?.contains(selection.anchorNode)
      ? selection.getRangeAt(0) : savedEditorRange;
    linkEditorRange = range && activeEditor?.isConnected && activeEditor.contains(range.startContainer) && activeEditor.contains(range.endContainer)
      ? range.cloneRange() : null;
    editingLink = anchorFromRange(linkEditorRange);
  }
  linkPopoverAnchor = anchor || (activeEditor?.matches(".rm-rich-editor") ? activeEditor : elements.linkButton);
  const selectedText = linkEditorRange?.toString().trim() || "";
  const selectedUrl = isPlainUrl(selectedText) ? normalizeLinkUrl(selectedText) : "";
  elements.linkPopoverTitle.textContent = editingLink ? "Изменить ссылку" : "Добавить ссылку";
  elements.linkTextInput.value = editingLink?.textContent || selectedText || "";
  elements.linkUrlInput.value = editingLink?.getAttribute("href") || selectedUrl;
  elements.showLinkUrlButton.hidden = !editingLink;
  elements.openLinkButton.hidden = !editingLink && !selectedUrl;
  elements.openLinkButton.disabled = !validLinkUrl(elements.linkUrlInput.value);
  elements.linkPopoverError.hidden = true;
  elements.linkPopover.hidden = false;
  elements.linkButton.setAttribute("aria-expanded", "true");
  positionLinkPopover();
  // A click keeps the caret available for a second click or text selection.
  if (focusInputs) requestAnimationFrame(() => {
    if (!elements.linkPopover.hidden) (elements.linkTextInput.value ? elements.linkUrlInput : elements.linkTextInput).focus();
  });
}

function linkEditContextIsCurrent() {
  return activeEditor?.isConnected && (!editingLink || (editingLink.isConnected && activeEditor.contains(editingLink))) &&
    (!linkEditorRange || (activeEditor.contains(linkEditorRange.startContainer) && activeEditor.contains(linkEditorRange.endContainer)));
}

function openLinkFromPopover() {
  if (!linkEditContextIsCurrent()) return closeLinkPopover();
  const url = validLinkUrl(elements.linkUrlInput.value);
  if (!url) return;
  if (window.QaReportNavigation.isReportLink(url)) window.QaReportNavigation.openPage(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

function applyLinkFromPopover() {
  if (!linkEditContextIsCurrent()) return closeLinkPopover();
  const url = normalizeLinkUrl(elements.linkUrlInput.value);
  const title = elements.linkTextInput.value.trim() || url;
  if (!validLinkUrl(url)) {
    elements.linkPopoverError.textContent =
      "Введите адрес, начинающийся с www., http:// или https://";
    elements.linkPopoverError.hidden = false;
    return;
  }
  elements.linkUrlInput.value = url;
  const range = linkEditorRange?.cloneRange();
  if (editingLink?.isConnected && range) range.selectNode(editingLink);
  insertHtmlAtSelection(
    `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>`,
    range,
  );
  closeLinkPopover();
  activeEditor.focus();
}

function showEditedLinkUrl() {
  if (!editingLink || !linkEditContextIsCurrent()) return closeLinkPopover();
  elements.linkTextInput.value = "";
  applyLinkFromPopover();
}

elements.linkButton.addEventListener("click", () => openLinkPopover());
elements.applyLinkButton.addEventListener("click", applyLinkFromPopover);
elements.showLinkUrlButton.addEventListener("click", showEditedLinkUrl);
elements.openLinkButton.addEventListener("click", openLinkFromPopover);
elements.closeLinkPopoverButton.addEventListener("click", () => closeLinkPopover(true));
elements.linkUrlInput.addEventListener("input", () => {
  elements.openLinkButton.disabled = !validLinkUrl(elements.linkUrlInput.value);
  elements.linkPopoverError.hidden = true;
});
[elements.linkTextInput, elements.linkUrlInput].forEach((input) => {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyLinkFromPopover();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeLinkPopover(true);
    }
  });
});
function editorLinkFromTarget(target) {
  const anchor = target?.closest?.("a[href]");
  return anchor?.closest(".cell-editor, .intro-editor") && !anchor.closest(".cell-file, .cell-image, .cell-code-block, [data-editor-ui]") ? anchor : null;
}

document.addEventListener("pointerdown", event => {
  const anchor = editorLinkFromTarget(event.target);
  pointerLinkGesture = anchor ? { anchor, x: event.clientX, y: event.clientY, moved: false } : null;
}, true);
document.addEventListener("pointermove", event => {
  if (pointerLinkGesture && Math.hypot(event.clientX - pointerLinkGesture.x, event.clientY - pointerLinkGesture.y) > 5) pointerLinkGesture.moved = true;
}, true);
document.addEventListener("pointercancel", () => { pointerLinkGesture = null; }, true);
document.addEventListener("dragstart", () => { if (pointerLinkGesture) pointerLinkGesture.moved = true; }, true);
document.addEventListener("click", event => {
  const anchor = editorLinkFromTarget(event.target);
  const dragged = pointerLinkGesture?.moved;
  pointerLinkGesture = null;
  if (!anchor) return;
  // Every editor-link click is handled here; navigation requires the open button.
  event.preventDefault();
  if (dragged || event.detail > 1 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !window.getSelection()?.isCollapsed) return;
  openLinkPopover(anchor, false);
}, true);
document.addEventListener("auxclick", event => {
  if (editorLinkFromTarget(event.target)) event.preventDefault();
}, true);
document.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k" && event.target.closest?.(".cell-editor, .intro-editor")) {
    event.preventDefault();
    activeEditor = event.target.closest(".cell-editor, .intro-editor");
    openLinkPopover();
  }
});
elements.textColorMenu.append(...window.QaReportSharedComment.createColorSwatches());
elements.textColorInput.addEventListener("pointerdown", () => {
  const selection = window.getSelection();
  if (selection?.rangeCount && activeEditor?.contains(selection.anchorNode)) {
    savedEditorRange = selection.getRangeAt(0).cloneRange();
  }
});
function closeTextColorMenu() {
  elements.textColorMenu.hidden = true;
  elements.textColorInput.setAttribute("aria-expanded", "false");
}

elements.textColorInput.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  const willOpen = elements.textColorMenu.hidden;
  elements.textColorMenu.hidden = !willOpen;
  elements.textColorInput.setAttribute("aria-expanded", String(willOpen));
});
elements.textColorMenu.addEventListener("click", (event) => {
  const swatch = event.target.closest("button[data-color]");
  if (!swatch) return;
  event.preventDefault();
  event.stopPropagation();
  const color = swatch.dataset.color;
  const range = savedEditorRange?.cloneRange();
  activeEditor?.focus();
  if (range && !range.collapsed) {
    wrapSelectionWithColor(range, color);
    activeEditor.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    showToast("Выделите текст, чтобы применить цвет");
  }
  closeTextColorMenu();
});
elements.codeButton.addEventListener("pointerdown", (event) => {
  const selection = window.getSelection();
  if (selection?.rangeCount && activeEditor?.contains(selection.anchorNode)) {
    savedEditorRange = selection.getRangeAt(0).cloneRange();
  }
  event.preventDefault();
});
elements.codeButton.addEventListener("click", insertCodeBlock);
elements.imageButton.addEventListener("pointerdown", () => {
  const selection = window.getSelection();
  if (selection?.rangeCount && activeEditor?.contains(selection.anchorNode)) {
    savedEditorRange = selection.getRangeAt(0).cloneRange();
  }
});
elements.imageButton.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  showAttachmentLimits(getLocalAttachmentLimits());
  elements.imageInput.click();
});
elements.imageInput.addEventListener("change", async () => {
  await insertAttachments(elements.imageInput.files);
  elements.imageInput.value = "";
});
document.addEventListener("paste", async (event) => {
  const pasteTarget = event.target;
  const isNativeTextControl =
    pasteTarget?.matches?.("input:not([type='file']), textarea") ||
    pasteTarget?.isContentEditable;

  if (
    isNativeTextControl &&
    !pasteTarget.closest?.(".cell-editor, .intro-editor")
  ) {
    return;
  }
  if (!elements.codeEditorModal.hidden) {
    if (event.target === elements.codeEditorTextarea) return;
    event.preventDefault();
    elements.codeEditorTextarea.focus();
    return;
  }
  if (!elements.linkPopover.hidden) {
    if (elements.linkPopover.contains(event.target)) return;
    event.preventDefault();
    const input =
      document.activeElement === elements.linkTextInput
        ? elements.linkTextInput
        : elements.linkUrlInput;
    const pastedText = event.clipboardData?.getData("text/plain") || "";
    input.focus();
    input.setRangeText(pastedText, input.selectionStart, input.selectionEnd, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  const editor = event.target.closest?.(".cell-editor, .intro-editor") || activeEditor;
  if (!editor?.matches(".cell-editor, .intro-editor")) return;
  const pastedFiles = [...(event.clipboardData?.files || [])];
  if (pastedFiles.length) {
    event.preventDefault();
    activeEditor = editor;
    await insertAttachments(pastedFiles);
    return;
  }
  const html = event.clipboardData?.getData("text/html") || "";
  const plainText = event.clipboardData?.getData("text/plain") || "";
  const fileCardHtml = extractFileCardHtml(html);
  if (fileCardHtml) {
    event.preventDefault();
    activeEditor = editor;
    const cardHtml = editor.matches(".rm-rich-editor") ? window.QaReportFile.sanitize(fileCardHtml, { localEditor: true }) : fileCardHtml;
    const selection = window.getSelection();
    const range =
      selection?.rangeCount && editor.contains(selection.anchorNode)
        ? selection.getRangeAt(0).cloneRange()
        : null;
    recordClipboardInsertion(() => insertHtmlAtSelection(cardHtml, range));
    enhanceFileControls(editor);
    return;
  }
  let snippet = parseCodeFromClipboard(html, plainText);
  if (!snippet && looksLikeCode(plainText)) {
    const code = formatCode(plainText);
    snippet = { language: detectCodeLanguage(code), code, width: "" };
  }
  const selection = window.getSelection();
  const range =
    selection?.rangeCount && editor.contains(selection.anchorNode)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  if (snippet) {
    event.preventDefault();
    activeEditor = editor;
    recordClipboardInsertion(() => insertCodeSnippet(editor, snippet, range));
    return;
  }
  if (isPlainUrl(plainText)) {
    event.preventDefault();
    activeEditor = editor;
    const url = normalizeLinkUrl(plainText);
    recordClipboardInsertion(() => insertHtmlAtSelection(
      `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`,
      range,
    ));
    return;
  }
  const textToPaste = plainText || htmlToText(html);
  if (textToPaste) {
    event.preventDefault();
    activeEditor = editor;
    const cleanHtml = /(?:https?:\/\/|www\.)[^\s]+/i.test(textToPaste)
      ? linkifyPlainText(textToPaste)
      : textToEditorHtml(textToPaste);
    recordClipboardInsertion(() => insertHtmlAtSelection(cleanHtml, range));
  }
});
document.addEventListener("beforeinput", (event) => {
  if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
    const editor = event.target.closest?.(".cell-editor, .intro-editor");
    if (!event.cancelable || !editor) return;
    event.preventDefault();
    // A browser command can refer to an old editor while a viewer has focus.
    if (!editor.contains(document.activeElement)) return;
    if (editor.matches(".rm-rich-editor")) {
      remarksUI.editorHistory(editor, event.inputType === "historyRedo");
      return;
    }
    if (event.inputType === "historyUndo") undo();
    else redo();
    return;
  }
  if (event.inputType !== "insertText" || !event.data || event.isComposing || !event.cancelable) return;
  const boundary = objectAtEditorCaret();
  if (!boundary) return;
  // Chromium otherwise relocates direct typing across a noneditable figure.
  event.preventDefault(); insertLineBesideObject(boundary.object,boundary.side,event.data);
});
document.addEventListener("compositionstart", () => {
  const boundary = objectAtEditorCaret();
  if (boundary) insertLineBesideObject(boundary.object,boundary.side);
});
document.addEventListener("focusin", (event) => {
  if (event.target.matches(".intro-editor, .cell-editor")) {
    activeEditor = event.target;
    savedEditorRange = null;
    getLocalAttachmentLimits();
  }
});
document.addEventListener("selectionchange", () => {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !activeEditor?.contains(selection.anchorNode)) return;
  savedEditorRange = selection.getRangeAt(0).cloneRange();
  const anchor = selection.anchorNode.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode.parentElement;
  const heading = anchor.closest("h2, h3");
  const format = heading && activeEditor.contains(heading) ? heading.localName : "p";
  if (elements.blockFormat.value !== format) {
    elements.blockFormat.value = format;
    syncBlockFormat();
  }
});
document.addEventListener("pointerdown", (event) => {
  const edgeObject = event.target.closest(".cell-image, .cell-code-block");
  if (edgeObject && !event.target.closest("[data-editor-ui]") && isObjectLeadingEdge(event,edgeObject)) {
    event.preventDefault(); pointerObjectGesture = null;
    focusObjectBoundary(edgeObject);
    return;
  }
  if (
    !elements.linkPopover.hidden &&
    !event.target.closest("#linkPopover, #linkButton")
  ) {
    closeLinkPopover();
  }
  if (event.target.closest(".retest-history-cell")) return;
  const codeBlock = event.target.closest(".cell-code-block");
  if (codeBlock && !event.target.closest("[data-editor-ui]")) {
    const rect = codeBlock.getBoundingClientRect();
    const onResizeHandle = rect.right - event.clientX <= 18 && rect.bottom - event.clientY <= 18;
    if (onResizeHandle) {
      startCodeResize(event, codeBlock);
      return;
    }
    pointerObjectGesture = {
      object: codeBlock,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    return;
  }
  const figure = event.target.closest(".cell-image");
  if (!figure) {
    const fileCard = event.target.closest(".cell-file");
    if (fileCard && !event.target.closest("[data-editor-ui]")) {
      pointerObjectGesture = {
        object: fileCard,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
      };
    }
    return;
  }
  const rect = figure.getBoundingClientRect();
  const onResizeHandle = rect.right - event.clientX <= 26 && rect.bottom - event.clientY <= 26;
  if (onResizeHandle) {
    startImageResize(event, figure);
    return;
  }
  if (!event.target.closest("[data-editor-ui]")) {
    pointerObjectGesture = {
      object: figure,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  }
});
document.addEventListener("pointermove", (event) => {
  if (!pointerObjectGesture || pointerObjectGesture.moved) return;
  const distance = Math.hypot(
    event.clientX - pointerObjectGesture.startX,
    event.clientY - pointerObjectGesture.startY,
  );
  if (distance > 5) {
    pointerObjectGesture.moved = true;
    suppressObjectOpenUntil.set(pointerObjectGesture.object, Date.now() + 350);
  }
});
document.addEventListener("pointerup", () => {
  if (pointerObjectGesture?.moved) {
    suppressObjectOpenUntil.set(pointerObjectGesture.object, Date.now() + 350);
  }
  pointerObjectGesture = null;
});
document.addEventListener("pointercancel", () => {
  if (pointerObjectGesture) {
    suppressObjectOpenUntil.set(pointerObjectGesture.object, Date.now() + 350);
  }
  pointerObjectGesture = null;
});
document.addEventListener("click", (event) => {
  const edgeObject = event.target.closest(".cell-image, .cell-code-block");
  if (edgeObject && !event.target.closest("[data-editor-ui]") && isObjectLeadingEdge(event,edgeObject)) {
    event.preventDefault(); focusObjectBoundary(edgeObject); return;
  }
  const codeBlock = event.target.closest(".cell-code-block");
  if (codeBlock && !event.target.closest("[data-editor-ui]")) {
    event.preventDefault();
    event.stopPropagation();
    if ((suppressObjectOpenUntil.get(codeBlock) || 0) <= Date.now()) openCodeEditor(codeBlock);
    return;
  }
  const figure = event.target.closest(".cell-image");
  if (figure && !event.target.closest("[data-editor-ui]")) {
    event.preventDefault();
    event.stopPropagation();
    if ((suppressObjectOpenUntil.get(figure) || 0) <= Date.now()) {
      openMediaViewer(figure.querySelector("img"));
    }
    return;
  }
  const fileCard = event.target.closest(".cell-file");
  if (fileCard && !event.target.closest("[data-editor-ui]")) {
    event.preventDefault();
    event.stopPropagation();
    document.querySelectorAll(".cell-file.file-selected").forEach((item) => {
      if (item !== fileCard) item.classList.remove("file-selected");
    });
    document.querySelectorAll(".cell-image.image-selected").forEach((item) => item.classList.remove("image-selected"));
    document.querySelectorAll(".cell-code-block.code-selected").forEach((item) => item.classList.remove("code-selected"));
    if (!fileCard.closest(".retest-history-cell")) fileCard.classList.add("file-selected");
    fileCard.focus({ preventScroll: true });
    if ((suppressObjectOpenUntil.get(fileCard) || 0) <= Date.now() && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) openFileViewer(fileCard);
    return;
  }
  document.querySelectorAll(".cell-image.image-selected").forEach((item) => {
    item.classList.remove("image-selected");
  });
  document.querySelectorAll(".cell-file.file-selected").forEach((item) => {
    item.classList.remove("file-selected");
  });
  document.querySelectorAll(".cell-code-block.code-selected").forEach((item) => {
    item.classList.remove("code-selected");
  });
});

// External files use the same local insertion path as clipboard attachments.
let attachmentDropTarget = null;
let attachmentDragScroll = null;
let attachmentDragScrollElement = null;

function isAttachmentFileDrag(event) {
  return !draggedCodeBlock && !draggedImageFigure && hasDragType(event, "Files");
}

function attachmentEditorFromTarget(target) {
  if (document.querySelector('.modal-backdrop:not([hidden]), #fileViewerDialog[open]')) return null;
  return target?.closest?.(".cell-editor, .intro-editor") ||
    target?.closest?.(".editor-cell")?.querySelector(".cell-editor") || null;
}

function setAttachmentDropTarget(editor) {
  const target = editor?.closest(".editor-cell") || editor;
  if (attachmentDropTarget === target) return;
  attachmentDropTarget?.classList.remove("attachment-drop-target");
  attachmentDropTarget = target;
  attachmentDropTarget?.classList.add("attachment-drop-target");
}

function stopAttachmentDragScroll() {
  if (!attachmentDragScroll) return;
  cancelAnimationFrame(attachmentDragScroll.frame);
  attachmentDragScroll = null;
}

function setAttachmentDragScrollElement(scroll) {
  if (attachmentDragScrollElement === scroll) return;
  attachmentDragScrollElement?.classList.remove("attachment-drag-active");
  attachmentDragScrollElement = scroll;
  attachmentDragScrollElement?.classList.add("attachment-drag-active");
}

function clearAttachmentFileDrag() {
  stopAttachmentDragScroll();
  setAttachmentDropTarget(null);
  setAttachmentDragScrollElement(null);
}

function attachmentDragScrollSpeed(scroll, x, y) {
  const rect = scroll.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const right = Math.min(window.innerWidth, rect.right);
  if (x < left || x > right || y < Math.max(0, rect.top) ||
      y > Math.min(window.innerHeight, rect.bottom) || right <= left) return 0;
  const edge = Math.min(64, (right - left) / 3);
  // Pixels per second, independent of display refresh rate.
  if (x < left + edge) return -240 * (1 - (x - left) / edge);
  if (x > right - edge) return 240 * (1 - (right - x) / edge);
  return 0;
}

function updateAttachmentDragScroll(scroll, event) {
  if (!scroll || !attachmentDragScrollSpeed(scroll, event.clientX, event.clientY)) {
    stopAttachmentDragScroll();
    return;
  }
  if (attachmentDragScroll?.scroll === scroll) {
    attachmentDragScroll.x = event.clientX;
    attachmentDragScroll.y = event.clientY;
    return;
  }
  stopAttachmentDragScroll();
  const state = { scroll, x: event.clientX, y: event.clientY, time: performance.now(), frame: 0 };
  attachmentDragScroll = state;
  const tick = (time) => {
    if (attachmentDragScroll !== state) return;
    const speed = scroll.isConnected && attachmentDragScrollSpeed(scroll, state.x, state.y);
    if (!speed) { stopAttachmentDragScroll(); return; }
    scroll.scrollLeft += speed * Math.min(50, Math.max(0, time - state.time)) / 1000;
    state.time = time;
    // The pointer can stay still while different cells pass beneath it.
    setAttachmentDropTarget(attachmentEditorFromTarget(document.elementFromPoint(state.x, state.y)));
    if ((speed < 0 && scroll.scrollLeft <= 0) ||
        (speed > 0 && scroll.scrollLeft >= scroll.scrollWidth - scroll.clientWidth)) {
      stopAttachmentDragScroll();
      return;
    }
    state.frame = requestAnimationFrame(tick);
  };
  state.frame = requestAnimationFrame(tick);
}

function updateAttachmentFileDrag(event) {
  if (!isAttachmentFileDrag(event)) return;
  const editor = attachmentEditorFromTarget(event.target);
  const scroll = !document.querySelector('.modal-backdrop:not([hidden]), #fileViewerDialog[open]')
    ? event.target.closest?.(".table-scroll") : null;
  setAttachmentDragScrollElement(scroll);
  setAttachmentDropTarget(editor);
  updateAttachmentDragScroll(scroll, event);
  if (editor || scroll) {
    event.preventDefault();
    event.dataTransfer.dropEffect = editor ? "copy" : "none";
  }
}
for (const type of ["dragenter", "dragover"]) {
  document.addEventListener(type, updateAttachmentFileDrag, true);
}

document.addEventListener("drop", async (event) => {
  clearAttachmentFileDrag();
  if (!isAttachmentFileDrag(event)) return;
  const editor = attachmentEditorFromTarget(event.target);
  if (!editor && !event.target.closest?.(".check-section")) return;
  event.preventDefault();
  event.stopPropagation();
  const files = [...(event.dataTransfer?.files || [])];
  if (!editor || !files.length) return;
  let range = rangeFromPoint(event.clientX, event.clientY, editor);
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  const node = range.startContainer;
  const object = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)
    ?.closest(".cell-image, .cell-file, .cell-code-block");
  if (object && editor.contains(object)) range.setStartAfter(object);
  range.collapse(true);
  activeEditor = editor;
  editor.focus({ preventScroll: true });
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  savedEditorRange = range.cloneRange();
  try {
    await insertAttachments(files);
  } catch {
    showToast("Не удалось прочитать перетаскиваемый файл. Попробуйте ещё раз.");
  }
}, true);

document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) clearAttachmentFileDrag();
}, true);
document.addEventListener("dragend", clearAttachmentFileDrag, true);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") clearAttachmentFileDrag();
}, true);
window.addEventListener("blur", clearAttachmentFileDrag);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearAttachmentFileDrag();
});

document.addEventListener("dragover", (event) => {
  if (hasDragType(event, "text/row-id")) updateRowDragAutoScroll(event);
  if (!draggedCodeBlock && !draggedImageFigure) return;
  const editor = event.target.closest?.(".cell-editor, .intro-editor");
  if (!editor) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = "move";
  document.querySelectorAll(".code-drop-target").forEach((item) => {
    if (item !== editor) item.classList.remove("code-drop-target");
  });
  editor.classList.add("code-drop-target");
});

document.addEventListener("drop", (event) => {
  if (!draggedCodeBlock && !draggedImageFigure) return;
  const editor = event.target.closest?.(".cell-editor, .intro-editor");
  if (!editor) return;
  event.preventDefault();
  event.stopPropagation();
  const range = rangeFromPoint(event.clientX, event.clientY, editor);
  if (draggedCodeBlock) {
    const sourceBlock = draggedCodeBlock;
    const sourceEditor = sourceBlock.closest(".cell-editor, .intro-editor");
    const snippet = parseCodeFromClipboard(
      event.dataTransfer.getData("text/html"),
      event.dataTransfer.getData("text/plain"),
    );
    if (!snippet) return;
    insertCodeSnippet(editor, snippet, range);
    sourceBlock.remove();
    sourceEditor?.dispatchEvent(new Event("input", { bubbles: true }));
    draggedCodeBlock = null;
  } else if (draggedImageFigure) {
    const sourceFigure = draggedImageFigure;
    const sourceEditor = sourceFigure.closest(".cell-editor, .intro-editor");
    const html = event.dataTransfer.getData("text/html");
    if (!html) return;
    activeEditor = editor;
    insertHtmlAtSelection(html, range);
    enhanceImageControls(editor);
    sourceFigure.remove();
    sourceEditor?.dispatchEvent(new Event("input", { bubbles: true }));
    draggedImageFigure = null;
  }
  editor.classList.remove("code-drop-target");
});

elements.reportMenuButton.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleHeaderDropdown(elements.reportMenuButton, elements.reportMenu);
});
elements.copyMenuButton.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleHeaderDropdown(elements.copyMenuButton, elements.copyMenu);
});
elements.reportMenu.addEventListener("click", () => closeHeaderDropdowns());
elements.copyMenu.addEventListener("click", () => closeHeaderDropdowns());
elements.previewButton.addEventListener("click", openPreview);
elements.feedbackButton.addEventListener("click", openFeedback);
elements.closeFeedbackButton.addEventListener("click", closeFeedback);
elements.cancelFeedbackButton.addEventListener("click", closeFeedback);
elements.copyButton.addEventListener("click", copyMarkup);
elements.copyVisualButton.addEventListener("click", openHtmlCopyScope);
elements.exportXlsxButton.addEventListener("click", exportChecklistXlsx);
elements.clearButton.addEventListener("click", resetDraft);
elements.importButton.addEventListener("click", () => openImport("markup"));
elements.closeImportButton.addEventListener("click", closeImport);
elements.applyImportButton.addEventListener("click", () => applyImport());
elements.closeMediaViewerButton.addEventListener("click", closeMediaViewer);
elements.closeCodeEditorButton.addEventListener("click", () => closeCodeEditor());
elements.saveCodeButton.addEventListener("click", saveCodeChanges);
elements.acceptConfirmButton.addEventListener("click", () => resolveConfirmation(true));
elements.alternativeConfirmButton.addEventListener("click", () => resolveConfirmation("alternative"));
elements.cancelConfirmButton.addEventListener("click", () => resolveConfirmation(false));
elements.closeConfirmButton.addEventListener("click", () => resolveConfirmation(false));
elements.codeEditorTextarea.addEventListener("input", () => {
  codeEditorTextViews?.update(elements.codeEditorReadable.checked, elements.codeEditorTextarea.value);
  updateCodeEditorState();
});
elements.codeEditorReadable.addEventListener("change", () => {
  if (!codeEditorTextViews) return;
  elements.codeEditorTextarea.value = codeEditorTextViews.value(elements.codeEditorReadable.checked);
  updateCodeEditorState();
});
elements.codeEditorTextarea.addEventListener("paste", event => {
  if (!elements.codeEditorReadable.checked) return;
  const source = event.clipboardData?.getData("text/plain");
  if (!source) return;
  const readable = readableCodeText(source);
  if (readable === source) return;
  event.preventDefault();
  const editor = elements.codeEditorTextarea;
  editor.setRangeText(readable, editor.selectionStart, editor.selectionEnd, "end");
  editor.dispatchEvent(new Event("input", { bubbles: true }));
});
elements.codeEditorTextarea.addEventListener("scroll", () => {
  elements.codeEditorLineNumbers.scrollTop = elements.codeEditorTextarea.scrollTop;
});
elements.codeEditorTextarea.addEventListener("keydown", (event) => {
  event.stopPropagation();
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (!elements.saveCodeButton.disabled) saveCodeChanges();
    return;
  }
  if (event.key === "Escape") {
    if (!elements.feedbackModal.hidden) {
      closeFeedback();
      return;
    }
    event.preventDefault();
    closeCodeEditor();
    return;
  }
  if (event.key === "Tab") {
    event.preventDefault();
    const start = elements.codeEditorTextarea.selectionStart;
    const end = elements.codeEditorTextarea.selectionEnd;
    elements.codeEditorTextarea.setRangeText("  ", start, end, "end");
    elements.codeEditorTextarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
});
elements.codeEditorModal.addEventListener("keydown", (event) => {
  event.stopPropagation();
  if (event.key === "Escape") {
    event.preventDefault();
    closeCodeEditor();
  }
});
document.addEventListener(
  "focusin",
  (event) => {
    if (
      elements.codeEditorModal.hidden ||
      elements.codeEditorModal.contains(event.target) ||
      (!elements.confirmModal.hidden && elements.confirmModal.contains(event.target))
    ) {
      return;
    }
    elements.codeEditorTextarea.focus();
  },
  true,
);
document.getElementById("changeImportSource").addEventListener("click", () => {
  resetImportPreview();
  (importSource === "comment" ? elements.commentImportUrl : elements.importMarkup).focus();
});
document.querySelectorAll(".import-source-tab").forEach((tab, index, tabs) => {
  tab.addEventListener("click", () => {
    if (!importBusy) selectImportSource(tab.dataset.importSource);
  });
  tab.addEventListener("keydown", event => {
    if (importBusy || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].click(); tabs[next].focus();
  });
});
elements.undoButton.addEventListener("click", undo);
elements.redoButton.addEventListener("click", redo);
elements.historyButton.addEventListener("click", openHistory);
elements.closeHistoryButton.addEventListener("click", closeHistory);
elements.historyModal.addEventListener("scroll", event => {
  if (event.target !== elements.historyList && !event.target.matches(".history-body")) return;
  const menu = document.querySelector(".history-action-menu:popover-open, .history-details-popover:popover-open");
  // A queued scroll event can arrive just after a visible trigger opens its menu.
  if (menu && Math.abs(menu.__trigger.getBoundingClientRect().top - menu.__anchorTop) >= 1) closeHistoryActionMenus();
}, true);
window.addEventListener("resize", () => closeHistoryActionMenus());
document.addEventListener("pointerdown", event => {
  for (const panel of document.querySelectorAll(".history-details-popover:popover-open")) {
    if (!panel.contains(event.target) && !panel.__trigger.contains(event.target)) panel.hidePopover();
  }
});
function refreshHistoryFilters() {
  updateHistoryResetButton();
  if (!historyLoading) flushVisibleHistoryComments().then(() => renderHistoryList({ reuseReports: true })).catch(() => {});
}

elements.historySearch.addEventListener("input", () => {
  updateHistoryResetButton();
  if (!historyLoading) renderHistoryList({ reuseReports: true, searchOnly: true }).catch(() => {});
});
elements.historyProjectFilter.addEventListener("change", () => {
  elements.historyParentFilter.value = "";
  refreshHistoryFilters();
});
elements.historyParentFilter.addEventListener("change", refreshHistoryFilters);
elements.historyReleaseFilter.addEventListener("change", refreshHistoryFilters);
elements.historyResetFilters.addEventListener("click", () => {
  elements.historySearch.value = "";
  elements.historyProjectFilter.value = "";
  elements.historyParentFilter.value = "";
  elements.historyReleaseFilter.value = "";
  document.getElementById("historyProjectFilterButton")?.focus();
  refreshHistoryFilters();
});
elements.historySort.addEventListener("change", () => {
  if (!historyLoading) flushVisibleHistoryComments().then(() => renderHistoryList({ reuseReports: true })).catch(() => {});
});
elements.historySelectionToggle.addEventListener("click", () => {
  setHistorySelectionMode(!historySelectionMode).catch(() => {});
});
elements.historySelectionExit.addEventListener("click", () => {
  setHistorySelectionMode(false).catch(() => {});
});
elements.historySelectAll.addEventListener("change", () => {
  for (const report of historyFilteredReports) {
    if (elements.historySelectAll.checked) selectedHistoryReportIds.add(report.id);
    else selectedHistoryReportIds.delete(report.id);
  }
  updateHistorySelectionUi();
});
elements.deleteSelectedHistoryButton.addEventListener("click", deleteSelectedHistoryReports);
elements.focusModeButton.addEventListener("click", () => {
  const enabled = !document.querySelector(".app-shell").classList.contains("focus-mode");
  setFocusMode(enabled);
});
elements.focusExitButton.addEventListener("click", () => setFocusMode(false));
elements.settingsButton.addEventListener("click", openJiraSettings);
elements.jiraConnections.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-jira-connection-action]");
  if (!button) return;
  button.disabled = true;
  try {
    if (button.dataset.jiraConnectionAction === "connect") await connectJira(button.dataset.instanceId);
    else await disconnectJira(button.dataset.instanceId);
  } catch (error) {
    showToast(friendlyJiraError(error), 9000);
    button.disabled = false;
  }
});
elements.closeJiraSettingsButton.addEventListener("click", closeJiraSettings);
elements.saveJiraSettingsButton.addEventListener("click", saveJiraSettings);
elements.publishButton.addEventListener("click", runTrackerPublicationAction);
document.getElementById("publishExportButton").addEventListener("click", runTrackerPublicationAction);
document.getElementById("publishScopeAction").addEventListener("click", () => publishToJira());
document.getElementById("publishAgainButton").addEventListener("click", () => publishToJira("new"));
const publicationMenuButton = document.getElementById("publicationMenuButton");
const publicationMenu = document.getElementById("publicationMenu");
publicationMenuButton.addEventListener("click", event => {
  event.stopPropagation();
  toggleHeaderDropdown(publicationMenuButton, publicationMenu);
});
publicationMenu.addEventListener("click", event => {
  const item = event.target.closest('[role="menuitem"]');
  if (!item) return;
  if (item.classList.contains("publication-parts-toggle")) {
    const parts = document.getElementById("publicationParts");
    parts.hidden = !parts.hidden;
    item.setAttribute("aria-expanded", String(!parts.hidden));
    return;
  }
  closeHeaderDropdowns();
  publicationMenuButton.focus({ preventScroll: true });
}, { capture: true });
elements.publishCancelButton.addEventListener("click", cancelPublishProgress);
document.getElementById("publishStatusSelectAll").addEventListener("change", (event) => {
  document.querySelectorAll('#publishStatusList input').forEach((input) => { input.checked = event.target.checked; });
  updatePublishScopeState();
});
elements.publishScopeSelectAll.addEventListener("change", () => {
  elements.publishScopeList.querySelectorAll("input[type='checkbox']").forEach((checkbox) => {
    checkbox.checked = elements.publishScopeSelectAll.checked;
  });
  updatePublishScopeState();
});
for (const type of ["Status", "Section"]) {
  document.getElementById(`htmlCopy${type}SelectAll`).addEventListener("change", (event) => {
    document.querySelectorAll(`#htmlCopy${type}List input`).forEach((input) => { input.checked = event.target.checked; });
    updateHtmlCopyScopeState();
  });
}
document.getElementById("closeHtmlCopyScopeButton").addEventListener("click", closeHtmlCopyScope);
document.getElementById("acceptHtmlCopyScopeButton").addEventListener("click", copyVisualReport);
for (const id of ["publishIncludeImages", "publishIncludeFiles", "publishIncludeRetest"]) {
  document.getElementById(id).addEventListener("change", updatePublishScopeState);
}
document.getElementById("publishExclusionSummary").addEventListener("click", () => publishExclusionPicker?.open());
document.getElementById("publishExclusionReset").addEventListener("click", () => {
  publishExclusionPicker?.clear();
  document.getElementById("publishExclusionSummary").focus({ preventScroll: true });
  updatePublishScopeState();
});
elements.closePublishScopeButton.addEventListener("click", () => resolvePublishScope(false));
elements.cancelPublishScopeButton.addEventListener("click", () => resolvePublishScope(false));
elements.acceptPublishScopeButton.addEventListener("click", () => resolvePublishScope(true));
document.querySelectorAll('.settings-sidebar [data-settings-section]').forEach((button) => {
  button.addEventListener("click", () => setSettingsSection(button.dataset.settingsSection));
});

elements.jiraSettingsModal.addEventListener("input", markSettingsDirty);
elements.jiraSettingsModal.addEventListener("change", markSettingsDirty);
const headerThemeToggle = document.getElementById("headerThemeToggle");
const headerThemeMenu = document.getElementById("headerThemeMenu");
function closeHeaderThemeMenu(restoreFocus = false) {
  headerThemeMenu.hidden = true;
  headerThemeToggle.setAttribute("aria-expanded", "false");
  if (restoreFocus) headerThemeToggle.focus();
}
headerThemeToggle.addEventListener("click", () => {
  if (!headerThemeMenu.hidden) return closeHeaderThemeMenu();
  closeHeaderDropdowns();
  headerThemeMenu.hidden = false;
  headerThemeToggle.setAttribute("aria-expanded", "true");
  (headerThemeMenu.querySelector('[aria-checked="true"]') || headerThemeMenu.querySelector("button")).focus();
});
headerThemeMenu.addEventListener("click", (event) => {
  const option = event.target.closest(".header-theme-option");
  if (!option) return;
  localStorage.setItem("qa-report-theme", option.dataset.theme);
  applyTheme(option.dataset.theme);
  closeHeaderThemeMenu(true);
});
headerThemeMenu.addEventListener("keydown", (event) => {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const options = [...headerThemeMenu.querySelectorAll("button")];
  const current = options.indexOf(document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
    : (Math.max(0, current) + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
  options[next].focus();
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".header-theme-selector")) closeHeaderThemeMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !headerThemeMenu.hidden) {
    event.stopImmediatePropagation();
    closeHeaderThemeMenu(true);
  }
});
elements.themeToggle.addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = document.getElementById("themeMenu");
  if (!menu) return;
  if (menu.hidden) {
    closeHeaderDropdowns();
    menu.hidden = false;
    elements.themeToggle.setAttribute("aria-expanded", "true");
    menu.querySelector("button")?.focus();
  } else {
    menu.hidden = true;
    elements.themeToggle.setAttribute("aria-expanded", "false");
  }
});

document.querySelectorAll(".theme-menu-item").forEach((item) => {
  item.addEventListener("click", () => {
    const theme = item.dataset.theme;
    localStorage.setItem("qa-report-theme", theme);
    applyTheme(theme);
    const menu = document.getElementById("themeMenu");
    menu.hidden = true;
    elements.themeToggle.setAttribute("aria-expanded", "false");
    elements.themeToggle.focus();
  });
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".header-dropdown")) closeHeaderDropdowns();
  if (!event.target.closest(".theme-selector")) {
    const themeMenu = document.getElementById("themeMenu");
    if (themeMenu && !themeMenu.hidden) {
      themeMenu.hidden = true;
      elements.themeToggle?.setAttribute("aria-expanded", "false");
    }
  }
  if (!event.target.closest(".toolbar-color-wrap") && !elements.textColorMenu.hidden) {
    closeTextColorMenu();
  }
  if (!event.target.closest(".floating-context-menu, .row-menu-button, .column-menu-button, .cell-image, .cell-file, .cell-code-block")) {
    closeFloatingMenu();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!elements.textColorMenu.hidden) {
    closeTextColorMenu();
    elements.textColorInput.focus();
    return;
  }
  const themeMenu = document.getElementById("themeMenu");
  if (themeMenu && !themeMenu.hidden) {
    themeMenu.hidden = true;
    elements.themeToggle?.setAttribute("aria-expanded", "false");
    elements.themeToggle?.focus();
    return;
  }
  const openedMenu = document.querySelector(".header-dropdown.open");
  if (!openedMenu) return;
  const trigger = openedMenu.querySelector(".header-dropdown-trigger");
  closeHeaderDropdowns();
  trigger?.focus();
});
window.addEventListener("resize", () => {
  closeHeaderDropdowns();
  closeFloatingMenu();
  if (!elements.linkPopover.hidden) positionLinkPopover();
  resizeReportTitleInput();
  scheduleStickySectionUpdate();
});
draftSyncChannel?.addEventListener("message", (event) => {
  if (event.data?.type !== "draft-updated" || event.data.storageKey !== STORAGE_KEY) return;
  handleDraftSyncMessage(event.data).catch(() => {});
});
window.addEventListener("storage", (event) => {
  if (event.key === DEFAULT_NUMBERING_KEY || event.key === null) DEFAULT_DRAFT.numberingMode = loadDefaultNumberingMode();
  if (event.key === PINNED_COLUMNS_KEY || event.key === null) {
    DEFAULT_DRAFT.pinnedColumns = loadPinnedColumns();
    // Keep an open settings form in sync with the shared browser preference.
    fillPinnedColumnsForm();
  }
  if (event.key === DRAFT_LOCATION_KEY && event.newValue) {
    try {
      handleDraftSyncMessage({ ...JSON.parse(event.newValue), type: "draft-updated", storageKey: STORAGE_KEY }).catch(() => {});
    } catch {}
    return;
  }
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  try {
    handleRemoteDraftUpdate(JSON.parse(event.newValue));
  } catch {
    // Некорректное значение storage игнорируем.
  }
});
window.addEventListener("focus", checkStoredDraftFreshness);
window.addEventListener("hashchange", () => {
  openReportFromRoute().catch(() => {});
});
window.addEventListener("blur", flushPendingDraftSave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    checkStoredDraftFreshness();
  } else {
    flushPendingDraftSave();
  }
});
window.addEventListener("scroll", (event) => {
  // Scrolling an options list does not move its anchor or change the sticky stack.
  if (event.target === reportSelect.list) return;
  if (event.target === selectionUi.Destinations || event.target === selectionUi.StatusOptions || event.target === selectionUi.FilterOptions) return;
  closeFloatingMenu();
  if (!elements.linkPopover.hidden && !elements.linkPopover.contains(event.target)) positionLinkPopover();
  scheduleStickySectionUpdate();
}, true);
document.addEventListener("keydown", (event) => {
  const focusedObject = document.activeElement;
  const editorObject = focusedObject?.matches?.(".cell-image, .cell-code-block, .cell-file") && focusedObject.closest(".cell-editor, .intro-editor");
  if (!event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (event.key === "Enter" && event.shiftKey) {
      const boundary = editorObject ? {object:focusedObject,side:"before"} : objectAtEditorCaret();
      if (boundary) {
        event.preventDefault(); insertLineBesideObject(boundary.object,boundary.side); return;
      }
    }
    if (editorObject && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault(); focusObjectBoundary(focusedObject,event.key === "ArrowLeft" ? "before" : "after"); return;
    }
  }
  if (
    (event.key === "Enter" || event.key === " ") &&
    focusedObject?.matches?.(".cell-code-block, .cell-image, .cell-file") &&
    event.target === focusedObject
  ) {
    event.preventDefault();
    if (focusedObject.matches(".cell-code-block")) openCodeEditor(focusedObject);
    else if (focusedObject.matches(".cell-image")) openMediaViewer(focusedObject.querySelector("img"));
    else openFileViewer(focusedObject);
    return;
  }
  if (event.key === "Backspace" || event.key === "Delete") {
    const selectedImage = document.querySelector(".cell-image.image-selected");
    const selectedFile = document.querySelector(".cell-file.file-selected");
    const object = selectedImage || selectedFile;
    if (object && document.activeElement === object) {
      event.preventDefault();
      const editor = object.closest(".cell-editor, .intro-editor");
      object.remove();
      editor?.dispatchEvent(new Event("input", { bubbles: true }));
      showToast(selectedFile ? "Файл удалён" : "Изображение удалено");
      return;
    }
  }
  if (event.key === "Escape") {
    if (closeHistoryActionMenus({ restoreFocus: true })) { event.preventDefault(); return; }
    if (!document.getElementById("selectionCopyOptionsModal").hidden) {
      resolveSelectionCopyOptions(false);
      return;
    }
    if (!document.getElementById("htmlCopyScopeModal").hidden) {
      closeHtmlCopyScope();
      return;
    }
    if (!elements.publishScopeModal.hidden) {
      resolvePublishScope(false);
      return;
    }
    if (!elements.confirmModal.hidden) {
      resolveConfirmation(false);
      return;
    }
    if (!elements.linkPopover.hidden) {
      closeLinkPopover(true);
      return;
    }
    if (!elements.codeEditorModal.hidden) {
      closeCodeEditor();
      return;
    }
    if (!elements.mediaViewerModal.hidden) {
      closeMediaViewer();
      return;
    }
    if (!elements.importModal.hidden) closeImport();
    if (!elements.jiraSettingsModal.hidden) closeJiraSettings();
    if (!elements.historyModal.hidden) closeHistory();
    if (document.querySelector(".app-shell").classList.contains("focus-mode")) setFocusMode(false);
  }
  // Keep logical Latin shortcuts and use the physical key for other layouts.
  const historyKey = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase()
    : event.code === "KeyZ" ? "z" : event.code === "KeyY" ? "y" : "";
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && historyKey === "z") {
    event.preventDefault();
    undo();
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    ((event.shiftKey && historyKey === "z") || historyKey === "y")
  ) {
    event.preventDefault();
    redo();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === "s") {
    event.preventDefault();
    collectDocumentFields();
    saveDraft();
    showToast("Сохранено");
  }
});
window.addEventListener("beforeunload", (event) => {
  if (codeEditorIsDirty()) {
    event.preventDefault();
    event.returnValue = "";
  }
  if (!elements.historyModal.hidden) flushVisibleHistoryComments().catch(() => {});
  flushPendingDraftSave();
});

async function publishRemarks(mode, preset, isCurrent) {
  if (publishInProgress || shareReportBusy || shareReportContext?.minimized || sharedReportPending(draft.reportId)) {
    throw new Error("Завершите текущую публикацию перед отправкой замечаний.");
  }
  const id = draft.reportId;
  clearTimeout(saveTimer);
  if (!await saveDraft() || !isCurrent() || draft.reportId !== id) throw new Error("Проверьте сохранение исходного чек-листа.");
  remarksUI.close(false);
  if (mode === "link") await openShareReport({ currentTarget: document.getElementById("publicationMenuButton") }, "", preset);
  else await publishToJira("new", preset);
}

// Only the explicit local copy and bug wizard need an editable bundle.
async function prepareRemarkBundle(ids, section, mode, isCurrent) {
  if (publishInProgress || shareReportBusy || shareReportContext?.minimized) {
    throw new Error("Завершите текущую публикацию перед созданием подборки.");
  }
  const sourceId = draft.reportId;
  clearTimeout(saveTimer);
  if (!await saveDraft() || !isCurrent() || draft.reportId !== sourceId) {
    throw new Error("Не удалось сохранить исходный чек-лист. Проверьте сохранение и повторите действие.");
  }
  const beforeContent = serializeDraft();
  const before = copyDraftValue(draft);
  const tracker = publicationTrackerTarget();
  const next = createBlankChecklist({
    issueUrl: tracker?.issueUrl || "", environment: draft.environment,
    reportTitle: tracker ? "Замечания · " + tracker.key : "Замечания",
    overallStatus: "НЕ ОК", sections: [section], remarkSource: sourceId,
    revision: 1, updatedAt: new Date().toISOString(), lastSavedBy: tabId, lastSavedClientId: reportClientId,
  });
  for (const item of before.remarks) if (ids.has(item.id)) item.bundle = next.reportId;
  await saveSelectionCopy(before, next);
  historyReportsCache = null; historyStoreRevision++;
  if (!isCurrent() || draft.reportId !== sourceId || serializeDraft() !== beforeContent) {
    throw new Error("Подборка сохранена в истории. Текущий чек-лист изменился и остаётся открытым.");
  }
  showRemarkReport(next);
  if (mode === "bug") await window.QaReportBugUI.open(section.id, section.rows[0].id, elements.sections.querySelector(".row-menu-button"));
  else showToast("Подборка сохранена в истории");
}

async function openRemarkReport(id) {
  if (publishInProgress || shareReportBusy || shareReportContext?.minimized) {
    throw new Error("Завершите текущую публикацию перед переходом.");
  }
  const reportId = draft.reportId;
  clearTimeout(saveTimer);
  if (!await saveDraft()) throw new Error("Не удалось сохранить открытый чек-лист.");
  const record = await getReportRecord(id);
  if (draft.reportId !== reportId || !record?.document) throw new Error("Не удалось открыть чек-лист из истории.");
  showRemarkReport(record.document);
}

function showRemarkReport(value) {
  remarksUI.close(false);
  if (selectionMode) setSelectionMode(false);
  reportStatusFilter = null;
  window.QaReportTags.editorScope = window.QaReportTags.scope();
  applyDraftLocally(value);
  broadcastDraftUpdate();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function revealRemarkSource(sectionId, rowId) {
  flushDraftFromDom();
  const section = draft.sections.find(s => s.id === sectionId);
  if (!section) return;
  const hidden = rowId ? !checklistRows(section).some(r => r.id === rowId) : !checklistRows(section).length;
  if (hidden) {
    reportStatusFilter = null;
    window.QaReportTags.editorScope = window.QaReportTags.scope();
  }
  if (rowId && section.collapsed) { section.collapsed = false; scheduleSave({ collect: false }); }
  renderSections();
  renderSummary();
  requestAnimationFrame(() => {
    const node = elements.sections.querySelector(rowId ? `tr[data-row-id="${CSS.escape(rowId)}"]` : `[data-section-id="${CSS.escape(sectionId)}"]`);
    if (!node) return;
    const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--section-sticky-top")) || 0;
    const bounds = (rowId ? node : node.querySelector(".section-header")).getBoundingClientRect();
    const visibleTop = top + (rowId ? 108 : 8);
    if (bounds.top < visibleTop || bounds.bottom > innerHeight - 12) {
      window.scrollBy({ top: bounds.top - Math.max(visibleTop, innerHeight * .45), behavior: "instant" });
    }
    node.querySelector(".rm-badge")?.focus({ preventScroll: true });
  });
}

function activateRemarkEditor(editor) {
  const previous = savedEditorRange?.commonAncestorContainer;
  const selection = window.getSelection();
  const range = previous?.isConnected && editor.contains(previous) ? savedEditorRange.cloneRange()
    : selection?.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)
      ? selection.getRangeAt(0).cloneRange() : null;
  editor.focus({ preventScroll: true });
  activeEditor = editor;
  const caret = range || document.createRange();
  if (!range) { caret.selectNodeContents(editor); caret.collapse(false); }
  selection.removeAllRanges();
  selection.addRange(caret);
  savedEditorRange = caret.cloneRange();
}

remarksUI = window.QaRemarksUI.init({
  report: () => draft, flush: flushDraftFromDom, tracker: publicationTrackerTarget,
  layout: scheduleStickySectionUpdate, menu: showFloatingMenu, toast: showToast, confirm: askConfirmation,
  voiceApi: dictationConnectApi, settingsChanged: markSettingsDirty,
  cancelEditorVoice: () => editorDictation.cancel(false),
  prepare: prepareRemarkBundle, publish: publishRemarks,
  cleanEditor: cleanEditorHtml, editorText: htmlToSpreadsheetText,
  enhanceEditor(editor) {
    highlightCodeBlocks(editor);
    enhanceImageControls(editor);
    enhanceFileControls(editor);
  },
  insertFiles(editor, files) {
    activateRemarkEditor(editor);
    return insertAttachments(files);
  },
  insertCode(editor) {
    activateRemarkEditor(editor);
    insertCodeBlock();
  },
  insertVoiceText(editor, text, range) {
    activateRemarkEditor(editor);
    insertHtmlAtSelection(textToEditorHtml(text), range);
  },
  openReport: openRemarkReport, jump: revealRemarkSource,
  save(items) {
    flushDraftFromDom();
    if (items.length) draft.remarks = items;
    else delete draft.remarks;
    scheduleSave({ collect: false });
  },
});

render();
getLocalAttachmentLimits();
refreshObjectStorageUi();
if (!routeChecklistPublicId() && !isNewerDraft(readDraftLocation())) updateChecklistUrl(draft.publicId);
updateHistoryButtons();
let editorReadyForPwaUpdate = false;
async function loadInitialReport() {
  if (!window.QaReportCloud.routeId() && new URL(window.location.href).searchParams.has("importToken")) {
    await handleInboundChecklistImport();
  } else {
    try {
      const sharedHandoff = Boolean(incomingRetestId || incomingSharedCopyId);
      const localSourceOpened = incomingLocalSource || !sharedHandoff ? await openReportFromRoute({ sharedHandoff }) : false;
      await checkStoredDraftFreshness();
      if (!window.QaReportCloud.routeId()) {
        if (incomingSharedCopyId) await importSharedChecklist(localSourceOpened);
        else await importCompletedRetest(localSourceOpened);
      }
    } catch (error) {
      showToast(error.message || "Не удалось открыть чек-лист.", 9000);
    }
  }
  restorePwaViewport();
  editorReadyForPwaUpdate = true;
}
void loadInitialReport();


// Release notes are presentation data, independent of report documents.
const whatsNewButton = document.getElementById("whatsNewButton");
const whatsNewModal = document.getElementById("whatsNewModal");
const whatsNewClose = document.getElementById("closeWhatsNewButton");
const RELEASE_SEEN_KEY = "qa-report-release-seen-v1";
let seenRelease = "";
try { seenRelease = localStorage.getItem(RELEASE_SEEN_KEY) || ""; } catch {}

function latestReleaseReceipt() {
  const latest = window.QaReportReleases?.[0];
  return latest ? `${latest.version}:${shortHashFromString(JSON.stringify(latest))}` : "";
}

function updateReleaseIndicator() {
  const latest = window.QaReportReleases?.[0];
  const unread = Boolean(latest && seenRelease !== latestReleaseReceipt());
  document.getElementById("whatsNewDot").hidden = !unread;
  whatsNewButton.setAttribute("aria-label", unread ? "Что нового — есть непросмотренные изменения" : "Что нового");
}

function renderReleaseNotes() {
  const content = document.getElementById("whatsNewContent");
  content.replaceChildren();
  (window.QaReportReleases || []).forEach((release, index) => {
    const container = document.createElement(index === 0 ? "article" : "details");
    container.className = "release-entry";
    const heading = document.createElement(index === 0 ? "h3" : "summary");
    const version = document.createElement("span");
    version.textContent = `Версия ${release.version}`;
    const date = document.createElement("time");
    date.dateTime = release.date;
    date.textContent = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${release.date}T00:00:00Z`));
    heading.append(version, date);
    container.append(heading);
    for (const [key, label] of [["new", "Новое"], ["improvements", "Улучшения"], ["fixes", "Исправления"]]) {
      const changes = release.changes[key] || [];
      if (!changes.length) continue;
      const title = document.createElement("h4");
      title.textContent = label;
      const list = document.createElement("ul");
      changes.forEach((change) => {
        const item = document.createElement("li");
        item.textContent = change;
        list.append(item);
      });
      container.append(title, list);
    }
    content.append(container);
  });
}

function closeWhatsNew() {
  whatsNewModal.hidden = true;
  syncBodyModalOverflow();
  whatsNewButton.focus();
}

whatsNewButton.addEventListener("click", () => {
  closeHeaderDropdowns();
  renderReleaseNotes();
  whatsNewModal.hidden = false;
  document.getElementById("whatsNewContent").scrollTop = 0;
  syncBodyModalOverflow();
  whatsNewClose.focus();
  seenRelease = latestReleaseReceipt();
  try { localStorage.setItem(RELEASE_SEEN_KEY, seenRelease); } catch {}
  updateReleaseIndicator();
});
whatsNewClose.addEventListener("click", closeWhatsNew);
whatsNewModal.addEventListener("click", (event) => {
  if (event.target === whatsNewModal) closeWhatsNew();
});
whatsNewModal.addEventListener("keydown", (event) => {
  event.stopPropagation();
  if (event.key === "Escape") { event.preventDefault(); closeWhatsNew(); }
  if (event.key === "Tab") {
    const targets = [...whatsNewModal.querySelectorAll("button, summary")];
    const first = targets[0];
    const last = targets.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
window.addEventListener("storage", (event) => {
  if (event.key === RELEASE_SEEN_KEY || event.key === null) {
    seenRelease = event.newValue || "";
    updateReleaseIndicator();
  }
});
updateReleaseIndicator();

// PWA reload is allowed only after a durable local snapshot succeeds.
const PWA_VIEWPORT_KEY = "qa-report-pwa-viewport";
let pwaPendingOperations = 0;

function pwaUpdateBlocked() {
  return publishInProgress || pwaPendingOperations || codeEditorIsDirty() ||
    document.querySelector(".modal-backdrop:not([hidden]), dialog[open]");
}

window.canAutoApplyPwaUpdate = function () {
  // Reopening a personal cloud URL can load a separate server copy.
  return editorReadyForPwaUpdate && !window.QaReportCloud.routeId() && !pwaUpdateBlocked() &&
    !importBusy && !pendingRemoteDraft && !selectionMode && !selectionCopyBusy &&
    !historyDeleting && !historyActionBusy && !bugReportWrites.size &&
    !document.querySelector("#bugReportDock:not([hidden]), #bugUploadDockList > *, #shareReportDock:not([hidden]), #dictationCancel:not([hidden]), #dictationRecovery:not([hidden])");
};

window.preparePwaUpdate = async function () {
  if (pwaUpdateBlocked()) {
    throw new Error("Завершите текущую операцию и закройте диалог перед обновлением.");
  }
  flushDraftFromDom();
  const reportId = draft.reportId;
  const editGeneration = localEditGeneration;
  clearTimeout(saveTimer);
  if (await saveDraft({ collect: false }) === false) throw new Error("Сначала разрешите конфликт версий чек-листа.");
  await saveReportSnapshot("before-update", copyDraftValue(draft));
  return () => draft.reportId === reportId && localEditGeneration === editGeneration && !hasUnsavedLocalChanges;
};

window.rememberPwaViewport = function () {
  const { pageTop, pageLeft, sections } = captureChecklistViewport();
  sessionStorage.setItem(PWA_VIEWPORT_KEY, JSON.stringify({
    reportId: draft.reportId,
    pageTop, pageLeft, sections: [...sections],
    focusMode: document.body.classList.contains("focus-mode-active"),
    statuses: reportStatusFilter && [...reportStatusFilter],
    tags: window.QaReportTags.editorScope,
  }));
};

function restorePwaViewport() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(PWA_VIEWPORT_KEY));
    sessionStorage.removeItem(PWA_VIEWPORT_KEY);
    if (saved?.reportId !== draft.reportId) return;
    if (saved.focusMode) setFocusMode(true);
    window.QaReportTags.editorScope = window.QaReportTags.scope(saved.tags);
    setReportStatusFilter(saved.statuses && new Set(saved.statuses));
    const viewport = { ...saved, sections: new Map(saved.sections) };
    const revision = renderSectionsRevision;
    restoreChecklistViewport(viewport);
    requestAnimationFrame(() => {
      if (revision === renderSectionsRevision) restoreChecklistViewport(viewport);
    });
  } catch {
    // The checklist itself is already saved in IndexedDB.
  }
}

window.canReloadPwaPage = async function () {
  const response = await fetch("/api/auth/session", {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return false;
  const { expires } = await response.json();
  return Date.parse(expires) > Date.now() + 30_000;
};




document.getElementById("addDefaultColumn").addEventListener("click", () => {
  defaultColumnsDraft.push({ id: `column-${crypto.randomUUID()}`, title: "Новый столбец" });
  renderDefaultColumnsSettings(); setSettingsSavedState(false);
  [...document.querySelectorAll("#defaultColumnsList input")].at(-1)?.focus();
});
document.getElementById("resetDefaultColumns").addEventListener("click", () => {
  defaultColumnsDraft = DEFAULT_COLUMNS.map(column => ({ ...column }));
  renderDefaultColumnsSettings(); setSettingsSavedState(false);
});

for (const input of [elements.importMarkup, elements.commentImportUrl]) {
  input.addEventListener("input", resetImportPreview);
}

// Header menus share keyboard navigation and close when focus leaves the menu.
document.querySelectorAll('.header-dropdown').forEach(dropdown => {
  const trigger = dropdown.querySelector('.header-dropdown-trigger');
  const menu = dropdown.querySelector('[role="menu"]');
  dropdown.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (menu.hidden) {
      toggleHeaderDropdown(trigger, menu);
      if (event.key === 'ArrowUp') enabledHeaderMenuItems(menu).at(-1)?.focus();
      return;
    }
    const items = enabledHeaderMenuItems(menu);
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next]?.focus();
  });
  dropdown.addEventListener('keydown', event => {
    if (event.key === 'Tab') setTimeout(() => {
      if (!dropdown.contains(document.activeElement)) closeHeaderDropdowns();
    }, 0);
  });
});

// Freeze the caret and content at recording start, independently of later focus.
function captureDictationTarget() {
  const editor = document.activeElement;
  if (!editor?.matches(".cell-editor, .intro-editor, .section-title") || editor.matches(".rm-rich-editor") || !editor.isConnected || selectionMode) return null;
  const isInput = editor.matches("input"), target = { editor, reportId: draft.reportId, value: isInput ? editor.value : editor.innerHTML };
  if (isInput) { target.start = editor.selectionStart; target.end = editor.selectionEnd; target.label = "Название раздела"; return target; }
  const selection = window.getSelection();
  if (selection?.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) target.range = selection.getRangeAt(0).cloneRange();
  else { target.range = document.createRange(); target.range.selectNodeContents(editor); target.range.collapse(false); }
  const section = draft.sections.find(item => item.id === editor.closest("[data-section-id]")?.dataset.sectionId);
  const row = editor.closest("tr[data-row-id]");
  const column = section?.columns.find(item => item.id === editor.dataset.columnId);
  target.label = editor.matches(".intro-editor") ? "Вводный текст" : `${section?.title || "Раздел"} · строка ${row?.querySelector(".row-number-input")?.value || (section?.rows.findIndex(item => item.id === row?.dataset.rowId) ?? 0) + 1} · ${column?.title || "Текст"}`;
  return target;
}
function insertDictationText(target, text) {
  const { editor } = target, isInput = editor.matches("input");
  if (!editor.isConnected || target.reportId !== draft.reportId || (isInput ? editor.value : editor.innerHTML) !== target.value) return false;
  if (!isInput && (!target.range.startContainer.isConnected || !editor.contains(target.range.startContainer) || !editor.contains(target.range.endContainer))) return false;
  const left = isInput ? editor.value.slice(0, target.start) : (() => { const range = document.createRange(); range.selectNodeContents(editor); range.setEnd(target.range.startContainer, target.range.startOffset); return range.toString(); })();
  const right = isInput ? editor.value.slice(target.end) : (() => { const range = document.createRange(); range.selectNodeContents(editor); range.setStart(target.range.endContainer, target.range.endOffset); return range.toString(); })();
  if (/[\p{L}\p{N}]$/u.test(left) && /^[\p{L}\p{N}]/u.test(text)) text = " " + text;
  if (/\S$/.test(text) && /^[\p{L}\p{N}]/u.test(right)) text += " ";
  // Commit previous typing first, so a complete dictation fragment has its own undo step.
  clearTimeout(historyTimer);
  const before = serializeDraft();
  if (before !== historyCurrent) { undoStack.push(historyCurrent); historyCurrent = before; }
  if (isInput) { editor.focus(); editor.setRangeText(text, target.start, target.end, "end"); editor.dispatchEvent(new Event("input", { bubbles:true })); }
  else { activeEditor = editor; editor.focus(); insertHtmlAtSelection(escapeHtml(text).replace(/\r?\n/g, "<br>"), target.range); }
  clearTimeout(historyTimer);
  const after = serializeDraft();
  if (after !== before) { undoStack.push(before); historyCurrent = after; redoStack = []; updateHistoryButtons(); }
  return true;
}
const editorDictation = window.QaReportDictation.init({
  api: dictationConnectApi, capture: captureDictationTarget, insert: insertDictationText,
  setup: openDictationConnectSetup, notify: showToast, beforeStart: () => remarksUI.cancelVoice(),
});

async function dictationConnectApi(path, options = {}) {
  if (options.method === "POST") {
    const { csrfToken } = await reportApi("/api/auth/csrf");
    options = { ...options, body: JSON.stringify({ ...JSON.parse(options.body || "{}"), csrfToken }) };
  }
  return reportApi(path, options);
}
function openDictationConnectSetup() { openJiraSettings(); setSettingsSection("connect"); }
async function refreshDictationConnect() {
  const output = document.getElementById("dictationConnectState");
  try {
    const value = await reportApi("/api/agent/status");
    output.textContent = value.connected ? "QA Report Connect подключён" : "QA Report Connect не подключён. Откройте приложение на компьютере.";
    if (value.connected) { document.getElementById("dictationConnectLaunch").hidden = true; document.getElementById("dictationConnectPair").hidden = true; }
    else document.getElementById("dictationConnectPair").hidden = false;
  } catch (error) { output.textContent = error.message; }
}
let dictationConnectExpiry;
document.getElementById("dictationConnectPair").addEventListener("click", async event => {
  const button = event.currentTarget, link = document.getElementById("dictationConnectLaunch"), hint = document.getElementById("dictationConnectHint");
  button.disabled = true;
  try {
    const value = await dictationConnectApi("/api/agent/pairings", { method:"POST", body:"{}" });
    const url = new URL("qareport-agent://connect"); url.searchParams.set("server", value.serverUrl); url.searchParams.set("code", value.code); url.searchParams.set("theme", document.documentElement.dataset.theme || "graphite");
    link.href = url.href; link.hidden = false; hint.textContent = "Откройте Connect и подтвердите подключение. Затем нажмите «Проверить подключение».";
    clearTimeout(dictationConnectExpiry);
    dictationConnectExpiry = setTimeout(() => { link.hidden = true; link.removeAttribute("href"); hint.textContent = "Ссылка истекла. Подключите Connect заново."; }, Math.max(0, Date.parse(value.expiresAt) - Date.now()));
  } catch (error) { hint.textContent = error.message; }
  finally { button.disabled = false; }
});
document.getElementById("dictationConnectCheck").addEventListener("click", refreshDictationConnect);

// The shared wizard uses corporate Jira directly and Connect only for AI/speech.
const bugReportWrites = new Map();
function changeBugReport(reportId, apply) {
  const previous = bugReportWrites.get(reportId) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => writeBugReport(reportId, apply));
  bugReportWrites.set(reportId, next);
  const cleanup = () => { if (bugReportWrites.get(reportId) === next) bugReportWrites.delete(reportId); };
  next.then(cleanup, cleanup); return next;
}
async function writeBugReport(reportId, apply) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (draft.reportId === reportId) {
      flushDraftFromDom(); if (apply(draft)) renderSections();
      hasUnsavedLocalChanges = true; clearTimeout(saveTimer); forceLocalDraftSave = true;
      if (!await saveDraft({ collect: false })) throw new Error("Не удалось сохранить состояние баг-репорта.");
      scheduleHistoryCommit(); return;
    }
    // A minimized wizard may finish after the user opens another checklist.
    // Patch only its source document, with the usual concurrent-write check.
    const record = await getReportRecord(reportId);
    if (draft.reportId === reportId) continue;
    if (!record?.document) throw new Error("Исходный отчёт недоступен в истории. Ссылка на баг остаётся в окне.");
    const document = clone(record.document); apply(document);
    document.revision = (Number(document.revision) || 0) + 1;
    document.updatedAt = new Date().toISOString(); document.lastSavedBy = tabId; document.lastSavedClientId = reportClientId;
    try {
      await saveReportSnapshot("bug-report-progress", document, { expectedDocument: record.document, validate: () => {
        if (draft.reportId === reportId) throw Object.assign(new Error("Исходный отчёт снова открыт"), { localImportRetryable: true });
      } });
      return;
    } catch (error) { if (!error.localImportRetryable || attempt === 2) throw error; }
  }
  throw new Error("Отчёт изменился. Повторите сохранение баг-репорта.");
}

window.QaReportBugUI.init({
  getDraft: () => draft, flush: flushDraftFromDom,
  changeReport: changeBugReport,
  reportApi: dictationConnectApi,
  jiraRequest: async (path, body, options = {}) => {
    if (path !== "/api/jira/import-attachment") return jiraRequest(path, body, options);
    const blob = await jiraRequest(path, body, { ...options, binary: true });
    const dataUrl = await window.QaReportAttachments.dataUrl(blob);
    return { file: { type: blob.type, dataBase64: dataUrl.slice(dataUrl.indexOf(",") + 1) } };
  },
  jiraSettings: () => ({}),
  bugRequest: async (path, body) => {
    const { instances } = await reportApi("/api/jira/connections");
    const reference = body.baseUrl || "";
    const connection = instances.find(item => item.connected && item.baseUrl.replace(/\/$/, "") === reference.replace(/\/$/, ""));
    if (!connection) throw new Error("Подключите выбранную Jira в настройках приложения.");
    const { csrfToken } = await reportApi("/api/auth/csrf");
    try { return await reportApi(path, { method: "POST", body: JSON.stringify({ ...body, instanceId: connection.id, csrfToken }) }); }
    catch (error) { error.fieldErrors = error.payload?.fieldErrors || {}; throw error; }
  },
  bugStatus: async () => {
    const { instances } = await reportApi("/api/jira/connections");
    const urls = instances.filter(item => item.connected).map(item => item.baseUrl);
    return { connected: Boolean(urls.length), devices: urls.length ? [{ online: true, version: "0.6.12", lastSeenAt: new Date().toISOString(), jiraBaseUrls: urls }] : [] };
  },
  modalOverflow: syncBodyModalOverflow, settingsDirty: markSettingsDirty,
});
document.getElementById("openStandaloneBugReport").addEventListener("click", () => {
  closeHeaderDropdowns(); window.QaReportBugUI.openStandalone(elements.reportMenuButton);
});

if (incomingRetestId && window.QaReportCloud.routeId()) {
  const ready = new MutationObserver(() => {
    if (document.documentElement.dataset.cloudAccess !== "granted") return;
    ready.disconnect();
    void importCompletedRetest();
  });
  ready.observe(document.documentElement, { attributes: true, attributeFilter: ["data-cloud-access"] });
}
const personalCloud = window.QaReportCloud.create({
  onStatus: () => {
    if (!elements.historyModal.hidden && !historyLoading) updateHistoryStorage();
  },
  headers: async method => {
    if (method === "GET") return {};
    return { "X-QA-CSRF-Token": await authCsrfToken() };
  },
  signIn: () => location.assign(`/login?callbackUrl=${encodeURIComponent(location.pathname)}`),
  capture: (collect = true) => { if (collect) flushDraftFromDom(); return copyDraftValue(draft); },
  record: getReportRecord, loadAttachment: reportAttachmentLoader, notify: showToast,
  blocked: () => Boolean(importBusy || reportFileBusy || pwaPendingOperations || publishInProgress),
  operation: delta => { pwaPendingOperations += delta; },
  restore: async document => {
    const next = await openPortableDocument(document);
    return next;
  },
});

window.QaReportTaskUI.init({
  getDraft: () => draft,
  apply: (info, url, releaseVersion) => {
    flushDraftFromDom();
    draft.issueUrl = url;
    draft.taskInfo = window.QaReportTaskContext.normalize(info, url);
    if (releaseVersion !== undefined) draft.releaseVersion = releaseVersion;
    render();
    scheduleSave({ collect: false });
  },
  historyRender: async () => { await flushVisibleHistoryComments(); await renderHistoryList({ reuseReports: true }); }, toast: showToast,
  createChecklist: async (info, releaseVersion) => {
    const snapshot = createBlankChecklist({ issueUrl: info.issueUrl, taskInfo: info, releaseVersion, updatedAt: new Date().toISOString() });
    const record = await saveReportSnapshot("tracker-checklist", snapshot, { uniqueTask: true });
    if (record) broadcastDraftUpdate(snapshot);
    return Boolean(record);
  },
  connections: async () => { const { instances } = await reportApi("/api/jira/connections"); return instances.filter(item => item.connected).map(item => ({ provider: "jira", baseUrl: item.baseUrl })); },
  request: async (action, target) => { const { instances } = await reportApi("/api/jira/connections");
    const connection = instances.find(item => item.connected && item.baseUrl.replace(/\/$/, "") === target.baseUrl.replace(/\/$/, ""));
    if (!connection) throw new Error("Подключите выбранную Jira в настройках приложения.");
    const { csrfToken } = await reportApi("/api/auth/csrf");
    return reportApi(`/api/jira/${action}`, { method: "POST", body: JSON.stringify({ instanceId: connection.id, issueKey: target.issueKey, projectKey: target.projectKey, releaseVersion: target.releaseVersion, csrfToken }) }); },
});
