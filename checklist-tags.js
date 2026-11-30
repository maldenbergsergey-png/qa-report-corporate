(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QaReportTags = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const decode = value => String(value).replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, code) => {
    if (code[0] !== "#") return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[code.toLowerCase()] || match;
    const n = parseInt(code.slice(code[1].toLowerCase() === "x" ? 2 : 1), code[1].toLowerCase() === "x" ? 16 : 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
  });
  const name = value => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").normalize("NFC").slice(0, 160);
  const key = value => name(value).toLowerCase();
  function unique(values) {
    const seen = new Set();
    return (Array.isArray(values) ? values : []).map(name).filter(value => value && !seen.has(key(value)) && seen.add(key(value))).slice(0, 100);
  }
  // Indices match the tones in checklist-tags.css.
  const palette = [
    "Синий", "Фиолетовый", "Мятный", "Янтарный", "Малиновый", "Голубой",
    "Салатовый", "Красный", "Изумрудный", "Индиго", "Оранжевый", "Сиреневый",
    "Жёлтый", "Бирюзовый", "Зелёный", "Розовый", "Лаймовый", "Лавандовый",
  ];
  const validTone = color => Number.isInteger(color) && color >= 0 && color < palette.length;
  function normalizeColors(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries = [];
    for (const [label, color] of Object.entries(value)) {
      const normalized = key(label);
      if (normalized && validTone(color)) entries.push([normalized, color]);
    }
    return Object.fromEntries(entries);
  }
  function tone(value, colors) {
    const label = key(value);
    const color = colors?.[label];
    if (validTone(color)) return color;
    let hash = 2166136261;
    for (const char of label) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    return ((hash ^ (hash >>> 16)) >>> 0) % palette.length;
  }
  function jiraTone(value) {
    let hash = 0;
    for (const char of key(value)) hash = ((hash * 31) + char.codePointAt(0)) >>> 0;
    return hash % 6;
  }
  function read(value) {
    const html = String(value || "");
    const encoded = [...html.matchAll(/\bdata-qa-tag="([^"]*)"/g)].map(match => decode(match[1]));
    if (encoded.length) return unique(encoded);
    return unique(decode(html.replace(/<(?:br\b[^>]*|\/p|\/div)>/gi, "\n").replace(/<[^>]*>/g, "")).split(/\r?\n/));
  }
  function wiki(value) {
    return name(value).replace(/\\/g, "&#92;").replace(/([!{}\[\]|*_+\-^~])/g, "\\$1");
  }
  function html(values, colors) {
    return unique(values).map(value => `<span class="qa-tag" data-qa-tag="${escape(value)}" data-tone="${tone(value, colors)}">${escape(value)}</span>`).join("<br>");
  }
  const isColumn = column => column?.type === "tags";
  const isTitle = title => /^(метки|теги|tags|labels)$/i.test(String(title || "").trim());
  function rowNames(row) {
    return unique(Object.values(row?.cells || {}).flatMap(value => /\bdata-qa-tag=|\bclass=["'][^"']*\bqa-tag\b/.test(String(value)) ? read(value) : []));
  }
  function allNames(source) {
    const sections = Array.isArray(source) ? source : source?.sections || [];
    return unique(sections.flatMap(section => section.rows.flatMap(rowNames))).sort((a, b) => a.localeCompare(b, "ru"));
  }
  function colorsForSections(colors, sections) {
    const remaining = new Map(Object.entries(normalizeColors(colors)));
    const used = new Map();
    for (const section of sections) for (const row of section.rows) {
      if (!remaining.size) return Object.fromEntries(used);
      for (const value of rowNames(row)) {
        const label = key(value);
        if (remaining.has(label)) {
          used.set(label, remaining.get(label));
          remaining.delete(label);
        }
      }
    }
    return Object.fromEntries(used);
  }
  function scope(value = {}) {
    return { include: unique(value?.include), exclude: unique(value?.exclude), untagged: value?.untagged !== false, showTags: value?.showTags !== false };
  }
  function active(value) {
    const v = scope(value);
    return Boolean(v.include.length || v.exclude.length || !v.untagged);
  }
  function matches(row, value) {
    const v = scope(value), tags = new Set(rowNames(row).map(key));
    if (!tags.size) return v.untagged;
    return !v.exclude.some(tag => tags.has(key(tag))) && (!v.include.length || v.include.some(tag => tags.has(key(tag))));
  }
  function filter(sections, value) {
    const v = scope(value);
    return sections.map(section => ({ ...section,
      columns: section.columns.filter(column => v.showTags || !isColumn(column)),
      rows: section.rows.filter(row => matches(row, v)),
    })).filter(section => section.rows.length);
  }
  function normalizeSections(sections) {
    for (const section of sections || []) for (const column of section.columns || []) {
      if (!isColumn(column)) continue;
      for (const row of section.rows || []) row.cells[column.id] = html(read(row.cells[column.id]));
    }
    return sections;
  }
  function view(target, values, colors) {
    const container = document.createElement("div"); container.className = "qa-tags";
    for (const value of unique(values)) {
      const chip = document.createElement("span"); chip.className = "qa-tag"; chip.dataset.tone = tone(value, colors);
      chip.textContent = value; container.append(chip);
    }
    target.append(container);
    return container;
  }
  const recentKey = "qa-report-recent-tags-v1";
  function recent() {
    try { return unique(JSON.parse(localStorage.getItem(recentKey) || "[]")).slice(0, 20); } catch { return []; }
  }
  function remember(values) {
    try { localStorage.setItem(recentKey, JSON.stringify(unique([...values, ...recent()]).slice(0, 20))); } catch {}
  }
  const node = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
  function button(text, cls, action) {
    const el = node("button", cls, text); el.type = "button"; el.addEventListener("click", action); return el;
  }
  const icon = id => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.classList.add("ui-icon"); svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", `#icon-${id}`); svg.append(use); return svg;
  };
  function selectField(caption, options) {
    const label = node("label", "qa-tags-color-field");
    const select = node("select");
    select.setAttribute("aria-label", caption);
    for (const [value, title] of options) {
      const option = node("option", "", title);
      option.value = value;
      select.append(option);
    }
    const control = node("span", "qa-tags-color-select");
    control.append(select, icon("chevron-down"));
    label.append(node("span", "", caption), control);
    return { label, select };
  }
  function colorField(caption) {
    return selectField(caption, [["", "Автоматически"], ...palette.entries()]);
  }
  const selectedTone = select => select.value === "" ? null : Number(select.value);

  function picker(anchor, { values = [], getSource, change, bulk = false, close = () => {} }) {
    document.querySelectorAll(".qa-tags-picker").forEach(el => el.hidePopover());
    let selected = unique(values);
    const pendingColors = Object.create(null);
    let newLabel = "";
    const panel = node("div", "qa-tags-picker"); panel.popover = "auto"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", bulk ? "Метки выбранных пунктов" : "Метки пункта");
    const heading = node("div", "qa-tags-heading"); heading.append(node("strong", "", "Метки"), button("", "qa-tags-close", () => panel.hidePopover()));
    heading.lastChild.append(icon("x"));
    heading.lastChild.setAttribute("aria-label", "Закрыть метки");
    const search = node("input", "qa-tags-search"); search.placeholder = "Найти или создать метку"; search.maxLength = 160; search.setAttribute("aria-label", "Название метки или поиск");
    const color = colorField("Цвет новой метки");
    const chosen = node("div", "qa-tags-chosen"), list = node("div", "qa-tags-options");
    const choices = () => unique([...selected, ...allNames(getSource()), ...recent()]);
    const assignedColors = () => Object.fromEntries(selected.map(key).filter(label => Object.hasOwn(pendingColors, label)).map(label => [label, pendingColors[label]]));
    const commit = () => { remember(selected); if (!bulk) change([...selected], "set", assignedColors()); };
    function add(value, create = false) {
      if (create) pendingColors[key(value)] = selectedTone(color.select);
      selected = unique([...selected, value]); search.value = ""; commit(); paint(); search.focus();
    }
    color.select.addEventListener("change", () => {
      const chip = list.querySelector(".qa-tag-create .qa-tag");
      if (chip) chip.dataset.tone = selectedTone(color.select) ?? tone(newLabel);
    });
    function paint() {
      const colors = { ...getSource().tagColors, ...pendingColors };
      chosen.replaceChildren();
      for (const value of selected) {
        const chip = button(value + " ×", "qa-tag qa-tag-remove", () => { selected = selected.filter(item => key(item) !== key(value)); commit(); paint(); search.focus(); });
        chip.dataset.tone = tone(value, colors); chip.setAttribute("aria-label", `Снять метку «${value}»`); chosen.append(chip);
      }
      chosen.hidden = !selected.length; list.replaceChildren();
      const query = name(search.value), label = key(query), available = choices();
      const isNew = Boolean(label && !available.some(value => key(value) === label));
      color.label.hidden = !isNew;
      if (label !== newLabel) {
        newLabel = label;
        color.select.value = colors[label] ?? "";
      }
      if (isNew) {
        const create = button("", "qa-tag-option qa-tag-create", () => add(query, true));
        create.setAttribute("aria-label", `Создать метку «${query}»`);
        view(create, [query], { [label]: selectedTone(color.select) }); create.append(node("span", "qa-tag-create-action", "Создать"));
        list.append(create);
      }
      for (const value of available.filter(value => key(value).includes(key(query)))) {
        const alreadySelected = selected.some(item => key(item) === key(value));
        if (alreadySelected && !query) continue;
        if (alreadySelected) {
          const option = node("div", "qa-tag-option qa-tag-selected"); option.setAttribute("role", "status");
          view(option, [value], colors); option.append(node("span", "qa-tag-create-action", "Уже добавлена")); list.append(option);
        } else {
          const option = button("", "qa-tag-option", () => add(value)); view(option, [value], colors); list.append(option);
        }
      }
      const createOption = list.querySelector(".qa-tag-create"); if (createOption) list.append(createOption);
      list.hidden = !list.children.length;
    }
    search.addEventListener("input", paint);
    search.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && name(search.value)) {
        event.preventDefault();
        const query = name(search.value), available = choices();
        const exact = available.find(value => key(value) === key(query));
        const existing = exact || available.find(value => key(value).includes(key(query)) && !selected.some(item => key(item) === key(value))) || available.find(value => key(value).includes(key(query)));
        if (existing && selected.some(value => key(value) === key(existing))) { paint(); return; }
        add(existing || query, !existing);
      }
    });
    panel.append(heading, search, chosen, color.label, list);
    if (bulk) {
      const actions = node("div", "qa-tags-actions");
      actions.append(button("Снять метки", "button button-secondary", () => { if (selected.length) { change(selected, "remove"); panel.hidePopover(); } }),
        button("Добавить метки", "button button-primary", () => { if (selected.length) { remember(selected); change(selected, "add", assignedColors()); panel.hidePopover(); } }));
      panel.append(actions);
    }
    document.body.append(panel); paint();
    const rect = anchor.getBoundingClientRect();
    panel.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - Math.min(320, innerWidth - 24) - 12))}px`;
    const position = () => {
      panel.style.top = `${Math.max(12, Math.min(rect.bottom + 6, innerHeight - panel.offsetHeight - 12))}px`;
    };
    const observer = new ResizeObserver(position);
    panel.addEventListener("toggle", event => {
      if (event.newState !== "closed") return;
      observer.disconnect();
      panel.remove();
      close();
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
    });
    panel.showPopover();
    position();
    observer.observe(panel);
    search.focus();
    return panel;
  }
  function cell(value, getSource, change, closed) {
    let values = read(value);
    const control = button("", "qa-tags-cell", () => picker(control, { values, getSource, change(next, action, colors) { values = next; change(next, colors); paint(); }, close: closed }));
    control.setAttribute("aria-label", "Изменить метки пункта"); control.setAttribute("aria-haspopup", "dialog");
    function paint() {
      control.replaceChildren();
      if (values.length) view(control, values, getSource().tagColors);
      else control.append(node("span", "qa-tags-placeholder", "+ Добавить метки"));
    }
    paint(); return control;
  }
  function createFilter(source, initial, changed, { display = true, title = "Метки", compact = false, tagColumnCoverage, changeColor, onLayout } = {}) {
    if (compact) {
      const details = node("details", "qa-tags-filter qa-tags-filter-editor");
      const summary = node("summary", "", title);
      details.append(summary, createPublicationFilter(source, initial, changed, { editor: true, tagColumnCoverage, changeColor, onLayout }));
      return details;
    }
    let current = scope(initial);
    const details = node("details", "qa-tags-filter"), summary = node("summary", ""), body = node("div", "qa-tags-filter-body");
    const choices = unique([...allNames(source), ...current.include, ...current.exclude]);
    details.append(summary, body);
    const refreshSummary = () => { const count = current.include.length + current.exclude.length; summary.textContent = title + (count ? ` · ${count}` : " · все"); details.classList.toggle("qa-tags-filter-active", active(current)); };
    const emit = () => { refreshSummary(); changed(scope(current)); };
    body.append(node("p", "qa-tags-hint", "Включить — любая выбранная метка. Исключить — убрать весь пункт; исключение важнее включения."));
    const list = node("div", "qa-tags-filter-list");
    for (const value of choices) {
      const row = node("div", "qa-tags-filter-row"); view(row, [value], source?.tagColors);
      const modes = node("div", "qa-tags-modes"); modes.setAttribute("role", "group"); modes.setAttribute("aria-label", `Отбор по метке «${value}»`);
      const paintModes = () => { for (const control of modes.children) control.setAttribute("aria-pressed", String(control.dataset.mode === (current.exclude.some(x => key(x) === key(value)) ? "exclude" : current.include.some(x => key(x) === key(value)) ? "include" : "all"))); };
      for (const [mode, caption] of [["all", "Все"], ["include", "Включить"], ["exclude", "Исключить"]]) {
        const control = button(caption, "", () => {
          const hadIncludes = current.include.length > 0;
          current.include = current.include.filter(x => key(x) !== key(value)); current.exclude = current.exclude.filter(x => key(x) !== key(value));
          if (mode !== "all") current[mode].push(value);
          if (!hadIncludes && current.include.length) { current.untagged = false; untagged.checked = false; }
          paintModes(); emit();
        });
        control.dataset.mode = mode; control.dataset.focus = `tag-${key(value)}-${mode}`; control.setAttribute("aria-label", `${caption}: ${value}`); modes.append(control);
      }
      paintModes(); row.append(modes); list.append(row);
    }
    body.append(list);
    if (!choices.length) body.append(node("p", "qa-tags-hint", "В источнике пока нет меток. Их можно добавить в столбце «Метки»."));
    function check(caption, field) {
      const label = node("label", "qa-tags-check"), input = node("input"); input.type = "checkbox"; input.checked = current[field]; input.dataset.focus = `tags-${field}`;
      input.addEventListener("change", () => { current[field] = input.checked; emit(); }); label.append(input, node("span", "", caption)); body.append(label); return input;
    }
    const untagged = check("Включать пункты без меток", "untagged");
    if (display) check("Показывать столбец меток", "showTags");
    body.append(button("Сбросить отбор", "qa-tags-reset", () => {
      current = scope({ showTags: current.showTags });
      const replacement = createFilter(source, current, changed, { display, title }); replacement.open = true; details.replaceWith(replacement); changed(scope(current));
    }));
    refreshSummary(); return details;
  }
  // Publication controls expose both sets without making users cycle through states.
  function createPublicationFilter(source, initial, changed, { editor = false, tagColumnCoverage = () => "all", changeColor, onLayout } = {}) {
    let current = scope(initial), mode = "include";
    let colors = source?.tagColors;
    const choices = unique([...allNames(source), ...current.include, ...current.exclude]);
    const root = node("section", "qa-tags-publication"); root.setAttribute("aria-label", "Отбор пунктов по меткам");
    const heading = node("div", "qa-tags-publication-heading"), title = node("h3", "", editor ? "Метки" : "Метки пунктов");
    const reset = button("Сбросить", "qa-tags-reset", () => { current = scope({ showTags: current.showTags }); emit(); });
    heading.append(icon("tag"), title, reset); root.append(heading);
    if (editor) {
      const close = button("", "qa-tags-editor-close", () => { root.closest("details").open = false; });
      close.setAttribute("aria-label", "Закрыть фильтр меток"); close.append(icon("x")); heading.append(close);
    }
    const modes = node("div", "qa-tags-publication-modes"); modes.setAttribute("role", "group"); modes.setAttribute("aria-label", "Действие с выбранными метками");
    const modeButtons = new Map();
    for (const [value, caption] of [["include", "Включить"], ["exclude", "Исключить"]]) {
      const control = button("", "", () => { mode = value; paint(); }); control.setAttribute("aria-label", `${editor ? value === "include" ? "Показать" : "Скрыть" : caption} метки`);
      const count = node("span", "qa-tags-mode-count"); control.append(node("span", "", editor ? value === "include" ? "Показать" : "Скрыть" : caption), count); modes.append(control); modeButtons.set(value, { control, count });
    }
    const modeRow = editor ? node("div", "qa-tags-editor-mode-row") : root;
    if (editor) { modeRow.append(modes, reset); root.append(modeRow); }
    else root.append(modes);
    const hint = node("p", "qa-tags-hint"); root.append(hint);
    const search = node("input", "qa-tags-search qa-tags-publication-search"); search.placeholder = "Найти метку"; search.setAttribute("aria-label", editor ? "Найти метку" : "Найти метку для публикации");
    search.hidden = choices.length <= 8; search.addEventListener("input", paint); root.append(search);
    const list = node("div", "qa-tags-publication-choices"); list.setAttribute("role", "group"); root.append(list);
    const controls = new Map();
    for (const value of choices) {
      const control = button("", "qa-tag qa-tag-choice", () => {
        const hadIncludes = current.include.length > 0, selected = current[mode].some(item => key(item) === key(value));
        current.include = current.include.filter(item => key(item) !== key(value));
        current.exclude = current.exclude.filter(item => key(item) !== key(value));
        if (!selected) current[mode].push(value);
        if (!hadIncludes && current.include.length) current.untagged = false;
        emit();
      });
      const marker = icon("check"); marker.classList.add("qa-tag-choice-mark");
      control.append(node("span", "", value), marker); list.append(control); controls.set(value, { control, marker });
    }
    const empty = node("p", "qa-tags-hint"); root.append(empty);
    const options = node("div", "qa-tags-publication-options"); root.append(options);
    function check(caption, field) {
      const label = node("label", "qa-tags-check"), input = node("input"); input.type = "checkbox";
      input.addEventListener("change", () => { current[field] = input.checked; emit(field); }); label.append(input, node("span", "", caption)); options.append(label); return input;
    }
    const untagged = check(editor ? "Без меток" : "Включать пункты без меток", "untagged"), showTags = check(editor ? "Столбец меток" : "Показывать метки получателю", "showTags");
    if (changeColor && choices.length) {
      const settings = node("details", "qa-tags-color-settings");
      const tag = selectField("Метка", choices.map(value => [value, value]));
      const color = colorField("Цвет метки");
      const updateColor = () => { color.select.value = colors?.[key(tag.select.value)] ?? ""; };
      tag.select.addEventListener("change", updateColor);
      color.select.addEventListener("change", () => {
        colors = changeColor(tag.select.value, selectedTone(color.select));
        paint();
      });
      settings.addEventListener("toggle", onLayout);
      settings.append(node("summary", "", "Цвета меток"), tag.label, color.label);
      root.append(settings);
      updateColor();
    }
    function paint() {
      for (const [value, { control, count }] of modeButtons) {
        control.setAttribute("aria-pressed", String(mode === value)); count.textContent = current[value].length || ""; count.hidden = !current[value].length;
      }
      hint.textContent = mode === "include" ? "Выберите любые метки. Без выбора — все метки." : "Пункты с выбранными метками будут исключены целиком.";
      list.setAttribute("aria-label", mode === "include" ? "Метки для включения" : "Метки для исключения");
      let visible = 0;
      for (const [value, { control, marker }] of controls) {
        control.dataset.tone = tone(value, colors);
        const selection = current.exclude.some(item => key(item) === key(value)) ? "exclude" : current.include.some(item => key(item) === key(value)) ? "include" : "none";
        control.dataset.selection = selection; control.setAttribute("aria-pressed", String(selection === mode));
        control.setAttribute("aria-label", `${editor ? mode === "include" ? "Показать" : "Скрыть" : mode === "include" ? "Включить" : "Исключить"}: ${value}`);
        control.title = editor ? selection === "exclude" ? "Пункты с этой меткой скрыты" : selection === "include" ? "Показаны пункты с этой меткой" : "Без ограничения" : selection === "exclude" ? "Исключена из публикации" : selection === "include" ? "Включена в публикацию" : "Без ограничения";
        marker.toggleAttribute("hidden", selection === "none"); marker.querySelector("use").setAttribute("href", `#icon-${selection === "exclude" ? "x" : "check"}`);
        control.hidden = !key(value).includes(key(search.value)); if (!control.hidden) visible++;
      }
      empty.hidden = visible > 0; empty.textContent = choices.length ? "Метки не найдены" : "В чек-листе пока нет меток.";
      const coverage = tagColumnCoverage();
      untagged.checked = current.untagged;
      showTags.checked = current.showTags && coverage === "all";
      showTags.indeterminate = current.showTags && coverage === "some";
      reset.disabled = !active(current);
      if (editor) {
        modes.hidden = !choices.length; hint.hidden = true;
        untagged.closest("label").hidden = !choices.length && current.untagged;
        modeRow.hidden = !choices.length && !active(current); list.hidden = !choices.length;
        if (!choices.length) {
          empty.classList.add("qa-tags-editor-empty");
          empty.replaceChildren(node("strong", "", "Меток пока нет"), node("span", "", "Добавьте их через меню пункта."));
        }
      }
    }
    function emit(field) { changed(scope(current), field); paint(); }
    const priority = node("p", "qa-tags-hint qa-tags-priority", "Исключение имеет приоритет, если у пункта несколько меток."); root.append(priority); priority.hidden = editor;
    paint(); return root;
  }
  return { name, key, unique, tone, normalizeColors, colorsForSections, jiraTone, read, wiki, html, isColumn, isTitle, rowNames, allNames, scope, active, matches, filter, normalizeSections, view, cell, picker, createFilter, createPublicationFilter, editorScope: scope() };
});
