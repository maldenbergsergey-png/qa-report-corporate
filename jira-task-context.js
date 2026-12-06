"use strict";
// Only fixed Jira API routes and validated keys are accepted. The caller
// supplies its existing configured connection and authenticated transport.
function item(c, raw) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(raw?.key || "")) throw Object.assign(new Error("Jira не вернула ключ задачи"), { status: 502 });
  return { issueUrl: `${c.baseUrl}/browse/${encodeURIComponent(raw.key)}`, key: raw.key,
    summary: String(raw.fields?.summary || "").slice(0, 500), typeName: String(raw.fields?.issuetype?.name || "").slice(0, 120),
    projectKey: raw.fields?.project?.key || raw.key.replace(/-\d+$/, "") };
}

async function searchTasks(c, jql, fields, jiraFetch, incompleteMessage) {
  const tasks = new Map();
  let startAt = 0, nextPageToken;
  for (let page = 0; page < 20; page++) {
    const result = c.type === "cloud"
      ? await jiraFetch(c, "/rest/api/3/search/jql", { method: "POST", body: JSON.stringify({ jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) }) })
      : await jiraFetch(c, `/rest/api/2/search?jql=${encodeURIComponent(jql)}&fields=${fields.join(",")}&startAt=${startAt}&maxResults=100`);
    if (!Array.isArray(result.issues)) throw Object.assign(new Error("Jira не вернула список задач"), { status: 502 });
    for (const raw of result.issues) {
      const value = item(c, raw);
      tasks.set(value.issueUrl, value);
    }
    startAt += result.issues.length;
    if (c.type === "cloud") {
      if (!result.nextPageToken || result.isLast === true) return [...tasks.values()];
      if (nextPageToken === result.nextPageToken) break;
      nextPageToken = result.nextPageToken;
    } else if (!result.issues.length || startAt >= result.total) return [...tasks.values()];
  }
  throw Object.assign(new Error(incompleteMessage), { status: 422 });
}

async function releaseTasks(c, payload, jiraFetch) {
  const projectKey = String(payload.projectKey || "").trim().toUpperCase();
  const releaseVersion = typeof payload.releaseVersion === "string" ? payload.releaseVersion.trim() : "";
  if (!/^[A-Z][A-Z0-9_]{0,119}$/.test(projectKey) || !releaseVersion || releaseVersion.length > 120 || /[\x00-\x1f\x7f]/.test(releaseVersion)) {
    throw Object.assign(new Error("Укажите проект и название релиза Jira"), { status: 422 });
  }
  const version = c.type === "cloud" ? "3" : "2";
  const versions = await jiraFetch(c, `/rest/api/${version}/project/${encodeURIComponent(projectKey)}/versions`);
  if (!Array.isArray(versions)) throw Object.assign(new Error("Jira не вернула список релизов"), { status: 502 });
  const matches = versions.filter(item => item.name === releaseVersion);
  if (!matches.length) throw Object.assign(new Error(`Релиз «${releaseVersion}» не найден в проекте ${projectKey}. Проверьте название.`), { status: 404 });
  if (matches.some(item => !/^\d+$/.test(String(item.id)))) throw Object.assign(new Error("Jira не вернула идентификатор релиза"), { status: 502 });
  const jql = `project = "${projectKey}" AND fixVersion in (${matches.map(item => item.id).join(",")}) ORDER BY key ASC`;
  const tasks = await searchTasks(c, jql, ["summary", "project", "issuetype"], jiraFetch, "Список задач релиза слишком большой или неполный.");
  return { ok: true, releaseVersion, tasks };
}

async function executeTaskContext(c, action, payload, jiraFetch) {
  if (action === "issue-release") return releaseTasks(c, payload, jiraFetch);
  const input = String(payload.issueKey || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(input)) throw Object.assign(new Error("Укажите ключ задачи"), { status: 422 });
  const version = c.type === "cloud" ? "3" : "2", warnings = [];
  let epicField;
  if (c.type !== "cloud") {
    try {
      const fields = await jiraFetch(c, "/rest/api/2/field");
      epicField = fields.find(f => f.schema?.custom === "com.pyxis.greenhopper.jira:gh-epic-link")?.id;
      if (epicField && !/^customfield_\d+$/.test(epicField)) epicField = undefined;
    } catch { warnings.push("Не удалось проверить связь с эпиком."); }
  }
  const fields = ["summary", "project", "issuetype", "parent", ...(epicField ? [epicField] : [])];
  const read = (key, requestedFields = fields) => jiraFetch(c, `/rest/api/${version}/issue/${encodeURIComponent(key)}?fields=${requestedFields.join(",")}`);
  if (action === "issue-details") {
    let raw = await read(input, [...fields, "fixVersions"]);
    const versions = raw.fields?.fixVersions;
    const releaseNames = Array.isArray(versions) ? versions.map(version => version?.name).filter(name => typeof name === "string") : [];
    const task = { ...item(c, raw), parent: null, ancestors: [] }, seen = new Set([input]);
    for (let depth = 0; depth < 8; depth++) {
      const reference = raw.fields?.parent?.key || (epicField && raw.fields?.[epicField]);
      if (!reference || !/^[A-Z][A-Z0-9_]*-\d+$/i.test(reference) || seen.has(reference)) break;
      seen.add(reference);
      try { raw = await read(reference); }
      catch { warnings.push("Часть родительских задач недоступна. Сохраните связь вручную при необходимости."); break; }
      const next = item(c, raw);
      if (!task.parent) task.parent = next; else task.ancestors.push(next);
    }
    return { ok: true, task, releaseNames, warnings };
  }
  const parent = item(c, await read(input));
  const jql = `parent = ${input}${epicField ? ` OR cf[${epicField.slice(12)}] = ${input}` : ""} ORDER BY key ASC`;
  const tasks = await searchTasks(c, jql, fields, jiraFetch, "Список слишком большой или неполный. Выберите родительскую задачу уровнем ниже.");
  return { ok: true, parent, tasks };
}
module.exports = { executeTaskContext };
