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
    list.dataset.popupSide = placeAbove ? "above" : "below";
    list.style.maxHeight = `${Math.max(0, Math.min(height, placeAbove ? above : below))}px`;
    list.style.left = `${Math.max(margin, Math.min(anchor.left, clientWidth - list.offsetWidth - margin))}px`;
    list.style.top = `${placeAbove ? anchor.top - gap - list.offsetHeight : anchor.bottom + gap}px`;
  }

  function create({ id, container = document.body, position = positionInViewport, isVisible = () => true, beforeOpen = () => {} }) {
    const list = document.createElement("div");
    list.id = id;
    list.className = "ui-select-list";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    container.append(list);
    let active;

    function enhance(select, { variant, minWidth = 0, optionMarker, syncTrigger, input, toggle, placeholder = "", emptyText = "" }) {
      const trigger = input || document.createElement("button");
      const button = toggle || trigger;
      if (!input) {
        trigger.type = "button";
        trigger.classList.add("ui-select-trigger", variant);
        for (const attribute of ["aria-label", "aria-labelledby"]) {
          if (select.hasAttribute(attribute)) trigger.setAttribute(attribute, select.getAttribute(attribute));
        }
      }
      trigger.setAttribute("role", "combobox");
      trigger.setAttribute("aria-controls", id);
      if (toggle) toggle.setAttribute("aria-controls", id);
      const label = document.createElement("span");
      label.className = "ui-select-label";
      const arrow = icon("m6 9 6 6 6-6");
      arrow.classList.add("ui-select-chevron");
      if (!input) trigger.append(label);
      button.append(arrow);
      const control = { trigger, button, select, minWidth, optionMarker, input, emptyText };
      function setExpanded(expanded) {
        trigger.setAttribute("aria-expanded", String(expanded));
        if (toggle) toggle.setAttribute("aria-expanded", String(expanded));
      }
      control.setExpanded = setExpanded;
      setExpanded(false);
      const sync = () => {
        if (input) {
          button.disabled = input.disabled;
        } else {
          label.textContent = select.selectedOptions[0]?.label || placeholder;
          trigger.title = select.title || (trigger.matches(".field-select-trigger") ? label.textContent : "");
          trigger.disabled = select.disabled;
          for (const attribute of ["aria-required", "aria-invalid", "aria-describedby"]) {
            if (select.hasAttribute(attribute)) trigger.setAttribute(attribute, select.getAttribute(attribute));
            else trigger.removeAttribute(attribute);
          }
        }
        if (trigger.disabled && active?.trigger === trigger) close();
        syncTrigger?.(trigger);
      };
      const open = () => { if (active?.trigger !== trigger) show(control); };
      sync();
      button.addEventListener("click", () => {
        if (active?.trigger === trigger) close();
        else open();
      });
      if (input) {
        button.addEventListener("mousedown", event => event.preventDefault());
        const filter = () => show(control, input.value.trim().toLocaleLowerCase());
        input.addEventListener("input", event => { if (!event.isComposing) filter(); });
        input.addEventListener("compositionend", filter);
      }
      trigger.addEventListener("keydown", event => handleKey(event, control));
      select.addEventListener("change", sync);
      select.closest("dialog")?.addEventListener("close", () => {
        if (active?.trigger === trigger) close();
      });
      if (!input) select.after(trigger);
      select.hidden = true;
      const refresh = () => { if (active?.trigger === trigger) show(control, active.query); };
      return { trigger, sync, open, refresh };
    }

    function show(control, query = "") {
      const { trigger, select, optionMarker, input, emptyText } = control;
      if (trigger.disabled) return;
      close();
      beforeOpen();
      const options = [...select.options].filter(option => !option.matches(":disabled") &&
        !option.matches("option[hidden], optgroup[hidden] option") && option.label.toLocaleLowerCase().includes(query));
      if (!options.length && !emptyText) return;
      for (const attribute of ["aria-label", "aria-labelledby"]) {
        if (trigger.hasAttribute(attribute)) list.setAttribute(attribute, trigger.getAttribute(attribute));
        else list.removeAttribute(attribute);
      }
      list.removeAttribute("data-keyboard");
      const items = options.map((option, index) => {
        const item = document.createElement("div");
        item.id = `${id}-${index}`;
        item.className = "ui-select-option";
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(input ? option.value === input.value.trim() : option.selected));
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
      list.replaceChildren();
      const groups = new Map();
      for (const [index, item] of items.entries()) {
        const sourceGroup = options[index].closest("optgroup");
        if (!sourceGroup) {
          list.append(item);
          continue;
        }
        if (!groups.has(sourceGroup)) {
          const group = document.createElement("div");
          group.className = "ui-select-group";
          group.setAttribute("role", "group");
          group.setAttribute("aria-label", sourceGroup.label);
          const heading = document.createElement("div");
          heading.className = "ui-select-group-label";
          heading.setAttribute("aria-hidden", "true");
          heading.textContent = sourceGroup.label;
          group.append(heading);
          list.append(group);
          groups.set(sourceGroup, group);
        }
        groups.get(sourceGroup).append(item);
      }
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "ui-select-option";
        empty.setAttribute("role", "option");
        empty.setAttribute("aria-disabled", "true");
        empty.textContent = emptyText;
        list.append(empty);
      }
      active = { ...control, options, items, index: -1, search: "", lastKey: 0, dialog, query };
      trigger.focus({ preventScroll: true });
      control.setExpanded(true);
      list.hidden = false;
      layout();
      if (!active) return;
      list.scrollTop = 0;
      const selected = items.findIndex(item => item.getAttribute("aria-selected") === "true");
      if (selected >= 0 || !input) highlight(Math.max(0, selected));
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
      if (!item) return;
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
      active.setExpanded(false);
      active.trigger.removeAttribute("aria-activedescendant");
      list.hidden = true;
      list.replaceChildren();
      if (active.dialog) container.append(list);
      active = undefined;
    }

    function commit(index) {
      const { select, options, input } = active;
      close();
      if (!options[index]) return;
      const { value } = options[index];
      const field = input || select;
      if (!input && value === field.value) return;
      field.value = value;
      if (!input) field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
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
      if (control.input && !(["ArrowDown", "ArrowUp"].includes(key) || expanded && ["Enter", "Escape"].includes(key))) return;
      const typing = !control.input && key.length === 1 && key !== " ";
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
      } else if ((expanded || control.input && index < 0) && (key === "ArrowDown" || key === "ArrowUp")) {
        highlight(index < 0 ? key === "ArrowDown" ? 0 : options.length - 1 : Math.max(0, Math.min(options.length - 1, index + (key === "ArrowDown" ? 1 : -1))));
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
      if (active && !active.trigger.contains(event.target) && !active.button.contains(event.target) && !list.contains(event.target)) close();
    }, true);
    document.addEventListener("focusin", event => {
      if (active && event.target !== active.trigger) close();
    });

    return { enhance, close, layout, list, get trigger() { return active?.trigger; } };
  }

  window.QaReportSelect = { create };
})();
