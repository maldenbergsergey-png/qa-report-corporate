(function (root) {
  "use strict";

  const outcomes = ["OK", "НЕ ОК", "ПОЧТИ ОК", "ТРЕБУЕТ УТОЧНЕНИЯ", "ЗАБЛОКИРОВАНО", "ЧАСТИЧНО ПРОВЕРЕНО", "НЕ ПРОВЕРЕНО"];
  const replies = { fixed: "Исправлено", partially_fixed: "Частично исправлено", not_fixed: "Не исправлено", needs_clarification: "Требует уточнения",
    clarified: "Уточнено", no_changes_needed: "Изменения не требуются", deferred: "Отложено", unreviewed: "Не рассмотрено" };
  const answerLabel = "Ответ участника";
  const handoffAction = "Передать на проверку";
  const handoffEvent = "Передано на проверку";
  const noAnswer = "Ответа нет";
  const answerHeading = name => name ? `${answerLabel} · ${name}` : answerLabel;
  const key = (sectionId, rowId) => JSON.stringify([sectionId, rowId]);

  function scopedPoints(sections, defaults = [], handoff = {}) {
    const statuses = new Set(defaults.map(status => status.trim().toUpperCase().replace(/[ОК]/g, letter => letter === "О" ? "O" : "K")));
    const corrections = handoff.corrections && new Set(handoff.corrections.map(ids => key(...ids)));
    return sections.flatMap(section => section.rows.filter(row => {
      if (corrections) return corrections.has(key(section.id, row.id));
      const status = row.status.trim().toUpperCase().replace(/[ОК]/g, letter => letter === "О" ? "O" : "K");
      return !statuses.size || statuses.has(status);
    }).map(row => [section.id, row.id]));
  }

  const hasDeveloperReply = answer => Boolean((answer.status && answer.status !== "unreviewed") || answer.comment?.trim() || answer.commentDocument?.length);
  const hasRetestEntry = result => Boolean(result.status || result.comment?.trim() || result.commentDocument?.length);

  function requiredPoints(sections, answers, files, handoff = {}, defaults = []) {
    const scoped = scopedPoints(sections, defaults, handoff);
    if (handoff.corrections) return scoped;
    const visible = new Set(scoped.map(ids => key(...ids)));
    const earlier = new Map((handoff.points || []).map(item => [key(item.sectionId, item.rowId), item.status]));
    const responded = new Set(files.map(file => key(file.sectionId, file.rowId)));
    for (const ids of handoff.pending || []) responded.add(key(...ids));
    for (const answer of answers) {
      if (hasDeveloperReply(answer)) responded.add(key(answer.sectionId, answer.rowId));
    }
    return sections.flatMap(section => section.rows.filter(row =>
      responded.has(key(section.id, row.id)) || (visible.has(key(section.id, row.id)) &&
        !["OK", "ОК", "НЕ ПРОВЕРЕНО"].includes((earlier.get(key(section.id, row.id)) || row.status).trim().toUpperCase())))
      .map(row => [section.id, row.id]));
  }

  function review(workflow) {
    const results = new Map(workflow.results.filter(hasRetestEntry).map(item => [key(item.sectionId, item.rowId), item.status]));
    const points = new Set([...workflow.required.map(ids => key(...ids)), ...results.keys()]);
    const pending = [], issues = [];
    let passed = 0, minor = 0;
    for (const point of points) {
      const status = results.get(point);
      if (!status || status === "НЕ ПРОВЕРЕНО") pending.push(JSON.parse(point));
      else if (status === "OK") passed++;
      else {
        issues.push(JSON.parse(point));
        if (status === "ПОЧТИ ОК") minor++;
      }
    }
    const qualified = !pending.length && minor > 0 && minor === issues.length;
    return { pending, issues, passed, qualified };
  }

  const historyColumn = "retest-history";
  const historyLabel = "История проверки";
  const oldColumnPattern = /^(retest|reply|reply-text)-([0-9a-f]{32})(?:-(\d+))?$/;
  const isHistoryColumn = column => column.id === historyColumn;

  function serviceColumn(column) {
    return isHistoryColumn(column) || oldColumnPattern.test(column.id);
  }

  function withoutServiceColumns(draft) {
    const sections = draft.sections.map(section => {
      const removed = new Set(section.columns.filter(serviceColumn).map(column => column.id));
      if (!removed.size) return section;
      return {
        ...section, columns: section.columns.filter(column => !removed.has(column.id)),
        rows: section.rows.map(row => ({
          ...row, cells: Object.fromEntries(Object.entries(row.cells).filter(([id]) => !removed.has(id))),
        })),
      };
    });
    return { ...draft, sections };
  }

  function effectiveResults(workflow, answers) {
    const results = new Map((workflow.handoff?.points || []).map(result => [key(result.sectionId, result.rowId), result]));
    for (const result of workflow.results) {
      if (!result.status) continue;
      const id = key(result.sectionId, result.rowId);
      results.set(id, { ...result, answer: results.get(id)?.answer });
    }
    for (const answer of answers) {
      const id = key(answer.sectionId, answer.rowId), result = results.get(id);
      if (result && (answer.status !== "unreviewed" || answer.comment)) results.set(id, { ...result,
        answer: { status: answer.status, comment: answer.comment, updatedAt: answer.updatedAt } });
    }
    return [...results.values()];
  }

  function roundEntries(answers, results, workflow = {}) {
    const points = new Map();
    const recorded = results.filter(hasRetestEntry);
    const groupFiles = files => {
      const byPoint = new Map();
      for (const file of files || []) {
        const id = key(file.sectionId, file.rowId);
        if (!byPoint.has(id)) byPoint.set(id, []);
        byPoint.get(id).push(file);
      }
      return byPoint;
    };
    const developerFiles = groupFiles(workflow.answerFiles);
    const testerFiles = groupFiles(workflow.files);
    const add = (item, role, files) => {
      const id = key(item.sectionId, item.rowId);
      if (!points.has(id)) points.set(id, []);
      points.get(id).push({ role, status: item.status, comment: item.comment, updatedAt: item.updatedAt,
        ...(role === "developer" && item.authorName && { authorName: item.authorName }),
        ...(item.commentDocument?.length && { commentDocument: item.commentDocument }),
        ...(files?.length && { files }) });
    };
    for (const answer of answers) {
      const files = developerFiles.get(key(answer.sectionId, answer.rowId));
      if (hasDeveloperReply(answer)) add(answer, "developer", files);
    }
    for (const [id, files] of developerFiles) {
      if (!points.has(id)) add(files.at(-1), "developer", files);
    }
    if (workflow.closedAt) {
      const addedAfterClose = new Set((workflow.addedAfterClose || []).map(ids => key(...ids)));
      for (const [sectionId, rowId] of [...(workflow.required || []), ...recorded.map(item => [item.sectionId, item.rowId])]) {
        const id = key(sectionId, rowId);
        if (!points.has(id) && !addedAfterClose.has(id)) add({ sectionId, rowId, updatedAt: workflow.closedAt,
          comment: noAnswer }, "stage");
      }
    }
    for (const result of recorded) {
      const files = new Map(testerFiles.get(key(result.sectionId, result.rowId))?.map(file => [file.id, file]));
      const attachments = [];
      function collect(nodes) {
        for (const node of nodes || []) {
          if (node?.tag === "attachment" && files.has(node.id)) {
            attachments.push(files.get(node.id));
            files.delete(node.id);
          } else if (node?.children) collect(node.children);
        }
      }
      if (files.size) collect(result.commentDocument);
      add(result, "tester", attachments);
    }
    return points;
  }

  function timelineHtml(rounds, publication, html, date, renderComment) {
    const tone = entry => {
      if (["fixed", "clarified", "no_changes_needed", "OK", "ОК"].includes(entry.status)) return "positive";
      if (entry.status === "НЕ ОК") return "negative";
      if (["not_fixed", "partially_fixed", "needs_clarification", "ПОЧТИ ОК", "ТРЕБУЕТ УТОЧНЕНИЯ"].includes(entry.status)) return "warning";
      return "neutral";
    };
    const populated = rounds.filter(item => item.entries.length);
    return populated.map(({ round, entries }) => {
      const marker = /^[a-f0-9]{32}$/.test(publication) && Number.isSafeInteger(round) ? ` retest-round-${publication}-${round}` : "";
      const events = entries.map(entry => {
        const role = entry.role === "stage" ? handoffEvent : entry.role === "developer" ? answerHeading(entry.authorName) : "Тестировщик";
        const status = entry.role === "developer" ? (replies[entry.status] || entry.status) : entry.status;
        const text = [entry.comment, ...(entry.files || []).map(file => file.name)].filter(Boolean).join("\n");
        const comment = renderComment ? renderComment(entry, round) : text ? `<p class="retest-event-comment">${html(text)}</p>` : "";
        return `<div class="retest-event retest-event-${entry.role === "stage" ? "stage" : entry.role === "developer" ? "developer" : "tester"} retest-tone-${tone(entry)}"><div class="retest-event-meta"><strong>${html(role)}</strong>${entry.updatedAt ? `<span class="retest-event-date">${html(date(entry.updatedAt))}</span>` : ""}</div>${status ? `<span class="retest-status-chip retest-tone-${tone(entry)}">${html(status)}</span>` : ""}${comment}</div>`;
      }).join("");
      const label = `<div class="retest-round-label">Доработка ${html(round)}</div>`;
      return `<div class="retest-round${marker}">${label}${events}</div>`;
    }).join("");
  }

  function previousTransferStatus(cells, publication, round, archived = []) {
    const history = cells[historyColumn] || "";
    const marker = `retest-round-${publication}-`;
    let latest = 0;
    let status;
    function record(candidate, fromRound) {
      const value = candidate?.trim();
      if (!Number.isSafeInteger(fromRound) || fromRound < 1 || fromRound < latest || fromRound >= round ||
          !value || value === "НЕ ПРОВЕРЕНО" || !outcomes.includes(value)) return;
      latest = fromRound;
      status = value;
    }
    for (const { round: fromRound, entries } of archived) {
      if (!history.includes(`${marker}${fromRound}"`)) continue;
      for (const entry of entries) {
        if (entry.role === "tester") record(entry.status, fromRound);
      }
    }

    const template = root.document?.createElement("template");
    if (!template) return status;
    // The checklist may already contain an earlier transfer when the publication
    // cannot supply that round's history for this point.
    template.innerHTML = history;
    for (const entry of template.content.children) {
      if (!entry.classList.contains("retest-round")) continue;
      const className = Array.from(entry.classList).find(name => name.startsWith(marker));
      if (!className) continue;
      const chip = entry.querySelector(":scope > .retest-event-tester > .retest-status-chip");
      record(chip?.textContent, Number(className.slice(marker.length)));
    }
    for (const [column, value] of Object.entries(cells)) {
      const match = oldColumnPattern.exec(column);
      if (!value || match?.[1] !== "retest" || match[2] !== publication) continue;
      template.innerHTML = value;
      record(template.content.textContent.split(" · ", 1)[0], Number(match[3] || 1));
    }
    return status;
  }

  function planMerge(draft, report, fingerprint) {
    const plan = { changes: [], changed: [], skipped: [], applied: 0 };
    const sections = new Map(draft.sections.map(section => [section.id, section]));
    const rows = new Map(draft.sections.flatMap(section => section.rows.map(row => [key(section.id, row.id), row])));
    const originals = new Map(report.sections.flatMap(section => section.rows.map(row => [key(section.id, row.id), { section, row }])));
    const rounds = new Map((report.workflow.history || []).map(item => [key(item.sectionId, item.rowId), item.rounds]));
    const current = roundEntries(report.answers, report.workflow.results, { ...report.workflow, answerFiles: report.answerFiles });
    const results = new Map(effectiveResults(report.workflow, report.answers)
      .filter(result => result.status !== "НЕ ПРОВЕРЕНО").map(result => [key(result.sectionId, result.rowId), result]));
    for (const id of new Set([...rounds.keys(), ...current.keys(), ...results.keys()])) {
      const original = originals.get(id), row = rows.get(id), section = sections.get(JSON.parse(id)[0]);
      const result = results.get(id);
      const label = original?.row.number || JSON.parse(id)[1];
      if (!row || !original) { plan.skipped.push(label + " — пункт удалён или перемещён"); continue; }
      const existing = row.cells[historyColumn] || "";
      const history = [...(rounds.get(id) || [])];
      if (current.has(id)) history.push({ round: report.workflow.round, entries: current.get(id) });
      const newRounds = history.filter(item => !existing.includes(`retest-round-${report.id}-${item.round}"`));
      const repairs = history.filter(item => item.entries.some(entry => entry.files?.length) &&
        existing.includes(`retest-round-${report.id}-${item.round}"`));
      let outdated = [];
      if (repairs.length && root.document) {
        const template = root.document.createElement("template");
        template.innerHTML = existing;
        outdated = repairs.filter(item => template.content.querySelector(
          `.retest-round-${report.id}-${item.round} > .retest-event > p.retest-event-comment`));
        if (outdated.length) plan.changes.push({ section, row, rounds: outdated, replaceRounds: true });
      }
      if (!newRounds.length) {
        if (!outdated.length) plan.applied++;
        continue;
      }
      const priorRound = report.workflow.round > 1 ? `-${report.workflow.round}` : "";
      const wasApplied = Boolean(row.cells[`retest-${report.id}${priorRound}`]);
      const changedStatus = row.status !== original.row.status && row.status !== result?.status;
      const changedContent = !wasApplied && fingerprint && original.row.sourceHash && fingerprint(row, original.section.columns) !== original.row.sourceHash;
      if (!wasApplied && (changedContent || (changedStatus &&
          row.status !== previousTransferStatus(row.cells, report.id, report.workflow.round, rounds.get(id))))) {
        plan.changed.push(label);
      }
      plan.changes.push({ section, row, result: wasApplied ? undefined : result, rounds: newRounds });
    }
    return plan;
  }

  function applyMerge(plan, report, html, date, renderComment) {
    for (const { section, row, result, rounds, replaceRounds } of plan.changes) {
      if (!section.columns.some(isHistoryColumn)) {
        section.columns.push({ id: historyColumn, title: historyLabel, width: 420 });
        section.rows.forEach(point => { point.cells[historyColumn] ??= ""; });
      }
      const existing = row.cells[historyColumn] || "";
      const timeline = timelineHtml(rounds, report.id, html, date, renderComment);
      if (replaceRounds) {
        const template = root.document.createElement("template");
        const replacement = root.document.createElement("template");
        template.innerHTML = existing;
        replacement.innerHTML = timeline;
        for (const entry of [...replacement.content.children]) {
          const marker = entry.classList[1];
          template.content.querySelector(`.${marker}`)?.replaceWith(entry);
        }
        row.cells[historyColumn] = template.innerHTML;
      } else {
        row.cells[historyColumn] = existing + timeline;
      }
      if (result) row.status = result.status;
    }
    for (const section of new Set(plan.changes.map(change => change.section))) {
      // Earlier versions wrote three separate columns. Consolidate any older transfer
      // that was not already replaced by the full chronology from the publication.
      const legacy = section.columns.filter(column => oldColumnPattern.test(column.id));
      if (!legacy.length) continue;
      for (const row of section.rows) {
        const history = row.cells[historyColumn] || "";
        const groups = new Map();
        for (const column of legacy) {
          const [, kind, publication, suffix] = oldColumnPattern.exec(column.id);
          const round = Number(suffix || 1);
          const marker = `retest-round-${publication}-${round}`;
          const value = row.cells[column.id];
          if (value && !history.includes(marker + '"')) {
            if (!groups.has(marker)) groups.set(marker, { round, cells: {} });
            groups.get(marker).cells[kind] = value;
          }
          delete row.cells[column.id];
        }
        const earlier = [...groups].map(([marker, { round, cells }]) => {
          const lines = [(cells.reply || cells["reply-text"]) && `<div class="retest-event retest-event-developer"><div class="retest-event-meta"><strong>${answerLabel}</strong></div>${cells.reply ? `<p>${cells.reply}</p>` : ""}${cells["reply-text"] ? `<p>${cells["reply-text"]}</p>` : ""}</div>`,
            cells.retest && `<p><strong>Тестировщик</strong> · ${cells.retest}</p>`].filter(Boolean);
          return `<div class="retest-round ${marker}"><div class="retest-round-label">Доработка ${round}</div>${lines.join("")}</div>`;
        });
        row.cells[historyColumn] = earlier.join("") + history;
      }
      section.columns = section.columns.filter(column => !oldColumnPattern.test(column.id));
    }
  }

  function normalizeStoredTimeline(value) {
    if (typeof value !== "string" || !root.document || !value.includes("retest-round") ||
        !/(Разработчик|Доработка завершена)/.test(value)) return value;
    const template = root.document.createElement("template");
    template.innerHTML = value;
    let changed = false;
    const replaceLabel = (selector, before, after) => {
      for (const node of template.content.querySelectorAll(selector)) {
        if (node.textContent === before) {
          node.textContent = after;
          changed = true;
        }
      }
    };
    replaceLabel(".retest-round > .retest-event-developer > .retest-event-meta > strong, .retest-round > p > strong",
      "Разработчик", answerLabel);
    replaceLabel(".retest-round > .retest-event-stage > .retest-event-meta > strong", "Доработка завершена", handoffEvent);
    replaceLabel(".retest-round > .retest-event-stage > .retest-event-comment",
      "Разработчик не указал статус и не оставил комментарий.", noAnswer);
    return changed ? template.innerHTML : value;
  }

  const api = { answerLabel, handoffAction, handoffEvent, noAnswer, answerHeading, normalizeStoredTimeline, hasDeveloperReply, hasRetestEntry, outcomes, replies, key, scopedPoints, requiredPoints, review, historyColumn, historyLabel, isHistoryColumn, serviceColumn,
    withoutServiceColumns, effectiveResults, roundEntries, timelineHtml, planMerge, applyMerge };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QaReportRetest = api;
})(typeof window === "object" ? window : globalThis);
