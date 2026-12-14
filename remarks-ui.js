/* Side panel for the checklist editor. Keeps transient UI out of the document. */
(function (root) {
  "use strict";
  const model = root.QaRemarks;
  const { escape: esc, states, severities, defaultSeverity, normalizeSeverity, refKey, bugFields, extraFields, isEvidenceField } = model;
  const severityLevels = Object.entries(severities);
  const icon = (name, className = "") => `<svg class="ui-icon${className ? " " + className : ""}" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
  const tool = (action, name, label, extra = "") =>
    `<button type="button" class="rm-icon ${extra}" data-rm="${action}" title="${esc(label)}" aria-label="${esc(label)}">${icon(name)}</button>`;
  const button = (action, text, name = "", style = "secondary") =>
    `<button type="button" class="button button-${style}" data-rm="${action}">${name ? icon(name) : ""}${esc(text)}</button>`;
  const option = (value, label, selected) =>
    `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`;
  const field = (title, markup) => `<label class="rm-field"><span>${title}</span>${markup}</label>`;
  const select = (name, content) => `<select aria-label="${name}" name="${name}">${content}</select>`;
  const fileInput = '<input type="file" multiple hidden data-remark-files>';
  const uuid = () => crypto.randomUUID();
  const fileMarkup = file => root.QaReportAttachments.render(file);
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const shortDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
  const fullDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric" });
  function remarkTime(date) {
    const now = new Date();
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    return sameDay ? time.format(date) : (date.getFullYear() === now.getFullYear() ? shortDate : fullDate).format(date) + ", " + time.format(date);
  }
  const resetFilters = () => ({ ref: null, state: "", severity: "", search: "", order: "list" });

  // Extract attachment metadata without mounting the source document.
  function evidence(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return [...template.content.querySelectorAll("img, .cell-file")].map(node => {
      const dataUrl = node.getAttribute("src") || node.dataset.dataUrl || "";
      const mime = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,[a-z0-9+/]*={0,2}$/i.exec(dataUrl)?.[1];
      if (!mime) return null;
      return { id: node.dataset.attachmentId || uuid(), name: node.dataset.fileName || "Вложение",
        type: /^image\/(png|jpeg|gif|webp)$/i.test(mime) ? mime : "application/octet-stream",
        size: Number(node.dataset.fileSize) || 0, dataUrl,
        field: node.closest("[data-remark-field]")?.dataset.remarkField || "details" };
    }).filter(Boolean);
  }

  const safeEditorHtml = html => root.QaReportFile.sanitize(html, { localEditor: true });
  const remarkField = key => key === "details" || isEvidenceField(key);

  function richContent(html, includeFiles = true) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const fields = new Map();
    for (const block of template.content.children) {
      const name = block.dataset.remarkField;
      if (!block.hasAttribute("data-remark-content") || !remarkField(name)) continue;
      if (!includeFiles) {
        block.querySelectorAll(".cell-image, .cell-file, img").forEach(node => node.remove());
        if (!block.textContent.trim() && !block.querySelector("pre.cell-code-block")) continue;
      }
      fields.set(name, safeEditorHtml(block.innerHTML));
    }
    return fields;
  }

  function textMarkup(value) {
    return esc(value).replace(/\r?\n/g, "<br>");
  }

  function pointTitle(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    for (const file of template.content.querySelectorAll("figure, .cell-file, .jira-file-placeholder, .jira-image-placeholder")) file.remove();
    return template.content.textContent.replace(/\s+/g, " ").trim();
  }

  function createRefPicker() {
    const batch = 50;
    const popup = document.createElement("div");
    popup.id = "rmRefPicker";
    popup.className = "ui-select-list rm-ref-picker";
    popup.setAttribute("popover", "auto");
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "Привязка замечания");
    popup.innerHTML = `<div class="rm-ref-search">${icon("search")}<input type="search" role="combobox" aria-label="Найти пункт или раздел" aria-autocomplete="list" aria-expanded="true" aria-controls="rmRefChoices" placeholder="Номер, текст пункта или раздел"></div>
      <div id="rmRefChoices" class="rm-ref-choices" role="listbox" aria-label="Пункты и разделы">
        <button type="button" id="rmRefNone" value="" tabindex="-1" role="option" class="ui-select-option rm-ref-none">${icon("unlink")}<span class="overall-status-label">Без привязки</span>${icon("check")}</button>
        <div class="rm-ref-results" role="presentation"></div>
      </div><p role="status" class="rm-ref-empty"></p>
      <button type="button" class="button button-ghost rm-ref-more" hidden></button>`;
    const search = popup.querySelector("input");
    const unbind = popup.querySelector(".rm-ref-none");
    const results = popup.querySelector(".rm-ref-results");
    const status = popup.querySelector('[role="status"]');
    const more = popup.querySelector(".rm-ref-more");
    const searchKey = root.QaReportExclusions.searchKey;
    let context;
    let entries = [], matches = [], terms = [], limit = batch, active = null;

    function position() {
      if (!context) return;
      const anchor = context.trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? document.documentElement.clientWidth;
      const height = viewport?.height ?? innerHeight;
      const margin = 8, gap = 6, desiredHeight = Math.min(420, height - 2 * margin);
      const left = x + margin, right = x + width - margin;
      const top = y + margin, bottom = y + height - margin;
      const popupWidth = Math.min(Math.max(anchor.width, 364), right - left);
      const above = anchor.top - gap - top, below = bottom - anchor.bottom - gap;
      popup.style.width = popupWidth + "px";
      popup.style.maxHeight = Math.max(0, desiredHeight) + "px";
      const opensBelow = below >= popup.offsetHeight || below >= above;
      const space = opensBelow ? below : above;
      // The mobile keyboard can cover the trigger. Keep the results in view.
      if (space >= 200) popup.style.maxHeight = Math.min(desiredHeight, space) + "px";
      popup.style.left = Math.max(left, Math.min(anchor.left, right - popupWidth)) + "px";
      const anchoredTop = opensBelow ? anchor.bottom + gap : anchor.top - gap - popup.offsetHeight;
      popup.style.top = Math.max(top, Math.min(anchoredTop, bottom - popup.offsetHeight)) + "px";
    }

    function makeOption(entry, index) {
      const option = document.createElement("button");
      option.type = "button";
      option.id = "rmRefOption" + index;
      option.tabIndex = -1;
      option.className = "ui-select-option";
      option.value = entry.key;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(entry.key === context.trigger.value));
      const label = document.createElement("span");
      label.className = "overall-status-label";
      if (entry.row) {
        const title = searchKey(entry.title);
        const position = terms.map(term => title.indexOf(term)).find(index => index >= 96);
        const name = document.createElement("span");
        name.className = "rm-ref-name";
        name.textContent = position === undefined
          ? entry.title.slice(0, 120)
          : "…" + entry.title.slice(position - 32, position + 90).trim() + "…";
        if (entry.number) {
          const number = document.createElement("span");
          number.className = "rm-ref-number";
          number.textContent = entry.number + " · ";
          label.classList.add("rm-ref-row-label");
          label.append(number);
        }
        label.append(name);
      } else {
        label.textContent = "Весь раздел";
        label.classList.add("rm-ref-section");
      }
      option.append(label);
      option.insertAdjacentHTML("beforeend", icon("check"));
      return option;
    }

    function highlight(option) {
      active?.removeAttribute("data-active");
      active = option;
      search.removeAttribute("aria-activedescendant");
      if (!option) return;
      option.setAttribute("data-active", "");
      search.setAttribute("aria-activedescendant", option.id);
      if (option === unbind) return;
      const box = option.getBoundingClientRect(), visible = results.getBoundingClientRect();
      if (box.top < visible.top) results.scrollTop += box.top - visible.top;
      else if (box.bottom > visible.bottom) results.scrollTop += box.bottom - visible.bottom;
    }

    function render() {
      highlight(null);
      const fragment = document.createDocumentFragment();
      let group, section;
      for (const [index, entry] of matches.slice(0, limit).entries()) {
        if (entry.section !== section) {
          section = entry.section;
          group = document.createElement("div");
          group.className = "ui-select-group";
          group.setAttribute("role", "group");
          group.setAttribute("aria-label", entry.sectionLabel);
          const heading = document.createElement("div");
          heading.className = "ui-select-group-label";
          heading.setAttribute("aria-hidden", "true");
          heading.textContent = entry.sectionLabel;
          group.append(heading);
          fragment.append(group);
        }
        group.append(makeOption(entry, index));
      }
      results.replaceChildren(fragment);
      unbind.setAttribute("aria-selected", String(!context.trigger.value));
      const remaining = matches.length - limit;
      more.hidden = remaining <= 0;
      if (!more.hidden) more.textContent = "Показать ещё " + Math.min(batch, remaining);
      status.textContent = matches.length ? "" : "Пункты и разделы не найдены";
    }

    function filter(focusMatch = false) {
      terms = searchKey(search.value).replace(/(?:^|\s)[#№]\s*(?=\d)/g, " ").split(/\s+/).filter(Boolean);
      matches = entries.filter(entry => terms.every(term => entry.search.includes(term)));
      limit = batch;
      render();
      results.scrollTop = 0;
      position();
      if (focusMatch) highlight(results.querySelector('[role="option"]'));
      else highlight(results.querySelector('[aria-selected="true"]'));
    }

    function close() {
      if (popup.matches(":popover-open")) popup.hidePopover();
    }

    function choose(option) {
      const { trigger, onPick } = context;
      close();
      trigger.focus({ preventScroll: true });
      onPick(option.value);
    }

    popup.addEventListener("beforetoggle", event => {
      if (event.newState !== "closed" || !context) return;
      context.trigger.setAttribute("aria-expanded", "false");
      context.listeners.abort();
      context = null;
      entries = []; matches = [];
      highlight(null);
      results.replaceChildren();
    });

    popup.addEventListener("click", event => {
      const option = event.target.closest('button[role="option"]');
      if (option) choose(option);
      else if (event.target === more) {
        const nextIndex = limit;
        limit += batch;
        render();
        position();
        search.focus({ preventScroll: true });
        highlight(results.querySelector("#rmRefOption" + nextIndex));
      }
    });
    search.addEventListener("input", event => { if (!event.isComposing) filter(true); });
    search.addEventListener("compositionend", () => filter(true));
    popup.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        const { trigger } = context;
        close();
        trigger.focus({ preventScroll: true });
        return;
      }
      if (event.target !== search || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Enter") {
        if (active) choose(active);
        return;
      }
      const options = [unbind, ...results.querySelectorAll('[role="option"]')];
      const index = options.indexOf(active);
      const next = event.key === "ArrowDown" ? Math.min(index + 1, options.length - 1)
        : index < 0 ? options.length - 1 : Math.max(0, index - 1);
      highlight(options[next]);
    });

    function open(trigger, refs, onPick) {
      const wasOpen = context?.trigger === trigger;
      close();
      if (wasOpen) return;
      const listeners = new AbortController();
      context = { trigger, onPick, listeners };
      // Build the search index on demand so normal editing stays inexpensive.
      entries = [...refs].map(([key, ref]) => ({
        key, row: ref.row, section: ref.section, number: ref.number,
        sectionLabel: refs.get(refKey("section", ref.section.id)).label,
        get title() { return ref.title; },
        get search() { return this.searchText ??= searchKey([ref.number, ref.title, ref.section.title].join(" ")); },
      }));
      (trigger.closest(".rm-dialog") || trigger.closest("#remarksPanel")).append(popup);
      trigger.popoverTargetElement = popup;
      search.value = "";
      popup.showPopover({ source: trigger });
      trigger.setAttribute("aria-expanded", "true");
      filter();
      search.focus({ preventScroll: true });
      const { signal } = listeners;
      window.addEventListener("resize", position, { signal });
      window.addEventListener("scroll", event => { if (!(event.target instanceof Node && popup.contains(event.target))) position(); }, { capture: true, signal });
      window.visualViewport?.addEventListener("resize", position, { signal });
      window.visualViewport?.addEventListener("scroll", position, { signal });
    }

    return { open, close };
  }

  function voiceTools() {
    return '<div class="rm-voice" data-voice-group>' +
      tool("voice", "format-mic", "Начать диктовку") +
      '<span class="rm-voice-meter" hidden aria-hidden="true"><span class="rm-voice-wave">' +
      "<i></i>".repeat(16) + '</span><time>0:00</time></span>' +
      '<span class="rm-voice-status" role="status"></span>' + tool("voice-cancel", "x", "Отменить диктовку", "rm-voice-cancel") + '</div>';
  }

  function createVoice(host) {
    const phases = {
      starting: "Подключаем микрофон…",
      recording: "Идёт запись…",
      stopping: "Завершаем запись…",
      transcribing: "Распознавание…",
      processing: "Обрабатываем текст…",
    };
    let active;
    function update(current, phase, text = "") {
      const { group, field, trigger } = current;
      const busy = Boolean(phases[phase]);
      group.dataset.phase = phase;
      group.querySelector(".rm-voice-status").textContent = phases[phase] || text;
      group.querySelector(".rm-voice-meter").hidden = phase !== "recording";
      trigger.innerHTML = phase === "recording"
        ? '<span class="rm-voice-stop" aria-hidden="true"></span>' : icon("format-mic");
      trigger.setAttribute("aria-label", phase === "recording" ? "Остановить диктовку" : "Начать диктовку");
      trigger.title = trigger.getAttribute("aria-label");
      trigger.disabled = busy && phase !== "recording";
      if (field.matches(".rm-rich-editor")) field.contentEditable = String(!busy);
      else field.readOnly = busy;
      field.closest(".rm-field-editor").classList.toggle("rm-recording", phase === "recording");
      if (!busy) {
        active = null;
        if (document.activeElement === group.querySelector(".rm-voice-cancel")) trigger.focus({ preventScroll: true });
      }
    }

    function cancel(notice = "") {
      if (!active) return false;
      const current = active;
      current.voice?.cancel();
      update(current, "idle", notice);
      return true;
    }

    async function toggle(trigger, field) {
      if (active?.trigger === trigger) {
        active.voice?.stop();
        return;
      }
      cancel();
      host.cancelEditorVoice();
      const group = trigger.closest("[data-voice-group]");
      const current = active = { trigger, group, field };
      const rich = field.matches(".rm-rich-editor");
      const selection = window.getSelection();
      const range = rich && selection?.rangeCount && field.contains(selection.anchorNode) && field.contains(selection.focusNode)
        ? selection.getRangeAt(0).cloneRange() : null;
      const start = field.selectionStart, end = field.selectionEnd;
      const time = group.querySelector("time");
      const bars = [...group.querySelectorAll(".rm-voice-wave i")];
      time.textContent = "0:00";
      for (const bar of bars) bar.style.removeProperty("--level");
      const isCurrent = () => active === current;
      const job = (path, payload) => root.QaReportDictation.requestJob(host.voiceApi, path, payload, isCurrent);
      current.voice = new root.QaReportVoiceInput.VoiceInput({
        onText(text) {
          if (!isCurrent() || !field.isConnected) return;
          if (rich) {
            const value = field.textContent;
            if (value.length + text.length > 20000) throw new Error("Текст слишком длинный. Сократите описание и повторите диктовку.");
            const prefix = range ? (() => {
              const left = document.createRange();
              left.selectNodeContents(field);
              left.setEnd(range.startContainer, range.startOffset);
              return left.toString();
            })() : value;
            field.contentEditable = "true";
            host.insertVoiceText(field, (prefix && !/\s$/.test(prefix) ? " " : "") + text.trim(), range);
            return;
          }
          const before = field.value.slice(0, start), after = field.value.slice(end);
          const leading = before && !/\s$/.test(before) ? " " : "";
          const trailing = after && !/^\s/.test(after) ? " " : "";
          const fragment = leading + text.trim() + trailing;
          if (before.length + fragment.length + after.length > field.maxLength) {
            throw new Error("Текст слишком длинный. Сократите описание и повторите диктовку.");
          }
          field.setRangeText(fragment, start, end, "end");
          field.dispatchEvent(new Event("input", { bubbles: true }));
        },
        onState({ phase, text }) { if (isCurrent()) update(current, phase, text); },
        onMeter({ elapsed, levels, available }) {
          if (!isCurrent()) return;
          const seconds = Math.min(180, Math.floor(elapsed));
          time.textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
          if (available) levels.slice(-bars.length).forEach((level, index) => {
            bars[index].style.setProperty("--level", 0.18 + level * 0.82);
          });
        },
        transcribe: (audio, selection) => job("/api/ai/transcribe", { audio, selection }),
        transform: async (text, selection) => (await job("/api/ai/refine", { text, selection })).text,
      });
      update(current, "starting");
      try {
        const { speech } = await job("/api/ai/profiles", {});
        if (!isCurrent()) return;
        if (!speech?.available) throw new Error(speech?.reason || "Настройте распознавание речи в Connect.");
        if (speech.processingAvailable === false) throw new Error("Выберите модель ИИ для обработки диктовки в Connect.");
        await current.voice.start(speech);
      } catch (cause) {
        if (isCurrent()) update(current, "error", cause.message);
      }
    }

    return { toggle, cancel, active: () => Boolean(active) };
  }

  function createFieldSettings(host) {
    const key = "qa-report:remark-fields-v1";
    const labels = { details: "Описание", ...bugFields };
    const container = document.getElementById("rmFieldsSettings");
    const list = document.getElementById("rmCustomFields");
    const add = document.getElementById("rmAddField");

    function load() {
      let config;
      try { config = JSON.parse(localStorage.getItem(key) || "{}"); }
      catch { config = {}; }
      return {
        enabled: Object.fromEntries(Object.keys(labels).map(id => [id, config?.enabled?.[id] !== false])),
        custom: extraFields({ extra: config?.custom }),
      };
    }

    function append(field) {
      const row = document.createElement("div");
      row.className = "rm-settings-field";
      row.dataset.fieldId = field.id;
      row.innerHTML = '<label class="field"><span>Название поля</span><input type="text" maxlength="80"></label>' +
        '<button type="button" class="icon-button" aria-label="Убрать поле">' + icon("trash") + '</button>';
      const entry = row.querySelector("input");
      entry.value = field.title;
      row.querySelector("button").addEventListener("click", () => {
        row.remove();
        add.disabled = false;
        add.focus();
        host.settingsChanged();
      });
      list.append(row);
      add.disabled = list.childElementCount >= 20;
      return entry;
    }

    function fill() {
      const config = load();
      container.innerHTML = Object.entries(labels).map(([id, label]) =>
        '<label class="settings-toggle-card"><input type="checkbox" data-rm-setting="' + id + '" ' +
        (config.enabled[id] ? "checked" : "") + '><span><strong>' + label + '</strong></span></label>').join("");
      list.replaceChildren();
      add.disabled = false;
      for (const field of config.custom) append(field);
    }

    function save() {
      const enabled = Object.fromEntries([...container.querySelectorAll("input")].map(box => [box.dataset.rmSetting, box.checked]));
      const custom = [...list.children].map(row => {
        const input = row.querySelector("input");
        const title = input.value.trim();
        if (!title) { input.focus(); throw new Error("Укажите название дополнительного поля."); }
        return { id: row.dataset.fieldId, title };
      });
      localStorage.setItem(key, JSON.stringify({ enabled, custom }));
    }

    add.addEventListener("click", () => {
      append({ id: "custom-" + uuid(), title: "" }).focus();
      host.settingsChanged();
    });

    function forRemark(item, files, rich) {
      const config = load();
      const saved = extraFields(item), savedById = new Map(saved.map(field => [field.id, field]));
      const ids = new Set(config.custom.map(field => field.id));
      const stored = id => Boolean(item[id] || rich.has(id) || files.some(file => file.field === id));
      return {
        description: config.enabled.details || stored("details"),
        bugFields: ["steps", "expected", "actual"].filter(id => config.enabled[id] || stored(id)).map(id => [id, bugFields[id]]),
        custom: [...config.custom.map(field => ({ ...field, text: savedById.get(field.id)?.text || "" })),
          ...saved.filter(field => !ids.has(field.id))],
      };
    }

    return { fill, save, forRemark };
  }

  function init(host) {
    const $ = id => document.getElementById(id);
    const workspace = $("reportWorkspace"), widget = $("remarksWidget");
    const panel = $("remarksPanel"), rail = $("remarksRail"), shortcut = $("remarksShortcut"), sections = $("sections");
    const grip = document.createElement("div");
    grip.id = "rmResize"; grip.tabIndex = 0;
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-label", "Ширина ленты замечаний");
    grip.setAttribute("aria-controls", "remarksPanel");
    grip.title = "Потяните для изменения ширины. Двойной клик сбрасывает ширину.";
    rail.append(grip);
    const widthKey = "qa-report:remarks-width";
    const savedWidth = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(savedWidth) && savedWidth > 0) workspace.style.setProperty("--rm-rail-width", savedWidth + "px");
    const back = document.createElement("button");
    back.type = "button"; back.id = "rmSource"; back.className = "report-status-filter-trigger";
    back.dataset.rm = "source"; back.hidden = true; back.textContent = "К чек-листу";
    shortcut.before(back);
    const dialog = document.createElement("dialog");
    dialog.className = "rm-dialog"; dialog.setAttribute("aria-labelledby", "rmTitle");
    document.body.append(dialog);
    const report = host.report, items = () => report().remarks || [];
    const picker = createRefPicker(), voice = createVoice(host), fieldSettings = createFieldSettings(host);
    const choiceList = root.QaReportSelect.create({ id: "rmChoiceList" });
    const enhanceSelect = element => choiceList.enhance(element, { variant: "field-select-trigger", minWidth: 260 });
    window.addEventListener("resize", choiceList.layout);
    window.addEventListener("scroll", event => {
      if (event.target !== choiceList.list) choiceList.layout();
    }, true);
    window.addEventListener("pagehide", () => voice.cancel());
    function bindingButton(id, variant) {
      return `<button type="button" id="${id}" class="ui-select-trigger ${variant}" data-rm="bind" aria-haspopup="dialog" aria-controls="rmRefPicker" aria-expanded="false"><span class="rm-binding-icon"></span><span class="rm-binding-text"><span class="rm-binding-type"></span><span class="ui-select-label"></span></span>${icon("chevron-down", "ui-select-chevron")}</button>`;
    }
    let currentId, refs = new Map(), filters = resetFilters(), origin, editing, transfer;
    let revealId, highlightTimer, revealFrame;
    let panelOpen = false;
    const small = matchMedia("(max-width: 900px)");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const input = name => dialog.querySelector('[name="' + name + '"]');
    const filtered = () => model.filter(items(), refs, filters);
    // Background saves normalize field order without changing the note.
    const unchanged = (note, current = items().find(item => item.id === note.id)) => current &&
      Object.keys(current).length === Object.keys(note).length && Object.keys(current).every(key => current[key] === note[key]);
    const scoped = () => filters.ref !== null || filters.state || filters.severity || filters.search.trim();
    const currentRefs = () => model.references(report(), root.ChecklistNumbering, pointTitle);

    widget.innerHTML = `
      <button type="button" class="summary-heading rm-widget-title" data-rm="toggle" aria-controls="remarksPanel" aria-expanded="false">${icon("comment")}<span>Замечания</span>${icon("arrow-right")}<b class="summary-total" data-rm-count></b></button>
      <div class="summary-list rm-metrics">
        <button type="button" class="summary-row" data-rm="new"><span class="summary-label">Новые</span><b class="summary-count"></b></button>
        <button type="button" class="summary-row" data-rm="free"><span class="summary-label">Без привязки</span><b class="summary-count"></b></button>
      </div>
      <div id="rmSeverityMetrics" class="rm-severity-metrics" role="group" aria-label="Замечания по уровням" hidden>
        <div class="summary-chart rm-severity-chart" aria-hidden="true">${severityLevels.map(([level]) => `<span data-severity="${level}" hidden></span>`).join("")}</div>
        <div class="summary-list">${severityLevels.map(([level, label]) => `<button type="button" class="summary-row" data-rm="severity" data-severity="${level}" hidden><span class="summary-color" aria-hidden="true"></span><span class="summary-label">${label}</span><b class="summary-count"></b></button>`).join("")}</div>
      </div>
      ${button("add", "Новое замечание", "plus")}`;
    panel.innerHTML = `
      <div class="rm-list-pane">
      <div class="rm-head">
        <h2 id="rmHeading">Замечания <b data-rm-count></b></h2>
        <div><button type="button" class="button button-primary" data-rm="add" aria-label="Новое замечание">${icon("plus")}<span>Новое</span></button>
          ${tool("share", "send", "На доработку")}${tool("expand", "layout-window", "Открыть ленту в широком окне")}${tool("close", "x", "Закрыть замечания")}</div>
      </div>
      <div class="rm-tabs"><button type="button" data-rm="all">Все</button><button type="button" data-rm="new">Новые</button><button type="button" data-rm="free">Без привязки</button>
        <div class="rm-tab-actions">${tool("search", "search", "Поиск замечаний")}${tool("sort", "history-sort", "Сортировка и статусы")}</div>
      </div>
      <input id="rmSearch" type="search" hidden aria-label="Поиск замечаний" placeholder="Найти замечание">
      <button type="button" id="rmScope" data-rm="all" hidden><span></span>${icon("x")}</button>
      <div id="rmFeed" tabindex="-1" aria-label="Лента замечаний"></div>
      <div class="rm-announce" role="status"></div>
      </div><aside id="rmDetails" aria-labelledby="rmDetailsTitle" hidden></aside>`;
    const feed = $("rmFeed"), search = $("rmSearch"), detail = $("rmDetails");
    const expand = panel.querySelector('[data-rm="expand"]');
    const compactDetails = matchMedia("(max-width: 760px)");
    const detailInput = name => detail.querySelector('[name="' + name + '"]');

    function bindingInfo(target) {
      if (!target) return { kind: "none", symbol: "unlink", type: "Без привязки", name: "" };
      return {
        kind: target.row ? "row" : "section",
        symbol: target.row ? "link" : "layers",
        type: [target.row ? "Пункт" : "Раздел", target.number].filter(Boolean).join(" "),
        name: target.title,
      };
    }
    function setRef(ref, trigger = $("rmEditRef")) {
      const target = refs.get(ref);
      const info = bindingInfo(target);
      trigger.value = target ? ref : "";
      trigger.dataset.kind = info.kind;
      trigger.querySelector(".rm-binding-icon").innerHTML = icon(info.symbol);
      trigger.querySelector(".rm-binding-type").textContent = info.type;
      trigger.querySelector(".ui-select-label").textContent = info.name;
      trigger.title = [info.type, info.name].filter(Boolean).join(" · ");
      trigger.setAttribute("aria-label", "Привязка замечания · " + trigger.title);
    }
    function toggleHighlight(key) {
      for (const highlighted of workspace.querySelectorAll(".rm-linked")) highlighted.classList.remove("rm-linked");
      const ref = refs.get(key);
      if (!ref) return;
      const target = ref.row ? 'tr[data-row-id="' + CSS.escape(ref.row.id) + '"]'
        : '.check-section[data-section-id="' + CSS.escape(ref.section.id) + '"] .section-header';
      sections.querySelector(target)?.classList.add("rm-linked");

    }
    function badges() {
      const notes = items();
      const counts = new Map(), severityCounts = new Map();
      let newCount = 0;
      for (const note of notes) {
        const severity = normalizeSeverity(note.severity);
        counts.set(note.ref, (counts.get(note.ref) || 0) + 1);
        severityCounts.set(severity, (severityCounts.get(severity) || 0) + 1);
        if (note.state === "new") newCount++;
      }
      for (const badge of sections.querySelectorAll("[data-rm-badge]")) {
        const count = counts.get(badge.dataset.rmBadge) || 0;
        const label = count ? "Показать замечания · " + count : "Добавить замечание к разделу";
        badge.hidden = !count && badge.dataset.rmBadge.startsWith("row:");
        badge.toggleAttribute("data-rm-add", !count);
        badge.title = label; badge.setAttribute("aria-label", label);
        badge.querySelector("span").textContent = count > 99 ? "99+" : count || "";
      }
      for (const count of workspace.querySelectorAll("[data-rm-count]")) count.textContent = notes.length;
      widget.querySelector('[data-rm="new"] b').textContent = newCount;
      widget.querySelector('[data-rm="free"] b').textContent = counts.get("") || 0;
      const breakdown = $("rmSeverityMetrics");
      breakdown.hidden = !notes.length;
      for (const marker of breakdown.querySelectorAll("[data-severity]")) {
        const count = severityCounts.get(marker.dataset.severity) || 0;
        marker.hidden = !count;
        if (marker.matches("button")) marker.querySelector("b").textContent = count;
        else marker.style.flexGrow = count;
      }
      shortcut.title = shortcut.getAttribute("aria-label") + " · " + notes.length;
      host.layout();
    }
    function badge(key) {
      const el = document.createElement("button");
      el.type = "button"; el.className = "rm-badge"; el.dataset.rmBadge = key;
      el.innerHTML = `<svg class="ui-icon" viewBox="0 0 28 26" aria-hidden="true">
        <use href="#icon-remark-count"></use>
        <path class="rm-badge-plus" d="M10 11h8M14 7v8" fill="none"></path>
      </svg><span></span>`;
      el.addEventListener("click", event => {
        event.stopPropagation();
        if (items().some(item => item.ref === key)) open(el, key, true);
        else open(el, key);
      });
      return el;
    }

    function renderList() {
      const list = filtered();
      const scope = $("rmScope");
      const label = filters.severity ? "Уровень · " + severities[filters.severity]
        : filters.ref ? refs.get(filters.ref)?.label : states[filters.state];
      scope.hidden = !label || (!filters.severity && !filters.ref && filters.state === "new");
      scope.firstElementChild.textContent = label || "";
      scope.title = label ? "Снять фильтр · " + label : "";
      scope.setAttribute("aria-label", scope.title);
      for (const b of panel.querySelectorAll(".rm-tabs button:not(.rm-icon)")) {
        b.setAttribute("aria-pressed", String(({ all: !filters.severity && !filters.state && filters.ref === null, new: filters.state === "new", free: filters.ref === "" })[b.dataset.rm]));
      }
      panel.querySelector('[data-rm="share"]').disabled = !list.length;
      let group;
      feed.innerHTML = list.map(item => {
        const ref = refs.get(item.ref);
        const section = ref?.section || null;
        const heading = group !== section && filters.order === "list" ? "<h3>" + esc(section ? section.title || "Раздел" : "Без привязки") + "</h3>" : "";
        group = section;
        const date = new Date(item.createdAt);
        const severity = normalizeSeverity(item.severity);
        const info = bindingInfo(ref);
        const target = ref ? "Перейти к проверке · " + ref.label : "Изменить привязку";
        const bindingLabel = ref && filters.ref === item.ref ? (info.kind === "section" ? "К разделу" : "К пункту")
          : info.kind === "section" && filters.order === "list" ? "Весь раздел" : [info.type, info.name].filter(Boolean).join(" · ");
        return heading + `<article class="rm-entry" data-rm="edit" data-id="${esc(item.id)}" data-ref="${esc(item.ref)}">
          <button type="button" class="rm-body" aria-controls="rmDetails"><span class="rm-text">${esc(item.text)}</span></button>
          ${tool("more", "more", "Действия с замечанием")}
          <div class="rm-entry-meta"><div class="rm-entry-context"><button type="button" data-rm="${ref ? "jump" : "edit"}" data-kind="${info.kind}" class="rm-marker"
            aria-label="${esc(target)}" title="${esc(target)}">${icon(info.symbol)}<span>${esc(bindingLabel)}</span></button>
          <span class="rm-meta"><span data-state="${item.state}">${states[item.state]}</span>
          <button type="button" class="rm-severity-chip" data-rm="severity" data-severity="${severity}"
            aria-label="Уровень · ${severities[severity]}" title="Показать замечания этого уровня">${severities[severity]}</button>
          ${item.assignee ? '<span class="rm-assignee">' + esc(item.assignee) + "</span>" : ""}
          ${/\bcell-(?:image|file)\b/.test(item.evidence) ? '<span class="rm-attachment" role="img" aria-label="Есть вложения" title="Есть вложения">' + icon("paperclip") + '</span>' : ""}</span></div>
          ${Number.isFinite(date.getTime()) ? '<time datetime="' + esc(date.toISOString()) + '" title="' + esc(date.toLocaleString("ru-RU")) + '">' + esc(remarkTime(date)) + "</time>" : ""}</div></article>`;
      }).join("") || `<div class="rm-empty">${icon("comment")}<strong>${items().length ? "Ничего не найдено" : "Замечаний пока нет"}</strong>
        ${items().length ? button("all", "Показать все") : "Запишите замечание здесь или добавьте его через меню пункта."}</div>`;
      markSelected();
    }

    function reveal(id) {
      // Scroll inside the feed only. The editor's scroll and insertion focus stay put.
      cancelAnimationFrame(revealFrame);
      clearTimeout(highlightTimer);
      revealId = id;
      revealFrame = requestAnimationFrame(() => {
        if (!panelOpen || revealId !== id) return;
        const row = feed.querySelector('[data-id="' + CSS.escape(id) + '"]');
        if (!row) return;
        const top = row.getBoundingClientRect().top - feed.getBoundingClientRect().top + feed.scrollTop;
        const target = top - Math.max(8, (feed.clientHeight - row.offsetHeight) / 2);
        const distance = Math.abs(target - feed.scrollTop);
        feed.scrollTo({ top: target, behavior: reduced.matches || distance > feed.clientHeight * 2 ? "instant" : "smooth" });
        row.classList.add("rm-revealed");
        highlightTimer = setTimeout(() => { row.classList.remove("rm-revealed"); revealId = null; }, 2300);
      });
    }
    function sync() {
      if (currentId !== report().reportId) {
        currentId = report().reportId;
        close(false);
        filters = resetFilters();
      }
      back.hidden = !report().remarkSource;
      badges();
      if (!panelOpen) return;
      refs = currentRefs();
      if (filters.ref && !refs.has(filters.ref)) filters.ref = null;
      if (editing) {
        if (editing.isNew || items().some(item => item.id === editing.item.id)) {
          setRef($("rmEditRef").value);
          updateDetailReference();
        } else closeDetail(false);
      }
      renderList();
    }
    function fitFeed(headerBottom) {
      if (workspace.classList.contains("rm-overlay")) return;
      if (!panelOpen) {
        if (small.matches || !widget.offsetHeight) return;
        const scroller = document.scrollingElement;
        const scrollRange = scroller.scrollHeight - scroller.clientHeight;
        // The rest of the editor can scroll even when the checklist sections fit on screen.
        if (!scrollRange || sections.offsetHeight <= scroller.clientHeight - headerBottom) {
          widget.style.removeProperty("--rm-widget-offset");
          return;
        }
        const remaining = Math.max(0, scrollRange - scroller.scrollTop);
        const progress = 1 - Math.min(1, remaining / Math.min(scrollRange, 96));
        const gap = progress ? Math.max(0, workspace.getBoundingClientRect().bottom - rail.getBoundingClientRect().bottom) : 0;
        widget.style.setProperty("--rm-widget-offset", progress * gap + "px");
        return;
      }
      const railBox = rail.getBoundingClientRect();
      const top = Math.max(headerBottom, railBox.top);
      const bottom = Math.max(12, document.documentElement.clientHeight - workspace.getBoundingClientRect().bottom);
      rail.style.setProperty("--rm-feed-top", top + "px");
      rail.style.setProperty("--rm-feed-bottom", bottom + "px");
      rail.style.setProperty("--rm-feed-left", railBox.left + "px");
      rail.style.setProperty("--rm-feed-width", railBox.width + "px");
      const width = Math.round(railBox.width);
      grip.setAttribute("aria-valuemin", "240");
      grip.setAttribute("aria-valuemax", String(maxRailWidth()));
      grip.setAttribute("aria-valuenow", String(width));
      grip.setAttribute("aria-valuetext", width + " пикселей");
    }

    function maxRailWidth() {
      const width = workspace.clientWidth;
      return Math.max(240, Math.floor(Math.min(640, width * .55, width - 436)));
    }

    function resizeRail(requestedWidth) {
      const width = Math.max(240, Math.min(maxRailWidth(), Math.round(requestedWidth)));
      workspace.style.setProperty("--rm-rail-width", width + "px");
      host.layout();
    }

    function rememberRailWidth() {
      const width = workspace.style.getPropertyValue("--rm-rail-width");
      if (width) localStorage.setItem(widthKey, String(parseFloat(width)));
    }

    function resetRailWidth() {
      workspace.style.removeProperty("--rm-rail-width");
      localStorage.removeItem(widthKey);
      host.layout();
    }

    let resizing;
    grip.addEventListener("pointerdown", event => {
      if (event.button !== 0 || resizing) return;
      grip.setPointerCapture(event.pointerId);
      resizing = { id: event.pointerId, x: event.clientX, width: rail.getBoundingClientRect().width };
      grip.setAttribute("data-dragging", "");
    });
    grip.addEventListener("pointermove", event => {
      if (event.pointerId === resizing?.id) resizeRail(resizing.width + resizing.x - event.clientX);
    });
    grip.addEventListener("lostpointercapture", event => {
      if (event.pointerId !== resizing?.id) return;
      resizing = null;
      grip.removeAttribute("data-dragging");
      rememberRailWidth();
    });
    grip.addEventListener("dblclick", resetRailWidth);
    grip.addEventListener("keydown", event => {
      const width = rail.getBoundingClientRect().width;
      const target = { ArrowLeft: width + 16, ArrowRight: width - 16, Home: 240, End: maxRailWidth(), Enter: null }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      if (target === null) resetRailWidth();
      else { resizeRail(target); rememberRailWidth(); }
    });

    function layout() {
      const wide = panel.classList.contains("rm-wide");
      expand.hidden = !detail.hidden;
      expand.title = wide ? "Вернуть в боковую панель" : "Открыть ленту в широком окне";
      expand.setAttribute("aria-label", expand.title);
      expand.querySelector("use").setAttribute("href", wide ? "#icon-panel-right" : "#icon-layout-window");
      const overlay = panelOpen && (small.matches || wide || !detail.hidden);
      workspace.classList.toggle("rm-overlay", overlay);
      workspace.querySelector(".report-card").inert = overlay;
      const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--summary-sticky-top")) || 72;
      fitFeed(top);
      host.layout();
    }
    function open(anchor, ref = null, restrict = false) {
      picker.close();
      host.flush();
      origin = anchor;
      filters = resetFilters();
      if (restrict) filters.ref = ref;
      search.hidden = true; search.value = "";
      const wasOpen = panelOpen;
      panelOpen = true; workspace.classList.add("rm-open");
      panel.hidden = false;
      widget.querySelector("button").setAttribute("aria-expanded", "true");
      refs = currentRefs();
      layout(); renderList();
      if (!wasOpen && !reduced.matches) panel.animate([
        { opacity: 0, transform: "translateX(36px) scale(.98)" }, { opacity: 1, transform: "none" },
      ], { duration: 310, easing: "cubic-bezier(.32,.72,0,1)" });
      feed.scrollTop = 0;
      if (ref !== null && !restrict) void createRemark(ref).catch(cause => error(cause.message));
      else feed.focus({ preventScroll: true });
      toggleHighlight(ref);
    }
    function close(restore = true) {
      closeDetail(false);
      voice.cancel();
      picker.close();
      choiceList.close();
      if (dialog.open) dialog.close();
      if (!panelOpen) return;
      panelOpen = false; panel.hidden = true; panel.classList.remove("rm-wide");
      workspace.classList.remove("rm-open"); toggleHighlight("");
      widget.querySelector("button").setAttribute("aria-expanded", "false");
      layout();
      if (restore) (origin?.getClientRects().length ? origin : shortcut).focus({ preventScroll: true });
    }
    function resetFilter() {
      filters = { ...resetFilters(), order: filters.order }; search.value = ""; search.hidden = true;
    }
    function save(next) {
      if (currentId !== report().reportId) throw new Error("Чек-лист изменился. Откройте замечания заново.");
      host.save(next);
      badges(); refs = currentRefs(); renderList();
    }
    function showDialog(title, body, actions, large = false) {
      picker.close();
      choiceList.close();
      dialog.classList.toggle("rm-large", large);
      dialog.innerHTML = `<div class="rm-head"><h2 id="rmTitle">${title}</h2>${tool("dismiss", "x", "Закрыть окно")}</div>
        <div class="rm-dialog-body">${body}</div><p class="rm-error" role="alert"></p><div class="rm-bottom">${actions}</div>`;
      if (!dialog.open) dialog.showModal();
    }
    function markSelected() {
      for (const row of feed.querySelectorAll(".rm-entry")) {
        const selected = editing?.item.id === row.dataset.id;
        row.classList.toggle("rm-selected", selected);
        row.querySelector(".rm-body").setAttribute("aria-expanded", String(selected));
      }
    }

    function fieldEditor(name, title, placeholder = "", { dictation = false, contextTab = false, hidden = false } = {}) {
      const id = "rmField-" + name;
      return `<div class="rm-field rm-field-editor${contextTab ? " rm-context-field" : ""}" data-detail-field="${name}"${hidden ? " hidden" : ""}>
        <div class="rm-field-heading"><span id="${id}-label"${contextTab ? ' class="pwa-sr-only"' : ""}>${esc(title)}</span>
          <div class="rm-field-actions">${dictation ? voiceTools() : ""}
            ${fileInput}${tool("snippet", "code", "Вставить сниппет · " + title)}
            ${tool("attach", "paperclip", "Прикрепить файл · " + title)}
          </div>
        </div>
        <div id="${id}" name="${name}" class="cell-editor rm-rich-editor" contenteditable="true"
          role="textbox" aria-multiline="true" aria-labelledby="${id}-label" data-placeholder="${esc(placeholder)}"></div>
      </div>`;
    }

    function fieldText(html) {
      const template = document.createElement("template");
      template.innerHTML = html;
      template.content.querySelectorAll(".cell-file, .cell-image, img").forEach(node => node.remove());
      return host.editorText(template.innerHTML);
    }

    function mountEditors(item, files, rich) {
      const custom = new Map(editing.fields.custom.map(field => [field.id, field.text]));
      for (const editor of detail.querySelectorAll(".rm-rich-editor")) {
        const key = editor.getAttribute("name");
        const html = rich.get(key) ?? (textMarkup(custom.get(key) ?? item[key]) +
          files.filter(file => file.field === key).map(fileMarkup).join(""));
        editor.innerHTML = safeEditorHtml(html);
        host.enhanceEditor(editor);
        const value = host.cleanEditor(editor);
        updatePlaceholder(editor);
        editing.histories.set(editor, { initial: value, undo: [value], redo: [], lastType: "", lastTime: 0 });
      }
    }

    function updatePlaceholder(editor) {
      editor.toggleAttribute("data-empty", !editor.textContent.trim() && !editor.querySelector(".cell-image, .cell-file, .cell-code-block"));
    }

    function checkpoint(editor, type) {
      updatePlaceholder(editor);
      const history = editing?.histories.get(editor);
      if (!history) return;
      const value = host.cleanEditor(editor);
      if (value === history.undo.at(-1)) return;
      const now = performance.now();
      const typing = ["insertText", "deleteContentBackward", "deleteContentForward"].includes(type);
      if (typing && history.lastType === type && now - history.lastTime < 450 && history.undo.length > 1) history.undo.pop();
      history.undo.push(value);
      if (history.undo.length > 18) history.undo.shift();
      history.redo.length = 0;
      history.lastType = type;
      history.lastTime = now;
    }

    function editorHistory(editor, redo) {
      const history = editing?.histories.get(editor);
      if (!history) return;
      checkpoint(editor, "");
      if (redo && history.redo.length) history.undo.push(history.redo.pop());
      else if (!redo && history.undo.length > 1) history.redo.push(history.undo.pop());
      else return;
      editor.innerHTML = history.undo.at(-1);
      host.enhanceEditor(editor);
      updatePlaceholder(editor);
      editor.focus({ preventScroll: true });
      const selection = window.getSelection(), caret = document.createRange();
      caret.selectNodeContents(editor);
      caret.collapse(false);
      selection.removeAllRanges();
      selection.addRange(caret);
      history.lastType = "";
      detail.querySelector(".rm-saved").textContent = "";
    }

    function readEditors() {
      const html = new Map();
      for (const editor of detail.querySelectorAll(".rm-rich-editor")) {
        const content = host.cleanEditor(editor);
        if (fieldText(content) || /\bcell-(?:image|file|code-block)\b/.test(content)) html.set(editor.getAttribute("name"), content);
      }
      return html;
    }

    function readDetail(html = readEditors()) {
      const value = {};
      for (const name of ["text", "assignee"]) value[name] = detailInput(name).value.trim();
      for (const name of ["details", ...Object.keys(bugFields)]) value[name] = fieldText(html.get(name) || "");
      value.extra = editing.fields.custom.flatMap(field => html.has(field.id)
        ? [{ id: field.id, title: field.title, text: fieldText(html.get(field.id)) }] : []);
      value.state = detailInput("Статус").value;
      value.severity = normalizeSeverity(detailInput("Уровень").value);
      value.ref = $("rmEditRef").value;
      return value;
    }

    function hasDetailChanges() {
      if (!editing) return false;
      const { item } = editing;
      return detailInput("text").value.trim() !== item.text ||
        detailInput("assignee").value.trim() !== item.assignee ||
        detailInput("Статус").value !== item.state || $("rmEditRef").value !== item.ref ||
        detailInput("Уровень").value !== normalizeSeverity(item.severity) ||
        [...editing.histories].some(([editor, history]) => host.cleanEditor(editor) !== history.initial);
    }

    async function allowLeavingDetail() {
      if (!hasDetailChanges() && !editing?.pendingFiles && !voice.active()) return true;
      return host.confirm("Несохранённые изменения или текущая диктовка могут потеряться.", {
        title: "Выйти из карточки?", confirmText: "Выйти без сохранения",
      });
    }

    async function dismissDetail() {
      if (await allowLeavingDetail()) closeDetail(true);
    }

    function closeDetail(restore) {
      if (detail.hidden) return;
      const selectedId = editing?.item.id;
      picker.close();
      choiceList.close();
      voice.cancel();
      editing = null;
      detail.hidden = true;
      detail.replaceChildren();
      panel.classList.remove("rm-split", "rm-create-mode");
      markSelected();
      layout();
      if (restore) (feed.querySelector('[data-id="' + CSS.escape(selectedId) + '"] .rm-body') || feed).focus({ preventScroll: true });
    }

    async function confirmDelete(item) {
      if (!await host.confirm("Замечание будет удалено из ленты.", {
        title: "Удалить замечание?", confirmText: "Удалить", danger: true,
      })) return;
      if (!unchanged(item)) throw new Error("Замечание изменилось. Откройте его заново.");
      if (editing?.item.id === item.id) closeDetail(true);
      save(items().filter(note => note.id !== item.id));
    }

    function createRemark(ref = "") {
      return edit({ id: uuid(), ref, text: "", details: "", state: "new", severity: defaultSeverity, assignee: "", evidence: "" }, true);
    }

    async function edit(item, isNew = false) {
      if (editing?.item.id === item.id) {
        $("rmDetailsTitle").focus({ preventScroll: true });
        return;
      }
      if (editing && !await allowLeavingDetail()) return;
      if (!panelOpen) return;
      closeDetail(false);
      voice.cancel();
      host.flush();
      refs = currentRefs();
      const files = evidence(item.evidence).map(file => ({
        ...file, field: remarkField(file.field) ? file.field : "details",
      }));
      const rich = richContent(item.evidence);
      const fields = fieldSettings.forRemark(item, files, rich);
      editing = { item, fields, isNew, pendingFiles: 0, histories: new Map() };
      const steps = fields.bugFields.some(([key]) => key === "steps");
      const results = fields.bugFields.filter(([key]) => key !== "steps");
      const switchable = fields.description && steps;
      const activeTab = switchable && !item.details && !rich.has("details") && (item.steps || rich.has("steps")) ? "steps" : "details";
      detail.innerHTML = `<div class="rm-head rm-detail-head">
          ${tool("detail-close", compactDetails.matches ? "arrow-left" : "x", compactDetails.matches ? "К ленте замечаний" : "Закрыть карточку", "rm-detail-close")}
          <h2 id="rmDetailsTitle" tabindex="-1">${isNew ? "Новое замечание" : "Замечание"}</h2>
          <div class="rm-detail-binding">
            ${bindingButton("rmEditRef", "field-select-trigger")}
            ${tool("detail-jump", "external", "Открыть проверку в чек-листе")}
          </div>
        </div>
        <div class="rm-detail-body">
          <div class="rm-main-fields">
            <div class="rm-field rm-field-editor rm-title-field"><label for="rmRemarkTitle">Заголовок</label>
              <textarea name="text" id="rmRemarkTitle" rows="1" maxlength="20000" placeholder="Что нужно исправить?">${esc(item.text)}</textarea>
              ${fields.description || steps ? "" : '<div class="rm-title-actions">' + voiceTools() + '</div>'}</div>
            ${field("Уровень", select("Уровень",
              severityLevels.map(([id, name]) => option(id, name, normalizeSeverity(item.severity))).join("")))}
          </div>
          ${switchable ? `<div class="rm-context-editor">
            <div class="rm-context-tabs" role="group" aria-label="Описание и шаги">
              <button type="button" data-rm="context-tab" value="details" aria-pressed="${activeTab === "details"}" aria-controls="rmField-details">Описание</button>
              <button type="button" data-rm="context-tab" value="steps" aria-pressed="${activeTab === "steps"}" aria-controls="rmField-steps" aria-label="Шаги воспроизведения"><span>Шаги</span><span class="rm-steps-full"> воспроизведения</span></button>
            </div>
            ${fieldEditor("details", "Описание", "Опишите проблему или надиктуйте её…", { dictation: true, contextTab: true, hidden: activeTab !== "details" })}
            ${fieldEditor("steps", bugFields.steps, "Как воспроизвести проблему?", { dictation: true, contextTab: true, hidden: activeTab !== "steps" })}
          </div>` : fields.description
            ? fieldEditor("details", "Описание", "Опишите проблему или надиктуйте её…", { dictation: true })
            : steps ? fieldEditor("steps", bugFields.steps, "Как воспроизвести проблему?", { dictation: true }) : ""}
          ${results.length ? `<div class="rm-results-grid">${results.map(([key, title]) =>
            fieldEditor(key, title, key === "expected" ? "Что должно произойти?" : "Что происходит?")).join("")}</div>` : ""}
          <details class="rm-secondary">
            <summary>Дополнительно ${icon("chevron-down")}</summary>
            <div class="rm-secondary-fields">
              ${field("Статус", select("Статус", Object.entries(states).map(([id, name]) => option(id, name, item.state)).join("")))}
              ${field("Исполнитель", '<input name="assignee" maxlength="150" placeholder="Имя" value="' + esc(item.assignee) + '">')}
              ${fields.custom.map(field => fieldEditor(field.id, field.title)).join("")}
            </div>
          </details>
          ${item.retests?.length ? '<details class="rm-secondary"><summary>История ретеста ' + icon("chevron-down") + '</summary>' +
            item.retests.slice().reverse().map(entry => '<p><strong>Ретест ' + entry.round + ' · ' + esc(entry.status) +
              '</strong> · ' + esc(new Date(entry.finishedAt).toLocaleString("ru-RU")) + '<br>' + textMarkup(entry.comment) + '</p>').join("") +
            '</details>' : ""}
          ${item.bundle ? button("bundle", "Сохранить и открыть подборку", "external", "ghost") : ""}
        </div>
        <p class="rm-error" role="alert"></p>
        <div class="rm-bottom">
          ${isNew ? button("detail-close", "Отмена", "", "ghost") : tool("delete", "trash", "Удалить замечание")}
          <span class="rm-saved" role="status"></span>
          ${isNew ? "" : button("save-share", "На доработку", "send")}${button("save", isNew ? "Создать" : "Сохранить", "", "primary")}
        </div>`;
      detail.hidden = false;
      panel.classList.add("rm-split");
      panel.classList.toggle("rm-create-mode", isNew);
      setRef(item.ref, $("rmEditRef"));
      enhanceSelect(detailInput("Статус"));
      enhanceSelect(detailInput("Уровень"));
      mountEditors(item, files, rich);
      updateDetailReference();
      markSelected();
      layout();
      if (!reduced.matches) detail.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
      if (isNew && !compactDetails.matches) detailInput("text").focus({ preventScroll: true });
      else $("rmDetailsTitle").focus({ preventScroll: true });
    }

    function updateDetailReference() {
      if (!editing) return;
      detail.querySelector('[data-rm="detail-jump"]').hidden = !$("rmEditRef").value;
    }

    function commitEdit() {
      const { item, isNew } = editing;
      host.flush();
      const html = readEditors();
      const value = readDetail(html);
      if (!value.text) {
        detailInput("text").setAttribute("aria-invalid", "true");
        detailInput("text").focus();
        throw new Error("Введите заголовок замечания.");
      }
      if (editing.pendingFiles || voice.active()) throw new Error("Дождитесь завершения загрузки или диктовки.");
      if (!isNew && !unchanged(item)) throw new Error("Замечание изменилось. Откройте его заново.");
      for (const name of ["details", ...Object.keys(bugFields)]) {
        if (value[name].length > 20000) throw new Error("Сократите текст поля до 20 000 символов.");
      }
      if (value.extra.some(field => field.text.length > 20000)) throw new Error("Сократите текст поля до 20 000 символов.");
      const evidence = [...html].map(([key, value]) =>
        '<div data-remark-field="' + key + '" data-remark-content>' + safeEditorHtml(value) + '</div>').join("");
      const next = { ...item, ...value, evidence };
      if (!next.extra.length) delete next.extra;
      if (isNew) next.createdAt = new Date().toISOString();
      for (const key of Object.keys(bugFields)) if (!next[key]) delete next[key];
      if (filters.ref !== null && filters.ref !== next.ref || filters.state && filters.state !== next.state ||
          filters.severity && filters.severity !== next.severity || filters.search) resetFilter();
      if (isNew) {
        closeDetail(false);
        save([...items(), next]);
        const entry = feed.querySelector('[data-id="' + CSS.escape(next.id) + '"] .rm-body');
        (entry || feed).focus({ preventScroll: true });
        panel.querySelector(".rm-announce").textContent = "Добавлено замечание. " + next.text;
      } else {
        editing.item = next;
        for (const [editor, history] of editing.histories) history.initial = host.cleanEditor(editor);
        save(items().map(n => n.id === item.id ? next : n));
        detail.querySelector(".rm-error").textContent = "";
        detail.querySelector(".rm-saved").textContent = "Сохранено";
      }
      reveal(next.id);
      return next;
    }
    function startTransfer(single) {
      host.flush();
      refs = currentRefs();
      const list = single ? [single] : filtered();
      if (!list.length) return;
      const tracker = host.tracker();
      const provider = tracker?.provider === "eva" ? "EVA" : "Jira";
      transfer = { list, reportId: currentId, issueUrl: report().issueUrl, tracker };
      showDialog("Передать на доработку", `<div class="rm-options">
        <div class="rm-pick-head"><strong id="rmPicked"></strong>${button("select-all", "Все", "", "ghost")}${button("select-none", "Снять", "", "ghost")}</div>
        ${list.map(n => `<label class="rm-pick"><input type="checkbox" value="${esc(n.id)}" ${single || scoped() || n.state === "new" ? "checked" : ""}>
          <span class="rm-pick-content"><span class="rm-pick-title">${esc(n.text)}</span><small class="rm-pick-meta"><span>${esc(refs.get(n.ref)?.label || "Без привязки")}</span><span data-state="${n.state}">${states[n.state]}</span><span data-severity="${normalizeSeverity(n.severity)}">${severities[normalizeSeverity(n.severity)]}</span></small></span></label>`).join("")}</div>
        <div class="rm-options">
        ${field("Способ передачи", select("Способ передачи",
          option("link", "QA Report · по ссылке") + option("tracker", provider + (tracker ? " · " + tracker.key : " · указать задачу")) +
          option("bug", "Баг или подзадача") + option("local", "Отдельная подборка в истории")))}
        ${field("Исполнитель в тексте", '<input name="owner" maxlength="150" placeholder="Как в замечаниях">')}
        <label><input type="checkbox" name="context" checked> Названия проверок и разделов</label>
        <label><input type="checkbox" name="files" checked> Вложения замечаний</label>
        <div id="rmPreview"></div><small id="rmExplain"></small></div>`,
        button("copy", "Копировать", "copy") + button("download", "Скачать HTML", "file-down") + button("continue", "Продолжить", "", "primary"), true);
      enhanceSelect(input("Способ передачи"));
      preview();
    }
    function selection() {
      const ids = new Set([...dialog.querySelectorAll(".rm-pick :checked")].map(box => box.value));
      const chosen = transfer.list.filter(n => ids.has(n.id));
      return { ids, rows: model.selection(chosen, refs, {
        context: input("context").checked, files: input("files").checked, assignee: input("owner").value.trim(),
      }, evidence, richContent) };
    }
    function preview() {
      const { rows } = selection(), mode = input("Способ передачи").value;
      $("rmPicked").textContent = "Выбрано " + rows.length + " из " + transfer.list.length;
      $("rmPreview").textContent = model.plain(rows) || "Выберите замечания для передачи";
      $("rmExplain").textContent = mode === "bug" ? "Откроется форма бага для первого замечания. Остальные можно оформить по очереди из подборки." :
        mode === "tracker" && !transfer.tracker ? "Для отправки добавьте ссылку на задачу в чек-листе и снова откройте публикацию." :
        mode === "local" ? "В истории сохранится отдельный чек-лист только с выбранными замечаниями." :
        "Выбор откроется в окне публикации этого чек-листа. Проверьте состав перед отправкой.";
      for (const b of dialog.querySelectorAll(".rm-bottom button")) b.disabled = !rows.length;
    }
    async function runTransfer(action) {
      const { ids, rows } = selection();
      if (!rows.length || transfer.busy) return;
      if (voice.active()) throw new Error("Завершите диктовку перед передачей.");
      if (action === "continue" && hasDetailChanges()) throw new Error("Сохраните изменения в карточке перед переходом.");
      if (action === "continue" && editing?.pendingFiles) throw new Error("Дождитесь загрузки вложений.");
      const current = new Map(items().map(n => [n.id, n]));
      if (transfer.reportId !== report().reportId || transfer.issueUrl !== report().issueUrl ||
          transfer.list.some(n => ids.has(n.id) && !unchanged(n, current.get(n.id)))) {
        throw new Error("Чек-лист изменился. Выберите замечания заново.");
      }
      const title = "Замечания" + (transfer.tracker ? " · " + transfer.tracker.key : "");
      if (action === "copy") {
        await navigator.clipboard.writeText(title + "\n\n" + model.plain(rows));
        dialog.querySelector('[data-rm="copy"]').textContent = "Скопировано";
        return;
      }
      if (action === "download") {
        const a = document.createElement("a");
        const url = URL.createObjectURL(new Blob([model.html(rows, title)], { type: "text/html;charset=utf-8" }));
        a.href = url; a.download = "remarks.html"; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        return;
      }
      const process = transfer;
      process.busy = true; dialog.querySelector('[data-rm="continue"]').disabled = true;
      try {
        const mode = input("Способ передачи").value;
        const isCurrent = () => dialog.open && transfer === process;
        if (mode === "link" || mode === "tracker") {
          await host.publish(mode, { mode: "remarks", ids: [...ids], context: input("context").checked,
            files: input("files").checked, assignee: input("owner").value.trim() }, isCurrent);
        } else await host.prepare(ids, model.asSection(rows, uuid, fileMarkup), mode, isCurrent);
      } finally {
        process.busy = false;
        if (dialog.open && transfer === process) preview();
      }
    }

    function error(message) {
      if (dialog.open) dialog.querySelector(".rm-error").textContent = message;
      else if (!detail.hidden) detail.querySelector(".rm-error").textContent = message;
      else host.toast(message, 7000);
    }
    async function withFiles(editor, insert) {
      const target = editing;
      if (!target?.histories.has(editor)) return;
      target.pendingFiles++;
      try { await insert(); }
      catch (cause) { if (target === editing) error(cause.message); }
      finally { target.pendingFiles--; }
    }
    async function handle(event) {
      const el = event.target.closest("[data-rm]");
      if (!el) return;
      event.stopPropagation();
      const row = el.closest(".rm-entry");
      const item = row && items().find(n => n.id === row.dataset.id);
      const action = el.dataset.rm;
      const field = el.closest(".rm-field-editor");
      if (transfer?.busy) return;
      switch (action) {
        case "source":
          await host.openReport(report().remarkSource);
          open(small.matches ? shortcut : widget.querySelector("button"));
          break;
        case "toggle":
          if (!panelOpen) open(el);
          else if (await allowLeavingDetail()) close();
          break;
        case "open-wide":
          panel.classList.add("rm-wide");
          if (!panelOpen) open(el);
          else {
            layout();
            feed.focus({ preventScroll: true });
          }
          break;
        case "close": if (await allowLeavingDetail()) close(); break;
        case "detail-close": await dismissDetail(); break;
        case "expand": panel.classList.toggle("rm-wide"); layout(); break;
        case "add":
          if (!panelOpen) open(el);
          await createRemark(filters.ref || "");
          break;
        case "bind":
          event.preventDefault();
          host.flush();
          refs = currentRefs();
          picker.open(el, refs, ref => {
            setRef(ref);
            updateDetailReference();
            detail.querySelector(".rm-saved").textContent = "";
          });
          break;
        case "all": case "new": case "free":
          if (!panelOpen) open(el);
          resetFilter();
          if (action === "new") filters.state = "new";
          if (action === "free") filters.ref = "";
          renderList(); feed.scrollTop = 0; break;
        case "severity":
          if (!panelOpen) open(el);
          resetFilter();
          filters.severity = el.dataset.severity;
          renderList(); feed.scrollTop = 0;
          $("rmScope").focus({ preventScroll: true });
          break;
        case "search":
          search.hidden = !search.hidden;
          if (!search.hidden) search.focus();
          else { filters.search = search.value = ""; renderList(); }
          break;
        case "sort": {
          const choose = (label, key, value) => ({
            label, trailingIcon: filters[key] === value ? "check" : "", action() {
              if (key === "state") resetFilter();
              filters[key] = value; renderList(); feed.scrollTop = 0;
            },
          });
          host.menu(el, [choose("По чек-листу", "order", "list"), choose("Сначала новые", "order", "recent"),
            choose("Сначала ранние", "order", "old"), { separator: true },
            ...Object.entries(states).map(([key, label]) => choose(label, "state", key))], "rm-sort-menu");
          break;
        }
        case "jump": case "detail-jump": {
          const ref = refs.get(item?.ref ?? $("rmEditRef").value);
          if (!ref || !await allowLeavingDetail()) break;
          if (small.matches) close(false);
          else { closeDetail(false); panel.classList.remove("rm-wide"); layout(); }
          host.jump(ref.section.id, ref.row?.id);
          toggleHighlight(item.ref);
          break;
        }
        case "more":
          host.menu(el, [
            { label: "На доработку", icon: "send", action: () => startTransfer(item) },
            { label: "Удалить", icon: "trash", danger: true, action: () => { void confirmDelete(item).catch(cause => error(cause.message)); } },
          ]);
          break;
        case "edit": await edit(item); break;
        case "save": commitEdit(); break;
        case "save-share": startTransfer(commitEdit()); break;
        case "delete": await confirmDelete(editing.item); break;
        case "dismiss": dialog.close(); break;
        case "context-tab":
          if (voice.active() || editing.pendingFiles) throw new Error("Дождитесь завершения диктовки или загрузки.");
          for (const tab of detail.querySelectorAll('[data-rm="context-tab"]')) tab.setAttribute("aria-pressed", String(tab === el));
          for (const editor of detail.querySelectorAll(".rm-context-field")) editor.hidden = editor.dataset.detailField !== el.value;
          detail.querySelector(".rm-error").textContent = "";
          break;
        case "attach": field.querySelector("[data-remark-files]").click(); break;
        case "snippet": host.insertCode(field.querySelector(".rm-rich-editor")); break;
        case "voice": await voice.toggle(el, field.querySelector(".rm-rich-editor, textarea")); break;
        case "voice-cancel": voice.cancel("Диктовка отменена"); break;
        case "share": startTransfer(); break;
        case "select-all": case "select-none":
          for (const box of dialog.querySelectorAll(".rm-pick input")) box.checked = action === "select-all";
          preview(); break;
        case "bundle": {
          const saved = commitEdit();
          await host.openReport(saved.bundle); break;
        }
        case "copy": case "download": case "continue": await runTransfer(action); break;
      }
    }
    const click = event => handle(event).catch(cause => error(cause.message));
    for (const holder of [dialog, panel, widget, shortcut, back]) holder.addEventListener("click", click);
    detail.addEventListener("change", event => {
      if (!event.target.matches("[data-remark-files]")) return;
      const editor = event.target.closest("[data-detail-field]").querySelector(".rm-rich-editor");
      const files = [...event.target.files];
      event.target.value = "";
      if (files.length) void host.insertFiles(editor, files).catch(cause => error(cause.message));
    });
    detail.addEventListener("input", event => {
      if (!event.target.closest("#rmRefPicker")) {
        event.target.removeAttribute("aria-invalid");
        detail.querySelector(".rm-saved").textContent = "";
        if (event.target.matches(".rm-rich-editor")) checkpoint(event.target, event.inputType || "");
      }
    });
    detail.addEventListener("mousedown", event => {
      if (event.target.closest('[data-rm="attach"], [data-rm="snippet"], [data-rm="voice"]')) event.preventDefault();
    });
    for (const holder of [dialog, panel]) holder.addEventListener("keydown", event => {
      if (holder !== panel) { event.stopPropagation(); return; }
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (voice.cancel("Диктовка отменена")) return;
        if (editing) void dismissDetail().catch(cause => error(cause.message));
        else if (!search.hidden) { filters.search = search.value = ""; search.hidden = true; renderList(); }
        else if (!small.matches && panel.classList.contains("rm-wide")) {
          panel.classList.remove("rm-wide");
          layout();
        } else close();
      }
      const command = event.metaKey || event.ctrlKey;
      if (event.key === "Enter" && command && detail.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        try { commitEdit(); } catch (cause) { error(cause.message); }
      }
      if (command && ["KeyZ", "KeyY"].includes(event.code) && detail.contains(event.target)) {
        event.stopPropagation();
        const editor = event.target.closest(".rm-rich-editor");
        if (editor) {
          event.preventDefault();
          editorHistory(editor, event.code === "KeyY" || event.shiftKey);
        }
      }
    });
    dialog.addEventListener("cancel", event => { if (transfer?.busy) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      if (!dialog.open) { choiceList.close(); transfer = null; dialog.replaceChildren(); }
    });
    dialog.addEventListener("input", () => { if (transfer && !transfer.busy) preview(); });
    search.addEventListener("input", () => { filters.search = search.value; renderList(); feed.scrollTop = 0; });
    for (const container of [sections, feed]) {
      container.addEventListener("pointerover", e => {
        const el = e.target.closest(".rm-entry, [data-rm-badge]");
        if (panelOpen && el && !el.contains(e.relatedTarget)) toggleHighlight(el.dataset.ref || el.dataset.rmBadge);
      });
      container.addEventListener("pointerout", e => {
        const el = e.target.closest(".rm-entry, [data-rm-badge]");
        if (panelOpen && el && !el.contains(e.relatedTarget)) toggleHighlight("");
      });
    }
    small.addEventListener("change", () => { if (panelOpen) layout(); });
    const workspaceObserver = new ResizeObserver(host.layout);
    workspaceObserver.observe(workspace);
    workspaceObserver.observe(widget);
    compactDetails.addEventListener("change", () => {
      if (!editing) return;
      const button = detail.querySelector(".rm-detail-close");
      const label = compactDetails.matches ? "К ленте замечаний" : "Закрыть карточку";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.innerHTML = icon(compactDetails.matches ? "arrow-left" : "x");
      if (compactDetails.matches && !detail.contains(document.activeElement)) $("rmDetailsTitle").focus({ preventScroll: true });
    });
    return { sync, badge, open, close, fitFeed, withFiles, editorHistory,
      cancelVoice: voice.cancel, fillSettings: fieldSettings.fill, saveSettings: fieldSettings.save };
  }
  function publicationPicker(container, source, preset, change, additionsOnly = false) {
    const refs = model.references(source, root.ChecklistNumbering, pointTitle);
    const list = model.filter(source.remarks || [], refs);
    const selected = new Set(preset?.ids || list.filter(item => item.state !== "closed").map(item => item.id));
    const mode = preset?.mode || "checklist";
    const tracker = container.id === "publishContent";
    container.hidden = !list.length && !preset;
    container.innerHTML = '<fieldset class="share-report-options rm-scope-modes"><legend>Состав публикации</legend>' +
      '<div class="ui-mode-switch">' +
      Object.entries(model.publicationLabels).map(([value, label]) =>
        '<label><input type="radio" name="' + container.id + '" value="' + value + '"' +
          (mode === value ? ' checked' : '') + '><span class="ui-mode-option">' +
          (value === "both" ? '<span class="rm-mode-full">' + label + '</span><span class="rm-mode-short">Вместе</span>' : label) +
          '</span></label>').join("") +
      '</div></fieldset><div class="rm-scope-settings"><p class="share-report-hint"></p>' +
      '<details><summary>Выбрать замечания <strong></strong></summary>' +
      '<div class="rm-scope-actions"><button type="button" value="all">Все</button><button type="button" value="new">Новые</button>' +
      '<button type="button" value="none">Снять выбор</button></div><div class="rm-scope-list">' +
      list.map(item => '<label><input type="checkbox" value="' + esc(item.id) + '"' + (selected.has(item.id) ? ' checked' : '') +
        '><span>' + esc(item.text) + '<small>' + esc([states[item.state], severities[normalizeSeverity(item.severity)],
          refs.get(item.ref)?.label || "Без привязки"].join(" · ")) + '</small></span></label>').join("") +
      '</div></details><label><input type="checkbox" data-context' + ((preset?.context ?? tracker) ? " checked" : "") +
      '>Названия проверок и разделов</label><label><input type="checkbox" data-files' + (preset?.files === false ? "" : " checked") +
      '>Вложения замечаний</label>' + (preset?.assignee ? '<label>Исполнитель в тексте <input type="text" maxlength="150" value="' +
        esc(preset.assignee) + '"></label>' : '') + '</div>';
    const boxes = [...container.querySelectorAll(".rm-scope-list input")];
    if (additionsOnly) {
      container.querySelector("details").open = true;
      boxes.forEach(box => { box.disabled = box.checked; });
    }
    const settings = container.querySelector(".rm-scope-settings");
    const context = container.querySelector("[data-context]");
    const read = () => {
      const mode = container.querySelector("input[type=radio]:checked").value;
      if (mode === "checklist") return null;
      return { mode, ids: boxes.filter(box => box.checked).map(box => box.value), context: context.checked,
        files: container.querySelector("[data-files]").checked, assignee: container.querySelector("input[type=text]")?.value.trim() || "" };
    };
    function render() {
      const scope = read();
      settings.hidden = !scope;
      container.parentElement.dataset.content = scope?.mode || "checklist";
      const types = container.parentElement.querySelector(".share-report-composition details:has(.share-report-attachments)");
      if (types) types.querySelector(".share-report-setting-label").textContent = scope ? "Типы вложений" : "Вложения";
      if (!scope) return;
      settings.querySelector("strong").textContent = scope.ids.length + " из " + list.length;
      settings.querySelector("p").textContent = !list.length ? "В исходной ленте больше нет замечаний." :
        scope.mode === "both" ? (container.id === "shareContent" ? "Чек-лист для справки. Ответы и ретест доступны только у замечаний. " : "Замечания появятся отдельной таблицей. ") +
          "Фильтры чек-листа не меняют выбор замечаний. У исключённых пунктов скроются названия." :
          "Войдут только отмеченные замечания. Номера связанных пунктов сохранятся.";
    }
    let useDefaultContext = !preset;
    container.onchange = event => {
      if (event.target === context) useDefaultContext = false;
      if (event.target.type === "radio" && useDefaultContext) context.checked = tracker || event.target.value === "both";
      render(); change();
    };
    container.onclick = event => {
      const button = event.target.closest("button");
      if (!button) return;
      boxes.forEach((box, index) => { box.checked = button.value === "all" || button.value === "new" && list[index].state === "new"; });
      render(); change();
    };
    render();
    return read;
  }

  function publicationSection(source, scope, visible) {
    const refs = model.references(source, root.ChecklistNumbering, pointTitle);
    return model.publicationSection(source, scope, refs, visible, evidence, richContent, fileMarkup);
  }
  root.QaRemarksUI = { init, publicationPicker, publicationSection };
})(window);
