const { createHash, randomUUID } = require("node:crypto");
const { mapAttachments } = require("./report-text-format");

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const parse = value => value == null ? null : JSON.parse(value);
const fail = (status, message, code) => { throw Object.assign(new Error(message), { status, code }); };
const normalizeSearch = value => String(value || "").normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ").trim();
const pointText = (section, row) => JSON.stringify([section.title, row.number, row.cells, row.bugs]);

function boundedPage(records, describe) {
  const items = [];
  let bytes = 0;
  for (const record of records.slice(0, 50)) {
    const item = describe(record), size = Buffer.byteLength(JSON.stringify(item));
    if (items.length && bytes + size > 2 * 1024 * 1024) break;
    items.push(item); bytes += size;
  }
  return { items, more: records.length > items.length };
}

// Only describe fields in the current public snapshot. Removed content stays in the archive.
function publicationChanges(before, after) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const index = items => new Map(items.map(item => [item.id, item]));
  const excerpt = (text, previous = "") => {
    const value = String(text || "").trim().replace(/\s+/g, " ");
    if (value.length <= 140) return value;
    const old = previous.trim().replace(/\s+/g, " ");
    let first = 0;
    while (first < value.length && first < old.length && value[first] === old[first]) first++;
    const start = Math.min(value.length - 139, Math.max(0, first - 35));
    return (start ? "…" : "") + value.slice(start, start + 139) + (start + 139 < value.length ? "…" : "");
  };
  const content = cell => ({ text: cell?.text || "", attachments: cell?.attachments || [], fragments: cell?.fragments || [] });
  const fieldValue = (report, field) => field === "intro" ? content(report.intro) :
    field === "defaultStatuses" ? [...(report.defaultStatuses || [])].sort() : report[field] || "";
  const changes = [];
  const add = (place, detail, kind = "changed") => changes.push([place, detail, kind]);
  if (!same(before.referenceSections || [], after.referenceSections || [])) {
    add("Чек-лист для справки", after.referenceSections?.length ? "Обновлены опубликованные проверки" : "Исключён из публикации");
  }
  for (const [field, label] of Object.entries({ title: "Название", issueUrl: "Задача", environment: "Окружение",
    overallStatus: "Итог проверки", taskInfo: "Сведения о задаче", defaultStatuses: "Статусы при открытии отчёта", intro: "Описание отчёта" })) {
    if (!same(fieldValue(before, field), fieldValue(after, field))) {
      const value = field === "intro" ? after.intro?.text : field === "defaultStatuses" ? (after.defaultStatuses?.join(", ") || "Все статусы") :
        field === "taskInfo" ? after.taskInfo?.summary : after[field];
      add("Отчёт", value ? label + " — " + excerpt(value, field === "intro" ? before.intro?.text : undefined) : label + " — изменено");
    }
  }
  const oldSections = index(before.sections), newSections = index(after.sections);
  const commonOrder = (items, other) => items.filter(item => other.has(item.id)).map(item => item.id);
  if (!same(commonOrder(before.sections, newSections), commonOrder(after.sections, oldSections))) {
    add("Отчёт", "Новый порядок разделов — " + after.sections.map((section, i) => section.title || "Раздел " + (i + 1)).join(", "));
  }
  for (const [i, section] of after.sections.entries()) {
    const old = oldSections.get(section.id);
    const title = section.title || "Раздел " + (i + 1);
    if (!old) add(title, "Добавлен раздел", "added");
    else if (old.title !== section.title) add(title, "Изменено название раздела");
    if (old && !same(old.columns, section.columns)) {
      const previous = index(old.columns), current = index(section.columns);
      for (const [position, column] of section.columns.entries()) {
        const oldColumn = previous.get(column.id);
        const location = `Столбец ${position + 1} «${column.label}»`;
        if (!oldColumn) add(title, location, "added");
        else if (oldColumn.label !== column.label) add(title, `Новое название столбца ${position + 1} — ${column.label}`);
      }
      for (const [position, column] of old.columns.entries()) {
        if (!current.has(column.id)) add(title, `Убран столбец с позиции ${position + 1}`, "removed");
      }
      if (!same(commonOrder(old.columns, current), commonOrder(section.columns, previous))) {
        add(title, "Новый порядок столбцов — " + section.columns.map(col => col.label).join(", "));
      }
    }
    const oldRows = index(old?.rows || []), newRows = index(section.rows);
    if (old && !same(commonOrder(old.rows, newRows), commonOrder(section.rows, oldRows))) {
      const previousOrder = commonOrder(old.rows, newRows);
      let commonPosition = 0;
      for (const [position, row] of section.rows.entries()) {
        if (!oldRows.has(row.id)) continue;
        if (previousOrder[commonPosition++] !== row.id) {
          add(title, `Пункт ${row.number || position + 1} перемещён на позицию ${position + 1}`);
        }
      }
    }
    for (const [j, row] of section.rows.entries()) {
      const prev = oldRows.get(row.id);
      const place = title + " · Пункт " + (row.number || (i + 1) + "." + (j + 1));
      if (!prev) {
        const firstText = section.columns.map(column => row.cells?.[column.id]?.text).find(value => value?.trim());
        add(place, firstText ? excerpt(firstText) : "Новый пункт · " + row.status, "added");
        continue;
      }
      if (prev.number !== row.number) add(place, "Новый номер — " + (row.number || (i + 1) + "." + (j + 1)));
      if (prev.status !== row.status) add(place, "Статус — " + row.status);
      const bugs = row.bugs || [];
      if (!same(prev.bugs || [], bugs)) add(place, bugs.length ? "Связанные дефекты — " + bugs.map(bug => bug.key || bug.issueUrl).join(", ") : "Убраны связанные дефекты");
      for (const column of section.columns) {
        const cell = content(row.cells?.[column.id]), previous = content(prev.cells?.[column.id]);
        if (same(previous, cell)) continue;
        const label = column.label || "Ячейка";
        const textChanged = previous.text !== cell.text;
        const filesChanged = !same(previous.attachments, cell.attachments);
        if (textChanged) {
          const value = excerpt(cell.text, previous.text);
          if (value) add(place, (previous.text ? "Изменено" : "Заполнено") + ` поле «${label}» — ${value}`);
          else add(place, `Удалён текст из поля «${label}»`, "removed");
        }
        if (filesChanged) add(place, label + " — изменены вложения");
        if (!textChanged && !filesChanged) add(place, label + " — изменилось оформление или содержимое");
      }
    }
    for (const [j, row] of (old?.rows || []).entries()) {
      if (!newRows.has(row.id)) add(title, "Убран пункт " + (row.number || String(j + 1)), "removed");
    }
  }
  for (const [i, section] of before.sections.entries()) {
    if (!newSections.has(section.id)) add("Отчёт", "Убран раздел " + (i + 1) + " · пунктов: " + section.rows.length, "removed");
  }
  return changes;
}

function initialize(db) {
  db.exec("SAVEPOINT point_history_migration");
  try {
    for (const [name, type] of [["context_version_id", "INTEGER"], ["context_section_id", "TEXT"], ["context_row_id", "TEXT"],
      ["context_point_id", "TEXT"], ["context_inferred", "INTEGER NOT NULL DEFAULT 0"]]) {
      if (!db.prepare("PRAGMA table_info(shared_report_answers)").all().some(column => column.name === name)) {
        db.exec(`ALTER TABLE shared_report_answers ADD COLUMN ${name} ${type}`);
      }
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS shared_publication_versions (
        version_id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id TEXT NOT NULL REFERENCES shared_publications(id),
        snapshot_json TEXT NOT NULL, manifest_json TEXT NOT NULL, recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS shared_publication_versions_by_report ON shared_publication_versions(publication_id,version_id);
      CREATE TABLE IF NOT EXISTS shared_report_points (
        point_id TEXT PRIMARY KEY, publication_id TEXT NOT NULL REFERENCES shared_publications(id),
        answer_section_id TEXT NOT NULL, answer_row_id TEXT NOT NULL, row_id TEXT NOT NULL,
        section_id TEXT NOT NULL, active INTEGER NOT NULL, context_version_id INTEGER,
        event_version_id INTEGER, snapshot_hash TEXT NOT NULL DEFAULT '', content_hash TEXT NOT NULL DEFAULT '',
        search_text TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
        UNIQUE(publication_id,answer_section_id,answer_row_id)
      );
      CREATE INDEX IF NOT EXISTS shared_report_points_by_location ON shared_report_points(publication_id,section_id,row_id,active);
      CREATE INDEX IF NOT EXISTS shared_report_points_archive ON shared_report_points(publication_id,active,event_version_id);
      CREATE TABLE IF NOT EXISTS shared_report_point_events (
        publication_id TEXT NOT NULL, point_id TEXT NOT NULL, event_version_id INTEGER NOT NULL,
        context_version_id INTEGER, section_id TEXT NOT NULL, row_id TEXT NOT NULL, active INTEGER NOT NULL,
        PRIMARY KEY(publication_id,point_id,event_version_id)
      );
      CREATE TABLE IF NOT EXISTS shared_report_point_sync (publication_id TEXT PRIMARY KEY, version_id INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS shared_report_answer_contexts (
        publication_id TEXT NOT NULL, section_id TEXT NOT NULL, row_id TEXT NOT NULL, revision INTEGER NOT NULL,
        context_version_id INTEGER, context_section_id TEXT, context_row_id TEXT, context_point_id TEXT,
        inferred INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(publication_id,section_id,row_id,revision)
      );
      CREATE TABLE IF NOT EXISTS shared_report_answer_authors (
        publication_id TEXT NOT NULL, section_id TEXT NOT NULL, row_id TEXT NOT NULL, revision INTEGER NOT NULL,
        name TEXT NOT NULL,
        PRIMARY KEY(publication_id,section_id,row_id,revision),
        FOREIGN KEY(publication_id,section_id,row_id,revision)
          REFERENCES shared_report_answer_versions(publication_id,section_id,row_id,revision)
      );
      CREATE TRIGGER IF NOT EXISTS shared_publication_snapshot_insert AFTER INSERT ON shared_publications
        WHEN NEW.update_of IS NULL AND COALESCE(NEW.published_at,NEW.ready_at) IS NOT NULL BEGIN
        INSERT INTO shared_publication_versions(publication_id,snapshot_json,manifest_json,recorded_at)
          VALUES(NEW.id,NEW.snapshot_json,NEW.manifest_json,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      END;
      CREATE TRIGGER IF NOT EXISTS shared_publication_snapshot_update AFTER UPDATE ON shared_publications
        WHEN NEW.update_of IS NULL AND COALESCE(NEW.published_at,NEW.ready_at) IS NOT NULL
          AND (OLD.snapshot_json IS NOT NEW.snapshot_json OR OLD.manifest_json IS NOT NEW.manifest_json
            OR COALESCE(OLD.published_at,OLD.ready_at) IS NULL) BEGIN
        INSERT INTO shared_publication_versions(publication_id,snapshot_json,manifest_json,recorded_at)
          VALUES(NEW.id,NEW.snapshot_json,NEW.manifest_json,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
      END;
      INSERT INTO shared_publication_versions(publication_id,snapshot_json,manifest_json,recorded_at)
        SELECT id,snapshot_json,manifest_json,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM shared_publications p
        WHERE update_of IS NULL AND COALESCE(published_at,ready_at) IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM shared_publication_versions v WHERE v.publication_id=p.id);
      CREATE TRIGGER IF NOT EXISTS shared_answer_capture_context AFTER INSERT ON shared_report_answer_versions BEGIN
        INSERT INTO shared_report_answer_contexts
        SELECT NEW.publication_id,NEW.section_id,NEW.row_id,NEW.revision,
          COALESCE(a.context_version_id,p.context_version_id),COALESCE(a.context_section_id,p.section_id,NEW.section_id),
          COALESCE(a.context_row_id,p.row_id,NEW.row_id),COALESCE(a.context_point_id,p.point_id),
          CASE WHEN a.context_version_id IS NULL THEN 1 ELSE a.context_inferred END
        FROM shared_report_answers a LEFT JOIN shared_report_points p
          ON p.publication_id=a.publication_id AND p.answer_section_id=a.section_id AND p.answer_row_id=a.row_id
        WHERE a.publication_id=NEW.publication_id AND a.section_id=NEW.section_id AND a.row_id=NEW.row_id;
      END;
    `);
    for (const table of ["shared_publication_versions", "shared_report_point_events", "shared_report_answer_contexts"]) {
      const keys = table === "shared_publication_versions" ? ["version_id"] : table === "shared_report_point_events"
        ? ["publication_id", "point_id", "event_version_id"] : ["publication_id", "section_id", "row_id", "revision"];
      for (const action of ["UPDATE", "DELETE"]) db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${action.toLowerCase()}
        BEFORE ${action} ON ${table} BEGIN SELECT RAISE(ABORT,'Point history is immutable'); END`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table}
        WHEN EXISTS(SELECT 1 FROM ${table} v WHERE ${keys.map(key => `v.${key}=NEW.${key}`).join(" AND ")})
        BEGIN SELECT RAISE(ABORT,'Point history is immutable'); END`);
    }
    db.exec("RELEASE point_history_migration");
  } catch (error) {
    db.exec("ROLLBACK TO point_history_migration; RELEASE point_history_migration");
    throw error;
  }
}

function create(db) {
  function latest(id) {
    return db.prepare("SELECT MAX(version_id) AS id FROM shared_publication_versions WHERE publication_id=?").get(id).id || 0;
  }

  function edition(id, known, base) {
    const version = hash([id, latest(id)]).slice(0, 24);
    if (version === known) return { version };
    const [current, adjacent] = db.prepare(`SELECT version_id,recorded_at,snapshot_json,manifest_json FROM shared_publication_versions
      WHERE publication_id=? ORDER BY version_id DESC LIMIT 2`).all(id);
    if (!adjacent) return { version };
    let previous = adjacent;
    if (/^[a-f0-9]{24}$/.test(base) && hash([id, adjacent.version_id]).slice(0, 24) !== base) {
      const versions = db.prepare("SELECT version_id FROM shared_publication_versions WHERE publication_id=? ORDER BY version_id DESC");
      for (const { version_id } of versions.iterate(id)) {
        if (hash([id, version_id]).slice(0, 24) === base) {
          previous = db.prepare("SELECT snapshot_json,manifest_json FROM shared_publication_versions WHERE publication_id=? AND version_id=?").get(id, version_id);
          break;
        }
      }
    }
    const items = publicationChanges(parse(previous.snapshot_json), parse(current.snapshot_json));
    const files = raw => parse(raw).map(({ id, name, type, size, sha256 }) => [id, name, type, size, sha256])
      .sort(([a], [b]) => a.localeCompare(b));
    if (JSON.stringify(files(current.manifest_json)) !== JSON.stringify(files(previous.manifest_json))) items.push(["Отчёт", "Изменились вложения", "changed"]);
    return items.length ? { version, at: current.recorded_at, items } : { version };
  }

  function context(id, versionId, sectionId, rowId, inferred = false) {
    const raw = db.prepare(`SELECT v.version_id,v.recorded_at,json_extract(v.snapshot_json,'$.title') AS report_title,
      json_extract(v.snapshot_json,'$.issueUrl') AS issue_url,json_extract(v.snapshot_json,'$.environment') AS environment,
      json_extract(v.snapshot_json,'$.taskInfo') AS task_info,json_extract(v.snapshot_json,'$.overallStatus') AS overall_status,
      json_extract(s.value,'$.title') AS section_title,CAST(s.key AS INTEGER)+1 AS section_number,
      json_extract(s.value,'$.columns') AS columns_json,r.value AS row_json
      FROM shared_publication_versions v,json_each(v.snapshot_json,'$.sections') s,json_each(s.value,'$.rows') r
      WHERE v.publication_id=? AND v.version_id=? AND json_extract(s.value,'$.id')=? AND json_extract(r.value,'$.id')=?`)
      .get(id, versionId ?? -1, sectionId, rowId);
    if (!raw) return { available: false, inferred: true, sectionId, rowId };
    const row = parse(raw.row_json), ids = new Set(Object.values(row.cells || {}).flatMap(cell => cell.attachments || []));
    const files = db.prepare(`SELECT f.value FROM shared_publication_versions v,json_each(v.manifest_json) f
      WHERE v.publication_id=? AND v.version_id=? AND json_extract(f.value,'$.id') IN (SELECT value FROM json_each(?))`)
      .all(id, versionId, JSON.stringify([...ids])).map(file => {
        const { id, name, type, size } = parse(file.value); return { id, name, type, size };
      });
    return { available: true, inferred: Boolean(inferred), publicationVersionId: versionId, capturedAt: raw.recorded_at,
      reportTitle: raw.report_title, issueUrl: raw.issue_url, environment: raw.environment,
      taskInfo: parse(raw.task_info), overallStatus: raw.overall_status,
      sectionId, sectionTitle: raw.section_title, sectionNumber: raw.section_number, columns: parse(raw.columns_json), row, files };
  }

  function contentHash(section, row) {
    return hash({ cells: section.columns.map(column => [column.label, row.cells?.[column.id] || null]), bugs: row.bugs || [] });
  }

  function event(point, versionId) {
    db.prepare(`INSERT INTO shared_report_point_events VALUES(?,?,?,?,?,?,?)`).run(point.publication_id, point.point_id,
      versionId, point.context_version_id, point.section_id, point.row_id, point.active);
  }

  function sync(id) {
    const last = db.prepare("SELECT version_id FROM shared_report_point_sync WHERE publication_id=?").get(id)?.version_id || 0;
    const versions = db.prepare("SELECT * FROM shared_publication_versions WHERE publication_id=? AND version_id>? ORDER BY version_id").all(id, last);
    db.exec("SAVEPOINT sync_report_points");
    try {
      for (const version of versions) {
        const snapshot = parse(version.snapshot_json), points = db.prepare("SELECT * FROM shared_report_points WHERE publication_id=?").all(id);
        const counts = new Map(), used = new Set();
        for (const section of snapshot.sections || []) for (const row of section.rows) counts.set(row.id, (counts.get(row.id) || 0) + 1);
        for (const [index, section] of (snapshot.sections || []).entries()) for (const row of section.rows) {
          const candidates = points.filter(point => point.row_id === row.id && !used.has(point.point_id) && point.reason !== "answer_branch");
          const exact = candidates.filter(point => point.section_id === section.id);
          let point = exact.length === 1 ? exact[0] : counts.get(row.id) === 1 && candidates.length === 1 ? candidates[0] : null;
          if (!point) {
            const pointId = randomUUID();
            const occupied = points.some(point => point.answer_section_id === section.id && point.answer_row_id === row.id);
            point = { point_id: pointId, publication_id: id, answer_section_id: occupied ? pointId : section.id,
              answer_row_id: row.id, row_id: row.id, section_id: section.id, active: 0, snapshot_hash: "" };
            db.prepare(`INSERT INTO shared_report_points(point_id,publication_id,answer_section_id,answer_row_id,row_id,section_id,active)
              VALUES(?,?,?,?,?,?,0)`).run(pointId, id, point.answer_section_id, row.id, row.id, section.id);
            points.push(point);
          }
          used.add(point.point_id);
          const snapshotHash = hash({ reportTitle: snapshot.title, issueUrl: snapshot.issueUrl, environment: snapshot.environment,
            sectionId: section.id, sectionTitle: section.title, sectionNumber: index + 1, columns: section.columns, row });
          if (point.active && point.snapshot_hash === snapshotHash) continue;
          Object.assign(point, { active: 1, section_id: section.id, context_version_id: version.version_id,
            event_version_id: version.version_id, snapshot_hash: snapshotHash, content_hash: contentHash(section, row),
            search_text: JSON.stringify([section.title, row.number, row.cells, row.id]).toLowerCase(), reason: "" });
          db.prepare(`UPDATE shared_report_points SET section_id=?,active=1,context_version_id=?,event_version_id=?,snapshot_hash=?,
            content_hash=?,search_text=?,reason='' WHERE point_id=?`).run(point.section_id, point.context_version_id,
            point.event_version_id, point.snapshot_hash, point.content_hash, point.search_text, point.point_id);
          event(point, version.version_id);
        }
        for (const point of points.filter(point => point.active && !used.has(point.point_id))) {
          point.active = 0;
          db.prepare("UPDATE shared_report_points SET active=0,event_version_id=?,reason='removed' WHERE point_id=?").run(version.version_id, point.point_id);
          event(point, version.version_id);
        }
        db.prepare(`INSERT INTO shared_report_point_sync VALUES(?,?) ON CONFLICT(publication_id) DO UPDATE SET version_id=excluded.version_id`)
          .run(id, version.version_id);
      }
      // Pre-upgrade replies can belong to a former section. Adopt only an unambiguous, unanswered point.
      const answers = db.prepare(`SELECT DISTINCT section_id,row_id FROM shared_report_answer_versions v WHERE publication_id=?
        AND NOT EXISTS(SELECT 1 FROM shared_report_points p WHERE p.publication_id=v.publication_id
          AND p.answer_section_id=v.section_id AND p.answer_row_id=v.row_id)`).all(id);
      for (const answer of answers) {
        const branches = db.prepare("SELECT COUNT(DISTINCT section_id) AS n FROM shared_report_answer_versions WHERE publication_id=? AND row_id=?")
          .get(id, answer.row_id).n;
        const candidates = db.prepare(`SELECT * FROM shared_report_points p WHERE publication_id=? AND row_id=? AND reason!='answer_branch'
          AND NOT EXISTS(SELECT 1 FROM shared_report_answers a WHERE a.publication_id=p.publication_id
            AND a.section_id=p.answer_section_id AND a.row_id=p.answer_row_id)`).all(id, answer.row_id);
        if (candidates.length === 1 && branches === 1) {
          db.prepare("UPDATE shared_report_points SET answer_section_id=?,answer_row_id=? WHERE point_id=?")
            .run(answer.section_id, answer.row_id, candidates[0].point_id);
        } else {
          db.prepare(`INSERT INTO shared_report_points(point_id,publication_id,answer_section_id,answer_row_id,row_id,section_id,active,
            event_version_id,search_text,reason) VALUES(?,?,?,?,?,?,0,?,?,'answer_branch')`)
            .run(randomUUID(), id, answer.section_id, answer.row_id, answer.row_id, answer.section_id, latest(id), answer.row_id.toLowerCase());
        }
      }
      db.prepare(`INSERT INTO shared_report_answer_contexts
        SELECT v.publication_id,v.section_id,v.row_id,v.revision,p.context_version_id,p.section_id,p.row_id,p.point_id,1
        FROM shared_report_answer_versions v LEFT JOIN shared_report_points p ON p.publication_id=v.publication_id
          AND p.answer_section_id=v.section_id AND p.answer_row_id=v.row_id
        WHERE v.publication_id=? AND NOT EXISTS(SELECT 1 FROM shared_report_answer_contexts c WHERE c.publication_id=v.publication_id
          AND c.section_id=v.section_id AND c.row_id=v.row_id AND c.revision=v.revision)`).run(id);
      db.exec("RELEASE sync_report_points");
    } catch (error) {
      db.exec("ROLLBACK TO sync_report_points; RELEASE sync_report_points");
      throw error;
    }
  }

  function point(id, { pointId, sectionId, rowId }, active = true) {
    const valid = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
    if (pointId ? !valid(pointId) : !valid(sectionId) || !valid(rowId)) fail(400, "Укажите корректный ID пункта");
    sync(id);
    const found = pointId
      ? db.prepare("SELECT * FROM shared_report_points WHERE publication_id=? AND point_id=?").get(id, pointId)
      : db.prepare("SELECT * FROM shared_report_points WHERE publication_id=? AND section_id=? AND row_id=? AND active=1").get(id, sectionId, rowId)
        || (!active && db.prepare("SELECT * FROM shared_report_points WHERE publication_id=? AND answer_section_id=? AND answer_row_id=?").get(id, sectionId, rowId));
    if (!found) fail(404, "Пункт не найден");
    if (active && !found.active) fail(409, "Пункт убран из публикации. Обновите отчёт; ответ доступен в архиве.", "POINT_CONTEXT_CHANGED");
    return found;
  }

  function checkContext(point, body) {
    const expectedPoint = body.targetPointId || body.pointId;
    if ((expectedPoint && expectedPoint !== point.point_id) || (body.pointSnapshotId !== undefined && body.pointSnapshotId !== point.context_version_id)) {
      fail(409, "Пункт изменён или перемещён. Обновите отчёт; ваш текст останется в черновике.", "POINT_CONTEXT_CHANGED");
    }
  }

  function answerContext(row) {
    return db.prepare(`SELECT * FROM shared_report_answer_contexts WHERE publication_id=? AND section_id=? AND row_id=? AND revision=?`)
      .get(row.publication_id, row.section_id, row.row_id, row.revision);
  }

  function answerAuthor(row) {
    return db.prepare(`SELECT name FROM shared_report_answer_authors WHERE publication_id=? AND section_id=? AND row_id=? AND revision=?`)
      .get(row.publication_id, row.section_id, row.row_id, row.revision)?.name;
  }

  function recordAnswerAuthor(row, name) {
    if (name) db.prepare(`INSERT INTO shared_report_answer_authors (publication_id,section_id,row_id,revision,name) VALUES(?,?,?,?,?)`)
      .run(row.publication_id, row.section_id, row.row_id, row.revision, name);
  }

  function describeAnswer(row, visibleContext = true, includeSnapshot = true) {
    const p = db.prepare("SELECT * FROM shared_report_points WHERE publication_id=? AND answer_section_id=? AND answer_row_id=?")
      .get(row.publication_id, row.section_id, row.row_id);
    const authorName = answerAuthor(row);
    const result = { sectionId: p?.section_id || row.section_id, rowId: p?.row_id || row.row_id,
      status: row.status === "in_progress" ? "unreviewed" : row.status, comment: row.comment, revision: row.revision, updatedAt: row.updated_at,
      ...(authorName && { authorName }),
      ...(row.comment_document == null ? {} : { commentDocument: parse(row.comment_document) }) };
    if (!visibleContext) return result;
    const saved = answerContext(row);
    const old = context(row.publication_id, saved?.context_version_id, saved?.context_section_id || row.section_id,
      saved?.context_row_id || row.row_id, saved?.inferred ?? true);
    const changed = old.available && p && (saved.context_point_id !== p.point_id ||
      contentHash({ columns: old.columns }, old.row) !== p.content_hash);
    return { ...result, pointId: p?.point_id, pointSnapshotId: p?.context_version_id, pointChanged: !old.available || Boolean(changed),
      ...(includeSnapshot && { context: old }) };
  }

  function currentContext(p) {
    return { versionId: p.context_version_id, sectionId: p.section_id, rowId: p.row_id, pointId: p.point_id, inferred: 0 };
  }

  function restoreContext(row) {
    const saved = answerContext(row);
    return { versionId: saved?.context_version_id ?? null, sectionId: saved?.context_section_id || row.section_id,
      rowId: saved?.context_row_id || row.row_id, pointId: saved?.context_point_id ?? null, inferred: saved?.inferred ?? 1 };
  }

  function describePoint(p) {
    const snapshot = context(p.publication_id, p.context_version_id, p.section_id, p.row_id);
    const answer = db.prepare("SELECT * FROM shared_report_answers WHERE publication_id=? AND section_id=? AND row_id=?")
      .get(p.publication_id, p.answer_section_id, p.answer_row_id);
    const answerFiles = db.prepare(`SELECT id,name,type,size FROM shared_report_answer_files WHERE publication_id=? AND section_id=? AND row_id=?
      AND retest_round IS NULL AND (deleted_at IS NULL OR history_retained=1)`).all(p.publication_id, p.answer_section_id, p.answer_row_id);
    return { pointId: p.point_id, active: Boolean(p.active), reason: p.reason, snapshot, answerFiles,
      answer: answer ? describeAnswer(answer) : null,
      answerVersionCount: db.prepare("SELECT COUNT(*) AS n FROM shared_report_answer_versions WHERE publication_id=? AND section_id=? AND row_id=?")
        .get(p.publication_id, p.answer_section_id, p.answer_row_id).n };
  }

  function archive(id, query) {
    sync(id);
    const offset = Number(query.get("offset") || 0), search = (query.get("q") || "").trim().toLowerCase();
    if (!Number.isSafeInteger(offset) || offset < 0 || search.length > 200) fail(400, "Некорректные параметры архива");
    const scope = query.get("scope") || "removed";
    if (!["all", "current", "removed"].includes(scope)) fail(400, "Некорректная область поиска");
    if (scope !== "removed" || query.has("scope")) return searchPoints(id, scope, search, offset);
    const records = db.prepare(`SELECT * FROM shared_report_points WHERE publication_id=? AND active=0
      AND instr(search_text,?)>0 ORDER BY event_version_id DESC,point_id LIMIT 51 OFFSET ?`).all(id, search, offset);
    const page = boundedPage(records, describePoint);
    return { points: page.items, nextOffset: page.more ? offset + page.items.length : null, publicationVersionId: latest(id) };
  }

  function searchPoints(id, scope, search, offset) {
    const terms = normalizeSearch(search).split(" ").filter(Boolean);
    const matches = text => { const normalized = normalizeSearch(text); return terms.every(term => normalized.includes(term)); };
    const points = db.prepare(`SELECT * FROM shared_report_points WHERE publication_id=?
      AND (?='all' OR active=CASE WHEN ?='current' THEN 1 ELSE 0 END)
      ORDER BY active DESC,event_version_id DESC,point_id`).all(id, scope, scope);
    const found = new Map(), candidates = new Map(points.map(p => [p.point_id, p]));
    for (const p of points) if (matches(p.search_text)) found.set(p.point_id, { kind: "point" });
    // Search every saved reply, including cleared/replaced comments, with the point's context.
    if (terms.length) for (const answer of db.prepare(`SELECT p.point_id,v.comment,v.revision FROM shared_report_answer_versions v
      JOIN shared_report_points p ON p.publication_id=v.publication_id AND p.answer_section_id=v.section_id AND p.answer_row_id=v.row_id
      WHERE v.publication_id=? ORDER BY v.revision DESC`).iterate(id)) {
      const p = candidates.get(answer.point_id);
      if (p && !found.has(p.point_id) && matches(p.search_text + " " + answer.comment)) {
        found.set(p.point_id, { kind: "answer", revision: answer.revision, comment: answer.comment });
      }
    }
    // Parse each publication once; only keep the matching row, never all report snapshots in memory.
    if (terms.length && found.size < points.length) {
      const events = new Map();
      for (const e of db.prepare(`SELECT * FROM shared_report_point_events WHERE publication_id=? ORDER BY event_version_id DESC`).iterate(id)) {
        if (!candidates.has(e.point_id) || found.has(e.point_id)) continue;
        const list = events.get(e.context_version_id) || []; list.push(e); events.set(e.context_version_id, list);
      }
      for (const version of db.prepare(`SELECT version_id,snapshot_json FROM shared_publication_versions WHERE publication_id=? ORDER BY version_id DESC`).iterate(id)) {
        if (!events.has(version.version_id)) continue;
        const snapshot = parse(version.snapshot_json), locations = new Map();
        for (const section of snapshot.sections || []) for (const row of section.rows) locations.set(section.id + "/" + row.id, { section, row });
        for (const e of events.get(version.version_id)) {
          const location = locations.get(e.section_id + "/" + e.row_id);
          if (!found.has(e.point_id) && location && matches(pointText(location.section, location.row))) {
            found.set(e.point_id, { kind: "snapshot", versionId: version.version_id, sectionId: e.section_id, rowId: e.row_id });
          }
        }
      }
    }
    const records = points.filter(p => found.has(p.point_id)).slice(offset, offset + 51);
    const page = boundedPage(records, p => {
      const match = found.get(p.point_id);
      return { ...describePoint(p), match: match.kind === "snapshot" ? { kind: match.kind,
        snapshot: context(id, match.versionId, match.sectionId, match.rowId) } : match };
    });
    return { points: page.items, nextOffset: page.more ? offset + page.items.length : null, publicationVersionId: latest(id) };
  }

  function pointHistory(id, query) {
    const p = point(id, { pointId: query.get("pointId") }, false);
    const before = Number(query.get("beforeVersion") || Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) fail(400, "Некорректная версия пункта");
    const events = db.prepare(`SELECT * FROM shared_report_point_events WHERE publication_id=? AND point_id=?
      AND event_version_id<? ORDER BY event_version_id DESC LIMIT 51`).all(id, p.point_id, before);
    const page = boundedPage(events, e => ({ eventVersionId: e.event_version_id, active: Boolean(e.active),
      snapshot: context(id, e.context_version_id, e.section_id, e.row_id) }));
    return { point: describePoint(p), versions: page.items,
      nextBeforeVersion: page.more ? page.items.at(-1).eventVersionId : null, publicationVersionId: latest(id) };
  }

  function decorate(id, snapshot) {
    sync(id);
    const points = db.prepare("SELECT * FROM shared_report_points WHERE publication_id=? AND active=1").all(id);
    for (const section of snapshot.sections) for (const row of section.rows) {
      const p = points.find(p => p.section_id === section.id && p.row_id === row.id);
      if (p) Object.assign(row, { pointId: p.point_id, pointSnapshotId: p.context_version_id });
    }
    return snapshot;
  }

  function archivedCount(id) {
    return db.prepare("SELECT COUNT(*) AS n FROM shared_report_points WHERE publication_id=? AND active=0").get(id).n;
  }

  function file(id, versionId, fileId) {
    return db.prepare(`SELECT f.value FROM shared_publication_versions v,json_each(v.manifest_json) f
      WHERE v.publication_id=? AND v.version_id=? AND json_extract(f.value,'$.id')=?`).get(id, versionId, fileId);
  }

  function restoration(id, pointId, versionId) {
    const p = point(id, { pointId }, false);
    const location = versionId ? db.prepare(`SELECT * FROM shared_report_point_events
      WHERE publication_id=? AND point_id=? AND context_version_id=? LIMIT 1`).get(id, pointId, versionId) : null;
    if (versionId && !location) fail(404, "Снимок этого пункта не найден");
    const source = context(id, location?.context_version_id || p.context_version_id, location?.section_id || p.section_id, p.row_id);
    if (!source.available) fail(409, "Исходное содержание этого пункта не сохранилось. Ответы доступны в архиве.");
    const current = db.prepare("SELECT snapshot_json,manifest_json FROM shared_publications WHERE id=?").get(id);
    const snapshot = parse(current.snapshot_json), manifest = parse(current.manifest_json);
    for (const section of snapshot.sections) {
      const existing = section.rows.findIndex(row => row.id === p.row_id);
      if (existing < 0) continue;
      if (!p.active || section.id !== p.section_id) fail(409, "В отчёте уже есть другой пункт с таким ID. Используйте перенос ответа в выбранный пункт.");
      section.rows.splice(existing, 1);
    }
    let target = snapshot.sections.find(section => section.id === source.sectionId && JSON.stringify(section.columns) === JSON.stringify(source.columns));
    if (!target || target.rows.length >= 2000) {
      if (snapshot.sections.length >= 100) fail(413, "В отчёте уже 100 разделов. Освободите место перед восстановлением.");
      target = { id: snapshot.sections.some(section => section.id === source.sectionId) ? randomUUID() : source.sectionId,
        title: source.sectionTitle, columns: source.columns, rows: [] };
      snapshot.sections.push(target);
    }
    const restored = structuredClone(source.row), references = source.files.map(fileInfo => parse(file(id, source.publicationVersionId, fileInfo.id)?.value || "null"));
    if (references.some(item => !item)) fail(409, "В снимке не хватает сведений о вложениях");
    const renamed = new Map();
    for (const item of references) {
      const existing = manifest.find(file => file.id === item.id);
      if (existing && (existing.bucketId !== item.bucketId || existing.key !== item.key)) {
        const nextId = randomUUID(); renamed.set(item.id, nextId); manifest.push({ ...item, id: nextId });
      } else if (!existing) manifest.push(item);
    }
    for (const cell of Object.values(restored.cells)) {
      cell.attachments = (cell.attachments || []).map(id => renamed.get(id) || id);
      if (renamed.size && cell.fragments) {
        cell.fragments = mapAttachments(cell.fragments, fragment => ({
          ...fragment, id: renamed.get(fragment.id) || fragment.id,
        }));
      }
    }
    const usedNumbers = new Set(snapshot.sections.flatMap(section => section.rows.map(row => row.number)));
    if (usedNumbers.has(restored.number)) {
      let n = target.rows.length + 1;
      while (usedNumbers.has(`${n}.`)) n++;
      restored.number = `${n}.`;
    }
    target.rows.push(restored);
    return { snapshot, manifest, references, point: p };
  }

  return { latest, edition, sync, point, checkContext, context, describeAnswer, answerAuthor, recordAnswerAuthor, currentContext, restoreContext, describePoint,
    archive, pointHistory, decorate, archivedCount, file, restoration };
}

module.exports = { initialize, create, boundedPage };
