(function (root) {
  "use strict";
  const dialog = document.getElementById("mcpSettingsDialog");
  if (!dialog) return;
  const section = document.createElement("section"); section.className = "mcp-settings-connection personal-mcp";
  section.innerHTML = `<h3>Личные токены</h3><p class="mcp-note">Ассистент найдёт чек-листы по задаче или ссылке. При создании первого токена локальные чек-листы этого браузера подключаются автоматически.</p>
    <p data-personal-state role="status" aria-live="polite"></p>
    <form class="share-report-options" data-personal-form hidden><div class="mcp-settings-choices">
      <label class="field"><span>Название</span><input data-personal-label required maxlength="100" value="Мой ассистент" autocomplete="off"></label>
      <label class="field"><span>Срок</span><select data-personal-lifetime><option value="30">30 дней</option><option value="90" selected>90 дней</option><option value="365">1 год</option><option value="">До отзыва</option></select></label>
    </div><label class="publish-scope-option"><input data-personal-readonly type="checkbox"><span>Только чтение</span></label><button class="button button-primary" type="submit" data-personal-create>Создать токен</button></form>
    <div data-personal-issued hidden><div class="mcp-settings-choices"><label class="field"><span>Ассистент</span><select data-personal-client></select></label></div>
      <div class="mcp-inline-actions"><button class="button button-primary" type="button" data-personal-copy>Скопировать запрос</button><button class="button button-ghost" type="button" data-personal-done>Готово</button><span class="mcp-note" data-personal-expiry></span></div>
      <p class="mcp-note" data-personal-help></p><p class="mcp-note">Запрос содержит токен. Он показывается только сейчас.</p>
      <details data-personal-options><summary>Настройки подключения</summary>
        <div class="mcp-settings-choices"><label class="field"><span>Система</span><select data-personal-platform><option value="posix">macOS / Linux</option><option value="windows">Windows (PowerShell)</option></select></label><label class="field"><span>Папка вложений</span><input data-personal-files type="text" autocomplete="off" spellcheck="false" placeholder="Полный путь, необязательно"></label></div>
        <p class="mcp-note">Для запуска нужен <a href="https://nodejs.org/en/download" target="_blank" rel="noopener noreferrer">Node.js 22+</a>.</p><textarea class="import-textarea mcp-settings-code" data-personal-code readonly spellcheck="false" aria-label="Личное подключение MCP"></textarea>
      </details>
    </div><div data-personal-keys></div>
    <div class="mcp-browser-access" hidden><div><strong>Локальные чек-листы</strong><p class="mcp-note" data-personal-browser-state role="status"></p></div><button class="button button-secondary" type="button" data-personal-browser disabled>Подключить</button></div>`;
  dialog.querySelector('[data-mcp-panel="personal"]').prepend(section);
  const find = name => section.querySelector(`[data-personal-${name}]`), state = find("state"), client = find("client"), platform = find("platform"), code = find("code");
  client.replaceChildren(...[...dialog.querySelector("[data-client]").options].map(item => new Option(item.text, item.value)));
  platform.value = /Windows/i.test(navigator.userAgent) ? "windows" : "posix";
  let csrfCache, loadRetryTimer, catalogSignature, catalogCount = 0, catalogUpdatedAt = 0;
  let generation = 0, loadSequence = 0, dialogGeneration = 0, owner, hasActiveToken = false, issued, packageUrl, busy = false;
  let workspace, bridgeOwner, bridgeGeneration = 0, pollTimer, retryTimer, bridgeTask, releaseLock;
  const legacyKey = "qa-report-personal-mcp-browser-v1";
  const preferenceKey = "qa-report-personal-mcp-browser-v2";
  const workspaceKey = account => preferenceKey + ":workspace:" + account;
  function preference() {
    try { return JSON.parse(localStorage.getItem(preferenceKey) || "null"); }
    catch { return null; }
  }
  const enabledFor = account => { const value = preference(); return value?.owner === account && value?.enabled === true; };
  const setEnabled = (owner, enabled) => localStorage.setItem(preferenceKey, JSON.stringify({ owner, enabled }));
  async function authHeaders(method = "POST") {
    if (typeof authCsrfToken === "function") {
      if (method === "GET") return {};
      if (!csrfCache || csrfCache.expires <= Date.now()) csrfCache = { value: await authCsrfToken(), expires: Date.now() + 30000 };
      return { "X-QA-CSRF-Token": csrfCache.value };
    }
    const { account, publishableKey } = await loadReportAccountClient();
    const token = await account?.sessionToken(publishableKey);
    return token ? { "X-QA-Report-Session": token } : {};
  }
  async function request(path, method = "GET", body, ticket = generation, expectedOwner = owner) {
    const headers = await authHeaders(method);
    if (ticket !== generation) throw new Error("Аккаунт изменился. Откройте настройки заново.");
    if (expectedOwner && (path.startsWith("-workspaces") || method !== "GET")) headers["X-QA-Expected-MCP-Owner"] = encodeURIComponent(expectedOwner);
    const result = await fetch("/api/mcp/personal" + path, {
      method, credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
      headers: { ...headers, "X-QA-Personal-Request": "1", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await result.json().catch(() => ({}));
    if (ticket !== generation) throw new Error("Аккаунт изменился.");
    if (!result.ok) throw Object.assign(new Error(data.error || "Не удалось выполнить запрос MCP."), { status: result.status }); return data;
  }
  function clearSecret() { issued = undefined; packageUrl = undefined; code.value = ""; find("issued").hidden = true; find("files").value = ""; }
  function updateCode() {
    code.value = ""; if (!issued || !packageUrl) return;
    try {
      const setup = root.QaReportMcpSetup.buildSetup({ personal: issued.connection, packageUrl, client: client.value, windows: platform.value === "windows", readOnly: !issued.key.canWrite, fileRoot: find("files").value.trim() });
      code.value = setup.code; find("help").textContent = setup.help; find("copy").textContent = client.value.endsWith("-chat") ? "Скопировать запрос" : "Скопировать настройки"; if (!client.value.endsWith("-chat")) find("options").open = true; find("copy").disabled = false;
    } catch (error) { state.textContent = error.message; find("copy").disabled = true; }
  }
  function renderKeys(keys) {
    const list = find("keys"); list.replaceChildren();
    if (!keys.length) return;
    const heading = document.createElement("h4"); heading.textContent = "Выданные токены"; list.append(heading);
    for (const key of keys) {
      const row = document.createElement("div"); row.className = "mcp-project-key";
      const label = document.createElement("span"), active = !key.revokedAt && (!key.expiresAt || key.expiresAt > Date.now());
      label.textContent = `${key.label} · ${key.canWrite ? "чтение и заполнение" : "только чтение"} · ${key.revokedAt ? "отозван" : key.expiresAt && key.expiresAt <= Date.now() ? "истёк" : key.expiresAt ? "до " + new Date(key.expiresAt).toLocaleDateString() : "до отзыва"}`; label.title = key.lastUsedAt ? "Использован " + new Date(key.lastUsedAt).toLocaleString() : "Ещё не использован"; row.append(label);
      if (active) {
        const button = document.createElement("button"); button.type = "button"; button.className = "button button-ghost"; button.textContent = "Отозвать";
        button.addEventListener("click", async () => {
          if (busy) return; busy = true; button.disabled = true; const ticket = generation;
          try { await request("-tokens/" + key.id, "DELETE", undefined, ticket); if (issued?.key.id === key.id) clearSecret(); await load(ticket); }
          catch (error) { if (ticket === generation) state.textContent = error.message; }
          finally { busy = false; button.disabled = false; }
        }); row.append(button);
      }
      list.append(row);
    }
  }
  const wantsBrowserConnection = () => preference()?.enabled || sessionStorage.getItem(legacyKey);
  function refreshOnReturn() {
    if (!workspace && wantsBrowserConnection()) void load();
  }
  async function load(ticket = generation) {
    clearTimeout(loadRetryTimer);
    const sequence = ++loadSequence;
    state.textContent = "Загружаем личные токены…"; find("form").hidden = true;
    try {
      const data = await request("-tokens", "GET", undefined, ticket);
      if (sequence !== loadSequence) return;
      if (owner && owner !== data.ownerId) { csrfCache = undefined; clearSecret(); await disconnectBrowser(); }
      if (ticket !== generation || sequence !== loadSequence) return;
      owner = data.ownerId;
      renderKeys(data.keys); find("form").hidden = Boolean(issued); find("browser").disabled = false; find("browser").closest(".mcp-browser-access").hidden = false;
      const active = data.keys.filter(key => !key.revokedAt && (!key.expiresAt || key.expiresAt > Date.now())).length;
      hasActiveToken = active > 0;
      find("create").disabled = active >= data.maxTokens;
      state.textContent = `Активных токенов — ${active} из ${data.maxTokens}.`;
      if (!preference() && sessionStorage.getItem(legacyKey) === owner) setEnabled(owner, true);
      sessionStorage.removeItem(legacyKey);
      syncBrowser();
    } catch (error) {
      if (ticket !== generation || sequence !== loadSequence) return;
      if ([401, 403].includes(error.status)) {
        csrfCache = undefined; clearSecret(); owner = undefined; hasActiveToken = false;
        void disconnectBrowser();
      }
      find("keys").replaceChildren(); find("browser").disabled = true; find("browser").closest(".mcp-browser-access").hidden = true;
      state.textContent = error.status === 401 ? "Войдите в QA Report, чтобы открыть личные токены." : error.message;
      // A renewed session in another tab may arrive without an account-change event.
      if (!workspace && wantsBrowserConnection()) loadRetryTimer = setTimeout(refreshOnReturn, 5000);
    }
  }
  find("form").addEventListener("submit", async event => {
    event.preventDefault(); if (busy) return; busy = true; find("create").disabled = true;
    const ticket = generation, dialogTicket = dialogGeneration, selectedOwner = owner;
    clearSecret(); state.textContent = "Создаём личное подключение…";
    try {
      const response = await fetch("/api/mcp/package", { cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error("Не удалось получить пакет MCP."); const metadata = await response.json();
      const value = await request("-tokens", "POST", { label: find("label").value.trim(), lifetimeDays: find("lifetime").value ? Number(find("lifetime").value) : null, readOnly: find("readonly").checked }, ticket);
      if (!preference() && selectedOwner && owner === selectedOwner) setEnabled(selectedOwner, true);
      if (dialog.open && dialogTicket === dialogGeneration && selectedOwner === owner) {
        issued = value; packageUrl = metadata.packageUrl; updateCode(); find("issued").hidden = false;
        find("expiry").textContent = value.key.expiresAt ? "До " + new Date(value.key.expiresAt).toLocaleString() : "До отзыва";
      }
      await load(ticket);
    } catch (error) { if (ticket === generation) { state.textContent = error.message; find("create").disabled = false; } }
    finally { busy = false; }
  });
  for (const control of [client, platform, find("files")]) control.addEventListener("input", updateCode);
  find("done").addEventListener("click", () => { clearSecret(); void load(); });
  find("copy").addEventListener("click", async () => {
    if (!issued || !code.value) return;
    try { await navigator.clipboard.writeText(code.value); state.textContent = "Скопировано."; }
    catch { find("options").open = true; code.focus(); code.select(); state.textContent = "Скопируйте выделенное подключение вручную."; }
  });
  async function browserCatalog() {
    const records = await getAllHistoryReports();
    if (draft?.reportId) {
      const index = records.findIndex(item => item.id === draft.reportId), item = { id: draft.reportId, document: draft };
      if (index >= 0) records[index] = item; else records.push(item);
    }
    return records.slice(0, 1000).map(record => {
      const value = record.document || record, id = record.id || value.reportId;
      const aliases = typeof sharedPublications === "function" ? sharedPublications(id).map(item => "/shared-report/" + item.id) : [];
      if (draft.reportId === id && root.QaReportCloud.routeId()) aliases.push("/cloud-report/" + root.QaReportCloud.routeId());
      return { id, publicId: value.publicId || record.publicId, title: record.title || value.firstSectionTitle || value.sections?.[0]?.title || "Чек-лист", issueUrl: value.issueUrl || record.issueUrl || "", issueKey: root.QaReportTrackerLinks?.parse(value.issueUrl || record.issueUrl)?.key || issueKeyFromUrl(value.issueUrl || record.issueUrl), environment: value.environment || record.environment || "", updatedAt: value.updatedAt || record.updatedAt || "", aliases };
    }).filter(item => /^[a-f0-9]{7,8}$/.test(item.publicId));
  }
  function browserState(text) {
    find("browser-state").textContent = text;
    find("browser").textContent = enabledFor(owner) ? "Отключить" : "Подключить";
  }
  const shouldConnect = () => Boolean(owner && hasActiveToken && enabledFor(owner));
  function syncBrowser() {
    clearTimeout(retryTimer);
    if (!shouldConnect()) {
      browserState(!owner || !enabledFor(owner) ? "Отключён. Подключите браузер для доступа к локальным чек-листам." : "Связь появится, когда у вас будет активный личный токен.");
      if (workspace || bridgeTask) void disconnectBrowser();
      return;
    }
    if (workspace || bridgeTask) return;
    const selectedOwner = owner, ticket = generation, stamp = ++bridgeGeneration;
    const current = () => stamp === bridgeGeneration && selectedOwner === owner && shouldConnect();
    let retryDelay = 2000;
    browserState("Подключаем локальные чек-листы…");
    const connect = async () => {
      if (!current()) return;
      const store = navigator.locks ? localStorage : sessionStorage, key = workspaceKey(selectedOwner);
      const previous = store.getItem(key);
      if (previous) {
        await request("-workspaces/" + previous, "DELETE", undefined, ticket);
        store.removeItem(key);
      }
      const catalog = await browserCatalog();
      if (!current()) return;
      const value = await request("-workspaces", "POST", { catalog }, ticket, selectedOwner);
      store.setItem(key, value.id);
      if (!current()) {
        await request("-workspaces/" + value.id, "DELETE", undefined, ticket, selectedOwner);
        store.removeItem(key);
        return;
      }
      catalogSignature = JSON.stringify(catalog); catalogCount = catalog.length; catalogUpdatedAt = Date.now();
      workspace = value.id; bridgeOwner = selectedOwner;
      browserState(`Подключён · чек-листов: ${catalog.length}. Вкладку можно свернуть.`);
      pollTimer = setTimeout(pollBrowser, 500);
      await new Promise(resolve => { releaseLock = resolve; });
    };
    // Tabs share IndexedDB. Advertise their history once per browser profile.
    bridgeTask = (navigator.locks ? navigator.locks.request(preferenceKey, { ifAvailable: true }, lock => {
      if (lock) return connect();
      if (current()) browserState("Подключён в другой вкладке QA Report.");
    }) : connect()).catch(async error => {
      retryDelay = error.status === 429 ? 10000 : 5000;
      if (!current()) return;
      browserState(error.message);
      if ([401, 403].includes(error.status)) {
        csrfCache = undefined;
        await load(ticket);
      }
    }).finally(() => {
      bridgeTask = undefined;
      if (shouldConnect()) retryTimer = setTimeout(syncBrowser, retryDelay);
    });
  }
  async function disconnectBrowser() {
    ++bridgeGeneration; clearTimeout(pollTimer); clearTimeout(retryTimer);
    const previous = workspace, selectedOwner = bridgeOwner, release = releaseLock;
    workspace = undefined; bridgeOwner = undefined; releaseLock = undefined;
    if (!previous) return;
    try {
      await request("-workspaces/" + previous, "DELETE", undefined, generation, selectedOwner);
      (navigator.locks ? localStorage : sessionStorage).removeItem(workspaceKey(selectedOwner));
    } catch { /* Retry removal on reconnect or let the server heartbeat expire. */ }
    finally {
      await root.QaReportMcpEditor.stopPersonal().finally(() => release());
    }
  }
  async function pollBrowser() {
    if (!workspace || !shouldConnect() || bridgeOwner !== owner) return;
    const id = workspace, stamp = bridgeGeneration;
    try {
      let catalog;
      if (Date.now() - catalogUpdatedAt >= 10000) catalog = await browserCatalog();
      if (stamp !== bridgeGeneration || !shouldConnect()) return;
      const signature = catalog ? JSON.stringify(catalog) : catalogSignature;
      const value = signature !== catalogSignature ? await request("-workspaces/" + id, "POST", { catalog }) : await request("-workspaces/" + id);
      if (stamp !== bridgeGeneration) return;
      if (catalog) { catalogSignature = signature; catalogCount = catalog.length; catalogUpdatedAt = Date.now(); }
      for (const command of value.commands) {
        let answer;
        try {
          const headers = await authHeaders();
          if (stamp !== bridgeGeneration) return;
          const sessionId = await root.QaReportMcpEditor.startPersonal(command.reportId, headers, () => {
            if (stamp !== bridgeGeneration || bridgeOwner !== owner || !shouldConnect()) throw new Error("Браузер отключён");
          });
          answer = { commandId: command.id, sessionId };
        } catch { answer = { commandId: command.id, error: true }; }
        if (stamp !== bridgeGeneration) return;
        await request("-workspaces/" + id + "/ack", "POST", answer).catch(() => {});
      }
      if (stamp !== bridgeGeneration) return;
      if (value.pendingReports?.length) void root.QaReportMcpEditor.pollPersonal(value.pendingReports).catch(error => {
        if (stamp === bridgeGeneration) browserState(error.message);
      });
      browserState(`Подключён · чек-листов: ${catalogCount}. Вкладку можно свернуть.`);
    } catch (error) {
      if (stamp === bridgeGeneration) {
        browserState(error.message);
        if ([401, 403, 404].includes(error.status)) {
          csrfCache = undefined;
          if (error.status !== 404) hasActiveToken = false;
          await disconnectBrowser();
          void load();
        }
      }
    } finally { if (stamp === bridgeGeneration && workspace) pollTimer = setTimeout(pollBrowser, 5000); }
  }
  find("browser").addEventListener("click", () => {
    if (!owner) return;
    setEnabled(owner, !enabledFor(owner));
    syncBrowser();
  });
  dialog.addEventListener("mcp-settings-open", () => { ++dialogGeneration; clearSecret(); void load(); });
  dialog.addEventListener("close", () => { ++dialogGeneration; clearSecret(); });
  root.addEventListener("qa-report-account-change", async event => {
    const account = event.detail?.id;
    if (account && (!owner || account === owner)) { if (dialog.open || enabledFor(account)) void load(); return; }
    const ticket = ++generation;
    clearTimeout(loadRetryTimer);
    csrfCache = undefined; clearSecret(); owner = undefined; hasActiveToken = false;
    find("form").hidden = true; find("keys").replaceChildren(); find("browser").disabled = true;
    find("browser").closest(".mcp-browser-access").hidden = true;
    browserState("Отключён. Войдите в аккаунт, чтобы подключить локальные чек-листы.");
    await disconnectBrowser();
    if (account && (dialog.open || enabledFor(account))) void load(ticket);
  });
  root.addEventListener("storage", event => {
    if (event.key === preferenceKey) {
      if (owner) syncBrowser(); else if (preference()?.enabled) void load();
    }
  });
  root.addEventListener("online", refreshOnReturn);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshOnReturn(); });
  root.QaPersonalMcp = { authHeaders };
  refreshOnReturn();
})(window);
