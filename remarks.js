/* Remarks belong to the document. A row's current number is for display only. */
(function (root) {
  "use strict";
  const states = { new: "Новое", sent: "На доработке", fixed: "На ретесте", closed: "Закрыто" };
  const severities = {
    blocker: "Блокирующая", critical: "Критическая", high: "Высокая", medium: "Средняя", low: "Низкая",
  };
  const defaultSeverity = "medium";
  const bugFields = { steps: "Шаги воспроизведения", expected: "Ожидаемый результат", actual: "Фактический результат" };
  const fieldTexts = value => Object.fromEntries(Object.keys(bugFields).flatMap(key =>
    clean(value[key]).trim() ? [[key, value[key]]] : []));
  const escape = text => String(text ?? "").replace(/[&<>"']/g, key => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[key]);
  const clean = value => typeof value === "string" ? value : "";
  const refKey = (kind, id) => kind + ":" + id;
  const normalizeSeverity = value => Object.hasOwn(severities, clean(value)) ? value : defaultSeverity;
  const customFieldId = value => /^custom-[a-z0-9-]{1,64}$/.test(clean(value));
  const isEvidenceField = key => Object.hasOwn(bugFields, key) || customFieldId(key);
  function extraFields(value) {
    const fields = new Map();
    for (const field of (Array.isArray(value?.extra) ? value.extra : []).slice(0, 40)) {
      if (!customFieldId(field?.id) || !clean(field.title).trim()) continue;
      fields.set(field.id, { id: field.id, title: field.title.trim().slice(0, 80), text: clean(field.text).slice(0, 20000) });
    }
    return [...fields.values()];
  }

  function normalize(list, sections, portable = false) {
    if (!Array.isArray(list)) return [];
    const refs = new Set();
    for (const section of sections) {
      refs.add(refKey("section", section.id));
      for (const row of section.rows) refs.add(refKey("row", row.id));
    }
    const seen = new Set(), result = [];
    for (const item of list) {
      if (!item || !/^[\w-]{1,100}$/.test(clean(item.id)) || seen.has(item.id) || !clean(item.text).trim()) {
        if (portable) throw new Error("Повреждено замечание в файле отчёта.");
        continue;
      }
      seen.add(item.id);
      const extra = extraFields(item);
      result.push({
        id: item.id, text: item.text, details: clean(item.details), ...fieldTexts(item), assignee: clean(item.assignee),
        ref: refs.has(item.ref) ? item.ref : "", state: Object.hasOwn(states, clean(item.state)) ? item.state : "new",
        severity: normalizeSeverity(item.severity), createdAt: clean(item.createdAt), evidence: clean(item.evidence),
        ...(extra.length ? { extra } : {}),
        ...(!portable && clean(item.bundle) ? { bundle: item.bundle } : {}),
      });
    }
    return result;
  }

  function references(report, numbering, toText) {
    const result = new Map();
    const sectionNumbers = numbering.sectionNumbers(report), numbers = numbering.rowNumbers(report);
    for (const section of report.sections) {
      const sectionNumber = sectionNumbers.get(section.id) || "";
      result.set(refKey("section", section.id), {
        order: result.size, section, number: sectionNumber,
        title: section.title || "Раздел",
        label: [sectionNumber, section.title || "Раздел"].filter(Boolean).join(". "),
      });
      const column = section.columns.find(c => c.id === "check") || section.columns.find(c => c.type !== "tags");
      for (const row of section.rows) {
        const number = (numbers.get(row.id) || "").replace(/\.$/, "");
        let title;
        result.set(refKey("row", row.id), {
          order: result.size, section, row, number,
          get title() {
            return title ??= (column && toText(row.cells[column.id] || "")) || "Пункт без названия";
          },
          get label() {
            return [number, this.title.slice(0, 120)].filter(Boolean).join(" · ");
          },
        });
      }
    }
    return result;
  }

  function filter(items, refs, { ref = null, state = "", severity = "", search = "", order = "list" } = {}) {
    const query = search.trim().toLocaleLowerCase();
    const result = items.filter(item => (ref === null || item.ref === ref) && (!state || item.state === state)
      && (!severity || normalizeSeverity(item.severity) === severity)
      && (!query || [item.text, item.details, ...Object.values(fieldTexts(item)), ...extraFields(item).map(field => field.text), item.assignee, refs.get(item.ref)?.label].join(" ").toLocaleLowerCase().includes(query)));
    if (order === "recent") return result.reverse();
    if (order === "old") return result;
    const rank = item => refs.get(item.ref)?.order ?? refs.size;
    return result.sort((a, b) => rank(a) - rank(b));
  }

  // Always use an allowlist here. No raw document, link credentials, unselected
  // rows, unrelated attachments or local publication metadata leave the board.
  function selection(items, refs, { context, files, assignee }, readFiles, readContent = () => new Map()) {
    return items.map(item => {
      const ref = refs.get(item.ref);
      return {
        text: item.text, details: item.details, ...fieldTexts(item), assignee: assignee || item.assignee,
        severity: normalizeSeverity(item.severity),
        extra: extraFields(item), context: context && ref ? (ref.row ? ref.section.title + " / " : "") + ref.label : "",
        files: files && item.evidence ? readFiles(item.evidence) : [],
        rich: item.evidence ? readContent(item.evidence, files) : new Map(),
      };
    });
  }

  function parts(item) {
    const definitions = [...Object.entries(bugFields).map(([id, title]) => ({ id, title, text: item[id] })), ...extraFields(item)];
    const fields = definitions.map(field => {
      const files = item.files.filter(file => file.field === field.id);
      return { id: field.id, label: field.title, text: [field.title, field.text].filter(Boolean).join("\n"), files,
        visible: Boolean(field.text) || files.length || item.rich?.has(field.id) };
    });
    const knownFields = new Set(definitions.map(field => field.id));
    return [
      { id: "details", label: item.text, text: [item.text, item.details].filter(Boolean).join("\n"),
        files: item.files.filter(file => !knownFields.has(file.field)) },
      ...fields.filter(field => field.visible),
      { text: ["Критичность — " + severities[normalizeSeverity(item.severity)], item.context,
        item.assignee && "Исполнитель — " + item.assignee].filter(Boolean).join("\n"), files: [] },
    ].filter(part => part.text || part.files.length);
  }
  function plain(items) {
    return items.map((item, index) => (index + 1) + ". " +
      parts(item).map(part => [part.text, ...part.files.map(file => file.name)].filter(Boolean).join("\n")).join("\n\n")).join("\n\n");
  }
  function asSection(items, uuid, renderFile) {
    return {
      id: uuid(), title: "Замечания", collapsed: false,
      columns: [{ id: "check", title: "Замечание", width: 520 }],
      rows: items.map(item => ({
        id: uuid(), status: "НЕ ОК",
        cells: { check: parts(item).map(part => {
          const rich = item.rich?.get(part.id);
          return rich ? "<p>" + escape(part.label) + "</p>" + rich
            : escape(part.text).replace(/\r?\n/g, "<br>") + part.files.map(renderFile).join("");
        }).join("<br><br>") },
      })),
    };
  }
  function html(items, title) {
    return '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">' +
      '<title>' + escape(title) + '</title><style>body{margin:4vh auto;padding:0 20px;max-width:760px;color:#172b4d;font:16px/1.5 system-ui;overflow-wrap:anywhere}' +
      'li{padding:14px 0;white-space:pre-wrap;border-top:1px solid #dfe1e6;break-inside:avoid}a,img{display:block;max-width:100%}img{max-height:360px}</style>' +
      '<h1>' + escape(title) + '</h1><ol>' + items.map(item => '<li>' + parts(item).map(part => escape(part.text) +
        part.files.map(file => '<a download="' + escape(file.name) + '" href="' + escape(file.dataUrl) + '">' +
          (file.type.startsWith("image/") ? '<img alt="" src="' + escape(file.dataUrl) + '">' : "") +
          escape(file.name) + '</a>').join("")).join("\n\n") + '</li>').join("") + '</ol></html>';
  }

  const api = { states, severities, defaultSeverity, normalizeSeverity, bugFields, fieldTexts, extraFields, isEvidenceField, escape, refKey, normalize, references, filter, selection, plain, asSection, html };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QaRemarks = api;
})(typeof window === "undefined" ? globalThis : window);
