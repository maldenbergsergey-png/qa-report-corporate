/* Side panel for the checklist editor. Keeps transient UI out of the document. */
(function (root) {
  "use strict";
  const model = root.QaRemarks;
  const { escape: esc, states, refKey } = model;
  const icon = (name, className = "") => `<svg class="ui-icon${className ? " " + className : ""}" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
  const tool = (action, name, label, extra = "") =>
    `<button type="button" class="rm-icon ${extra}" data-rm="${action}" title="${esc(label)}" aria-label="${esc(label)}">${icon(name)}</button>`;
  const button = (action, text, name = "", style = "secondary") =>
    `<button type="button" class="button button-${style}" data-rm="${action}">${name ? icon(name) : ""}${esc(text)}</button>`;
  const option = (value, label, selected) =>
    `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`;
  const field = (title, markup) => `<label class="rm-field"><span>${title}</span>${markup}</label>`;
  const select = (name, content) => `<span class="rm-select"><select aria-label="${name}" name="${name}">${content}</select>${icon("chevron-down")}</span>`;
  const fileInput = '<input type="file" multiple hidden data-remark-files>';
  const uuid = () => crypto.randomUUID();
  const fileMarkup = file => root.QaReportAttachments.render(file);
  const renderEvidence = files => files.map(fileMarkup).join("");
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const resetFilters = () => ({ ref: null, state: "", search: "", order: "list" });

  // Never mount markup supplied by a document. Only reconstruct local evidence.
  function evidence(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return [...template.content.querySelectorAll("img, .cell-file")].map(node => {
      const dataUrl = node.getAttribute("src") || node.dataset.dataUrl || "";
      const mime = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,[a-z0-9+/]*={0,2}$/i.exec(dataUrl)?.[1];
      if (!mime) return null;
      return { id: node.dataset.attachmentId || uuid(), name: node.dataset.fileName || "Вложение",
        type: /^image\/(png|jpeg|gif|webp)$/i.test(mime) ? mime : "application/octet-stream",
        size: Number(node.dataset.fileSize) || 0, dataUrl };
    }).filter(Boolean);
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
        label.textContent = entry.label;
        const title = searchKey(entry.title);
        const position = terms.map(term => title.indexOf(term)).find(index => index >= 96);
        if (position !== undefined) {
          const excerpt = "…" + entry.title.slice(position - 32, position + 90).trim() + "…";
          label.textContent = [entry.number, excerpt].filter(Boolean).join(" · ");
        }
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
        get label() { return ref.label; },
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

  function init(host) {
    const $ = id => document.getElementById(id);
    const workspace = $("reportWorkspace"), widget = $("remarksWidget");
    const panel = $("remarksPanel"), shortcut = $("remarksShortcut"), sections = $("sections");
    const back = document.createElement("button");
    back.type = "button"; back.id = "rmSource"; back.className = "report-status-filter-trigger";
    back.dataset.rm = "source"; back.hidden = true; back.textContent = "К чек-листу";
    shortcut.before(back);
    const dialog = document.createElement("dialog");
    dialog.className = "rm-dialog"; dialog.setAttribute("aria-labelledby", "rmTitle");
    document.body.append(dialog);
    const report = host.report, items = () => report().remarks || [];
    const picker = createRefPicker();
    function bindingButton(id, variant) {
      return `<button type="button" id="${id}" class="ui-select-trigger ${variant}" data-rm="bind" aria-haspopup="dialog" aria-controls="rmRefPicker" aria-expanded="false">${icon("link")}<span class="ui-select-label"></span>${icon("chevron-down", "ui-select-chevron")}</button>`;
    }
    let currentId, refs = new Map(), filters = resetFilters(), origin, editing, transfer;
    let staged = [], revealId, highlightTimer, revealFrame, reading = false;
    let panelOpen = false;
    const small = matchMedia("(max-width: 900px)");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const input = name => dialog.querySelector('[name="' + name + '"]');
    const filtered = () => model.filter(items(), refs, filters);
    // Background saves normalize field order without changing the note.
    const unchanged = (note, current = items().find(item => item.id === note.id)) => current &&
      Object.keys(current).length === Object.keys(note).length && Object.keys(current).every(key => current[key] === note[key]);
    const scoped = () => filters.ref !== null || filters.state || filters.search.trim();
    const currentRefs = () => model.references(report(), root.ChecklistNumbering, pointTitle);

    widget.innerHTML = `
      <button type="button" class="rm-widget-title" data-rm="toggle" aria-controls="remarksPanel">${icon("comment")}Замечания <b data-rm-count></b>${icon("arrow-right")}</button>
      <div class="rm-metrics"><button type="button" data-rm="new">Новые <b></b></button><button type="button" data-rm="free">Без привязки <b></b></button></div>
      ${button("add", "Записать замечание", "plus")}`;
    panel.innerHTML = `
      <div class="rm-head">
        <h2 id="rmHeading">Замечания <b data-rm-count></b></h2>
        <div>${button("share", "На доработку", "send", "primary")}${tool("expand", "focus", "Развернуть ленту")}${tool("close", "x", "Закрыть замечания")}</div>
      </div>
      <div class="rm-tabs"><button type="button" data-rm="all">Все</button><button type="button" data-rm="new">Новые</button><button type="button" data-rm="free">Без привязки</button>
        ${tool("search", "search", "Поиск замечаний")}${tool("sort", "history-sort", "Сортировка и статусы")}
      </div>
      <input id="rmSearch" type="search" hidden aria-label="Поиск замечаний" placeholder="Найти замечание">
      <button type="button" id="rmScope" data-rm="all" hidden><span></span>${icon("x")}</button>
      <div id="rmFeed" tabindex="-1" aria-label="Лента замечаний"></div>
      <div class="rm-footer"><div class="rm-composer">
        <textarea rows="1" id="rmInput" maxlength="20000" placeholder="Записать замечание…" aria-label="Новое замечание" title="Enter — записать, Shift+Enter — новая строка"></textarea>
        <div class="rm-files"></div>
        <div class="rm-tools">
          ${bindingButton("rmRef", "rm-bind")}
          ${fileInput}${tool("attach", "paperclip", "Прикрепить файл")}${tool("submit", "arrow-up", "Записать замечание (Enter)")}
        </div>
      </div><div class="rm-announce" role="status"></div></div>`;
    const feed = $("rmFeed"), composer = $("rmInput"), binding = $("rmRef"), search = $("rmSearch");

    function setRef(ref, trigger = binding) {
      const target = refs.get(ref);
      trigger.value = target ? ref : "";
      const label = target?.label || (trigger === binding ? "Привязать…" : "Без привязки");
      trigger.querySelector(".ui-select-label").textContent = label;
      trigger.title = target ? target.label : "Привязать к пункту или разделу";
      trigger.setAttribute("aria-label", "Привязка замечания · " + (target?.label || "Без привязки"));
      trigger.classList.toggle("is-linked", Boolean(target));
    }
    function resize() {
      composer.style.height = "auto";
      composer.style.height = composer.scrollHeight + "px";
      panel.querySelector('[data-rm="submit"]').disabled = !composer.value.trim() || reading;
    }
    function renderFiles(container, files) {
      container.querySelector(".rm-files").innerHTML = files.map((file, i) =>
        `<div class="rm-file" data-index="${i}"><a href="${esc(file.dataUrl)}" download="${esc(file.name)}" title="${esc(file.name)}">${file.type.startsWith("image/") ? '<img alt="" src="' + esc(file.dataUrl) + '">' : icon("paperclip")}<span>${esc(file.name)}</span></a>${tool("remove", "x", "Убрать файл")}</div>`).join("");
    }
    function toggleHighlight(key) {
      for (const highlighted of workspace.querySelectorAll(".rm-linked")) highlighted.classList.remove("rm-linked");
      const ref = refs.get(key);
      if (!ref) return;
      const target = ref.row ? 'tr[data-row-id="' + CSS.escape(ref.row.id) + '"]'
        : '.check-section[data-section-id="' + CSS.escape(ref.section.id) + '"] .section-header';
      sections.querySelector(target)?.classList.add("rm-linked");
      for (const node of feed.querySelectorAll("[data-ref]")) if (node.dataset.ref === key) node.classList.add("rm-linked");
    }
    function badges() {
      const counts = new Map();
      for (const item of items()) counts.set(item.ref, (counts.get(item.ref) || 0) + 1);
      for (const badge of sections.querySelectorAll("[data-rm-badge]")) {
        const count = counts.get(badge.dataset.rmBadge) || 0;
        const label = count ? "Показать замечания · " + count : "Добавить замечание к разделу";
        badge.hidden = !count && badge.dataset.rmBadge.startsWith("row:");
        badge.title = label; badge.setAttribute("aria-label", label);
        badge.querySelector("span").textContent = count > 99 ? "99+" : count || "+";
      }
      for (const section of sections.querySelectorAll(".check-section")) {
        section.classList.toggle("rm-has-counts", !!section.querySelector("tr [data-rm-badge]:not([hidden])"));
      }
      for (const count of workspace.querySelectorAll("[data-rm-count]")) count.textContent = items().length;
      widget.querySelector('[data-rm="new"] b').textContent = items().filter(item => item.state === "new").length;
      widget.querySelector('[data-rm="free"] b').textContent = counts.get("") || 0;
      shortcut.title = "Замечания · " + items().length;
      host.layout();
    }
    function badge(key) {
      const el = document.createElement("button");
      el.type = "button"; el.className = "rm-badge"; el.dataset.rmBadge = key;
      el.innerHTML = icon("remark-count") + "<span></span>";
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
      const label = filters.ref ? refs.get(filters.ref)?.label : states[filters.state];
      scope.hidden = !label || !filters.ref && filters.state === "new";
      scope.firstElementChild.textContent = label || "";
      for (const b of panel.querySelectorAll(".rm-tabs button:not(.rm-icon)")) {
        b.setAttribute("aria-pressed", String(({ all: !filters.state && filters.ref === null, new: filters.state === "new", free: filters.ref === "" })[b.dataset.rm]));
      }
      panel.querySelector('[data-rm="share"]').disabled = !list.length;
      let group;
      feed.innerHTML = list.map((item, index) => {
        const ref = refs.get(item.ref);
        const section = ref?.section || null;
        const heading = group !== section && filters.order === "list" ? "<h3>" + esc(section ? section.title || "Раздел" : "Без привязки") + "</h3>" : "";
        group = section;
        const date = new Date(item.createdAt);
        const mark = ref ? (ref.row ? "" : icon("layers")) + esc(ref.number || (ref.row ? "№" : "")) : icon("unlink");
        const target = ref ? "К проверке · " + ref.label : "Изменить привязку";
        const next = item.ref && item.ref === list[index + 1]?.ref;
        return heading + `<article class="rm-entry${next ? " rm-chain" : ""}" data-id="${esc(item.id)}" data-ref="${esc(item.ref)}">
          <button type="button" data-rm="${ref ? "jump" : "edit"}" class="rm-marker" aria-label="${esc(target)}" title="${esc(target)}">${mark}</button>
          <button type="button" data-rm="edit" class="rm-body"><span class="rm-text">${esc(item.text)}</span>
          <span class="rm-meta"><span data-state="${item.state}">${states[item.state]}</span>
          ${item.assignee ? "<span>" + esc(item.assignee) + "</span>" : ""}${item.evidence ? icon("paperclip") : ""}
          ${Number.isFinite(date.getTime()) ? '<time title="' + esc(date.toLocaleString("ru-RU")) + '">' + time.format(date) + "</time>" : ""}</span></button>
          ${tool("more", "more", "Действия с замечанием")}</article>`;
      }).join("") || `<div class="rm-empty">${icon("comment")}<strong>${items().length ? "Ничего не найдено" : "Замечаний пока нет"}</strong>
        ${items().length ? button("all", "Показать все") : "Запишите замечание здесь или добавьте его через меню пункта."}</div>`;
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
        composer.value = ""; staged = []; reading = false;
        renderFiles(panel, staged); setRef("");
        filters = resetFilters();
      }
      back.hidden = !report().remarkSource;
      badges();
      if (!panelOpen) return;
      refs = currentRefs();
      if (filters.ref && !refs.has(filters.ref)) filters.ref = null;
      setRef(binding.value); renderList();
    }
    function layout() {
      const expand = panel.querySelector('[data-rm="expand"]');
      expand.title = panel.classList.contains("rm-wide") ? "Вернуться к чек-листу" : "Развернуть ленту";
      expand.setAttribute("aria-label", expand.title);
      const overlay = panelOpen && (small.matches || panel.classList.contains("rm-wide"));
      workspace.classList.toggle("rm-overlay", overlay);
      workspace.querySelector(".report-card").inert = overlay;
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
      shortcut.setAttribute("aria-expanded", "true");
      widget.querySelector("button").setAttribute("aria-expanded", "true");
      refs = currentRefs();
      setRef(ref === null && (composer.value || staged.length) ? binding.value : ref);
      layout(); renderList(); resize();
      if (!wasOpen && !reduced.matches) panel.animate([
        { opacity: 0, transform: "translateX(36px) scale(.98)" }, { opacity: 1, transform: "none" },
      ], { duration: 310, easing: "cubic-bezier(.32,.72,0,1)" });
      feed.scrollTop = 0;
      if (ref !== null && !restrict) composer.focus({ preventScroll: true });
      else feed.focus({ preventScroll: true });
      toggleHighlight(ref);
    }
    function close(restore = true) {
      picker.close();
      if (dialog.open) dialog.close();
      if (!panelOpen) return;
      panelOpen = false; panel.hidden = true; panel.classList.remove("rm-wide");
      workspace.classList.remove("rm-open"); toggleHighlight("");
      shortcut.setAttribute("aria-expanded", "false");
      widget.querySelector("button").setAttribute("aria-expanded", "false");
      layout();
      if (restore) (origin?.getClientRects().length ? origin : shortcut).focus({ preventScroll: true });
    }
    function resetFilter() {
      if (filters.ref !== null && !composer.value && !staged.length) setRef("");
      filters = { ...resetFilters(), order: filters.order }; search.value = ""; search.hidden = true;
    }
    function save(next) {
      if (currentId !== report().reportId) throw new Error("Чек-лист изменился. Откройте замечания заново.");
      host.save(next);
      badges(); refs = currentRefs(); renderList();
    }
    function submit() {
      if (reading || !composer.value.trim()) return;
      const item = { id: uuid(), createdAt: new Date().toISOString(), ref: binding.value, text: composer.value.trim(),
        state: "new", details: "", assignee: "", evidence: renderEvidence(staged) };
      if (filters.search || filters.state && filters.state !== "new" || filters.ref !== null && filters.ref !== item.ref) resetFilter();
      save([...items(), item]);
      staged = []; composer.value = ""; renderFiles(panel, staged); setRef(filters.ref || ""); resize();
      composer.focus({ preventScroll: true });
      panel.querySelector(".rm-announce").textContent = "Добавлено замечание. " + item.text;
      reveal(item.id);
    }
    function showDialog(title, body, actions, large = false) {
      picker.close();
      dialog.classList.toggle("rm-large", large);
      dialog.innerHTML = `<div class="rm-head"><h2 id="rmTitle">${title}</h2>${tool("dismiss", "x", "Закрыть окно")}</div>
        <div class="rm-dialog-body">${body}</div><p class="rm-error" role="alert"></p><div class="rm-bottom">${actions}</div>`;
      if (!dialog.open) dialog.showModal();
    }
    function confirmDelete(item) {
      editing = { item };
      showDialog("Удалить замечание?", "<p>" + esc(item.text) + "</p>", button("dismiss", "Отмена") + button("confirm-delete", "Удалить", "trash", "danger"));
    }
    function edit(item) {
      host.flush();
      editing = { item, files: evidence(item.evidence) };
      refs = currentRefs();
      showDialog("Замечание", `
        ${field("Что нужно исправить", '<textarea name="text" rows="3" maxlength="20000">' + esc(item.text) + "</textarea>")}
        ${field("Подробности", '<textarea name="details" rows="3" maxlength="20000" placeholder="Шаги, окружение, ожидаемый результат">' + esc(item.details) + "</textarea>")}
        ${field("Привязка", bindingButton("rmEditRef", "field-select-trigger"))}
        <div class="rm-fields">${field("Статус", select("Статус", Object.entries(states).map(([id, name]) => option(id, name, item.state)).join("")))}
        ${field("Исполнитель", '<input name="assignee" maxlength="150" placeholder="Имя" value="' + esc(item.assignee) + '">')}</div>
        <div><div class="rm-files"></div>${fileInput}${button("attach", "Добавить файл", "paperclip")}</div>
        ${item.bundle ? button("bundle", "Сохранить и открыть подборку", "external", "ghost") : ""}`,
        tool("delete", "trash", "Удалить замечание") + button("save-share", "На доработку", "send") + button("save", "Сохранить", "", "primary"));
      setRef(item.ref, $("rmEditRef"));
      renderFiles(dialog, editing.files);
      input("text").focus();
    }
    function commitEdit() {
      const { item, files } = editing;
      if (!input("text").value.trim()) throw new Error("Введите текст замечания.");
      if (reading) throw new Error("Дождитесь загрузки вложений.");
      if (!unchanged(item)) {
        throw new Error("Замечание изменилось. Откройте его заново.");
      }
      const next = { ...item, text: input("text").value.trim(), details: input("details").value.trim(),
        state: input("Статус").value, assignee: input("assignee").value.trim(), ref: $("rmEditRef").value, evidence: renderEvidence(files) };
      if (filters.ref !== null && filters.ref !== next.ref || filters.state && filters.state !== next.state || filters.search) resetFilter();
      save(items().map(n => n.id === item.id ? next : n));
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
      editing = null;
      showDialog("Передать на доработку", `<div class="rm-options">
        <div class="rm-pick-head"><strong id="rmPicked"></strong>${button("select-all", "Все", "", "ghost")}${button("select-none", "Снять", "", "ghost")}</div>
        ${list.map(n => `<label class="rm-pick"><input type="checkbox" value="${esc(n.id)}" ${single || scoped() || n.state === "new" ? "checked" : ""}>
          <span>${esc(n.text)}<small>${esc(refs.get(n.ref)?.label || "Без привязки")} · ${states[n.state]}</small></span></label>`).join("")}</div>
        <div class="rm-options">
        ${field("Способ передачи", select("Способ передачи",
          option("link", "QA Report · по ссылке") + option("tracker", provider + (tracker ? " · " + tracker.key : " · указать задачу")) +
          option("bug", "Баг или подзадача") + option("local", "Отдельная подборка в истории")))}
        ${field("Исполнитель в тексте", '<input name="owner" maxlength="150" placeholder="Как в замечаниях">')}
        <label><input type="checkbox" name="context" checked> Названия проверок и разделов</label>
        <label><input type="checkbox" name="files" checked> Вложения замечаний</label>
        <div id="rmPreview"></div><small id="rmExplain"></small></div>`,
        button("copy", "Копировать", "copy") + button("download", "Скачать HTML", "file-down") + button("continue", "Продолжить", "", "primary"), true);
      preview();
    }
    function selection() {
      const ids = new Set([...dialog.querySelectorAll(".rm-pick :checked")].map(box => box.value));
      const chosen = transfer.list.filter(n => ids.has(n.id));
      return { ids, rows: model.selection(chosen, refs, {
        context: input("context").checked, files: input("files").checked, assignee: input("owner").value.trim(),
      }, evidence) };
    }
    function preview() {
      const { rows } = selection(), mode = input("Способ передачи").value;
      $("rmPicked").textContent = "Выбрано " + rows.length + " из " + transfer.list.length;
      $("rmPreview").textContent = model.plain(rows) || "Выберите замечания для передачи";
      $("rmExplain").textContent = mode === "bug" ? "Откроется форма бага для первого замечания. Остальные можно оформить по очереди из подборки." :
        mode === "local" ? "В истории сохранится отдельный чек-лист только с выбранными замечаниями." :
        "Подборка сохранится в истории. Подтвердите публикацию в следующем окне. Статусы в исходной ленте меняются вручную.";
      for (const b of dialog.querySelectorAll(".rm-bottom button")) b.disabled = !rows.length;
    }
    async function runTransfer(action) {
      const { ids, rows } = selection();
      if (!rows.length || transfer.busy) return;
      if (action === "continue" && (composer.value.trim() || staged.length || reading)) {
        throw new Error("В поле ввода осталось замечание. Сохраните его перед переходом в подборку.");
      }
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
        await host.prepare(ids, model.asSection(rows, uuid, fileMarkup), input("Способ передачи").value,
          () => dialog.open && transfer === process);
      } finally {
        process.busy = false;
        if (dialog.open && transfer === process) preview();
      }
    }

    function error(message) {
      if (dialog.open) dialog.querySelector(".rm-error").textContent = message;
      else host.toast(message, 7000);
    }
    async function attach(files, holder) {
      if (reading || !files.length) return;
      const id = currentId, filesAtStart = holder === panel ? staged : editing?.files;
      if (!filesAtStart) return;
      reading = true; resize();
      try {
        for (const file of files) {
          const limit = root.QaReportAttachmentLimits.fileError(file, host.limits());
          if (limit) throw new Error(limit);
          const dataUrl = await host.read(file);
          if (id !== currentId || filesAtStart !== (holder === panel ? staged : editing?.files)) return;
          const data = { id: uuid(), name: file.name, type: file.type || "application/octet-stream", size: file.size, dataUrl };
          fileMarkup(data);
          filesAtStart.push(data);
          renderFiles(holder, filesAtStart);
        }
      } catch (cause) { error(cause.message); }
      finally { if (id === currentId) { reading = false; resize(); } }
    }
    async function handle(event) {
      const el = event.target.closest("[data-rm]");
      if (!el) return;
      event.stopPropagation();
      const row = el.closest(".rm-entry");
      const item = row && items().find(n => n.id === row.dataset.id);
      const action = el.dataset.rm;
      const holder = dialog.contains(el) ? dialog : panel;
      if (transfer?.busy) return;
      switch (action) {
        case "source":
          await host.openReport(report().remarkSource);
          open(small.matches ? shortcut : widget.querySelector("button"));
          break;
        case "toggle": if (panelOpen) close(); else open(el); break;
        case "close": close(); break;
        case "expand": {
          panel.classList.toggle("rm-wide"); layout(); resize(); break;
        }
        case "add": open(el, ""); break;
        case "submit": submit(); break;
        case "bind":
          event.preventDefault();
          host.flush();
          refs = currentRefs();
          picker.open(el, refs, ref => {
            setRef(ref, el);
            if (el === binding) composer.focus({ preventScroll: true });
          });
          break;
        case "all": case "new": case "free":
          if (!panelOpen) open(el);
          resetFilter();
          if (action === "new") filters.state = "new";
          if (action === "free") { filters.ref = ""; if (!composer.value) setRef(""); }
          renderList(); feed.scrollTop = 0; break;
        case "search":
          search.hidden = !search.hidden;
          if (!search.hidden) search.focus();
          else { filters.search = search.value = ""; renderList(); }
          break;
        case "sort": {
          const choose = (label, key, value) => ({
            label, icon: filters[key] === value ? "check" : "", action() {
              if (key === "state") resetFilter();
              filters[key] = value; renderList(); feed.scrollTop = 0;
            },
          });
          host.menu(el, [choose("По чек-листу", "order", "list"), choose("Сначала новые", "order", "recent"),
            choose("Сначала ранние", "order", "old"), { separator: true },
            ...Object.entries(states).map(([key, label]) => choose(label, "state", key))]);
          break;
        }
        case "jump": {
          const ref = refs.get(item.ref);
          if (!ref) break;
          if (small.matches) close(false);
          else { panel.classList.remove("rm-wide"); layout(); }
          host.jump(ref.section.id, ref.row?.id);
          toggleHighlight(item.ref);
          break;
        }
        case "more":
          host.menu(el, [
            { label: "Изменить", icon: "pencil", action: () => edit(item) },
            { label: "На доработку", icon: "send", action: () => startTransfer(item) },
            { label: "Удалить", icon: "trash", danger: true, action: () => confirmDelete(item) },
          ]);
          break;
        case "edit": edit(item); break;
        case "save": case "save-share": {
          const saved = commitEdit();
          if (action === "save") dialog.close(); else startTransfer(saved); break;
        }
        case "delete": confirmDelete(editing.item); break;
        case "confirm-delete":
          if (!unchanged(editing.item)) throw new Error("Замечание изменилось. Откройте его заново.");
          save(items().filter(n => n.id !== editing.item.id)); dialog.close(); break;
        case "dismiss": dialog.close(); break;
        case "attach": holder.querySelector("[data-remark-files]").click(); break;
        case "remove": {
          const files = holder === panel ? staged : editing.files;
          files.splice(Number(el.closest("[data-index]").dataset.index), 1);
          renderFiles(holder, files); break;
        }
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
    for (const holder of [dialog, panel]) {
      holder.addEventListener("change", event => {
        if (event.target.matches("[data-remark-files]")) {
          void attach(Array.from(event.target.files), holder); event.target.value = "";
        }
      });
      holder.addEventListener("paste", event => {
        if (!event.clipboardData.files.length || !event.target.matches("textarea")) return;
        event.stopPropagation(); event.preventDefault();
        void attach([...event.clipboardData.files], holder);
      });
      holder.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.isComposing) return;
        if (holder === panel && event.key === "Escape") {
          event.preventDefault();
          if (!search.hidden) { filters.search = search.value = ""; search.hidden = true; renderList(); }
          else close();
        } else if (event.key === "Enter" && !event.shiftKey && event.target === composer) {
          event.preventDefault(); submit();
        }
      });
    }
    dialog.addEventListener("cancel", event => { if (transfer?.busy) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      if (!dialog.open) { editing = transfer = null; dialog.replaceChildren(); }
    });
    dialog.addEventListener("input", () => { if (transfer && !transfer.busy) preview(); });
    composer.addEventListener("input", resize);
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
    small.addEventListener("change", () => { if (panelOpen) { layout(); resize(); } });
    return { sync, badge, open, close };
  }
  root.QaRemarksUI = { init };
})(window);
