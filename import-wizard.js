/* The import dialog edits a selection plan; the parsed source remains untouched. */
(function (root) {
  "use strict";
  const O = root.QaReportImportOptions, A = root.QaReportAttachments;
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  function icon(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg"), use = document.createElementNS(ns, "use");
    svg.classList.add("ui-icon"); svg.setAttribute("aria-hidden", "true");
    use.setAttribute("href", `#icon-${name}`); svg.append(use);
    return svg;
  }
  function plain(html) {
    const template = document.createElement("template"); template.innerHTML = html || "";
    template.content.querySelectorAll("img").forEach(img => img.replaceWith(document.createTextNode(img.dataset.fileName || img.alt || "Изображение")));
    template.content.querySelectorAll("br, p, li").forEach(node => node.append(document.createTextNode(" ")));
    return template.content.textContent.replace(/\s+/g, " ").trim();
  }
  function mount(container, source, { attachments = [], comment = false, download = true, currentMode = "section", currentDocument = { sections: [], numberingMode: currentMode }, defaultMode = "replace", onChange }) {
    let state = O.create(source);
    const hasHeaderless = source.sections.some(section => section.headerless);
    const policy = { mode: comment && download ? "download" : "reference", images: true, overrides: new Map() };
    const opened = new Set(), initialized = new Set();
    let targetDocument = JSON.parse(JSON.stringify(currentDocument));
    const destination = { mode: defaultMode, afterId: "", targetId: hasHeaderless && targetDocument.sections.length === 1 ? targetDocument.sections[0].id : "", columns: new Map() };
    const placement = () => ({ ...destination, columns: new Map(destination.columns), preserveNumbers: preserve, preserveSectionNumbers: preserveSections });
    const destinations = [["sections", "Добавить новые разделы"], ["rows", "Добавить в существующий раздел"], ["replace", "Заменить чек-лист"]];
    const selectedDocument = () => {
      const result = O.build(source, state);
      if (destination.mode !== "replace") result.intro = "";
      return result;
    };
    const sectionLabel = (section) => {
      const document = targetDocument.sections.some(item => item.id === section.id) ? targetDocument
        : { ...source, sectionNumberingMode: root.ChecklistNumbering.hasSourceSectionNumbers(source) ? "manual" : "automatic" };
      return root.ChecklistNumbering.sectionTitle(document, section);
    };
    const destinationText = () => {
      if (destination.mode === "replace") return "Содержимое текущего чек-листа будет заменено";
      if (destination.mode === "rows") {
        const index = targetDocument.sections.findIndex(s => s.id === destination.targetId);
        return index < 0 ? "Выберите раздел назначения" : `В раздел «${sectionLabel(targetDocument.sections[index], index)}» · в конец`;
      }
      if (destination.afterId === "start") return "Новые разделы · в начало чек-листа";
      const index = targetDocument.sections.findIndex(s => s.id === destination.afterId);
      return index < 0 ? "Новые разделы · в конец чек-листа" : `Новые разделы · после «${sectionLabel(targetDocument.sections[index], index)}»`;
    };
    let preserve = root.ChecklistNumbering.hasSourceNumbers(source),
      preserveSections = root.ChecklistNumbering.hasSourceSectionNumbers(source), busy = false;
    let numbers = new Map(source.sections.flatMap(section => section.rows.map((row, index) => [row.id, row.manualNumber ?? `${index + 1}.`])));
    const nameOf = (section, row) => plain(row.cells[section.columns[0]?.id]) || "Пустой пункт";
    const shortName = (section, row) => `${numbers.get(row.id)} ${nameOf(section, row)}`.trim();
    const options = [["keep", "Сохранить содержимое"], ["clear", "Оставить пустым"], ["omit", "Не импортировать"]];
    const fileOptions = [...(comment ? [["download", "Скачать в браузер"]] : []), ["reference", "Оставить ссылки на Jira"], ["omit", "Не переносить"]];
    function changed(custom = true) { if (custom) state.preset = "custom"; render(); }
    function button(text, id, action, className = "button button-ghost") {
      const node = el("button", className, text); node.type = "button"; node.dataset.focus = id;
      node.addEventListener("click", action); return node;
    }
    function check(text, id, value, action, className = "import-check") {
      const label = el("label", className), input = el("input"); input.type = "checkbox";
      input.checked = value; input.dataset.focus = id;
      input.addEventListener("change", () => action(input.checked)); label.append(input, el("span", "", text));
      return label;
    }
    function select(id, label, choices, value, action) {
      const node = el("select", "import-select"); node.dataset.focus = id; node.setAttribute("aria-label", label);
      for (const [key, text] of choices) { const option = el("option", "", text); option.value = key; node.append(option); }
      node.value = value;
      node.addEventListener("change", () => action(node.value)); return node;
    }
    function field(text, control, hint) {
      const label = el("label", "field import-setting"), copy = el("span", "import-setting-copy");
      copy.append(el("strong", "", text)); if (hint) copy.append(el("small", "", hint));
      label.append(copy, control); return label;
    }
    function settingSummary(summary, id, title, symbol, value) {
      summary.className = "share-report-setting"; summary.dataset.focus = `details-${id}`;
      summary.replaceChildren();
      if (symbol) summary.append(icon(symbol));
      summary.append(el("span", "share-report-setting-label", title));
      if (value) summary.append(el("span", "share-report-setting-value", value));
      const arrow = icon("chevron-down"); arrow.classList.add("share-report-setting-arrow"); summary.append(arrow);
    }
    function disclosure(id, title, fill, { initial = false, symbol, value } = {}) {
      if (!initialized.has(id)) { initialized.add(id); if (initial) opened.add(id); }
      const node = el("details", "import-disclosure"); node.dataset.disclosure = id;
      const summary = el("summary"); settingSummary(summary, id, title, symbol, value);
      const content = el("div", "import-disclosure-body"); node.append(summary, content);
      let filled = false;
      const populate = () => { if (!filled) { fill(content); filled = true; } };
      node.open = opened.has(id); if (node.open) populate();
      node.addEventListener("toggle", () => {
        if (!node.isConnected) return;
        if (node.open) { opened.add(id); populate(); } else opened.delete(id);
      });
      return node;
    }
    function changeHeaderlessRoles(section, role, enabled) {
      const updated = root.QaReportJiraImport.configureHeaderlessSection(section, { ...section.headerless, [role]: enabled }, attachments);
      source = { ...source, sections: source.sections.map(item => item.id === section.id ? updated : item) };
      const next = O.create(source);
      next.mapping.forEach((value, key) => { if (state.mapping.has(key)) next.mapping.set(key, state.mapping.get(key)); });
      next.columns.forEach((value, key) => { if (state.columns.has(key)) next.columns.set(key, state.columns.get(key)); });
      state = { ...state, mapping: next.mapping, columns: next.columns };
      if ([...state.mapping.values()].some(value => !value)) opened.add("mapping");
      numbers = new Map(source.sections.flatMap(item => item.rows.map((row, index) => [row.id, row.manualNumber ?? `${index + 1}.`])));
      preserve = root.ChecklistNumbering.hasSourceNumbers(source);
      destination.columns.clear();
      changed(false);
    }
    function renderHeaderless(panel) {
      if (!hasHeaderless) return;
      panel.append(el("p", "import-help", "Заголовков нет. Проверьте, есть ли номер и статус; остальные столбцы сопоставляются с разделом по порядку. Соответствие можно изменить ниже."));
      for (const section of source.sections.filter(item => item.headerless)) {
        if (source.sections.length > 1) panel.append(el("strong", "import-preview-title", section.title));
        panel.append(check("Первый столбец — номер пункта", `source-number-${section.id}`, section.headerless.numberColumn,
          value => changeHeaderlessRoles(section, "numberColumn", value)));
        panel.append(check("Последний столбец — статус", `source-status-${section.id}`, section.headerless.statusColumn,
          value => changeHeaderlessRoles(section, "statusColumn", value)));
      }
    }
    function renderDestination(block, result, plan) {
      renderHeaderless(block);
      block.append(field("Способ импорта", select("destination-mode", "Способ импорта", destinations, destination.mode, value => { destination.mode = value; changed(false); })));
      if (destination.mode === "sections") {
        block.append(field("Место вставки", select("destination-after", "Место вставки", [
          ["", "В конец чек-листа"], ["start", "В начало чек-листа"],
          ...targetDocument.sections.map((s, index) => [s.id, `После «${sectionLabel(s, index)}»`]),
        ], destination.afterId, value => { destination.afterId = value; changed(false); })));
        if (plan?.duplicateTitles.length) block.append(el("p", "import-help", "Названия уже встречаются: " + [...new Set(plan.duplicateTitles)].join(", ") + ". Будут добавлены отдельные разделы."));
      } else if (destination.mode === "rows") {
        block.append(field("Раздел назначения", select("destination-section", "Раздел назначения", [
          ["", "Выберите раздел…"], ...targetDocument.sections.map((s, index) => [s.id, sectionLabel(s, index)]),
        ], destination.targetId, value => { destination.targetId = value; destination.columns.clear(); changed(false); })));
        const target = targetDocument.sections.find(s => s.id === destination.targetId);
        if (target) {
          block.append(el("p", "import-help", hasHeaderless ? "Пункты добавятся в конец раздела. Проверьте соответствие столбцов без заголовков по примерам содержимого." : "Пункты добавятся в конец раздела. Столбцы с одинаковыми названиями сопоставляются автоматически."));
          if (plan?.newColumns.length) block.append(el("p", "import-help", `Новые столбцы: ${plan.newColumns.map(c => c.title).join(", ")}. В существующих пунктах они останутся пустыми.`));
          if (target.statusSort) block.append(el("p", "import-help", "В этом разделе включена сортировка: пункты будут показаны по статусу."));
          block.append(disclosure("destination-columns", "Настроить соответствие столбцов", body => {
            body.append(el("p", "import-help", "Каждый столбец источника переносится целиком. Выберите существующий столбец или создайте новый."));
            for (const section of result.sections) {
              if (result.sections.length > 1) body.append(el("strong", "import-preview-title", section.title || "Раздел"));
              for (const column of section.columns) {
                const mapping = plan?.mappings.find(m => m.sectionId === section.id && m.columnId === column.id);
                const autoTitle = mapping && !destination.columns.has(O.key(section.id, column.id)) ? `${mapping.title}${plan.newColumns.some(c => c.id === mapping.targetId) ? " (новый)" : ""}` : section.headerless ? "по порядку" : "по названию";
                const id = O.key(section.id, column.id);
                body.append(field(column.title, select(`destination-column-${id}`, `Куда перенести «${column.title}», ${section.title}`, [
                  ["", `Автоматически → ${autoTitle}`], ["new", "Создать новый столбец"], ...target.columns.map(c => [c.id, c.title]),
                ], destination.columns.get(id) || "", value => {
                  if (value) destination.columns.set(id, value); else destination.columns.delete(id);
                  changed(false);
                }), section.headerless ? plain(section.rows[0]?.cells[column.id]).slice(0, 140) || "Пустая ячейка" : ""));
              }
            }
          }, { initial: hasHeaderless }));
        }
      }
      block.append(el("p", destination.mode === "replace" ? "import-validation" : "import-help",
        destination.mode === "replace" ? "Разделы и данные текущего чек-листа будут заменены. Перед заменой запросим подтверждение."
          : "Текущие пункты, результаты и реквизиты отчёта сохранятся. Добавление можно отменить одним действием."));
    }
    function mappingPanel(unresolved) {
      const box = disclosure("mapping", "Сопоставление статусов", body => {
        const counts = new Map();
        for (const section of source.sections) for (const row of section.rows) {
          const raw = O.sourceStatus(row); counts.set(raw, (counts.get(raw) || 0) + 1);
        }
        body.append(el("p", "import-help", "Выбранное соответствие применяется ко всем пунктам с таким статусом в источнике."));
        for (const [raw, count] of counts) {
          const suggested = root.QaReportJiraImport.matchStatus(raw).status;
          const choices = [["", suggested ? `Выберите статус · возможно, ${suggested}` : "Выберите статус"], ...O.statuses.map(s => [s, s])];
          body.append(field(`${raw || "Без статуса"} · ${count}`, select(`mapping-${raw}`, `Статус для «${raw || "Без статуса"}»`, choices, state.mapping.get(raw), value => {
            state.mapping.set(raw, value); changed(false);
          })));
        }
      }, { initial: unresolved > 0, symbol: "settings", value: unresolved ? `Не сопоставлено: ${unresolved}` : "" });
      if (unresolved) box.classList.add("needs-mapping");
      return box;
    }
    function tagPanel() {
      const id = "tag-filter";
      const panel = root.QaReportTags.createFilter(source, state.tagFilter, value => {
        opened.add(id); state.tagFilter = value; changed(false);
      }, { display: false });
      panel.dataset.disclosure = id;
      const count = state.tagFilter.include.length + state.tagFilter.exclude.length;
      const value = count ? `Выбрано: ${count}` : !state.tagFilter.untagged ? "Только с метками" : "";
      settingSummary(panel.firstElementChild, id, "Отбор по меткам", "tag", value);
      panel.open = opened.has(id);
      panel.addEventListener("toggle", () => {
        if (!panel.isConnected) return;
        if (panel.open) opened.add(id); else opened.delete(id);
      });
      return panel;
    }
    function renderStatuses() {
      const group = el("fieldset", "share-report-options share-report-statuses import-statuses");
      const heading = el("legend", "", "Статусы из источника");
      heading.id = "importStatusHeading"; heading.tabIndex = -1;
      group.append(heading);
      const counts = new Map();
      for (const section of source.sections) for (const row of section.rows) {
        const status = O.mapped(row, state); if (status) counts.set(status, (counts.get(status) || 0) + 1);
      }
      const filters = el("div", "publish-status-list");
      for (const [status, { tone }] of root.QaReportView.statuses) {
        if (!counts.has(status)) continue;
        const choice = check(status, `status-${status}`, state.statuses.has(status), value => {
          if (value) state.statuses.add(status); else state.statuses.delete(status); changed(false);
        }, "publish-scope-option");
        choice.firstElementChild.value = status;
        const dot = el("span", "summary-color"); dot.style.backgroundColor = `var(--qa-${tone})`; dot.setAttribute("aria-hidden", "true");
        const count = el("span", "import-count", counts.get(status)); count.setAttribute("aria-label", `${counts.get(status)} ${O.itemWord(counts.get(status))}`);
        choice.insertBefore(dot, choice.lastElementChild); choice.append(count); filters.append(choice);
      }
      if (!counts.size) group.append(el("p", "import-help", "Сопоставьте статусы, чтобы выбрать пункты по результату."));
      else {
        const actions = el("div", "import-filter-shortcuts");
        if (counts.has("НЕ ОК")) actions.append(button("Только НЕ ОК", "only-failed", () => { state.statuses = new Set(["НЕ ОК"]); changed(false); }));
        actions.append(button("Все статусы", "all-statuses", () => { state.statuses = new Set(O.statuses); changed(false); }));
        group.append(filters, actions);
      }
      return group;
    }
    function renderRows(panel) {
      const eligible = source.sections.flatMap(s => s.rows).filter(row => O.eligible(row, state));
      const tools = el("div", "import-row-tools");
      tools.append(el("span", "import-help", `По фильтру: ${eligible.length}`));
      for (const [title, selected] of [["Выбрать показанные", true], ["Снять выбор", false]]) tools.append(button(title, `select-${selected}`, () => {
        for (const row of eligible) if (selected) state.selectedRows.add(row.id); else state.selectedRows.delete(row.id); changed(false);
      }));
      panel.append(tools);
      let groups = 0;
      for (const section of source.sections) {
        const rows = section.rows.filter(row => O.eligible(row, state)); if (!rows.length) continue;
        const count = rows.filter(row => state.selectedRows.has(row.id)).length;
        const card = el("section", "import-section-card"), header = el("div", "import-section-heading");
        const toggle = check(section.title || "Раздел", `section-${section.id}`, count === rows.length, value => {
          for (const row of rows) if (value) state.selectedRows.add(row.id); else state.selectedRows.delete(row.id); changed(false);
        });
        toggle.querySelector("input").indeterminate = count > 0 && count < rows.length;
        header.append(toggle, el("span", "import-count", `${count} из ${rows.length}`)); card.append(header);
        card.append(disclosure(`rows-${section.id}`, "Выбрать отдельные пункты", body => {
          for (const row of rows) {
            const label = check("", `row-${row.id}`, state.selectedRows.has(row.id), value => {
              if (value) state.selectedRows.add(row.id); else state.selectedRows.delete(row.id); changed(false);
            }, "import-row-choice");
            const copy = label.lastElementChild; copy.className = "import-row-copy";
            const text = el("span", "import-row-title", nameOf(section, row)); text.title = nameOf(section, row);
            copy.append(el("span", "import-row-number", numbers.get(row.id)), text,
              el("small", "import-row-status", O.mapped(row, state) || `${O.sourceStatus(row)} · выберите статус`));
            body.append(label);
          }
        }, { initial: groups++ === 0 })); panel.append(card);
      }
      if (!groups) panel.append(el("p", "import-empty", "Нет пунктов по выбранным фильтрам."));
    }
    function renderData(panel, result) {
      panel.append(field("Содержимое", select("content-preset", "Содержимое после импорта", [
        ["source", "Как в источнике"], ["retest", "Для повторного тестирования"],
        ...(state.preset === "custom" ? [["custom", "Свои настройки"]] : []),
      ], state.preset, value => {
        if (value === "custom") return;
        O.preset(source, state, value); preserve = root.ChecklistNumbering.hasSourceNumbers(source); changed(false);
      }), state.preset === "retest" ? "Фактический результат будет очищен, статусы — НЕ ПРОВЕРЕНО." : ""));
      const numbering = check("", "preserve-numbers", preserve, value => { preserve = value; changed(false); }, "local-import-option");
      numbering.id = "importNumberingChoice"; numbering.querySelector("input").id = "importPreserveNumbers";
      numbering.hidden = !root.ChecklistNumbering.hasSourceNumbers(source) || (destination.mode !== "replace" && targetDocument.numberingMode !== "manual");
      numbering.lastElementChild.className = "import-option-copy";
      numbering.lastElementChild.append(el("strong", "", "Сохранить исходные номера пунктов"), el("small", "", destination.mode === "replace" ? "Включится ручная нумерация. Например, пункты 3, 8 и 14 сохранят свои номера после отбора." : "Исходные номера сохранятся только у добавляемых пунктов. Снимите флажок, чтобы оставить их пустыми."));
      panel.append(numbering);
      const sectionNumbering = check("", "preserve-section-numbers", preserveSections, value => { preserveSections = value; changed(false); }, "local-import-option");
      sectionNumbering.querySelector("input").id = "importPreserveSectionNumbers";
      sectionNumbering.hidden = destination.mode === "rows" || !root.ChecklistNumbering.hasSourceSectionNumbers(source);
      sectionNumbering.lastElementChild.className = "import-option-copy";
      sectionNumbering.lastElementChild.append(el("strong", "", "Сохранить исходные номера разделов"),
        el("small", "", "Разделы сохранят свои номера в ручном режиме. Номера существующих разделов не изменятся."));
      panel.append(sectionNumbering);
      if (destination.mode !== "replace") panel.append(el("p", "import-help", targetDocument.numberingMode === "manual"
        ? "Ручная нумерация текущего чек-листа сохранится. Пункты без исходного номера получат пустой номер."
        : "Номера добавляемых пунктов рассчитываются по правилам текущего чек-листа. Итоговые номера видны в предпросмотре."));
      panel.append(field("Статусы после импорта", select("reset-statuses", "Статусы после импорта", [["keep", "Сохранить исходные"], ["reset", "Установить НЕ ПРОВЕРЕНО"]], state.resetStatuses ? "reset" : "keep", value => { state.resetStatuses = value === "reset"; changed(); }), "Фильтр пунктов всегда использует статусы из источника."));
      if (destination.mode === "replace" && plain(source.intro)) panel.append(check("Переносить описание отчёта", "keep-intro", state.keepIntro, value => { state.keepIntro = value; changed(); }));
      panel.append(el("p", "import-help", "Для каждого столбца выберите действие. «Оставить пустым» сохранит столбец для нового заполнения и уберёт его старые вложения."));
      if (state.preset === "retest" && ![...state.columns.values()].includes("clear")) panel.append(el("p", "import-help", "Столбец фактического результата не распознан. Выберите нужный столбец и действие «Оставить пустым»."));
      for (const section of source.sections) {
        const rows = result.sections.find(s => s.id === section.id)?.rows || []; if (!rows.length) continue;
        panel.append(disclosure(`data-${section.id}`, section.title || "Раздел", body => {
          for (const column of section.columns) {
            const columnKey = O.key(section.id, column.id), action = state.columns.get(columnKey), block = el("div", "import-data-column");
            block.append(field("Тип столбца", select(`type-${column.id}`, `Тип столбца «${column.title}»`, [["text", "Текст"], ["tags", "Метки"]], column.type === "tags" ? "tags" : "text", value => {
              if (column.type === "tags" && value !== "tags") for (const row of section.rows) {
                const plain = document.createElement("div"); plain.textContent = root.QaReportTags.read(row.cells[column.id]).join("\n"); row.cells[column.id] = plain.innerHTML.replace(/\n/g, "<br>");
              }
              column.type = value;
              if (value === "tags") for (const row of section.rows) row.cells[column.id] = root.QaReportTags.html(root.QaReportTags.entries(row.cells[column.id]));
              changed();
            })));
            block.append(field(column.title, select(`column-${column.id}`, `Действие для «${column.title}», ${section.title}`, options, action, value => {
              state.columns.set(columnKey, value);
              for (const row of section.rows) state.cells.delete(O.key(row.id, column.id));
              changed();
            })));
            if (action !== "omit") block.append(disclosure(`cells-${column.id}`, "Настроить по строкам", cells => {
              for (const row of rows) cells.append(field(shortName(section, section.rows.find(r => r.id === row.id)), select(`cell-${row.id}-${column.id}`, `Содержимое «${column.title}», пункт ${numbers.get(row.id)}`, [["", "Как для столбца"], ...options.slice(0, 2)], state.cells.get(O.key(row.id, column.id)) || "", value => {
                if (value) state.cells.set(O.key(row.id, column.id), value); else state.cells.delete(O.key(row.id, column.id)); changed();
              })));
            }));
            body.append(block);
          }
        }, { initial: true }));
      }
    }
    function scopeField(title, scope, part, index) {
      const key = A.scopeKey(scope, part, index);
      return field(title, select(`file-mode-${key}`, `Вложения: ${title}`, [["", "Наследовать настройку"], ...fileOptions], policy.overrides.get(key) || "", value => {
        if (value) policy.overrides.set(key, value); else policy.overrides.delete(key); changed(false);
      }));
    }
    function renderFiles(panel, entries) {
      panel.append(check("Переносить изображения", "keep-images", policy.images, value => { policy.images = value; changed(false); }, "local-import-option"));
      panel.append(el("p", "import-help", "Если выключить, изображения и ссылки на них будут исключены, в том числе из вставленной разметки. Текст ячеек останется."));
      panel.append(field("Перенос вложений", select("file-mode", "Действие для вложений", fileOptions, policy.mode, value => { policy.mode = value; policy.overrides.clear(); changed(false); }), comment ? "Скачивание сохранит файлы в браузере. Ссылки оставят их в Jira." : "При вставке разметки файлы не скачиваются. Ссылки будут работать в Jira, если файлы есть в целевой задаче."));
      if (policy.overrides.size) panel.append(button("Сбросить исключения для вложений", "reset-files", () => { policy.overrides.clear(); changed(false); }));
      panel.append(el("p", "import-help", "Ниже — вложения только из выбранных пунктов и сохранённых ячеек. Настройка строки важнее настройки столбца; настройка файла важнее обеих."));
      if (!entries.length) { panel.append(el("p", "import-empty", "В выбранных данных нет вложений.")); return; }
      const groups = new Map();
      for (const part of entries) { if (!groups.has(part.sectionId)) groups.set(part.sectionId, []); groups.get(part.sectionId).push(part); }
      for (const [sectionId, parts] of groups) panel.append(disclosure(`files-${sectionId}`, `${parts[0].sectionTitle || "Раздел"} · ${parts.reduce((n, p) => n + p.items.length, 0)} влож.`, body => {
        body.append(scopeField("Весь раздел", "section", parts[0]));
        const columns = new Map();
        for (const part of parts) { if (!columns.has(part.columnId)) columns.set(part.columnId, []); columns.get(part.columnId).push(part); }
        for (const [columnId, cells] of columns) {
          body.append(scopeField(cells[0].title, "column", cells[0]));
          body.append(disclosure(`file-column-${sectionId}-${columnId}`, "Выбрать по строкам и файлам", list => {
            for (const part of cells) {
              const section = source.sections.find(s => s.id === part.sectionId), row = section?.rows.find(r => r.id === part.rowId);
              list.append(scopeField(row ? shortName(section, row) : "Описание", "row", part));
              for (const item of part.items) {
                const field = scopeField(item.name, "file", part, item.index); field.classList.add("import-file-setting");
                if (item.kind === "image" && !policy.images) {
                  field.querySelector("select").disabled = true; field.querySelector("select").dataset.unavailable = "true";
                  field.querySelector(".import-setting-copy").append(el("small", "", "Изображения исключены"));
                } else field.querySelector(".import-setting-copy").append(el("small", "", fileOptions.find(([mode]) => mode === item.mode)?.[1] + (comment && item.missing ? " · файл недоступен" : "")));
                list.append(field);
              }
            }
          }));
        }
      }));
    }
    function renderPreview(panel, result) {
      const prepared = A.removeExcluded(result, attachments, policy);
      let resultDocument = prepared, addedIds;
      if (destination.mode === "replace") root.ChecklistNumbering.configureImport(prepared, preserve, targetDocument.numberingMode, preserveSections);
      else {
        try {
          const plan = O.planAddition(targetDocument, prepared, placement());
          resultDocument = plan.document; addedIds = new Set(plan.rowIds);
        } catch (error) { panel.append(el("p", "import-validation", error.message)); return; }
      }
      const labels = root.ChecklistNumbering.rowNumbers(resultDocument);
      panel.append(el("p", "import-help", destinationText()));
      if (destination.mode !== "replace") panel.append(el("p", "import-help", "Показаны только добавляемые пункты с итоговыми столбцами и номерами."));
      if (destination.mode === "replace" && plain(prepared.intro)) panel.append(el("p", "", plain(prepared.intro)));
      for (const section of resultDocument.sections) {
        const visibleRows = root.QaReportTable ? root.QaReportTable.visibleRows(section) : section.rows;
        const rows = addedIds ? visibleRows.filter(row => addedIds.has(row.id)) : visibleRows;
        if (!rows.length) continue;
        panel.append(el("strong", "import-preview-title", root.ChecklistNumbering.sectionTitle(resultDocument, section)));
        const scroll = el("div", "import-preview-scroll"), table = el("table", "import-result-table");
        const head = el("thead"), header = el("tr");
        for (const name of ["№", ...section.columns.map(c => c.title), "Статус"]) header.append(el("th", "", name));
        head.append(header); table.append(head);
        const body = el("tbody");
        for (const row of rows) {
          const line = el("tr"); line.append(el("td", "", labels.get(row.id)));
          for (const column of section.columns) { const cell = el("td"); if (column.type === "tags") root.QaReportTags.view(cell, root.QaReportTags.entries(row.cells[column.id]), source.tagColors); else cell.textContent = plain(row.cells[column.id]) || "—"; line.append(cell); }
          line.append(el("td", "", row.status || "Не сопоставлен")); body.append(line);
        }
        table.append(body); scroll.append(table); panel.append(scroll);
      }
      panel.append(el("p", "import-help", "Текстовый предпросмотр. Форматирование и выбранные вложения сохранятся при импорте."));
    }
    function render() {
      const active = document.activeElement?.dataset.focus, scroll = container.closest(".import-body").scrollTop;
      const summary = O.summary(source, state);
      summary.result = selectedDocument();
      let plan, placementIssue = "";
      if (destination.mode !== "replace") {
        try { plan = O.planAddition(targetDocument, summary.result, placement()); }
        catch (error) { placementIssue = error.message; }
      }
      const entries = A.entries(summary.result, attachments, policy);
      const downloads = new Set(entries.flatMap(p => p.items.filter(i => i.mode === "download").map(i => i.key))).size;
      const fileCount = entries.reduce((n, part) => n + part.items.filter(item => item.mode !== "omit").length, 0);
      container.replaceChildren();
      const composition = el("div", "share-report-composition import-composition");
      composition.append(
        disclosure("rows", "Выбрать пункты", renderRows, { symbol: "list-filter", value: `${summary.count} из ${summary.total}` }),
        mappingPanel(summary.unresolved),
        tagPanel(),
        disclosure("destination", "Куда импортировать", body => renderDestination(body, summary.result, plan), {
          initial: hasHeaderless, symbol: "arrow-right", value: destinations.find(([mode]) => mode === destination.mode)?.[1],
        }),
        disclosure("data", "Столбцы и данные", body => renderData(body, summary.result), {
          symbol: "settings", value: state.preset === "retest" ? "Для повторного тестирования" : state.preset === "custom" ? "Свои настройки" : "",
        }),
        disclosure("files", "Вложения", body => renderFiles(body, entries), {
          symbol: "paperclip", value: downloads ? `К скачиванию: ${downloads}` : fileCount ? `Выбрано: ${fileCount}` : "Без вложений",
        }),
        disclosure("preview", "Предпросмотр результата", body => renderPreview(body, summary.result), { symbol: "eye" }),
      );
      container.append(renderStatuses(), composition);
      const issue = placementIssue || (summary.unresolved ? "Сопоставьте неизвестные статусы." : !summary.count ? "Выберите хотя бы один пункт для импорта." : summary.emptyColumns ? "В каждом выбранном разделе нужен хотя бы один содержательный столбец." : "");
      setBusy(busy);
      if (active) [...container.querySelectorAll("[data-focus]")].find(node => node.dataset.focus === active)?.focus({ preventScroll: true });
      container.closest(".import-body").scrollTop = scroll;
      onChange({ ...summary, valid: !issue, issue, preserve, downloads, mode: destination.mode, destinationText: destinationText() });
    }
    function setBusy(value) {
      busy = value;
      for (const node of container.querySelectorAll("input, select, button")) node.disabled = busy || node.dataset.unavailable === "true";
      container.inert = busy;
    }
    render();
    return { getDocument: selectedDocument, getPolicy: () => policy, preserveNumbers: () => preserve, getPlacement: placement,
      refreshCurrent(document) { targetDocument = JSON.parse(JSON.stringify(document)); render(); }, setBusy };
  }
  root.QaReportImportWizard = { mount };
})(window);
