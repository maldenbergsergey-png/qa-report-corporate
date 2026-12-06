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
  const hexColor = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : null;
  const validColor = value => hexColor(value) ?? (validTone(value) ? value : null);
  const validId = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
  const referencePrefix = "\u0000";
  const hues = [220, 280, 160, 40, 320, 200, 100, 0, 140, 240, 20, 300, 60, 180, 120, 340, 80, 260];

  function normalizeColors(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries = [];
    for (const [label, color] of Object.entries(value)) {
      const normalized = key(label);
      if (normalized && validColor(color) !== null) entries.push([normalized, validColor(color)]);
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
  function normalizeEntry(value) {
    const label = name(typeof value === "string" ? value : value?.name);
    if (!label) return null;
    return { name: label, id: validId(value?.id) ? value.id : null, color: validColor(value?.color) };
  }
  const entryKey = entry => entry.id ? referencePrefix + entry.id : key(entry.name);
  const filterValue = entry => entry.id ? entryKey(entry) : entry.name;
  const filterKey = value => value.startsWith(referencePrefix) ? value : key(value);
  function uniqueEntries(values) {
    const seen = new Set();
    return values.map(normalizeEntry).filter(entry => entry && !seen.has(entryKey(entry)) && seen.add(entryKey(entry)));
  }
  function normalizeLibrary(values) {
    const seen = new Set();
    return uniqueEntries(Array.isArray(values) ? values : []).filter(entry => entry.id &&
      !seen.has(key(entry.name)) && seen.add(key(entry.name)));
  }
  function entries(value) {
    const markup = String(value || "");
    const chips = [...markup.matchAll(/<span\b([^>]*)>([^<]*)<\/span>/gi)].flatMap(([, attrs, label]) => {
      const classes = /\bclass="([^"]*)"/.exec(attrs)?.[1].split(/\s+/) || [];
      const encoded = /\bdata-qa-tag="([^"]*)"/.exec(attrs)?.[1];
      if (!classes.includes("qa-tag") && encoded === undefined) return [];
      const id = classes.find(item => item.startsWith("qa-tag-ref-"))?.slice(11);
      const color = classes.find(item => item.startsWith("qa-tag-color-"))?.slice(13);
      return [{ name: decode(encoded ?? label), id, color: color ? (color.length === 6 ? "#" + color : Number(color)) : null }];
    });
    if (chips.length) return uniqueEntries(chips).slice(0, 100);
    return uniqueEntries(decode(markup.replace(/<(?:br\b[^>]*|\/p|\/div)>/gi, "\n").replace(/<[^>]*>/g, "")).split(/\r?\n/)).slice(0, 100);
  }
  const read = value => entries(value).map(entry => entry.name);
  function wiki(value) {
    return name(value).replace(/\\/g, "&#92;").replace(/([!{}\[\]|*_+\-^~])/g, "\\$1");
  }
  function entryColor(entry, colors) {
    return entry.color ?? validColor(colors?.[key(entry.name)]) ?? tone(entry.name);
  }
  function html(values, colors) {
    return uniqueEntries(values).slice(0, 100).map(entry => {
      const color = entryColor(entry, colors);
      // Portable sanitizers retain class and text. These classes carry validated tag metadata.
      const classes = ["qa-tag", entry.id && `qa-tag-ref-${entry.id}`,
        entry.color !== null && `qa-tag-color-${String(entry.color).replace("#", "")}`].filter(Boolean).join(" ");
      const hex = hexColor(color);
      return `<span class="${classes}" data-qa-tag="${escape(entry.name)}" data-tone="${hex ? tone(entry.name) : color}"${hex ? ` data-custom-color style="--tag-color:${hex}"` : ""}>${escape(entry.name)}</span>`;
    }).join("<br>");
  }
  const isColumn = column => column?.type === "tags";
  const isTitle = title => /^(метки|теги|tags|labels)$/i.test(String(title || "").trim());
  function rowEntries(row) {
    return uniqueEntries(Object.values(row?.cells || {}).flatMap(value =>
      /\bdata-qa-tag=|\bclass=["'][^"']*\bqa-tag\b/.test(String(value)) ? entries(value) : []));
  }
  const rowNames = row => unique(rowEntries(row).map(entry => entry.name));
  function allEntries(source) {
    const sections = Array.isArray(source) ? source : source?.sections || [];
    return uniqueEntries(sections.flatMap(section => section.rows.flatMap(rowEntries))).sort((a, b) => a.name.localeCompare(b.name, "ru"));
  }
  const allNames = source => unique(allEntries(source).map(entry => entry.name));
  function editEntries(sections, edit) {
    let changed = false;
    for (const section of sections) {
      for (const column of section.columns.filter(isColumn)) {
        for (const row of section.rows) {
          const before = entries(row.cells[column.id]);
          const after = before.map(edit).filter(Boolean);
          if (before.length === after.length && before.every((entry, index) => entry === after[index])) continue;
          row.cells[column.id] = html(after);
          changed = true;
        }
      }
    }
    return changed;
  }
  function refreshLibraryEntries(sections, library) {
    if (!library.length) return false;
    const byId = new Map(library.map(entry => [entry.id, entry]));
    return editEntries(sections, entry => {
      const current = byId.get(entry.id);
      return current && (current.name !== entry.name || current.color !== entry.color) ? current : entry;
    });
  }
  function filterValues(values) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    return values.filter(value => typeof value === "string").map(value =>
      value.startsWith(referencePrefix) && validId(value.slice(1)) ? value : name(value))
      .filter(value => value && !seen.has(filterKey(value)) && seen.add(filterKey(value))).slice(0, 100);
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
    return { include: filterValues(value?.include), exclude: filterValues(value?.exclude), untagged: value?.untagged !== false, showTags: value?.showTags !== false };
  }
  function active(value) {
    const v = scope(value);
    return Boolean(v.include.length || v.exclude.length || !v.untagged);
  }
  function matches(row, value) {
    const v = scope(value);
    if (!v.include.length && !v.exclude.length && v.untagged) return true;
    const tags = new Set(rowEntries(row).map(entryKey));
    if (!tags.size) return v.untagged;
    return !v.exclude.some(tag => tags.has(filterKey(tag))) && (!v.include.length || v.include.some(tag => tags.has(filterKey(tag))));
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
      for (const row of section.rows || []) row.cells[column.id] = html(entries(row.cells[column.id]));
    }
    return sections;
  }
  function paintChip(chip, entry, colors) {
    const color = entryColor(entry, colors);
    const hex = hexColor(color);
    chip.dataset.tone = hex ? tone(entry.name) : color;
    chip.toggleAttribute("data-custom-color", Boolean(hex));
    if (hex) chip.style.setProperty("--tag-color", hex);
    else chip.style.removeProperty("--tag-color");
  }
  function tagChip(entry, colors) {
    const chip = node("span", "qa-tag", entry.name);
    paintChip(chip, entry, colors);
    return chip;
  }
  function view(target, values, colors) {
    const container = node("div", "qa-tags");
    for (const entry of uniqueEntries(values)) container.append(tagChip(entry, colors));
    target.append(container);
    return container;
  }
  const node = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
  function button(text, cls, action) {
    const el = node("button", cls, text); el.type = "button"; el.addEventListener("click", action); return el;
  }
  const icon = id => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.classList.add("ui-icon"); svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", `#icon-${id}`); svg.append(use); return svg;
  };
  function iconButton(symbol, label, action) {
    const control = button("", "qa-tags-icon", action);
    control.append(icon(symbol));
    control.title = label;
    control.setAttribute("aria-label", label);
    return control;
  }
  function colorValues(color) {
    const hex = hexColor(color);
    if (!hex) return [hues[color] ?? 220, 68, 93];
    const [red, green, blue] = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255);
    const high = Math.max(red, green, blue), low = Math.min(red, green, blue), delta = high - low;
    let hue = 0;
    if (delta) {
      if (high === red) hue = (green - blue) / delta;
      else if (high === green) hue = 2 + (blue - red) / delta;
      else hue = 4 + (red - green) / delta;
    }
    return [(60 * hue + 360) % 360, high ? 100 * delta / high : 0, high * 100];
  }
  function colorHex(hue, saturation, brightness) {
    const value = brightness / 100, chroma = value * saturation / 100;
    const channel = n => {
      const k = (n + hue / 60) % 6;
      return Math.round(255 * (value - chroma * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, "0");
    };
    return ("#" + channel(5) + channel(3) + channel(1)).toUpperCase();
  }
  function colorEditor(entry, color, changed, { showPreview = true } = {}) {
    let [hue, saturation, brightness] = colorValues(color);
    const editor = node("div", "qa-tag-color-editor");
    const spectrum = node("div", "qa-tag-spectrum");
    const plane = node("div", "qa-tag-color-plane");
    plane.tabIndex = 0;
    plane.setAttribute("role", "group");
    plane.setAttribute("aria-label", "Насыщенность и яркость. Используйте стрелки или введите код цвета");
    const marker = node("span", "qa-tag-color-marker");
    marker.setAttribute("aria-hidden", "true");
    plane.append(marker);
    const slider = node("input", "qa-tag-hue");
    slider.type = "range"; slider.min = "0"; slider.max = "360"; slider.step = "1";
    slider.setAttribute("aria-label", "Оттенок");
    spectrum.append(plane, slider);
    const details = node("div", "qa-tag-color-details");
    const preview = showPreview ? tagChip(entry) : null;
    const code = node("input", "qa-tag-color-code");
    code.maxLength = 7; code.spellcheck = false;
    code.setAttribute("aria-label", "Код цвета");
    if (preview) details.append(preview);
    details.append(code);
    editor.append(spectrum, details);
    const clamp = value => Math.max(0, Math.min(100, value));
    function paint(writeCode = true) {
      const hex = colorHex(hue, saturation, brightness);
      plane.style.setProperty("--picker-hue", String(hue));
      marker.style.left = `${saturation}%`;
      marker.style.top = `${100 - brightness}%`;
      slider.value = String(Math.round(hue));
      if (writeCode) {
        code.value = hex;
        code.removeAttribute("aria-invalid");
      }
      if (preview) paintChip(preview, { ...entry, color: hex });
      return hex;
    }
    const update = () => { changed(paint()); };
    function point(event) {
      const bounds = plane.getBoundingClientRect();
      saturation = clamp((event.clientX - bounds.left) * 100 / bounds.width);
      brightness = clamp((bounds.bottom - event.clientY) * 100 / bounds.height);
      update();
    }
    plane.addEventListener("pointerdown", event => {
      plane.setPointerCapture(event.pointerId);
      point(event);
    });
    plane.addEventListener("pointermove", event => { if (plane.hasPointerCapture(event.pointerId)) point(event); });
    plane.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const step = event.shiftKey ? 10 : 2;
      if (event.key === "ArrowLeft") saturation = clamp(saturation - step);
      if (event.key === "ArrowRight") saturation = clamp(saturation + step);
      if (event.key === "ArrowUp") brightness = clamp(brightness + step);
      if (event.key === "ArrowDown") brightness = clamp(brightness - step);
      update();
    });
    slider.addEventListener("input", () => { hue = Number(slider.value); update(); });
    code.addEventListener("input", () => {
      const value = hexColor(code.value);
      code.setAttribute("aria-invalid", String(!value));
      if (!value) { changed(null); return; }
      [hue, saturation, brightness] = colorValues(value);
      paint(false);
      changed(value);
    });
    paint();
    return { editor, code, preview };
  }
  function openColorPicker(anchor, chip, entry, color, save) {
    const panel = node("div", "qa-tag-color-popover");
    panel.popover = "auto";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Цвет метки");
    let current = color;
    const actions = node("div", "qa-tags-actions");
    const apply = button("Сохранить", "qa-tag-color-save", () => {
      panel.hidePopover();
      save(current);
    });
    const { editor, code } = colorEditor(entry, color, next => {
      current = next;
      apply.disabled = !next;
      if (next) paintChip(chip, { ...entry, color: next });
    }, { showPreview: false });
    actions.append(button("Отмена", "qa-tag-color-cancel", () => panel.hidePopover()), apply);
    const content = node("div", "qa-tag-color-content");
    content.append(editor, actions);
    panel.append(content);
    anchor.after(panel); // Nest the popover so it can open over the label picker.
    anchor.setAttribute("aria-expanded", "true");
    function position() {
      const parent = anchor.closest(".qa-tags-picker")?.getBoundingClientRect() || anchor.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      const width = panel.offsetWidth, height = panel.offsetHeight;
      const margin = 12, gap = 10;
      const listBounds = anchor.closest(".qa-tag-list")?.getBoundingClientRect();
      if (listBounds && (rect.bottom <= listBounds.top || rect.top >= listBounds.bottom)) {
        panel.hidePopover();
        return;
      }
      const centerX = rect.left + rect.width / 2, centerY = rect.top + rect.height / 2;
      const clamp = (value, size, viewport) => Math.max(margin, Math.min(value, viewport - size - margin));
      const fitsRight = parent.right + gap + width <= innerWidth - margin;
      const fitsLeft = parent.left - gap - width >= margin;
      if (fitsRight || fitsLeft) {
        const top = clamp(rect.top - 20, height, innerHeight);
        panel.dataset.side = fitsRight ? "right" : "left";
        panel.style.left = `${fitsRight ? parent.right + gap : parent.left - gap - width}px`;
        panel.style.top = `${top}px`;
        panel.style.setProperty("--color-pointer-offset", `${Math.max(15, Math.min(centerY - top, height - 15))}px`);
      } else {
        const left = clamp(centerX - width / 2, width, innerWidth);
        const below = innerHeight - rect.bottom >= rect.top;
        panel.dataset.side = below ? "below" : "above";
        panel.style.left = `${left}px`;
        panel.style.top = `${clamp(below ? rect.bottom + gap : rect.top - gap - height, height, innerHeight)}px`;
        panel.style.setProperty("--color-pointer-offset", `${Math.max(15, Math.min(centerX - left, width - 15))}px`);
      }
    }
    panel.addEventListener("toggle", event => {
      if (event.newState !== "closed") return;
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      if (chip.isConnected) paintChip(chip, { ...entry, color });
      panel.remove();
      if (anchor.isConnected) {
        anchor.setAttribute("aria-expanded", "false");
        anchor.focus({ preventScroll: true });
      }
    });
    panel.showPopover();
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    code.focus({ preventScroll: true });
  }

  function picker(anchor, { values = [], getSource, getLibrary, mutateTag, openSettings, change, resolveAnchor, bulk = false, close = () => {} }) {
    document.querySelectorAll(".qa-tags-picker:popover-open").forEach(panel => panel.hidePopover());
    let selected = uniqueEntries(values);
    let tab = "all", editing = null, removing = null, editedName = "";
    const order = new Map();
    const bulkButtons = [];
    const panel = node("div", "qa-tags-picker");
    panel.popover = "auto";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", bulk ? "Метки выбранных пунктов" : "Метки пункта");
    const heading = node("div", "qa-tags-heading");
    heading.append(node("strong", "", "Метки"), iconButton("x", "Закрыть метки", () => panel.hidePopover()));
    const search = node("input", "qa-tags-search");
    search.placeholder = "Найти или создать метку";
    search.maxLength = 160;
    search.setAttribute("aria-label", "Название метки или поиск");
    const tabs = node("div", "qa-tag-tabs");
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "Область меток");
    for (const [value, caption] of [["all", "Все"], ["global", "Глобальные"], ["local", "В этом чек-листе"]]) {
      const tabButton = button(caption, "", () => {
        tab = value;
        editing = null;
        removing = null;
        notice.textContent = "";
        paint();
        list.scrollTop = 0;
      });
      tabButton.dataset.scope = value;
      tabs.append(tabButton);
    }
    const list = node("div", "qa-tag-list");
    list.addEventListener("focusin", event => {
      const item = event.target.closest(".qa-tag-item");
      if (!item) return;
      const bounds = list.getBoundingClientRect();
      const row = item.getBoundingClientRect();
      if (row.top < bounds.top || row.height > bounds.height) list.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    });
    const notice = node("p", "qa-tag-error");
    notice.setAttribute("role", "alert");
    const create = button("+ Создать локальную метку", "qa-tag-link qa-tag-create", () => {
      if (name(search.value)) createLocal();
      else { tab = "local"; paint(); search.focus(); }
    });
    function choices() {
      const catalog = uniqueEntries([...getLibrary(), ...selected, ...allEntries(getSource())]);
      for (const entry of catalog) {
        const id = entryKey(entry);
        if (!order.has(id)) order.set(id, order.size);
      }
      return catalog.sort((a, b) => order.get(entryKey(a)) - order.get(entryKey(b)));
    }
    function createLocal() {
      const value = name(search.value);
      if (!value || choices().some(entry => key(entry.name) === key(value))) return;
      selected = uniqueEntries([...selected, value]);
      if (!bulk) change(selected, "set");
      tab = "local";
      search.value = "";
      paint();
      position();
      search.focus({ preventScroll: true });
    }
    function update(entry, patch) {
      const id = entryKey(entry);
      try {
        const pending = bulk && !entry.id && !allEntries(getSource()).some(item => entryKey(item) === id);
        const next = pending && !patch.promote
          ? patch.remove ? null : normalizeEntry({ ...entry, ...patch })
          : mutateTag(entry, patch);
        selected = uniqueEntries(selected.flatMap(item => entryKey(item) !== id ? [item] : next ? [next] : []));
        if (next && !order.has(entryKey(next))) order.set(entryKey(next), order.get(id));
        editing = next && patch.color !== undefined ? entryKey(next) : null;
        if (patch.promote && tab === "local") tab = "all";
        removing = null;
        notice.textContent = "";
        paint();
        position();
        focusEditAction(next && entryKey(next));
        return next;
      } catch (error) {
        notice.textContent = error.message;
        return false;
      }
    }
    function focusEditAction(id) {
      const actions = [...list.querySelectorAll("[data-tag-edit-action]")];
      (actions.find(action => action.dataset.tagEditAction === id) || search).focus({ preventScroll: true });
    }
    function saveName(entry) {
      const next = name(editedName);
      if (!next) {
        notice.textContent = "Введите название метки.";
        list.querySelector(".qa-tag-name-input")?.focus({ preventScroll: true });
      } else if (next === entry.name) {
        editing = null;
        notice.textContent = "";
        paint();
        focusEditAction(entryKey(entry));
      } else if (update(entry, { name: next }) === false) {
        list.querySelector(".qa-tag-name-input")?.focus({ preventScroll: true });
      }
    }
    function toggle(entry, checked) {
      selected = checked ? uniqueEntries([...selected, entry]) : selected.filter(item => entryKey(item) !== entryKey(entry));
      if (!bulk) change(selected, "set");
      paint();
      position();
      const check = [...list.querySelectorAll('input[type="checkbox"]')].find(input => input.dataset.tagKey === entryKey(entry));
      check?.focus({ preventScroll: true });
    }
    function paint() {
      const scroll = list.scrollTop;
      const library = getLibrary(), globals = new Set(library.map(entry => entry.id));
      const colors = getSource().tagColors;
      const query = key(search.value);
      const catalog = choices();
      const active = new Set(selected.map(entryKey));
      for (const control of bulkButtons) control.disabled = !active.size;
      for (const control of tabs.children) control.setAttribute("aria-pressed", String(control.dataset.scope === tab));
      list.replaceChildren();
      for (const entry of catalog) {
        const global = globals.has(entry.id), id = entryKey(entry);
        if (!key(entry.name).includes(query) || (tab === "global" && !global) || (tab === "local" && global)) continue;
        const block = node("div", "qa-tag-item");
        const row = node("div", "qa-tag-item-row");
        const check = node("input");
        check.type = "checkbox"; check.checked = active.has(id);
        check.dataset.tagKey = id;
        check.setAttribute("aria-label", `${entry.name} (${global ? "глобальная" : "локальная"})`);
        check.addEventListener("change", () => toggle(entry, check.checked));
        const isEditing = editing === id;
        const edit = isEditing
          ? iconButton("check", `Сохранить название метки «${entry.name}»`, () => saveName(entry))
          : iconButton("pencil", `Редактировать метку «${entry.name}»`, () => {
            editing = id;
            editedName = entry.name;
            removing = null;
            notice.textContent = "";
            paint();
            const input = list.querySelector(".qa-tag-name-input");
            input.focus({ preventScroll: true });
            input.select();
          });
        edit.dataset.tagEditAction = id;
        if (isEditing) edit.classList.add("qa-tag-save-name");
        const remove = iconButton("trash", `Удалить метку «${entry.name}» из чек-листа`, () => {
          removing = id;
          editing = null;
          notice.textContent = "";
          paint();
          list.querySelector(".qa-tag-confirm button")?.focus({ preventScroll: true });
        });
        let chip = tagChip(entry, colors);
        if (isEditing) {
          chip = node("input", "qa-tag qa-tag-name-input");
          chip.value = editedName;
          chip.maxLength = 160;
          chip.setAttribute("aria-label", "Название метки");
          paintChip(chip, entry, colors);
          chip.addEventListener("input", () => {
            editedName = chip.value;
            notice.textContent = "";
          });
          chip.addEventListener("keydown", event => {
            if (event.isComposing) return;
            if (event.key === "Enter") { event.preventDefault(); saveName(entry); }
            if (event.key === "Escape") {
              event.stopPropagation();
              event.preventDefault();
              editing = null;
              notice.textContent = "";
              paint();
              focusEditAction(id);
            }
          });
        }
        const type = node("span", "qa-tag-type", global ? "Глобальная" : "Локальная");
        row.append(check, chip, edit, remove, type);
        block.append(row);
        if (editing === id) {
          const actions = node("div", "qa-tag-item-actions");
          const color = entryColor(entry, colors);
          const colorButton = button("", "qa-tag-link qa-tag-edit-color", () => {
            openColorPicker(colorButton, chip, entry, entryColor(entry, colors), selectedColor => update(entry, { color: selectedColor }));
          });
          const swatch = node("span", "qa-tag-swatch");
          swatch.style.backgroundColor = hexColor(color) || colorHex(...colorValues(color));
          colorButton.setAttribute("aria-haspopup", "dialog");
          colorButton.setAttribute("aria-expanded", "false");
          colorButton.append(swatch, "Изменить цвет");
          actions.append(colorButton);
          if (!global) actions.append(button("Сделать глобальной", "qa-tag-link", () => update(entry, { promote: true })));
          block.append(actions);
          block.classList.add("is-editing");
        }
        if (removing === id) {
          const confirm = node("div", "qa-tag-item-actions qa-tag-confirm");
          confirm.append(node("span", "", "Убрать из всех пунктов?"),
            button("Отмена", "qa-tag-link", () => {
              removing = null;
              paint();
              focusEditAction(id);
            }),
            button("Удалить", "qa-tag-link qa-tag-danger", () => update(entry, { remove: true })));
          block.append(confirm);
        }
        list.append(block);
      }
      if (!list.children.length) list.append(node("p", "qa-tags-hint", query ? "Метки не найдены" : "Меток пока нет"));
      create.hidden = tab === "global" || (query && catalog.some(entry => key(entry.name) === query));
      list.scrollTop = scroll;
    }
    search.addEventListener("input", () => { editing = null; removing = null; notice.textContent = ""; paint(); });
    search.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing || !name(search.value)) return;
      event.preventDefault();
      const query = key(search.value);
      const candidates = choices().filter(entry => key(entry.name).includes(query) &&
        (tab === "all" || (tab === "global") === getLibrary().some(tag => tag.id === entry.id)));
      const match = candidates.find(entry => key(entry.name) === query) || candidates[0];
      if (match) {
        if (!selected.some(entry => entryKey(entry) === entryKey(match))) toggle(match, true);
        search.focus();
      } else if (tab !== "global") createLocal();
    });
    const settings = button("", "qa-tags-open-settings", () => { panel.hidePopover(); openSettings(); });
    settings.append(icon("settings"), "Управление глобальными метками", icon("arrow-right"));
    const searchField = node("div", "qa-tag-picker-search");
    searchField.append(icon("search"), search);
    panel.append(heading, searchField, tabs, list, notice, create);
    if (bulk) {
      const actions = node("div", "qa-tags-actions");
      bulkButtons.push(button("Снять метки", "button button-secondary", () => {
        if (selected.length) { change(selected, "remove"); panel.hidePopover(); }
      }), button("Добавить метки", "button button-primary", () => {
        if (selected.length) { change(selected, "add"); panel.hidePopover(); }
      }));
      actions.append(...bulkButtons);
      panel.append(actions);
    }
    panel.append(settings);
    document.body.append(panel);
    paint();
    const anchorElement = () => resolveAnchor ? resolveAnchor() : anchor;
    let anchorRect, pageX, pageY;
    function visibleAnchor() {
      const trigger = anchorElement();
      const rect = trigger?.getBoundingClientRect();
      if (!rect?.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) return null;
      return rect;
    }
    function position() {
      const rect = visibleAnchor();
      if (!rect) { panel.hidePopover(); return; }
      anchorRect = rect;
      pageX = window.scrollX;
      pageY = window.scrollY;
      const margin = 12, gap = 10;
      const width = panel.offsetWidth;
      const paletteWidth = parseFloat(getComputedStyle(panel).getPropertyValue("--tag-palette-width"));
      let left = Math.max(margin, Math.min(rect.left, innerWidth - width - margin));
      // Leave room on the closer side of the picker when the viewport can hold both panels.
      const lastLeftForRightPalette = innerWidth - margin - paletteWidth - gap - width;
      const firstLeftForLeftPalette = margin + paletteWidth + gap;
      if (lastLeftForRightPalette >= margin && left > lastLeftForRightPalette && left < firstLeftForLeftPalette) {
        left = left - lastLeftForRightPalette <= firstLeftForLeftPalette - left ? lastLeftForRightPalette : firstLeftForLeftPalette;
      }
      const above = rect.top - gap - margin, below = innerHeight - margin - rect.bottom - gap;
      const minimumHeight = bulk ? 355 : 310;
      panel.style.setProperty("--tag-picker-space", `${Math.max(minimumHeight, above, below)}px`);
      const height = panel.offsetHeight;
      const placeBelow = below >= height || below >= above;
      const top = placeBelow ? rect.bottom + gap : rect.top - gap - height;
      panel.dataset.popupSide = placeBelow ? "below" : "above";
      panel.style.left = `${left}px`;
      panel.style.top = `${Math.max(margin, Math.min(top, innerHeight - height - margin))}px`;
    }
    function dismissOnChecklistScroll(event) {
      if (event.target instanceof Node && panel.contains(event.target)) return;
      const rect = visibleAnchor();
      // A table rebuild can restore the same scroll position on a new element.
      if (!rect || !anchorRect || window.scrollX !== pageX || window.scrollY !== pageY ||
        Math.abs(rect.top - anchorRect.top) > 1 || Math.abs(rect.left - anchorRect.left) > 1) {
        panel.hidePopover();
      }
    }
    panel.addEventListener("toggle", event => {
      if (event.newState !== "closed") return;
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", dismissOnChecklistScroll, true);
      panel.remove();
      close();
      const target = anchorElement();
      if (target?.isConnected && !document.querySelector("#jiraSettingsModal:not([hidden])")) target.focus({ preventScroll: true });
    });
    panel.showPopover();
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", dismissOnChecklistScroll, true);
    search.focus({ preventScroll: true });
    return panel;
  }
  function cell(value, options) {
    let values = entries(value);
    const control = button("", "qa-tags-cell", () => picker(control, {
      ...options,
      values,
      change(next) { values = next; options.change(next); paint(); },
    }));
    control.setAttribute("aria-label", "Изменить метки пункта");
    control.setAttribute("aria-haspopup", "dialog");
    function paint() {
      control.replaceChildren();
      if (values.length) view(control, values, options.getSource().tagColors);
      else control.append(node("span", "qa-tags-placeholder", "+ Добавить метки"));
    }
    paint();
    return control;
  }

  function librarySettings(host, initial, dirty) {
    let library = normalizeLibrary(initial);
    let selected = library[0]?.id;
    const list = node("div", "qa-tag-library-list");
    const detail = node("div", "qa-tag-library-detail");
    const rows = node("div", "qa-tag-library-body");
    const add = button("+ Добавить метку", "qa-tag-link qa-tag-library-add", () => {
      let suffix = 1, label = "Новая метка";
      while (library.some(entry => key(entry.name) === key(label))) label = `Новая метка ${++suffix}`;
      const entry = { id: crypto.randomUUID(), name: label, color: null };
      library.push(entry);
      selected = entry.id;
      dirty();
      paint();
      detail.querySelector(".qa-tags-search").select();
    });
    host.replaceChildren(rows);
    rows.append(list, detail);
    function paintList() {
      list.replaceChildren();
      if (!library.length) list.append(node("p", "qa-tags-hint", "Глобальных меток пока нет"));
      for (const entry of library) {
        const row = node("div", "qa-tag-library-row");
        row.classList.toggle("active", selected === entry.id);
        const open = () => { selected = entry.id; paint(); detail.querySelector(".qa-tags-search")?.focus(); };
        const control = button("", "qa-tag-library-select", open);
        control.append(tagChip(entry));
        row.append(control, iconButton("pencil", `Редактировать метку «${entry.name}»`, open),
          iconButton("trash", `Удалить глобальную метку «${entry.name}»`, () => {
            library = library.filter(item => item.id !== entry.id);
            if (selected === entry.id) selected = library[0]?.id;
            dirty();
            paint();
            add.focus();
          }));
        list.append(row);
      }
      list.append(add);
    }
    function paint() {
      paintList();
      detail.replaceChildren();
      const entry = library.find(item => item.id === selected);
      if (!entry) return;
      const field = node("label", "qa-tag-library-field");
      const input = node("input", "qa-tags-search");
      input.value = entry.name; input.maxLength = 160;
      field.append(node("span", "", "Название"), input);
      const heading = node("h4", "", "Метка");
      const { editor, code, preview } = colorEditor(entry, entryColor(entry), color => {
        if (color) {
          entry.color = color;
          dirty();
          paintList();
        }
      });
      input.addEventListener("input", () => {
        entry.name = input.value;
        preview.textContent = name(entry.name);
        dirty();
        paintList();
      });
      const presets = node("div", "qa-tag-presets");
      for (const color of [7, 3, 8, 0, 17, 11]) {
        const preset = button("", "qa-tag-swatch", () => {
          entry.color = color; dirty(); paint();
        });
        preset.title = palette[color];
        preset.setAttribute("aria-label", palette[color]);
        preset.style.backgroundColor = colorHex(...colorValues(color));
        presets.append(preset);
      }
      detail.append(heading, field, node("span", "", "Цвет"), editor, presets);
      detail.validateColor = () => {
        if (code.getAttribute("aria-invalid") === "true") throw new Error("Введите цвет в формате #RRGGBB.");
      };
    }
    paint();
    return {
      get value() {
        detail.validateColor?.();
        const normalized = normalizeLibrary(library);
        if (normalized.length !== library.length) throw new Error("Укажите разные непустые названия меток.");
        return normalized;
      },
    };
  }
  function filterChoices(source, current) {
    const missing = [...current.include, ...current.exclude].filter(value => !value.startsWith(referencePrefix));
    return uniqueEntries([...allEntries(source), ...missing]);
  }
  function createFilter(source, initial, changed, { display = true, title = "Метки", compact = false, tagColumnCoverage, library } = {}) {
    if (compact) {
      const details = node("details", "qa-tags-filter qa-tags-filter-editor");
      const summary = node("summary", "", title);
      details.append(summary, createPublicationFilter(source, initial, changed, { editor: true, tagColumnCoverage, library }));
      return details;
    }
    let current = scope(initial);
    const details = node("details", "qa-tags-filter"), summary = node("summary", ""), body = node("div", "qa-tags-filter-body");
    const choices = filterChoices(source, current);
    details.append(summary, body);
    const refreshSummary = () => { const count = current.include.length + current.exclude.length; summary.textContent = title + (count ? ` · ${count}` : " · все"); details.classList.toggle("qa-tags-filter-active", active(current)); };
    const emit = () => { refreshSummary(); changed(scope(current)); };
    body.append(node("p", "qa-tags-hint", "Включить — любая выбранная метка. Исключить — убрать весь пункт; исключение важнее включения."));
    const list = node("div", "qa-tags-filter-list");
    for (const entry of choices) {
      const value = filterValue(entry);
      const row = node("div", "qa-tags-filter-row"); view(row, [entry], source?.tagColors);
      const modes = node("div", "qa-tags-modes"); modes.setAttribute("role", "group"); modes.setAttribute("aria-label", `Отбор по метке «${entry.name}»`);
      const paintModes = () => { for (const control of modes.children) control.setAttribute("aria-pressed", String(control.dataset.mode === (current.exclude.some(x => filterKey(x) === filterKey(value)) ? "exclude" : current.include.some(x => filterKey(x) === filterKey(value)) ? "include" : "all"))); };
      for (const [mode, caption] of [["all", "Все"], ["include", "Включить"], ["exclude", "Исключить"]]) {
        const control = button(caption, "", () => {
          const hadIncludes = current.include.length > 0;
          current.include = current.include.filter(x => filterKey(x) !== filterKey(value)); current.exclude = current.exclude.filter(x => filterKey(x) !== filterKey(value));
          if (mode !== "all") current[mode].push(value);
          if (!hadIncludes && current.include.length) { current.untagged = false; untagged.checked = false; }
          paintModes(); emit();
        });
        control.dataset.mode = mode; control.dataset.focus = `tag-${entry.id || key(value)}-${mode}`; control.setAttribute("aria-label", `${caption}: ${entry.name}`); modes.append(control);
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
  function createPublicationFilter(source, initial, changed, { editor = false, compact = false, tagColumnCoverage = () => "all", library = [] } = {}) {
    let current = scope(initial), mode = "include";
    const colors = source?.tagColors;
    const choices = filterChoices(source, current);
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
    const hint = node("p", "qa-tags-hint"); hint.hidden = editor || compact; root.append(hint);
    const search = node("input", "qa-tags-search qa-tags-publication-search"); search.placeholder = "Найти метку"; search.setAttribute("aria-label", editor ? "Найти метку" : "Найти метку для публикации");
    search.hidden = choices.length <= 8; search.addEventListener("input", paint); root.append(search);
    const list = node("div", "qa-tags-publication-choices"); list.setAttribute("role", "group"); root.append(list);
    const controls = new Map();
    const globalIds = new Set(library.map(entry => entry.id));
    const groups = new Map();
    function target(entry) {
      if (!editor) return list;
      const global = globalIds.has(entry.id);
      if (!groups.has(global)) {
        const group = node("div", "qa-tag-filter-group");
        group.append(node("span", "qa-tag-type", global ? "Глобальные" : "В этом чек-листе"));
        const chips = node("div", "qa-tags qa-tag-filter-chips");
        group.append(chips);
        groups.set(global, { group, chips });
        if (global) list.prepend(group);
        else list.append(group);
      }
      return groups.get(global).chips;
    }
    if (editor) list.classList.add("qa-tag-filter-groups");
    for (const entry of choices) {
      const value = filterValue(entry);
      const control = button("", "qa-tag qa-tag-choice", () => {
        const hadIncludes = current.include.length > 0, selected = current[mode].some(item => filterKey(item) === filterKey(value));
        current.include = current.include.filter(item => filterKey(item) !== filterKey(value));
        current.exclude = current.exclude.filter(item => filterKey(item) !== filterKey(value));
        if (!selected) current[mode].push(value);
        if (!hadIncludes && current.include.length) current.untagged = false;
        emit();
      });
      const marker = icon("check"); marker.classList.add("qa-tag-choice-mark");
      control.append(node("span", "", entry.name), marker); target(entry).append(control); controls.set(entry, { control, marker });
    }
    const empty = node("p", "qa-tags-hint"); root.append(empty);
    const options = node("div", "qa-tags-publication-options");
    root.append(options);
    const footer = editor ? node("div", "qa-editor-tag-column") : options;
    if (editor) root.append(footer);
    function check(caption, field, container = options) {
      const label = node("label", "qa-tags-check"), input = node("input");
      input.type = "checkbox";
      input.addEventListener("change", () => { current[field] = input.checked; emit(field); });
      label.append(input, node("span", "", caption));
      container.append(label);
      return input;
    }
    const untagged = check(editor ? "Без меток" : "Включать пункты без меток", "untagged");
    const showTags = check(editor ? "" : "Показывать метки получателю", "showTags", footer);
    function paint() {
      for (const [value, { control, count }] of modeButtons) {
        control.setAttribute("aria-pressed", String(mode === value)); count.textContent = current[value].length || ""; count.hidden = !current[value].length;
      }
      hint.textContent = mode === "include" ? "Выберите любые метки. Без выбора — все метки." : "Пункты с выбранными метками будут исключены целиком.";
      list.setAttribute("aria-label", mode === "include" ? "Метки для включения" : "Метки для исключения");
      let visible = 0;
      for (const [entry, { control, marker }] of controls) {
        const value = filterValue(entry);
        paintChip(control, entry, colors);
        const selection = current.exclude.some(item => filterKey(item) === filterKey(value)) ? "exclude" : current.include.some(item => filterKey(item) === filterKey(value)) ? "include" : "none";
        control.dataset.selection = selection; control.setAttribute("aria-pressed", String(selection === mode));
        control.setAttribute("aria-label", `${editor ? mode === "include" ? "Показать" : "Скрыть" : mode === "include" ? "Включить" : "Исключить"}: ${entry.name}`);
        control.title = editor ? selection === "exclude" ? "Пункты с этой меткой скрыты" : selection === "include" ? "Показаны пункты с этой меткой" : "Без ограничения" : selection === "exclude" ? "Исключена из публикации" : selection === "include" ? "Включена в публикацию" : "Без ограничения";
        marker.toggleAttribute("hidden", selection === "none"); marker.querySelector("use").setAttribute("href", `#icon-${selection === "exclude" ? "x" : "check"}`);
        control.hidden = !key(entry.name).includes(key(search.value)); if (!control.hidden) visible++;
      }
      for (const { group, chips } of groups.values()) group.hidden = !chips.querySelector("button:not([hidden])");
      empty.hidden = visible > 0; empty.textContent = choices.length ? "Метки не найдены" : "В чек-листе пока нет меток.";
      const coverage = tagColumnCoverage();
      untagged.checked = current.untagged;
      showTags.checked = current.showTags && coverage === "all";
      showTags.indeterminate = current.showTags && coverage === "some";
      reset.disabled = !active(current);
      priority.hidden = editor || (compact && !(current.include.length && current.exclude.length));
      if (editor) {
        modes.hidden = !choices.length;
        options.hidden = !choices.length && current.untagged;
        showTags.nextElementSibling.textContent = coverage === "all" ? "Показывать столбец меток" : "Добавить столбец с метками";
        modeRow.hidden = !choices.length && !active(current); list.hidden = !choices.length;
        if (!choices.length) {
          empty.classList.add("qa-tags-editor-empty");
          empty.replaceChildren(node("strong", "", "Меток пока нет"), node("span", "", "Добавьте их через меню пункта."));
        }
      }
    }
    function emit(field) { changed(scope(current), field); paint(); }
    const priority = node("p", "qa-tags-hint qa-tags-priority", compact ? "Исключённые метки имеют приоритет." : "Исключение имеет приоритет, если у пункта несколько меток.");
    root.append(priority);
    paint(); return root;
  }
  return { name, key, unique, tone, validColor, normalizeColors, normalizeLibrary, colorsForSections, jiraTone, read, entries, uniqueEntries, entryKey, filterValue, editEntries, refreshLibraryEntries, wiki, html, isColumn, isTitle, rowNames, allEntries, allNames, scope, active, matches, filter, normalizeSections, view, cell, picker, librarySettings, createFilter, createPublicationFilter, editorScope: scope() };
});
