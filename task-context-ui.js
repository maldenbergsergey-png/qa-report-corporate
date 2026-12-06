(function () {
  "use strict";
  const Context = window.QaReportTaskContext, Links = window.QaReportTrackerLinks;
  const node = (tag, text, className) => { const el = document.createElement(tag); if (text) el.textContent = text; if (className) el.className = className; return el; };
  function link(task) { const a = node("a", Context.label(task)); a.title = Context.label(task); a.href = task.issueUrl; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; }
  let api, busy = false, inventory = null, historyReports = [], historyProject = "", lastReport = "";
  let releaseReports = [], inventoryLoading = null, inventoryRequestId = 0, historyActionsDisabled = false;
  const creating = new Set();
  const field = document.getElementById("issueUrl");
  const button = node("button", "", "button button-secondary task-context-fetch");
  button.type = "button";
  button.append(node("span", "Загрузить"), node("span", "Загрузка…", "task-context-loading"));
  const releaseField = document.getElementById("reportRelease");
  const releaseChoices = document.getElementById("taskReleaseChoices");
  let releaseEdits = 0, releaseChoicesFor = "";
  const inputWrap = node("div", "", "task-context-input"); field.before(inputWrap); inputWrap.append(field, button);
  const metadata = node("div", "", "task-context-metadata"); inputWrap.after(metadata);
  const feedback = node("p", "", "task-context-feedback"); feedback.setAttribute("role", "status"); feedback.hidden = true; metadata.after(feedback);
  const parentFilter = document.getElementById("historyParentFilter"), loadChildren = document.getElementById("historyLoadTasks");
  const releaseFilter = document.getElementById("historyReleaseFilter"), loadRelease = document.getElementById("historyLoadReleaseTasks");
  const projectFilter = document.getElementById("historyProjectFilter");
  const selectedRelease = () => releaseFilter.value.startsWith("release:") ? releaseFilter.value.slice(8) : "";
  const reportUrl = report => report.document?.issueUrl ?? report.issueUrl;
  function message(text = "") { feedback.textContent = text; feedback.hidden = !text; }
  function showReleaseChoices(names = []) {
    releaseChoices.replaceChildren(new Option("Выбрать из задачи", ""), ...names.map(name => new Option(name, name)));
    releaseChoices.hidden = !names.length;
    releaseChoicesFor = names.length ? field.value.trim() : "";
  }
  function render() {
    if (!api) return;
    const draft = api.getDraft(), value = field.value.trim();
    if (lastReport !== draft.reportId) {
      message();
      lastReport = draft.reportId;
      if (releaseChoicesFor) showReleaseChoices();
    }
    if (releaseChoicesFor && releaseChoicesFor !== value) showReleaseChoices();
    const info = Context.forReport(draft) || Context.normalize({ issueUrl: value }, value);
    button.disabled = !value;
    button.setAttribute("aria-disabled", String(busy));
    button.setAttribute("aria-busy", String(busy));
    metadata.replaceChildren(); metadata.hidden = !info;
    if (!info) return;
    if (info.summary) { const title = node("span", info.summary, "task-context-title"); title.title = info.summary; metadata.append(title); }
    const details = node("details", "", "task-context-details");
    details.append(node("summary", info.parent ? `${info.parent.typeName || "Родитель"} · ${info.parent.key}` : "Указать родителя", "task-parent-label"));
    details.querySelector("summary").title = info.parent ? Context.label(info.parent) : "Указать родительскую задачу";
    const panel = node("div", "", "task-context-panel");
    for (const [index, task] of [info.parent, ...info.ancestors].filter(Boolean).entries()) {
      panel.append(node("small", index === 0 ? "Родительская задача" : task.typeName || "Выше по иерархии"), link(task));
    }
    const edit = node("button", "Указать родителя вручную"); edit.type = "button";
    edit.addEventListener("click", () => { details.open = false; manualParent().catch(error => message(error.message)); }); panel.append(edit);
    if (info.parent) {
      const clear = node("button", "Убрать связь"); clear.type = "button";
      clear.addEventListener("click", () => { api.apply({ ...info, parent: null, ancestors: [], parentSource: "manual" }, info.issueUrl); message(); }); panel.append(clear);
    }
    if (info.parentSource === "manual") {
      const restore = node("button", "Получить связь из трекера"); restore.type = "button";
      restore.addEventListener("click", () => { const next = { ...info }; delete next.parentSource; api.apply(next, info.issueUrl); fetchDetails(); }); panel.append(restore);
    }
    details.append(panel); metadata.append(details);
  }
  document.addEventListener("pointerdown", event => { for (const details of metadata.querySelectorAll("details[open]")) if (!details.contains(event.target)) details.open = false; });
  metadata.addEventListener("keydown", event => { if (event.key === "Escape") { const details = metadata.querySelector("details[open]"); if (details) { details.open = false; details.querySelector("summary").focus(); } } });
  function promptForm(title, controls) {
    return new Promise(resolve => {
      const dialog = node("dialog", "", "task-context-dialog"), form = node("form"); form.method = "dialog";
      form.append(node("h2", title));
      for (const [caption, control] of controls) { const label = node("label", caption); label.append(control); form.append(label); }
      const actions = node("div", "", "task-context-actions"), cancel = node("button", "Отмена"), accept = node("button", "Применить");
      cancel.type = "button"; cancel.addEventListener("click", () => dialog.close()); accept.value = "apply"; actions.append(cancel, accept); form.append(actions); dialog.append(form); document.body.append(dialog);
      dialog.addEventListener("close", () => { resolve(dialog.returnValue === "apply"); dialog.remove(); }, { once: true }); dialog.showModal();
    });
  }
  async function target(value) {
    const reference = Links.parse(value), all = await api.connections();
    const matches = all.filter(item => !reference || item.baseUrl === reference.baseUrl && item.provider === reference.provider);
    if (!matches.length) throw new Error("Подключите эту систему задач в настройках приложения.");
    let chosen = matches[0];
    if (matches.length > 1) {
      const select = node("select"); select.setAttribute("aria-label", "Подключение системы задач");
      matches.forEach((item, i) => select.add(new Option(`${"Jira"} · ${item.baseUrl}`, String(i))));
      if (!await promptForm("Откуда получить задачу", [["Подключение", select]])) return null;
      chosen = matches[Number(select.value)];
    }
    const key = reference?.key || value.trim();
    if (!key || /[\s/?#]/.test(key)) throw new Error("Укажите ключ задачи или ссылку из подключённого трекера.");
    return { ...chosen, issueKey: key };
  }
  async function fetchDetails() {
    const value = field.value.trim();
    if (busy || !api || !value) return;
    const reportId = api.getDraft().reportId, initialReleaseEdits = releaseEdits;
    const isCurrent = () => api.getDraft().reportId === reportId && field.value.trim() === value;
    busy = true;
    message();
    render();
    try {
      const selected = await target(value);
      if (!selected || !isCurrent()) return;
      const result = await api.request("issue-details", selected);
      if (!isCurrent()) return;
      let info = Context.normalize(result.task, result.task?.issueUrl);
      if (!info || !Links.parse(info.issueUrl) || Links.parse(info.issueUrl).baseUrl !== selected.baseUrl || info.key.toLowerCase() !== selected.issueKey.toLowerCase()) throw new Error("Трекер не вернул данные выбранной задачи.");
      const old = Context.forReport(api.getDraft());
      if (old?.issueUrl === info.issueUrl && old.parentSource === "manual") info = { ...info, parent: old.parent, ancestors: old.ancestors, parentSource: "manual" };
      const releaseNames = Array.isArray(result.releaseNames) ? [...new Set(result.releaseNames
        .filter(name => typeof name === "string")
        .map(name => name.trim())
        .filter(name => name && name.length <= releaseField.maxLength && !/[\x00-\x1f\x7f]/.test(name)))] : [];
      const currentRelease = releaseField.value.trim();
      const fetchedRelease = releaseNames.length === 1 && !currentRelease && releaseEdits === initialReleaseEdits ? releaseNames[0] : undefined;
      api.apply(info, info.issueUrl, fetchedRelease);
      const canChoose = releaseNames.length > 1 || releaseNames.length === 1 && releaseNames[0] !== (fetchedRelease ?? currentRelease);
      showReleaseChoices(canChoose ? releaseNames : []);
      message(result.warnings?.join(" ") || "");
      if (!result.warnings?.length) api.toast("Данные задачи получены");
    } catch (error) { if (isCurrent()) message(error.message); }
    finally { busy = false; render(); }
  }
  async function manualParent() {
    const before = api.getDraft(), info = Context.forReport(before) || Context.normalize({ issueUrl: field.value }, field.value); if (!info) return;
    const reportId = before.reportId, input = node("input"), title = node("input");
    input.placeholder = "Ключ или ссылка задачи"; input.value = info.parent?.issueUrl || ""; input.required = true; title.placeholder = "Необязательно"; title.value = info.parent?.summary || "";
    if (!await promptForm("Родительская задача", [["Ключ или ссылка", input], ["Название", title]])) return;
    if (api.getDraft().reportId !== reportId || Links.identity(api.getDraft().issueUrl) !== info.issueUrl) return;
    const current = Links.parse(info.issueUrl), parsed = Links.parse(input.value) || Links.parse(current.baseUrl + (current.provider === "eva" ? "/desk/Task/" : "/browse/") + encodeURIComponent(input.value.trim()));
    if (!parsed || parsed.baseUrl !== current.baseUrl || parsed.provider !== current.provider || parsed.issueUrl === info.issueUrl) throw new Error("Выберите другую задачу в том же подключении.");
    const parent = Context.task({ ...parsed, summary: title.value });
    api.apply({ ...info, parent, ancestors: [], parentSource: "manual" }, info.issueUrl); message();
  }
  function historyParents(reports, project, projectReports) {
    if (historyProject !== project) inventoryRequestId++;
    historyReports = reports; historyProject = project;
    const parents = new Map();
    let hasParentlessReports = false;
    for (const report of projectReports) {
      const parent = Context.forReport(report)?.parent;
      if (parent) parents.set(parent.issueUrl, parent);
      else hasParentlessReports = true;
    }
    const selected = parentFilter.value;
    const options = [new Option("Все родительские задачи", "")];
    if (hasParentlessReports) options.push(new Option("Без родительской задачи", "none"));
    for (const parent of [...parents.values()].sort((a, b) => Context.label(a).localeCompare(Context.label(b)))) {
      const label = Context.label(parent);
      const option = new Option(label, parent.issueUrl);
      option.title = label + " · " + parent.issueUrl;
      options.push(option);
    }
    parentFilter.replaceChildren(...options);
    parentFilter.value = options.some(option => option.value === selected) ? selected : "";
    parentFilter.title = Context.label(parents.get(parentFilter.value)) || "Фильтр по родительской задаче";
    if (inventory?.kind === "parent" && inventory.parent.issueUrl !== parentFilter.value) inventory = null;
    updateHistoryActions();
  }
  function historyRelease(projectReports) {
    const release = selectedRelease();
    releaseReports = release ? projectReports.filter(report => typeof report.document?.releaseVersion === "string" && report.document.releaseVersion.trim() === release) : [];
    if (inventory?.kind === "release" && (inventory.release !== release || inventory.project !== historyProject)) inventory = null;
    updateHistoryActions();
  }
  function updateHistoryActions() {
    loadChildren.hidden = !parentFilter.value || parentFilter.value === "none";
    loadRelease.hidden = !selectedRelease();
    loadChildren.disabled = loadRelease.disabled = historyActionsDisabled || Boolean(inventoryLoading);
    loadChildren.textContent = inventoryLoading === "parent" ? "Загружаем…" : "Загрузить задачи родителя";
    loadRelease.textContent = inventoryLoading === "release" ? "Загружаем…" : "Загрузить задачи релиза";
    const section = document.querySelector("#historyList .history-task-inventory");
    if (section) section.inert = historyActionsDisabled;
  }
  function historyMatches(report) {
    const value = parentFilter.value, info = Context.forReport(report);
    return !value || (value === "none" ? !info?.parent : info?.parent?.issueUrl === value
      || inventory?.kind === "parent" && inventory.taskUrls.has(Links.identity(reportUrl(report))));
  }
  function matchesLoadedRelease(report) {
    return inventory?.kind === "release" && inventory.release === selectedRelease() && inventory.taskUrls.has(Links.identity(reportUrl(report)));
  }
  function decorateHistory(heading, report) {
    const info = Context.forReport(report); if (!info) return;
    if (info.summary) { const title = node("span", info.summary, "history-task-title"); title.title = info.summary; heading.querySelector("h3").after(title); }
    if (info.parent) {
      const parent = link(info.parent); parent.className = "task-parent-label history-task-parent"; parent.textContent = `${info.parent.typeName || "Родитель"} · ${info.parent.key}`; parent.title = Context.label(info.parent); heading.after(parent);
    }
  }
  async function releaseTarget(reports, project) {
    const connections = await api.connections();
    if (!connections.length) throw new Error("Подключите Jira в настройках приложения.");
    const candidates = new Map();
    for (const report of reports) {
      const reference = Links.parse(reportUrl(report));
      const projectKey = Context.forReport(report)?.projectKey
        || (reference?.key || String(reportUrl(report) || "").trim()).match(/^(.+)-\d+$/)?.[1] || project;
      if (!projectKey) continue;
      for (const connection of connections) {
        if (reference && (connection.provider !== reference.provider || connection.baseUrl !== reference.baseUrl)) continue;
        const key = `${connection.provider} ${connection.baseUrl} ${projectKey.toUpperCase()}`;
        if (reference || !candidates.has(key)) candidates.set(key, { ...connection, projectKey });
      }
    }
    const targets = [...candidates.values()];
    if (targets.length === 1) return targets[0];
    const select = node("select"), projectInput = node("input");
    const choices = targets.length ? targets : connections;
    choices.forEach((item, i) => select.add(new Option([item.projectKey, "Jira", item.baseUrl].filter(Boolean).join(" · "), String(i))));
    const controls = [[targets.length ? "Проект и подключение" : "Подключение", select]];
    if (!targets.length) {
      projectInput.value = project;
      projectInput.required = true;
      projectInput.maxLength = 120;
      controls.push(["Ключ проекта", projectInput]);
    }
    if (!await promptForm("Откуда загрузить задачи релиза", controls)) return null;
    const choice = choices[Number(select.value)];
    return { ...choice, projectKey: choice.projectKey || projectInput.value.trim() };
  }
  async function fetchInventory(kind) {
    const isRelease = kind === "release";
    const value = isRelease ? selectedRelease() : parentFilter.value;
    if (!value || !isRelease && value === "none" || inventoryLoading || historyActionsDisabled) return;
    const requestId = ++inventoryRequestId, project = historyProject;
    const isCurrent = () => requestId === inventoryRequestId && project === projectFilter.value
      && value === (isRelease ? selectedRelease() : parentFilter.value);
    inventoryLoading = kind;
    updateHistoryActions();
    try {
      const selected = isRelease ? await releaseTarget(releaseReports, project === "none" ? "" : project) : await target(value);
      if (!selected || !isCurrent()) return;
      const result = await api.request(isRelease ? "issue-release" : "issue-children", isRelease ? { ...selected, releaseVersion: value } : selected);
      if (!isCurrent()) return;
      const parent = isRelease ? null : Context.task(result.parent);
      if (!Array.isArray(result.tasks) || (isRelease ? result.releaseVersion !== value : parent?.issueUrl !== value)) {
        throw new Error(isRelease ? "Не удалось проверить состав релиза." : "Не удалось проверить состав родителя.");
      }
      const tasks = new Map();
      for (const raw of result.tasks) {
        const task = Context.normalize(raw, raw?.issueUrl), source = Links.parse(task?.issueUrl);
        if (source?.baseUrl === selected.baseUrl && source.provider === selected.provider) tasks.set(task.issueUrl, task);
      }
      inventory = { kind, parent, release: isRelease ? value : "", project, tasks: [...tasks.values()], taskUrls: new Set(tasks.keys()) };
      await api.historyRender();
    } catch (error) {
      if (isCurrent()) api.toast(error.message, 7000);
    } finally {
      inventoryLoading = null;
      updateHistoryActions();
    }
  }
  function renderInventory(container) {
    if (!inventory) return;
    const { parent, release } = inventory;
    const known = new Set(historyReports.map(report => Links.identity(reportUrl(report))));
    const tasks = inventory.tasks.filter(task => !historyProject || (historyProject === "none" ? !task.projectKey : task.projectKey.toUpperCase() === historyProject));
    const missing = tasks.filter(task => !known.has(task.issueUrl)), section = node("section", "", "history-task-inventory");
    section.inert = historyActionsDisabled;
    section.append(node("h3", `${release ? `Задачи релиза ${release}` : "Задачи родителя"} · ${tasks.length} · Без чек-листов в этом браузере: ${missing.length}`));
    if (!missing.length) section.append(node("p", tasks.length ? "Для всех загруженных задач есть локальные чек-листы."
      : release ? "В релизе нет доступных задач." : "В выбранном проекте нет доступных дочерних задач."));
    for (const task of missing) {
      const row = node("div", "", "history-task-missing"), create = node("button", "Создать чек-лист");
      create.type = "button";
      create.disabled = creating.has(task.issueUrl);
      create.addEventListener("click", async () => {
        if (creating.has(task.issueUrl) || historyActionsDisabled) return;
        creating.add(task.issueUrl);
        create.disabled = true;
        try {
          const saved = await api.createChecklist(parent ? { ...task, parent, ancestors: [] } : task, release);
          creating.delete(task.issueUrl);
          await api.historyRender();
          api.toast(saved ? `Чек-лист ${task.key} создан` : `Для ${task.key} уже есть чек-лист`);
        } catch (error) {
          api.toast(`Не удалось создать чек-лист: ${error.message}`, 7000);
        } finally {
          creating.delete(task.issueUrl);
          create.disabled = false;
          if (document.activeElement === document.body && !document.getElementById("historyModal").hidden) {
            (container.querySelector(".history-task-missing button:not(:disabled)") || (release ? loadRelease : loadChildren)).focus({ preventScroll: true });
          }
        }
      });
      row.append(link(task), create);
      section.append(row);
    }
    container.append(section);
  }
  button.addEventListener("click", fetchDetails);
  field.addEventListener("input", () => { message(); render(); });
  releaseField.addEventListener("input", () => { releaseEdits++; });
  releaseChoices.addEventListener("change", () => {
    if (!releaseChoices.value) return;
    releaseField.value = releaseChoices.value;
    releaseChoices.value = "";
    releaseField.dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (const filter of [parentFilter, releaseFilter, projectFilter]) {
    filter.addEventListener("change", () => { inventoryRequestId++; });
  }
  loadChildren.addEventListener("click", () => fetchInventory("parent"));
  loadRelease.addEventListener("click", () => fetchInventory("release"));
  window.QaReportTaskUI = {
    init(value) { api = value; render(); }, render, historyParents, historyRelease, historyMatches, matchesLoadedRelease, decorateHistory, renderInventory,
    disableHistoryActions(disabled) { historyActionsDisabled = disabled; updateHistoryActions(); },
    releaseHistory() { inventoryRequestId++; inventory = null; historyReports = []; releaseReports = []; },
  };
})();
