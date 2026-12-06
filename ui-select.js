(() => {
  "use strict";

  function icon(pathData) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.classList.add("ui-icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", pathData);
    svg.append(path);
    return svg;
  }

  function positionInViewport(trigger, list) {
    const margin = 16;
    const gap = 8;
    const { clientWidth, clientHeight } = document.documentElement;
    const anchor = trigger.getBoundingClientRect();
    const above = anchor.top - gap - margin;
    const below = clientHeight - margin - anchor.bottom - gap;
    const height = Math.min(520, list.scrollHeight + 2);
    const placeAbove = height > below && above > below;
    list.style.maxHeight = `${Math.max(0, Math.min(height, placeAbove ? above : below))}px`;
    list.style.left = `${Math.max(margin, Math.min(anchor.left, clientWidth - list.offsetWidth - margin))}px`;
    list.style.top = `${placeAbove ? anchor.top - gap - list.offsetHeight : anchor.bottom + gap}px`;
  }

  function create({ id, position = positionInViewport, isVisible = () => true, beforeOpen = () => {} }) {
    const list = document.createElement("div");
    list.id = id;
    list.className = "ui-select-list";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    document.body.append(list);
    let active;

    function enhance(select, { variant, minWidth = 0, optionMarker, syncTrigger }) {
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.classList.add("ui-select-trigger", variant);
      trigger.setAttribute("role", "combobox");
      trigger.setAttribute("aria-controls", id);
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-label", select.getAttribute("aria-label"));
      const label = document.createElement("span");
      label.className = "ui-select-label";
      const arrow = icon("m6 9 6 6 6-6");
      arrow.classList.add("ui-select-chevron");
      trigger.append(label, arrow);
      const control = { trigger, select, minWidth, optionMarker };
      const sync = () => {
        label.textContent = select.selectedOptions[0]?.label || "";
        trigger.title = select.title || (trigger.matches(".field-select-trigger") ? label.textContent : "");
        trigger.disabled = select.disabled;
        if (trigger.disabled && active?.trigger === trigger) close();
        syncTrigger?.(trigger);
      };
      const open = () => { if (active?.trigger !== trigger) show(control); };
      sync();
      trigger.addEventListener("click", () => {
        if (active?.trigger === trigger) close();
        else open();
      });
      trigger.addEventListener("keydown", event => handleKey(event, control));
      select.addEventListener("change", sync);
      select.closest("dialog")?.addEventListener("close", () => {
        if (active?.trigger === trigger) close();
      });
      select.after(trigger);
      select.hidden = true;
      return { trigger, sync, open };
    }

    function show(control) {
      const { trigger, select, optionMarker } = control;
      if (trigger.disabled) return;
      close();
      beforeOpen();
      const options = [...select.options].filter(option => !option.disabled && !option.hidden);
      if (!options.length) return;
      list.setAttribute("aria-label", trigger.getAttribute("aria-label"));
      list.removeAttribute("data-keyboard");
      const items = options.map((option, index) => {
        const item = document.createElement("div");
        item.id = `${id}-${index}`;
        item.className = "ui-select-option";
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(option.selected));
        if (optionMarker) item.append(optionMarker(option));
        const label = document.createElement("span");
        label.className = "overall-status-label";
        label.textContent = option.label;
        item.append(label, icon("m4 12 5 5L20 6"));
        item.addEventListener("click", () => commit(index));
        return item;
      });
      const dialog = trigger.closest("dialog[open]");
      if (dialog) dialog.append(list);
      list.replaceChildren(...items);
      active = { ...control, options, items, index: -1, search: "", lastKey: 0, dialog };
      trigger.focus({ preventScroll: true });
      trigger.setAttribute("aria-expanded", "true");
      list.hidden = false;
      layout();
      if (!active) return;
      list.scrollTop = 0;
      highlight(Math.max(0, options.findIndex(option => option.selected)));
    }

    function layout() {
      if (!active) return;
      const { trigger, minWidth, dialog } = active;
      const bounds = trigger.getBoundingClientRect();
      if (!bounds.width || bounds.bottom <= 0 || bounds.top >= window.innerHeight || !isVisible(trigger, bounds, dialog)) {
        close();
        return;
      }
      list.style.width = `${dialog ? trigger.offsetWidth : Math.max(minWidth, trigger.offsetWidth)}px`;
      position(trigger, list, dialog);
    }

    function highlight(index) {
      const { trigger, items } = active;
      items[active.index]?.removeAttribute("data-active");
      const item = items[index];
      active.index = index;
      item.setAttribute("data-active", "");
      trigger.setAttribute("aria-activedescendant", item.id);
      const top = item.offsetTop;
      const bottom = top + item.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }

    function close() {
      if (!active) return;
      active.trigger.setAttribute("aria-expanded", "false");
      active.trigger.removeAttribute("aria-activedescendant");
      list.hidden = true;
      list.replaceChildren();
      if (active.dialog) document.body.append(list);
      active = undefined;
    }

    function commit(index) {
      const { select, options } = active;
      close();
      const { value } = options[index];
      if (value === select.value) return;
      select.value = value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function handleKey(event, control) {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const { key } = event;
      const expanded = active?.trigger === control.trigger;
      if (key === "Tab") {
        if (expanded) close();
        return;
      }
      if (key === "Escape" && !expanded) return;
      const typing = key.length === 1 && key !== " ";
      if (!typing && !["ArrowDown", "ArrowUp", "Home", "End", "Enter", " ", "Escape"].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === "Escape") { close(); return; }
      if (!expanded) show(control);
      if (!active) return;
      list.setAttribute("data-keyboard", "");
      const { index, options } = active;
      if (key === "Enter" || key === " ") {
        if (expanded) commit(index);
      } else if (key === "Home" || key === "End") {
        highlight(key === "Home" ? 0 : options.length - 1);
      } else if (expanded && (key === "ArrowDown" || key === "ArrowUp")) {
        highlight(Math.max(0, Math.min(options.length - 1, index + (key === "ArrowDown" ? 1 : -1))));
      } else if (typing) {
        const letter = key.toLocaleLowerCase();
        const now = performance.now();
        const previous = now - active.lastKey < 700 ? active.search : "";
        const search = previous === letter ? letter : previous + letter;
        active.search = search;
        active.lastKey = now;
        const start = search.length === 1 ? index + 1 : index;
        const match = options.map((_, offset) => (start + offset) % options.length)
          .find(i => options[i].label.toLocaleLowerCase().startsWith(search));
        if (match !== undefined) highlight(match);
      }
    }

    list.addEventListener("mousedown", event => {
      if (event.target.closest('[role="option"]')) event.preventDefault();
    });
    document.addEventListener("pointerdown", event => {
      if (active && !active.trigger.contains(event.target) && !list.contains(event.target)) close();
    });
    document.addEventListener("focusin", event => {
      if (active && event.target !== active.trigger) close();
    });

    return { enhance, close, layout, list, get trigger() { return active?.trigger; } };
  }

  window.QaReportSelect = { create };
})();
