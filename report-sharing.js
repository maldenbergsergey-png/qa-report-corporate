const { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { setTimeout: delay } = require("node:timers/promises");
const { loadReportStorage } = require("./report-storage");
const trackerLinks = require("./tracker-links");
const textFormat = require("./report-text-format");

const api = "/api/shared-reports";
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const answerStatuses = new Set(["fixed", "partially_fixed", "not_fixed", "needs_clarification", "unreviewed", "clarified", "no_changes_needed", "deferred"]);
const normalizeAnswerStatus = status => status === "in_progress" ? "unreviewed" : status;
const contentFragmentTypes = new Set(["text", "code", "inline-code", "link", "attachment"]);
const commentTags = new Set(["p", "div", "h2", "h3", "b", "i", "u", "s", "ul", "ol", "li", "pre", "code", "br", "a", "span", "blockquote"]);
const maxCommentLength = 10_000;
const maxCommentNodes = 2048;
const maxCommentDepth = 20;
const maxCommentDocumentBytes = 64 * 1024;
const maxContentLength = 100_000;
const mib = 1024 * 1024;
const maxAnswerFileBytes = 10 * mib;
const maxAnswerFilesPerPoint = 10;
const maxAnswerFiles = 250;
const maxAnswerFileTotal = 100 * mib;
const maxAnswerUploads = 4;
const maxFileConfirmationBatch = 6;
const parallelFileConfirmations = 3;
const maxActiveUploadBatches = 4;
const maxProxiedBatchFiles = 20;
const maxReuseSources = 32;
const revokedFileRetentionMs = 7 * 24 * 60 * 60 * 1000;
const authorSessionSeconds = 90 * 24 * 60 * 60;
const authorCookie = "__Host-qa-report-author";
const digest = (value) => createHash("sha256").update(value).digest("hex");

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function array(value, max) {
  if (!Array.isArray(value) || value.length > max) fail(400, "Неверный состав отчёта или превышен лимит публикации");
  return value;
}

function str(value, max) {
  if (typeof value !== "string" || value.length > max) fail(400, "Некорректное или слишком длинное поле отчёта");
  return value;
}

function identifier(value) {
  if (typeof value !== "string" || !idPattern.test(value)) fail(400, "Некорректный идентификатор в отчёте");
  return value;
}

function unique(items) {
  if (new Set(items.map((item) => item.id)).size !== items.length) fail(400, "Повторяются идентификаторы в отчёте");
  return items;
}

function link(value) {
  const url = str(value ?? "", 4000);
  if (!url) return "";
  if (!URL.canParse(url)) return "";
  const parsed = new URL(url);
  return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : "";
}

function commentDocumentJson(value, resolveAttachment) {
  if (value == null) return null;
  let remainingNodes = maxCommentNodes;
  let remainingText = maxCommentLength;
  const usedAttachments = new Set();

  function normalize(nodes, depth) {
    if (!Array.isArray(nodes) || nodes.length > remainingNodes || (nodes.length && depth > maxCommentDepth)) {
      fail(400, "Форматирование комментария слишком сложное или некорректное");
    }
    return nodes.map((node) => {
      if (--remainingNodes < 0) fail(400, "Слишком много элементов форматирования в комментарии");
      if (typeof node === "string") {
        remainingText -= node.length;
        if (remainingText < 0) fail(400, "Текст комментария слишком длинный");
        return node;
      }
      const tag = node?.tag;
      if (tag === "attachment") {
        const id = identifier(node.id);
        const file = resolveAttachment(id);
        if (!file || usedAttachments.has(id) || usedAttachments.size >= maxAnswerFilesPerPoint) {
          fail(400, "Некорректное вложение в комментарии");
        }
        usedAttachments.add(id);
        const attachment = { tag, id };
        if (node.align !== undefined || node.width !== undefined) {
          if (!["left", "center", "right"].includes(node.align ?? "left") ||
              !Number.isInteger(node.width ?? 100) || (node.width ?? 100) < 25 || (node.width ?? 100) > 100) {
            fail(400, "Некорректное положение вложения");
          }
          if (node.align && node.align !== "left") attachment.align = node.align;
          if (node.width != null) attachment.width = node.width;
        }
        return attachment;
      }
      if (!commentTags.has(tag)) fail(400, "Недопустимый элемент форматирования в комментарии");
      const normalized = { tag };
      if (tag === "a") {
        const href = str(node.href, 4000).trim();
        if (!/^https?:\/\//i.test(href) || !(normalized.href = link(href))) {
          fail(400, "Некорректная ссылка в комментарии");
        }
      }
      if (tag === "span" && node.color !== undefined) {
        if (typeof node.color !== "string" || !/^#[0-9a-f]{6}$/i.test(node.color)) {
          fail(400, "Некорректный цвет текста комментария");
        }
        normalized.color = node.color.toLowerCase();
      }
      if (node.children !== undefined) {
        normalized.children = normalize(node.children, depth + 1);
        if (tag === "br" && normalized.children.length) fail(400, "Перенос строки не может содержать текст");
      }
      return normalized;
    });
  }

  const nodes = normalize(value, 1);
  if (!nodes.length) return null;
  const json = JSON.stringify(nodes);
  if (Buffer.byteLength(json) > maxCommentDocumentBytes) fail(413, "Форматирование комментария превышает допустимый размер");
  return json;
}

function contentFragments(value, attachments) {
  let remaining = maxContentLength;
  let remainingNodes = 16_384;

  function normalize(item, depth = 0) {
    if (--remainingNodes < 0 || depth > 64) fail(400, "Форматирование отчёта слишком сложное");
    const type = item?.type;
    if (type === "rich-text" && depth === 0) {
      return { type, children: array(item.children, remainingNodes).map(child => normalize(child, depth + 1)) };
    }
    if (type === "element" && depth > 0 && textFormat.tags.has(item.tag)) {
      const tag = item.tag;
      const styles = textFormat.normalizeStyles(item.styles);
      const href = tag === "a" && link(item.href);
      if (tag === "a" && !href) fail(400, "Некорректная ссылка в отчёте");
      const children = array(item.children, remainingNodes);
      if (["br", "hr"].includes(tag) && children.length) fail(400, "Некорректное форматирование отчёта");
      return { type, tag, children: children.map(child => normalize(child, depth + 1)), ...(styles && { styles }), ...(href && { href }) };
    }
    if (!contentFragmentTypes.has(type) || (depth > 0 && ["link", "inline-code"].includes(type))) {
      fail(400, "Некорректный фрагмент отчёта");
    }
    if (type === "attachment") {
      const id = identifier(item.id);
      if (!attachments.includes(id)) fail(400, "Вложение отсутствует в содержимом отчёта");
      return { type, id };
    }
    const text = str(item.text, remaining);
    remaining -= text.length;
    const fragment = { type, text };
    if (type === "code" && item.language !== undefined) fragment.language = str(item.language, 80);
    if (type === "link") {
      fragment.href = link(item.href);
      if (!fragment.href) fail(400, "Некорректная ссылка в отчёте");
    }
    return fragment;
  }

  return array(value, 2048).map(item => normalize(item));
}

const Retest = require("./retest");

function snapshotFrom(raw, usedFiles) {
  function content(value) {
    const attachments = array(value?.attachments ?? [], 250).map(identifier);
    for (const fileId of attachments) usedFiles.add(fileId);
    const result = { text: str(value?.text ?? "", maxContentLength), attachments };
    if (value?.fragments !== undefined) {
      const fragments = contentFragments(value.fragments, attachments);
      if (fragments.length) result.fragments = fragments;
    }
    return result;
  }

  const remarks = raw?.publicationKind === "remarks";
  const readSections = (input, work = false) => unique(array(input, 100).map((section) => {
    const columns = unique(array(section?.columns, 40).map((column) => ({
      id: identifier(column?.id),
      label: str(column?.label ?? "", 500),
      ...(column?.type === "tags" && { type: "tags" }),
    })));
    return {
      id: identifier(section?.id),
      title: str(section?.title ?? "", 500),
      columns,
      rows: unique(array(section?.rows, 2000).map((row) => ({
        id: identifier(row?.id),
        number: str(row?.number ?? "", 80),
        ...(work && /^(row|section):[\w-]{1,80}$/.test(row?.ref) && { ref: row.ref }),
        ...(/^1:[a-f0-9]{1,8}:[a-f0-9]{1,8}:\d{1,10}$/.test(row?.sourceHash) && { sourceHash: row.sourceHash }),
        status: str(row?.status ?? "", 120),
        cells: Object.fromEntries(columns.map(({ id }) => [id, content(Object.hasOwn(row?.cells ?? {}, id) ? row.cells[id] : undefined)])),
        bugs: array(row?.bugs ?? [], 100).map((bug) => ({ key: str(bug?.key ?? "", 160), issueUrl: link(bug?.issueUrl) })),
      }))),
    };
  }));
  const sections = readSections(raw?.sections, remarks);
  const referenceSections = remarks ? readSections(raw.referenceSections || []) : [];
  if (remarks && (sections.length !== 1 || sections[0].id !== "qa-remarks" || !sections[0].rows.length ||
      sections[0].columns.map(column => column.id).join(",") !== "check,details,severity,assignee,context" ||
      sections[0].rows.some(row => !row.id.startsWith("rm-") || !row.cells.check.text.trim()))) {
    fail(400, "Некорректный состав замечаний.");
  }
  const defaultStatuses = [...new Set(array(raw.defaultStatuses ?? [], 40)
    .map(status => str(status, 120).trim().toUpperCase()).filter(Boolean))];
  return {
    title: str(raw.title ?? "", 500).trim() || "Отчёт QA Report",
    issueUrl: link(raw.issueUrl),
    ...(require("./task-context").normalize(raw.taskInfo, raw.issueUrl) ? { taskInfo: require("./task-context").normalize(raw.taskInfo, raw.issueUrl) } : {}),
    environment: str(raw.environment ?? "", 500),
    overallStatus: str(raw.overallStatus ?? "", 120),
    intro: content(raw.intro),
    sections,
    ...(remarks && { publicationKind: "remarks" }),
    ...(referenceSections.length && { referenceSections }),
    ...(!remarks && defaultStatuses.length && { defaultStatuses }),
  };
}

function attachmentMetadata(file) {
  const id = identifier(file?.id);
  const name = str(file?.name, 500).replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim() || "attachment";
  const type = str(file?.type ?? "", 120).toLowerCase();
  return { id, name, type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream" };
}

function attachmentPayload(file, maxBytes, limitMessage) {
  const metadata = attachmentMetadata(file);
  if (typeof file?.data !== "string" || file.data.length > Math.ceil(maxBytes / 3) * 4) fail(413, limitMessage);
  const bytes = Buffer.from(file.data, "base64");
  if (bytes.length > maxBytes) fail(413, limitMessage);
  if (bytes.toString("base64") !== file.data) fail(400, "Некорректные данные вложения");
  return { ...metadata, size: bytes.length, sha256: digest(bytes), bytes };
}

function storageIssueKey(issueUrl) {
  const text = typeof issueUrl === "string" ? issueUrl.trim() : "";
  const key = trackerLinks.parse(text)?.key || (/^[A-Z][A-Z0-9_]*-\d+$/i.test(text) ? text.toUpperCase() : "");
  return key && /^[a-zA-ZА-Яа-яЁё0-9_.:-]{1,120}$/.test(key) && key !== "." && key !== ".." ? key : null;
}

function storagePrefix(publicationId, reportId, issueKey) {
  return ["shared-reports", issueKey, reportId, publicationId].filter(Boolean).join("/");
}

function publicationPayload(body, direct = false) {
  const usedFiles = new Set();
  const snapshot = snapshotFrom(body?.snapshot, usedFiles);
  const document = JSON.stringify(snapshot);
  const value = body.snapshot.updatedAt;
  const timestamp = typeof value === "string" && value.length === 24 ? Date.parse(value) : NaN;
  const updatedAt = Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value ? value : undefined;
  const snapshotJson = updatedAt ? JSON.stringify({ ...snapshot, updatedAt }) : document;
  if (Buffer.byteLength(snapshotJson) > 8 * mib) fail(413, "Текст отчёта превышает лимит 8 МиБ");

  const maxTotalMib = direct ? 250 : 90;
  let total = 0;
  const files = unique(array(body.files, 250).map((entry) => {
    const file = direct ? {
      ...attachmentMetadata(entry), size: entry.size, sha256: entry.sha256,
    } : attachmentPayload(entry, 50 * mib, "Размер одного вложения превышает 50 МиБ");
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > 50 * mib) {
      fail(413, "Размер одного вложения превышает 50 МиБ");
    }
    if (typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)) fail(400, "Некорректная контрольная сумма вложения");
    total += file.size;
    if (total > maxTotalMib * mib) fail(413, `Общий размер вложений превышает ${maxTotalMib} МиБ`);
    return file;
  }));
  if (files.length !== usedFiles.size || files.some(({ id }) => !usedFiles.has(id))) {
    fail(400, "Отчёт содержит отсутствующее или лишнее вложение");
  }
  const reportId = typeof body.reportId === "string" && /^[a-f0-9]{7,8}$/.test(body.reportId) ? body.reportId : null;
  const sourceCloudId = typeof body.sourceCloudId === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.sourceCloudId) ? body.sourceCloudId : null;
  return { document, snapshotJson, files, reportId, sourceCloudId, issueKey: storageIssueKey(body.snapshot.issueUrl) };
}

function secretsFor(publishKey) {
  const secret = (purpose) => createHmac("sha256", publishKey).update("qa-report-share:" + purpose).digest("base64url");
  return {
    id: digest(secret("id")).slice(0, 32),
    readToken: secret("read"),
    replyToken: secret("reply"),
    ownerToken: secret("owner"),
  };
}

function reportToken(request) {
  const previous = bearer(request);
  const token = request.headers["x-qa-report-token"] ?? previous;
  return typeof token === "string" && tokenPattern.test(token) && (!previous || previous === token) ? token : "";
}

function bearer(request) {
  return /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? "";
}

function tokenMatches(token, expectedHash) {
  return timingSafeEqual(Buffer.from(digest(token), "hex"), Buffer.from(expectedHash, "hex"));
}

function answerFileFromRow(row) {
  return { id: row.id, sectionId: row.section_id, rowId: row.row_id, name: row.name, type: row.type, size: row.size,
    ...(row.author_name && { authorName: row.author_name }) };
}

function profileName(profile) {
  const parts = [profile?.firstName, profile?.lastName]
    .map(part => typeof part === "string" ? part.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) : "");
  return parts.every(Boolean) ? parts.join(" ") : null;
}

function initializeSharing(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_retest_rounds (
    publication_id TEXT NOT NULL REFERENCES shared_publications(id), round INTEGER NOT NULL,
    report_json TEXT NOT NULL, PRIMARY KEY(publication_id, round)
  );
  CREATE TABLE IF NOT EXISTS shared_retest_round_files (
    publication_id TEXT NOT NULL, round INTEGER NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
    name TEXT NOT NULL, size INTEGER NOT NULL, bucket_id TEXT NOT NULL, object_key TEXT NOT NULL,
    PRIMARY KEY(publication_id,round,kind,id),
    FOREIGN KEY(publication_id,round) REFERENCES shared_retest_rounds(publication_id,round)
  );
  CREATE INDEX IF NOT EXISTS shared_retest_objects ON shared_retest_round_files(bucket_id,object_key);
  CREATE TABLE IF NOT EXISTS shared_retest_results (
    publication_id TEXT NOT NULL REFERENCES shared_publications(id), section_id TEXT NOT NULL, row_id TEXT NOT NULL,
    status TEXT NOT NULL, comment TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(publication_id,section_id,row_id)
  )`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_publications (
      id TEXT PRIMARY KEY,
      payload_digest TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      manifest_json TEXT NOT NULL,
      read_hash TEXT NOT NULL,
      reply_hash TEXT NOT NULL,
      owner_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      published_at TEXT,
      ready_at TEXT,
      revoked_at TEXT,
      reuse_until INTEGER
    );
    CREATE TABLE IF NOT EXISTS shared_report_answers (
      publication_id TEXT NOT NULL REFERENCES shared_publications(id),
      section_id TEXT NOT NULL,
      row_id TEXT NOT NULL,
      status TEXT NOT NULL,
      comment TEXT NOT NULL,
      comment_document TEXT,
      revision INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (publication_id, section_id, row_id)
    );
    CREATE TABLE IF NOT EXISTS shared_report_verified_files (
      publication_id TEXT NOT NULL REFERENCES shared_publications(id),
      file_id TEXT NOT NULL,
      PRIMARY KEY (publication_id, file_id)
    );
    CREATE TABLE IF NOT EXISTS shared_report_storage_cleanup (
      bucket_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      retry_after INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (bucket_id, object_key)
    );
    CREATE TABLE IF NOT EXISTS shared_report_answer_files (
      publication_id TEXT NOT NULL REFERENCES shared_publications(id),
      id TEXT NOT NULL,
      section_id TEXT NOT NULL,
      row_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      bucket_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      deleted_at TEXT,
      PRIMARY KEY (publication_id, id)
    );
  `);
  for (const [table, column, type = "TEXT"] of [
    ["shared_report_answers", "comment_document"], ["shared_report_answer_files", "deleted_at"],
    ["shared_retest_results", "comment_document"], ["shared_report_answer_files", "retest_round", "INTEGER"],
    ["shared_report_answer_files", "author_name"],
    ["shared_report_answer_files", "history_retained", "INTEGER NOT NULL DEFAULT 0"],
    ["shared_publications", "published_at"], ["shared_publications", "reuse_until", "INTEGER"],
    ["shared_publications", "author_id"], ["shared_publications", "published_update_at"],
    ["shared_publications", "update_of"], ["shared_publications", "update_base"],
    ["shared_publications", "storage_prefix"], ["shared_publications", "source_cloud_id"],
    ["shared_publications", "corrections_closed_at"], ["shared_publications", "retest_finished_at"], ["shared_publications", "retest_started_at"], ["shared_publications", "retest_outcome"],
    ["shared_publications", "retest_required"], ["shared_publications", "retest_handoff"], ["shared_publications", "round_no", "INTEGER NOT NULL DEFAULT 1"],
    ["shared_publications", "workflow_revision", "INTEGER NOT NULL DEFAULT 0"],
    ["shared_publications", "next_round", "INTEGER"], ["shared_publications", "additions_only", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    const exists = () => db.prepare(`PRAGMA table_info(${table})`).all().some(item => item.name === column);
    if (!exists()) {
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      } catch (error) {
        // Another server process may have added the column after the schema check.
        if (!exists()) throw error;
      }
    }
  }
  // Versions and the live answer commit together, including writes from older clients.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_report_answer_versions (
      publication_id TEXT NOT NULL REFERENCES shared_publications(id),
      section_id TEXT NOT NULL, row_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
      status TEXT NOT NULL, comment TEXT NOT NULL, comment_document TEXT, updated_at TEXT NOT NULL,
      PRIMARY KEY (publication_id, section_id, row_id, revision)
    );
    INSERT OR IGNORE INTO shared_report_answer_versions
      SELECT publication_id,section_id,row_id,revision,status,comment,comment_document,updated_at
      FROM shared_report_answers;
    CREATE TRIGGER IF NOT EXISTS shared_answer_version_insert AFTER INSERT ON shared_report_answers BEGIN
      INSERT INTO shared_report_answer_versions VALUES
        (NEW.publication_id,NEW.section_id,NEW.row_id,NEW.revision,NEW.status,NEW.comment,NEW.comment_document,NEW.updated_at);
    END;
    CREATE TRIGGER IF NOT EXISTS shared_answer_revision_guard BEFORE UPDATE ON shared_report_answers
      WHEN NEW.publication_id != OLD.publication_id OR NEW.section_id != OLD.section_id OR NEW.row_id != OLD.row_id
        OR NEW.revision != OLD.revision + 1
      BEGIN SELECT RAISE(ABORT, 'Answer updates require a new revision'); END;
    CREATE TRIGGER IF NOT EXISTS shared_answer_version_update AFTER UPDATE ON shared_report_answers BEGIN
      INSERT INTO shared_report_answer_versions VALUES
        (NEW.publication_id,NEW.section_id,NEW.row_id,NEW.revision,NEW.status,NEW.comment,NEW.comment_document,NEW.updated_at);
    END;
    CREATE TRIGGER IF NOT EXISTS shared_answer_delete_guard BEFORE DELETE ON shared_report_answers
      BEGIN SELECT RAISE(ABORT, 'Answers cannot be deleted; save a cleared revision instead'); END;
    CREATE TRIGGER IF NOT EXISTS shared_answer_version_no_update BEFORE UPDATE ON shared_report_answer_versions
      BEGIN SELECT RAISE(ABORT, 'Answer history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS shared_answer_version_no_delete BEFORE DELETE ON shared_report_answer_versions
      BEGIN SELECT RAISE(ABORT, 'Answer history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS shared_answer_version_no_replace BEFORE INSERT ON shared_report_answer_versions
      WHEN EXISTS (SELECT 1 FROM shared_report_answer_versions v
        WHERE v.publication_id=NEW.publication_id AND v.section_id=NEW.section_id AND v.row_id=NEW.row_id
          AND v.revision=NEW.revision AND (v.status IS NOT NEW.status OR v.comment IS NOT NEW.comment
            OR v.comment_document IS NOT NEW.comment_document OR v.updated_at IS NOT NEW.updated_at))
      BEGIN SELECT RAISE(ABORT, 'Answer history is immutable'); END;
  `);
  require("./shared-point-history").initialize(db);
}

function initializeAuthors(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_report_authors (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    invite_hash TEXT UNIQUE,
    invite_expires INTEGER NOT NULL,
    session_hash TEXT UNIQUE,
    session_expires INTEGER
  )`);
}

function createAuthorInvite(db, label) {
  initializeAuthors(db);
  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  db.prepare("DELETE FROM shared_report_authors WHERE COALESCE(session_expires, invite_expires) <= ?").run(Date.now());
  db.prepare("INSERT INTO shared_report_authors (id, label, invite_hash, invite_expires) VALUES (?, ?, ?, ?)")
    .run(id, label, digest(token), Date.now() + 24 * 60 * 60 * 1000);
  return { id, token };
}

function revokeAuthorAccess(db, id) {
  initializeAuthors(db);
  return Boolean(db.prepare("DELETE FROM shared_report_authors WHERE id = ?").run(id).changes);
}

function createPublicationSettings({ getDb, configPath }) {
  let initializedDb;
  function settingsDb() {
    const connection = getDb();
    if (initializedDb !== connection) {
      connection.exec(`CREATE TABLE IF NOT EXISTS shared_report_storage_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1), enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
        publish_enabled INTEGER NOT NULL DEFAULT 1 CHECK(publish_enabled IN (0, 1))
      );
      CREATE TABLE IF NOT EXISTS shared_report_user_settings (
        user_id TEXT PRIMARY KEY NOT NULL, publish TEXT NOT NULL CHECK(publish IN ('role', 'allow', 'deny')),
        uploads_enabled INTEGER NOT NULL CHECK(uploads_enabled IN (0, 1))
      )`);
      const hasPublish = () => connection.prepare("PRAGMA table_info(shared_report_storage_settings)").all().some(column => column.name === "publish_enabled");
      if (!hasPublish()) {
        try { connection.exec("ALTER TABLE shared_report_storage_settings ADD COLUMN publish_enabled INTEGER NOT NULL DEFAULT 1 CHECK(publish_enabled IN (0, 1))"); }
        catch (error) { if (!hasPublish()) throw error; }
      }
      initializedDb = connection;
    }
    return connection;
  }
  function get() {
    if (!configPath) return { configured: false, enabled: false, publishEnabled: false };
    const state = settingsDb().prepare("SELECT enabled, publish_enabled FROM shared_report_storage_settings WHERE id = 1").get();
    return { configured: true, enabled: state?.enabled !== 0, publishEnabled: state?.publish_enabled !== 0 };
  }
  function getUser(userId) {
    const state = userId && settingsDb().prepare("SELECT publish, uploads_enabled FROM shared_report_user_settings WHERE user_id = ?").get(userId);
    return { publish: state?.publish || "role", uploadsEnabled: state?.uploads_enabled !== 0 };
  }
  return {
    get, getUser,
    set(update) {
      if (!configPath) fail(409, "Хранилище S3 не настроено");
      const { enabled, publishEnabled } = update;
      const flag = value => value === undefined ? null : Number(value);
      settingsDb().prepare(`INSERT INTO shared_report_storage_settings (id, enabled, publish_enabled)
        VALUES (1, COALESCE(?, 1), COALESCE(?, 1))
        ON CONFLICT(id) DO UPDATE SET enabled = COALESCE(?, enabled), publish_enabled = COALESCE(?, publish_enabled)`)
        .run(flag(enabled), flag(publishEnabled), flag(enabled), flag(publishEnabled));
      return get();
    },
    setUser(userId, { publish, uploadsEnabled }) {
      settingsDb().prepare(`INSERT INTO shared_report_user_settings VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET publish = excluded.publish, uploads_enabled = excluded.uploads_enabled`)
        .run(userId, publish, Number(uploadsEnabled));
      return getUser(userId);
    },
  };
}

function createReportSharing({ getDb, readJson, sendJson, requestOrigin, allowLocal, publisherToken = "", configPath, storageLoader = loadReportStorage, uploadLimits = {},
  showPage, cleanupIntervalMs = 0, reportAccount, publisherIdentity, answerProfile, authorEmail, projectAccess, publicationSettings = createPublicationSettings({ getDb, configPath }) }) {
  const maxProxiedFileBytes = uploadLimits.fileBytes ?? 512 * 1024;
  const maxProxiedBatchBytes = uploadLimits.batchBytes ?? 720 * 1024;
  const maxProxiedRequestBytes = uploadLimits.requestBytes ?? mib - 8192;
  const activePublications = new Set();
  const activeFileVerifications = new Set();
  let activeUploadBatches = 0;
  const activeCleanup = new Map();
  let drainingCleanup = false;
  let activeAnswerUploads = 0;
  let initializedDb;
  let pointHistory;
  const referencedPublicationObjects = `
    SELECT bucket_id,object_key FROM (
    SELECT json_extract(file.value, '$.bucketId') AS bucket_id, json_extract(file.value, '$.key') AS object_key
    FROM shared_publications AS report, json_each(report.manifest_json) AS file
    WHERE report.revoked_at IS NULL AND (report.update_of IS NULL OR report.ready_at IS NULL)
    UNION SELECT json_extract(file.value,'$.bucketId'),json_extract(file.value,'$.key')
    FROM shared_publication_versions v JOIN shared_publications p ON p.id=v.publication_id,json_each(v.manifest_json) file
    WHERE p.revoked_at IS NULL
    UNION SELECT f.bucket_id, f.object_key FROM shared_retest_round_files f JOIN shared_publications p
      ON p.id=f.publication_id WHERE p.revoked_at IS NULL)`;

  function db() {
    const connection = getDb();
    if (initializedDb !== connection) {
      initializeSharing(connection);
      initializeAuthors(connection);
      pointHistory = require("./shared-point-history").create(connection);
      initializedDb = connection;
    }
    return connection;
  }

  function storage() {
    if (!configPath) fail(503, "Хранилище для публикаций по ссылке не настроено");
    try {
      return storageLoader(configPath);
    } catch {
      fail(503, "Хранилище для публикаций по ссылке недоступно");
    }
  }

  function requireStorageWrites(authorId, state = publicationSettings.get()) {
    if (state.configured && !state.enabled) {
      fail(503, "Загрузка новых вложений приостановлена. Отчёт можно опубликовать без новых файлов.", "REPORT_STORAGE_PAUSED");
    }
    if (!publicationSettings.getUser(authorId).uploadsEnabled) {
      fail(403, "Для вашего аккаунта отключена загрузка новых вложений.", "REPORT_USER_STORAGE_DENIED");
    }
  }

  function requirePublishingAllowed(authorId) {
    const state = publicationSettings.get();
    if (state.configured && !state.publishEnabled) {
      fail(503, "Администратор приостановил публикацию и обновление отчётов по ссылке.", "REPORT_PUBLICATION_PAUSED");
    }
    if (publicationSettings.getUser(authorId).publish === "deny") {
      fail(403, "Для вашего аккаунта отключена публикация и обновление отчётов по ссылке.", "REPORT_USER_PUBLICATION_DENIED");
    }
  }

  function withWriteTransaction(action) {
    const connection = db();
    connection.exec("BEGIN IMMEDIATE");
    try {
      const result = action(connection);
      connection.exec("COMMIT");
      return result;
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  }

  async function removeQueuedObject(bucket, reference) {
    const { bucketId, key } = reference;
    const identity = JSON.stringify([bucketId, key]);
    if (activeCleanup.has(identity)) return activeCleanup.get(identity);
    const job = (async () => {
      const retained = db().prepare(`SELECT 1 FROM shared_report_answer_files f
        JOIN shared_publications p ON p.id=f.publication_id
        WHERE f.bucket_id=? AND f.object_key=? AND (f.history_retained=1 OR f.deleted_at IS NULL) AND p.revoked_at IS NULL`)
        .get(bucketId, key);
      const published = db().prepare(`SELECT 1 FROM (${referencedPublicationObjects}) WHERE bucket_id=? AND object_key=? LIMIT 1`).get(bucketId, key);
      if (retained || published) {
        db().prepare("DELETE FROM shared_report_storage_cleanup WHERE bucket_id=? AND object_key=?").run(bucketId, key);
        return true;
      }
      try {
        await bucket.remove(reference);
      } catch (error) {
        if (error.storageStatus !== 404) {
          db().prepare("UPDATE shared_report_storage_cleanup SET retry_after = ? WHERE bucket_id = ? AND object_key = ?")
            .run(Date.now() + 60_000, bucketId, key);
          return false;
        }
      }
      db().prepare("DELETE FROM shared_report_storage_cleanup WHERE bucket_id = ? AND object_key = ?").run(bucketId, key);
      return true;
    })();
    activeCleanup.set(identity, job);
    try {
      return await job;
    } finally {
      activeCleanup.delete(identity);
    }
  }

  async function drainStorageCleanup() {
    if (drainingCleanup) return;
    drainingCleanup = true;
    try {
      const due = db().prepare(`SELECT bucket_id AS bucketId, object_key AS key
        FROM shared_report_storage_cleanup WHERE retry_after <= ? ORDER BY retry_after LIMIT 4`);
      const claim = db().prepare(`UPDATE shared_report_storage_cleanup SET retry_after = ?
        WHERE bucket_id = ? AND object_key = ? AND retry_after <= ?`);
      let bucket;
      for (let batch = due.all(Date.now()); batch.length; batch = due.all(Date.now())) {
        bucket ??= storage();
        const now = Date.now();
        await Promise.all(batch.filter(({ bucketId, key }) => claim.run(now + 60_000, bucketId, key, now).changes)
          .map(reference => removeQueuedObject(bucket, reference)));
      }
    } catch {
      // The queue stays in SQLite so a later sweep can retry.
    } finally {
      drainingCleanup = false;
    }
  }

  function revokePublication(id) {
    withWriteTransaction(connection => {
      const now = Date.now();
      const until = now + revokedFileRetentionMs;
      const revoked = connection.prepare(`UPDATE shared_publications SET revoked_at = ?, reuse_until = ?
        WHERE revoked_at IS NULL AND (id = ? OR (update_of = ? AND ready_at IS NULL))`)
        .run(new Date(now).toISOString(), until, id, id);
      if (!revoked.changes) return;
      connection.prepare(`WITH candidates AS (
        SELECT json_extract(file.value, '$.bucketId') AS bucket_id, json_extract(file.value, '$.key') AS object_key,
          CASE WHEN report.ready_at IS NOT NULL OR json_extract(file.value, '$.reused') OR EXISTS (
            SELECT 1 FROM shared_report_verified_files
            WHERE publication_id = report.id AND file_id = json_extract(file.value, '$.id')
          ) THEN ? ELSE ? END AS retry_after
          FROM shared_publications AS report, json_each(report.manifest_json) AS file
          WHERE report.id = ? OR (report.update_of = ? AND report.ready_at IS NULL)
        UNION SELECT bucket_id, object_key, 0 FROM shared_report_answer_files WHERE publication_id = ?
        UNION SELECT bucket_id, object_key, 0 FROM shared_retest_round_files WHERE publication_id = ?
        UNION SELECT json_extract(f.value,'$.bucketId'),json_extract(f.value,'$.key'),?
          FROM shared_publication_versions v,json_each(v.manifest_json) f WHERE v.publication_id=?
      ), unreferenced AS (
        SELECT bucket_id, object_key FROM candidates EXCEPT ${referencedPublicationObjects}
      )
      INSERT OR IGNORE INTO shared_report_storage_cleanup (bucket_id, object_key, retry_after)
        SELECT bucket_id, object_key, max(retry_after) FROM candidates
        JOIN unreferenced USING (bucket_id, object_key) GROUP BY bucket_id, object_key`).run(until, now + 120_000, id, id, id, id, until, id);
    });
  }

  function localRequest(request) {
    return allowLocal &&
      /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? "") &&
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress) &&
      !request.headers.forwarded && !request.headers["x-forwarded-for"] && !request.headers["x-forwarded-host"] &&
      !request.headers["x-forwarded-proto"];
  }

  function requireJson(request) {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) fail(415, "Ожидается JSON");
  }

  function publication(id) {
    const row = db().prepare("SELECT * FROM shared_publications WHERE id = ?").get(id);
    if (row && !row.update_of && (row.published_at || row.ready_at)) pointHistory.sync(id);
    return row;
  }

  function authorize(request, id) {
    const token = reportToken(request);
    if (!tokenPattern.test(token)) fail(404, "Публикация недоступна");
    const row = publication(id);
    if (!row || row.update_of || !(row.published_at || row.ready_at)) fail(404, "Публикация недоступна");
    const delegated = projectAccess?.(request, row);
    if (delegated) return { row, owner: false, canReply: delegated.canReply };
    const owner = tokenMatches(token, row.owner_hash);
    const canReply = owner || tokenMatches(token, row.reply_hash);
    if (!canReply && !tokenMatches(token, row.read_hash)) fail(404, "Публикация недоступна");
    return { row, owner, canReply };
  }

  function hasPublisherToken(request) {
    return Boolean(publisherToken && tokenMatches(bearer(request), digest(publisherToken)));
  }

  function authorSession(request) {
    const cookie = request.headers.cookie?.match(/(?:^|;\s*)__Host-qa-report-author=([A-Za-z0-9_-]{43})(?=;|$)/)?.[1];
    return Boolean(cookie && db().prepare("SELECT 1 FROM shared_report_authors WHERE session_hash = ? AND session_expires > ?")
      .get(digest(cookie), Date.now()));
  }

  function trustedPublisher(request) {
    return hasPublisherToken(request) || (!publisherIdentity && !reportAccount && !publisherToken && localRequest(request));
  }

  async function requireReportAccount(request) {
    if (request.headers.origin !== reportAccount.origin) fail(403, "Откройте приложение на адресе QA Report.");
    const account = await reportAccount.session(request);
    if (!account) fail(401, "Войдите в QA Report по коду из письма.", "REPORT_SIGN_IN_REQUIRED");
    return account;
  }

  async function requirePublisher(request, { write = true, binary = false } = {}) {
    let authorId = null;
    if (publisherIdentity) {
      const account = await publisherIdentity(request);
      if (!account?.id) fail(401, "Войдите в QA Report.");
      authorId = account.id;
    } else if (!trustedPublisher(request)) {
      if (reportAccount) {
        const account = await requireReportAccount(request);
        authorId = account.id;
        const { publish } = publicationSettings.getUser(authorId);
        if (write && publish === "deny") requirePublishingAllowed(authorId);
        if (!account.canPublish && publish !== "allow") {
          fail(403, "Попросите администратора открыть вам доступ к публикации.", "REPORT_PUBLISH_ACCESS_REQUIRED");
        }
      } else if (!(request.headers.origin === requestOrigin(request) && authorSession(request))) {
        fail(403, "Для публикации нужен доступ автора QA Report. Откройте приглашение в этом браузере.");
      }
    }
    if (binary) {
      if (request.headers["content-type"] !== "application/octet-stream") fail(415, "Ожидаются данные файла");
    } else requireJson(request);
    if (write) requirePublishingAllowed(authorId);
    return authorId;
  }

  async function redeemInvite(request, response) {
    if (publisherIdentity) fail(410, "Для публикации используйте корпоративный вход в QA Report.");
    if (reportAccount) fail(410, "Войдите в QA Report по коду из письма. Доступ к публикации выдаёт администратор.");
    if (!configPath || !requestOrigin(request).startsWith("https://") || request.headers.origin !== requestOrigin(request)) {
      fail(403, "Откройте приглашение по HTTPS на адресе QA Report.");
    }
    requireJson(request);
    const { token } = await readJson(request, 4096);
    if (typeof token !== "string" || !tokenPattern.test(token)) fail(400, "Некорректное приглашение");
    const session = randomBytes(32).toString("base64url");
    const now = Date.now();
    const activated = db().prepare(`UPDATE shared_report_authors SET invite_hash = NULL, session_hash = ?, session_expires = ?
      WHERE invite_hash = ? AND invite_expires > ? RETURNING id`)
      .get(digest(session), now + authorSessionSeconds * 1000, digest(token), now);
    if (!activated) fail(410, "Приглашение уже использовано или срок его действия истёк.");
    response.setHeader("Set-Cookie", `${authorCookie}=${session}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${authorSessionSeconds}`);
  }

  function publicationAccess(body) {
    if (typeof body?.publishKey !== "string" || !tokenPattern.test(body.publishKey)) fail(400, "Некорректный ключ операции публикации");
    return secretsFor(body.publishKey);
  }

  function checkPublicationAuthor(row, authorId, ownerToken) {
    if ((reportAccount || publisherIdentity) && row?.author_id && row.author_id !== authorId) {
      if (ownerToken && tokenMatches(ownerToken, row.owner_hash)) {
        fail(403, "Эту ссылку опубликовали из другого аккаунта. Войдите в аккаунт автора, чтобы обновить отчёт.", "SHARE_PUBLICATION_ACCOUNT_MISMATCH");
      }
      fail(404, "Публикация не найдена");
    }
  }

  async function recover(request) {
    const authorId = await requirePublisher(request, { write: false });
    const body = await readJson(request, 4096);
    const access = publicationAccess(body);
    const row = publication(access.id);
    checkPublicationAuthor(row, authorId);
    if ((reportAccount || publisherIdentity) && row?.update_of) checkPublicationAuthor(publication(row.update_of), authorId);
    if (row?.revoked_at) fail(410, "Публикация отозвана");
    if (!row?.ready_at && !(body.allowPending === true && row?.published_at)) fail(404, "Публикация не была завершена");
    return publicationLink(access, row);
  }

  const fileContentKey = ({ sha256, size }) => `${sha256}:${size}`;

  function reusablePublicationFiles(sources, bucket) {
    const reusable = new Map();
    if (!Array.isArray(sources)) return reusable;
    const sourceRow = db().prepare(`SELECT owner_hash, ready_at, manifest_json FROM shared_publications
      WHERE id = ? AND update_of IS NULL AND (revoked_at IS NULL OR reuse_until > ?)`);
    for (const { id, ownerToken } of sources.slice(0, maxReuseSources).filter(item => item && typeof item === "object")) {
      if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) ||
          typeof ownerToken !== "string" || !tokenPattern.test(ownerToken)) continue;
      const source = sourceRow.get(id, Date.now());
      if (!source || !tokenMatches(ownerToken, source.owner_hash)) continue;
      const manifest = JSON.parse(source.manifest_json);
      const verified = source.ready_at ? null : verifiedFiles(id, manifest);
      for (const file of manifest) {
        const key = fileContentKey(file);
        if ((!verified || verified.has(file.id)) && bucket.hasBucket(file.bucketId) && !reusable.has(key)) {
          reusable.set(key, { bucketId: file.bucketId, key: file.key });
        }
      }
    }
    return reusable;
  }

  function checkRetestAdditions(target, snapshotJson, files) {
    const { sections: before, updatedAt: previousEdit, ...oldDetails } = JSON.parse(target.snapshot_json);
    const { sections: after, updatedAt: currentEdit, ...newDetails } = JSON.parse(snapshotJson);
    const existingIds = new Set(before.flatMap(section => section.rows.map(row => row.id)));
    const oldSections = new Map(before.map(section => [section.id, section]));
    const oldSectionOrder = after.filter(section => oldSections.has(section.id)).map(section => section.id);
    const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
    const rowContent = ({ number, sourceHash, ...content }) => content;
    const sectionName = title => title.replace(/^\s*\d+(?:\.\d+)*\.\s+/, "");
    const oldFiles = JSON.parse(target.manifest_json);
    const newFiles = new Map(files.map(file => [file.id, file]));
    const sameFile = ({ id, name, type, size, sha256 }) => {
      const next = newFiles.get(id);
      return next?.name === name && next.type === type && next.size === size && next.sha256 === sha256;
    };
    const unchanged = same(oldDetails, newDetails) && same(oldSectionOrder, [...oldSections.keys()])
      && oldFiles.every(sameFile) && after.every(section => {
        const old = oldSections.get(section.id);
        const published = section.rows.filter(row => existingIds.has(row.id));
        if (!old) return !published.length;
        return sectionName(section.title) === sectionName(old.title) && same(section.columns, old.columns)
          && same(published.map(rowContent), old.rows.map(rowContent));
      });
    if (!unchanged) fail(400, "Во время ретеста можно опубликовать только новые пункты. В исходнике есть изменения ранее опубликованных данных.");
    if (!after.some(section => section.rows.some(row => !existingIds.has(row.id))))
      fail(400, "В чек-листе нет новых пунктов для этого ретеста.");
    return oldFiles;
  }

  function reservePublication(access, { document, snapshotJson, files, reportId, sourceCloudId, issueKey }, bucket, authorId, reuseFrom, batchUploads = false, update) {
    requirePublishingAllowed(authorId);
    const metadata = files.map(({ bytes, ...file }) => file);
    const uploadState = publicationSettings.get();
    // A retry may recapture the edit time; keep the metadata from the first attempt.
    const payloadDigest = digest(JSON.stringify([document, metadata]));
    return withWriteTransaction(connection => {
      let target;
      const additionsOnly = update?.additionsOnly === true;
      if (update !== undefined) {
        if (typeof update?.id !== "string" || !/^[a-f0-9]{32}$/.test(update.id) ||
            typeof update.ownerToken !== "string" || !tokenPattern.test(update.ownerToken)) {
          fail(400, "Некорректные данные для обновления отчёта");
        }
        target = publication(update.id);
        if (!target || target.update_of || !target.ready_at || !tokenMatches(update.ownerToken, target.owner_hash)) {
          fail(404, "Публикация не найдена");
        }
        checkPublicationAuthor(target, authorId, update.ownerToken);
        if (additionsOnly && update.nextRound != null) fail(400, "Откройте текущий ретест, чтобы добавить пункты.");
        if (update.nextRound != null) {
          if (!authorId || authorId !== target.author_id) fail(403, "Начать раунд может только автор публикации.");
          const existing = publication(access.id);
          if (!(existing?.ready_at && existing.next_round === update.nextRound) &&
              (!target.retest_finished_at || update.nextRound !== target.round_no + 1))
            fail(409, "Раунд изменился. Откройте публикацию заново.");
        } else {
          if ((update.round ?? 1) !== target.round_no) fail(409, "Откройте актуальный раунд перед обновлением публикации.");
          if (additionsOnly) {
            if (!authorId || authorId !== target.author_id) fail(403, "Добавлять пункты может только автор публикации.");
            if (!target.corrections_closed_at || target.retest_finished_at)
              fail(409, "Этап изменился. Откройте публикацию заново.", "SHARE_UPDATE_SUPERSEDED");
          } else requireOpenCorrections(target);
        }
        if (target.revoked_at) fail(410, "Публикация отозвана");
      }
      const previous = publication(access.id);
      if (previous) {
        checkPublicationAuthor(previous, authorId, access.ownerToken);
        if (previous.revoked_at) fail(410, "Публикация отозвана");
        if (previous.payload_digest !== payloadDigest || previous.next_round !== (update?.nextRound ?? null) ||
            previous.update_of !== (target?.id ?? null) || Boolean(previous.additions_only) !== additionsOnly) {
          fail(409, target ? "Черновик изменился. Начните обновление заново."
            : "Содержимое изменилось. Опубликуйте текущую версию по новой ссылке.", "SHARE_SNAPSHOT_CHANGED");
        }
        return previous;
      }
      const reusable = reusablePublicationFiles(reuseFrom, bucket);
      if (additionsOnly) {
        for (const file of checkRetestAdditions(target, snapshotJson, metadata)) reusable.set(fileContentKey(file), file);
      }
      const publicationId = target?.id ?? access.id;
      const prefix = storagePrefix(publicationId, reportId, issueKey);
      const revisionPrefix = target ? `${prefix}/updates/${access.id}` : prefix;
      const manifest = metadata.map(file => {
        const saved = reusable.get(fileContentKey(file));
        return saved ? { ...file, ...saved, reused: true }
          : { ...file, bucketId: bucket.activeBucketId, key: `${revisionPrefix}/files/${file.id}`,
            ...(batchUploads && file.size <= maxProxiedFileBytes && { batchUpload: true }) };
      });
      if (manifest.some(file => !file.reused)) requireStorageWrites(authorId, uploadState);
      const cancelCleanup = connection.prepare("DELETE FROM shared_report_storage_cleanup WHERE bucket_id = ? AND object_key = ?");
      for (const file of manifest) if (file.reused) cancelCleanup.run(file.bucketId, file.key);
      connection.prepare(`INSERT INTO shared_publications
        (id,payload_digest,snapshot_json,manifest_json,read_hash,reply_hash,owner_hash,created_at,author_id,update_of,update_base,storage_prefix,source_cloud_id,next_round,additions_only)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(access.id, payloadDigest, snapshotJson, JSON.stringify(manifest), digest(access.readToken),
          digest(access.replyToken), digest(access.ownerToken), new Date().toISOString(), authorId,
          target?.id ?? null, target?.published_update_at ?? null, prefix, sourceCloudId, update?.nextRound ?? null, Number(additionsOnly));
      return publication(access.id);
    });
  }

  function finishPublication(access) {
    const ready = db().prepare(`UPDATE shared_publications SET ready_at = COALESCE(ready_at, ?)
      WHERE id = ? AND revoked_at IS NULL RETURNING *`).get(new Date().toISOString(), access.id);
    if (!ready) fail(410, "Публикация отозвана");
    return publicationLink(access, ready);
  }

  function publicationLink(access, row) {
    const target = row.update_of ? publication(row.update_of) : row;
    if (target.revoked_at) fail(410, "Публикация отозвана");
    return {
      ...(row.update_of ? { id: target.id } : access),
      createdAt: target.published_at || target.ready_at,
      ...(target.published_update_at && { updatedAt: target.published_update_at }),
      ...(!target.ready_at && { attachmentsPending: true }),
    };
  }

  function finishUpdate(access) {
    // Keep the published ID and its replies while switching the snapshot and files together.
    const completed = withWriteTransaction(connection => {
      const stage = publication(access.id);
      const target = publication(stage.update_of);
      if (stage.revoked_at || target.revoked_at) fail(410, "Публикация отозвана");
      if (stage.ready_at) return stage;
      if (stage.next_round != null) {
        if (!target.retest_finished_at || target.round_no + 1 !== stage.next_round || stage.author_id !== target.author_id) return null;
      } else if (stage.additions_only) {
        if (!target.corrections_closed_at || target.retest_finished_at) return null;
      } else requireOpenCorrections(target);
      if (target.published_update_at !== stage.update_base) return null;
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(target.published_update_at) || 0) + 1)).toISOString();
      if (stage.next_round) archiveRound(connection, target, updatedAt);
      connection.prepare(`UPDATE shared_publications SET snapshot_json = ?, manifest_json = ?, published_update_at = ?, storage_prefix = ?,
        source_cloud_id = COALESCE(?, source_cloud_id)
        WHERE id = ?`).run(stage.snapshot_json, stage.manifest_json, updatedAt,
          stage.additions_only ? target.storage_prefix : stage.storage_prefix, stage.additions_only ? null : stage.source_cloud_id, target.id);
      connection.prepare("UPDATE shared_publications SET ready_at = ?, snapshot_json = '{}' WHERE id = ?").run(updatedAt, stage.id);
      connection.prepare(`WITH candidates AS (
          SELECT json_extract(value, '$.bucketId'), json_extract(value, '$.key') FROM json_each(?)
          EXCEPT ${referencedPublicationObjects}
        )
        INSERT OR IGNORE INTO shared_report_storage_cleanup (bucket_id, object_key, retry_after)
          SELECT *, ? FROM candidates`).run(target.manifest_json, Date.now() + revokedFileRetentionMs);
      return publication(stage.id);
    });
    if (!completed) {
      revokePublication(access.id);
      fail(409, "Отчёт уже обновили. Начните обновление заново.", "SHARE_UPDATE_SUPERSEDED");
    }
    return publicationLink(access, completed);
  }

  function markVerified(publicationId, fileId) {
    const record = db().prepare(`INSERT OR IGNORE INTO shared_report_verified_files (publication_id, file_id)
      SELECT ?, ? WHERE EXISTS (SELECT 1 FROM shared_publications WHERE id = ? AND revoked_at IS NULL)`)
      .run(publicationId, fileId, publicationId);
    if (!record.changes && publication(publicationId)?.revoked_at) fail(410, "Публикация отозвана");
  }

  async function publish(request) {
    const authorId = await requirePublisher(request);
    const body = await readJson(request);
    const access = publicationAccess(body);
    const payload = publicationPayload(body);
    if (activePublications.has(access.id)) fail(409, "Публикация уже выполняется. Повторите позже.");
    if (activePublications.size >= 2) fail(503, "Сервер уже готовит публикации. Повторите позже.");
    const bucket = storage();
    const pinned = reservePublication(access, payload, bucket, authorId);
    if (pinned.ready_at) return publicationLink(access, pinned);
    const objects = JSON.parse(pinned.manifest_json);
    const verified = verifiedFiles(access.id, objects);
    activePublications.add(access.id);
    try {
      for (const [index, file] of objects.entries()) {
        if (verified.has(file.id)) continue;
        if (publication(access.id).revoked_at) fail(410, "Публикация отозвана");
        requirePublishingAllowed(authorId);
        requireStorageWrites(authorId);
        try {
          await bucket.put(file.key, payload.files[index].bytes, { bucketId: file.bucketId });
        } catch {
          fail(502, `Не удалось сохранить вложение «${file.name}». Повторите публикацию.`);
        }
        markVerified(access.id, file.id);
      }
      requirePublishingAllowed(authorId);
      return finishPublication(access);
    } finally {
      activePublications.delete(access.id);
    }
  }

  const stagingObject = (publicationId, file) => ({
    bucketId: file.bucketId, key: `shared-report-uploads/${publicationId}/${file.id}`,
  });

  function verifiedFiles(id, manifest) {
    const verified = new Set(db().prepare("SELECT file_id FROM shared_report_verified_files WHERE publication_id = ?").all(id)
      .map(({ file_id }) => file_id));
    for (const file of manifest) if (file.reused) verified.add(file.id);
    return verified;
  }

  async function preparePublication(request) {
    const authorId = await requirePublisher(request);
    const body = await readJson(request, 16 * mib);
    const access = publicationAccess(body);
    const payload = publicationPayload(body, true);
    const bucket = storage();
    const batchUploads = body.batchUploads === true;
    const row = reservePublication(access, payload, bucket, authorId, body.reuseFrom, batchUploads, body.update);
    if (row.ready_at) return { publication: publicationLink(access, row) };
    const manifest = JSON.parse(row.manifest_json);
    const verified = verifiedFiles(access.id, manifest);
    const pending = manifest.filter(file => !verified.has(file.id));
    if (pending.length) requireStorageWrites(authorId);
    const uploads = pending.map(file =>
      batchUploads && file.batchUpload ? { id: file.id, viaServer: true }
        : { id: file.id, url: bucket.uploadUrl(stagingObject(access.id, file), file.size) });
    if (row.update_of && !uploads.length) return { publication: finishUpdate(access) };
    if (body.earlyLink === true && !uploads.length) return { publication: finishPublication(access) };
    let visible = row;
    if (!row.update_of && body.earlyLink === true && !row.published_at) {
      visible = db().prepare(`UPDATE shared_publications SET published_at = COALESCE(published_at, ?)
        WHERE id = ? AND revoked_at IS NULL RETURNING published_at, ready_at`).get(new Date().toISOString(), access.id);
      if (!visible) fail(410, "Публикация отозвана");
    }
    return { uploads,
      ...(uploads.some(file => file.viaServer) && {
        batchUploadBytes: maxProxiedBatchBytes, batchUploadFiles: maxProxiedBatchFiles,
      }),
      ...(uploads.some(file => file.url) && { serverUploadFallback: true }),
      ...(visible.published_at && { publication: publicationLink(access, visible) }) };
  }

  async function verifyFile(publicationId, file, verified, action) {
    if (!file) fail(404, "Вложение не найдено в этой публикации");
    if (publication(publicationId).revoked_at) fail(410, "Публикация отозвана");
    if (verified || db().prepare("SELECT 1 FROM shared_report_verified_files WHERE publication_id = ? AND file_id = ?")
      .get(publicationId, file.id)) return;
    if (activeFileVerifications.has(file.key)) fail(409, "Вложение уже проверяется. Повторите попытку.");
    if (activeFileVerifications.size >= 6) fail(503, "Сервер проверяет другие вложения. Повторите попытку.");
    activeFileVerifications.add(file.key);
    try {
      await action();
    } finally {
      activeFileVerifications.delete(file.key);
    }
  }

  async function saveVerifiedFile(publicationId, file, bytes, bucket, authorId) {
    if (bytes.length !== file.size || digest(bytes) !== file.sha256) fail(422, "Контрольная сумма вложения не совпала");
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (publication(publicationId).revoked_at) fail(410, "Публикация отозвана");
      requirePublishingAllowed(authorId);
      requireStorageWrites(authorId);
      try {
        await bucket.put(file.key, bytes, { bucketId: file.bucketId });
      } catch (error) {
        const retry = attempt === 1 && error?.storageRetryable === true;
        console.warn("Shared report attachment PUT failed", {
          publicationId, attempt, retry,
          reason: error?.storageStatus ?? error?.storageFailure ?? "unknown",
        });
        if (!retry) fail(502, "Хранилище не подтвердило сохранение файла.");
        await delay(400);
        continue;
      }
      markVerified(publicationId, file.id);
      return;
    }
  }

  function confirmFile(publicationId, file, verified, bucket, authorId) {
    return verifyFile(publicationId, file, verified, async () => {
      requireStorageWrites(authorId);
      const staging = stagingObject(publicationId, file);
      let remote;
      try {
        remote = await bucket.get(staging);
      } catch (error) {
        if (error.storageStatus === 404) fail(404, "Файл ещё не загружен");
        fail(502, `Не удалось прочитать вложение «${file.name}» из хранилища`);
      }
      const bytes = Buffer.allocUnsafe(file.size);
      let size = 0;
      try {
        for await (const chunk of remote.body ?? []) {
          if (size + chunk.length > file.size) fail(422, "Размер загруженного файла отличается");
          bytes.set(chunk, size);
          size += chunk.length;
        }
      } catch (error) {
        if (error.status === 422) throw error;
        fail(502, `Не удалось проверить вложение «${file.name}»`);
      }
      if (size !== file.size) fail(422, "Размер загруженного файла отличается");
      await saveVerifiedFile(publicationId, file, bytes, bucket, authorId);
      await bucket.remove(staging).catch(() => {});
    });
  }

  async function fileResult(id, action) {
    try {
      await action();
      return { id, status: 200 };
    } catch (error) {
      if (!error.status) throw error;
      return { id, status: error.status, error: error.message };
    }
  }

  async function confirmFiles(row, body, authorId) {
    const single = body.fileIds === undefined;
    const ids = single ? [identifier(body.fileId)] : array(body.fileIds, maxFileConfirmationBatch).map(identifier);
    if (!ids.length || new Set(ids).size !== ids.length) fail(400, "Укажите разные вложения для проверки");
    const manifest = JSON.parse(row.manifest_json);
    const files = new Map(manifest.map(file => [file.id, file]));
    const verified = verifiedFiles(row.id, manifest);
    const pending = ids.some(id => files.has(id) && !row.ready_at && !verified.has(id));
    const bucket = pending ? storage() : null;
    const confirm = id => confirmFile(row.id, files.get(id), Boolean(row.ready_at) || verified.has(id), bucket, authorId);
    if (single) {
      await confirm(ids[0]);
      return {};
    }
    const results = [];
    for (let index = 0; index < ids.length; index += parallelFileConfirmations) {
      const group = ids.slice(index, index + parallelFileConfirmations);
      const checked = await Promise.all(group.map(id => fileResult(id, () => confirm(id))));
      results.push(...checked);
    }
    return { results };
  }

  async function receiveFallbackFile(request, authorId) {
    const { "x-qa-report-publish-key": publishKey, "x-qa-report-file-id": fileId, "content-length": contentLength } = request.headers;
    const id = identifier(fileId);
    const row = publication(publicationAccess({ publishKey }).id);
    checkPublicationAuthor(row, authorId);
    if (!row) fail(404, "Публикация не найдена");
    if (row.revoked_at) fail(410, "Публикация отозвана");
    const file = JSON.parse(row.manifest_json).find(item => item.id === id);
    const result = await fileResult(id, () => verifyFile(row.id, file, Boolean(row.ready_at || file?.reused), async () => {
      requireStorageWrites(authorId);
      const bucket = storage();
      if (contentLength !== undefined && Number(contentLength) !== file.size) fail(422, "Размер загруженного файла отличается");
      const bytes = Buffer.allocUnsafe(file.size);
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        if (size + chunk.length > file.size) fail(422, "Размер загруженного файла отличается");
        bytes.set(chunk, size);
        size += chunk.length;
      }
      await saveVerifiedFile(row.id, file, bytes.subarray(0, size), bucket, authorId);
    }));
    return { results: [result] };
  }

  async function uploadPublicationFiles(request, binary) {
    const authorId = await requirePublisher(request, { binary });
    if (activeUploadBatches >= maxActiveUploadBatches) fail(503, "Сервер загружает другие вложения. Повторите попытку.");
    activeUploadBatches++;
    try {
      if (binary) return await receiveFallbackFile(request, authorId);
      const body = await readJson(request, maxProxiedRequestBytes);
      const row = publication(publicationAccess(body).id);
      checkPublicationAuthor(row, authorId);
      if (!row) fail(404, "Публикация не найдена");
      if (row.revoked_at) fail(410, "Публикация отозвана");
      const entries = unique(array(body.files, maxProxiedBatchFiles).map(entry => ({
        id: identifier(entry?.id), data: entry.data,
      })));
      if (!entries.length) fail(400, "Укажите вложения для загрузки");
      const manifest = JSON.parse(row.manifest_json);
      const files = new Map(manifest.map(file => [file.id, file]));
      const total = entries.reduce((size, entry) => size + (files.get(entry.id)?.size ?? 0), 0);
      if (total > maxProxiedBatchBytes) fail(413, "Пакет вложений превышает допустимый размер");
      const verified = verifiedFiles(row.id, manifest);
      const bucket = entries.some(({ id }) => files.get(id)?.batchUpload && !row.ready_at && !verified.has(id)) ? storage() : null;
      const upload = ({ id, data }) => fileResult(id, async () => {
        const file = files.get(id);
        if (!file) fail(404, "Вложение не найдено в этой публикации");
        if (!file.batchUpload) fail(400, "Для этого вложения нужна прямая загрузка");
        await verifyFile(row.id, file, Boolean(row.ready_at) || verified.has(id), () => {
          const encoded = str(data, Math.ceil(file.size / 3) * 4);
          const bytes = Buffer.from(encoded, "base64");
          if (bytes.toString("base64") !== encoded) fail(400, "Некорректные данные вложения");
          return saveVerifiedFile(row.id, file, bytes, bucket, authorId);
        });
      });
      const results = [];
      for (let index = 0; index < entries.length; index += parallelFileConfirmations) {
        results.push(...await Promise.all(entries.slice(index, index + parallelFileConfirmations).map(upload)));
      }
      return { results };
    } finally {
      activeUploadBatches--;
    }
  }

  async function completePublication(request, confirmingFile) {
    const authorId = await requirePublisher(request);
    const body = await readJson(request, 4096);
    const access = publicationAccess(body);
    const row = publication(access.id);
    checkPublicationAuthor(row, authorId);
    if (!row) fail(404, "Публикация не найдена");
    if (row.revoked_at) fail(410, "Публикация отозвана");
    requirePublishingAllowed(authorId);
    if (confirmingFile) return confirmFiles(row, body, authorId);
    if (row.ready_at) return { publication: publicationLink(access, row) };
    const manifest = JSON.parse(row.manifest_json);
    if (manifest.length !== verifiedFiles(access.id, manifest).size) fail(409, "Дождитесь загрузки всех вложений");
    return { publication: row.update_of ? finishUpdate(access) : finishPublication(access) };
  }

  function publicationAnswers(id) {
    const rawAnswers = db().prepare(`SELECT a.* FROM shared_report_answers a JOIN shared_report_points p
      ON p.publication_id=a.publication_id AND p.answer_section_id=a.section_id AND p.answer_row_id=a.row_id
      WHERE a.publication_id=? AND p.active=1`).all(id);
    const answers = rawAnswers.map(answer => pointHistory.describeAnswer(answer, false));
    const answerFiles = db().prepare(`SELECT f.* FROM shared_report_answer_files f JOIN shared_report_points p
      ON p.publication_id=f.publication_id AND p.answer_section_id=f.section_id AND p.answer_row_id=f.row_id
      WHERE f.publication_id=? AND f.deleted_at IS NULL AND f.retest_round IS NULL AND p.active=1 ORDER BY f.rowid`).all(id).map(presentAnswerFile);
    return { answers, answerFiles, rawAnswers };
  }

  function checkRound(request, row) {
    const round = Number(request.headers["x-qa-report-round"] || 1);
    if (round !== row.round_no) fail(409, "Начался другой раунд. Обновите страницу перед сохранением.", "ROUND_CHANGED");
    const revision = request.headers["x-qa-report-workflow-revision"];
    if (revision !== undefined && revision !== String(row.workflow_revision))
      fail(409, "Этап изменился. Обновите страницу перед сохранением.", "ROUND_CHANGED");
  }

  function pointFingerprints(row) {
    return new Map(JSON.parse(row.snapshot_json).sections.flatMap(section => section.rows.map(point =>
      [Retest.key(section.id, point.id), digest(JSON.stringify([section.columns, point.cells, point.status, point.bugs]))])));
  }

  function roundAdditions(row, sections) {
    // Compare with the previous round or the first published snapshot for round one.
    const baseline = row.round_no > 1
      ? db().prepare("SELECT json_extract(report_json, '$.sections') AS sections FROM shared_retest_rounds WHERE publication_id=? AND round=?")
        .get(row.id, row.round_no - 1)
      : db().prepare("SELECT json_extract(snapshot_json, '$.sections') AS sections FROM shared_publication_versions WHERE publication_id=? ORDER BY version_id LIMIT 1")
        .get(row.id);
    if (!baseline?.sections) return [];
    const ids = new Set(JSON.parse(baseline.sections).flatMap(section => section.rows.map(point => point.id)));
    return sections.flatMap(section => section.rows.filter(point => !ids.has(point.id)).map(point => [section.id, point.id]));
  }

  const resultPointKey = item => Retest.key(item.sectionId, item.rowId);

  function untouchedPassedAdditions({ sections, answers, answerFiles, workflow }) {
    if (!workflow.additions?.length) return new Set();
    const added = new Set(workflow.additions.map(ids => Retest.key(...ids)));
    const activity = new Set([
      ...answers.filter(Retest.hasDeveloperReply), ...answerFiles,
      ...workflow.results.filter(Retest.hasRetestEntry), ...(workflow.files || []),
    ].map(resultPointKey));
    return new Set(Retest.scopedPoints(sections, ["OK"]).map(ids => Retest.key(...ids))
      .filter(key => added.has(key) && !activity.has(key)));
  }

  function correctionScope(row, sections, handoff) {
    const corrections = handoff?.corrections;
    if (!corrections?.length || handoff.correctionsReviewed) return corrections;
    const archived = db().prepare("SELECT report_json FROM shared_retest_rounds WHERE publication_id=? AND round=?")
      .get(row.id, row.round_no - 1);
    if (!archived) return corrections;
    const report = JSON.parse(archived.report_json);
    const ignored = untouchedPassedAdditions(report);
    if (!ignored.size) return corrections;
    const { issues, pending } = Retest.review(report.workflow);
    const automatic = new Set([...issues, ...pending].map(ids => Retest.key(...ids)));
    // Older handoffs used the same list for automatic scope and explicit expansion.
    if (corrections.some(ids => !automatic.has(Retest.key(...ids)))) return corrections;
    const stillPassed = new Set(Retest.scopedPoints(sections, ["OK"]).map(ids => Retest.key(...ids)));
    const { answers, answerFiles } = publicationAnswers(row.id);
    const frozen = JSON.parse(row.retest_required || "[]");
    for (const ids of frozen) ignored.delete(Retest.key(...ids));
    for (const item of [...answers.filter(Retest.hasDeveloperReply), ...answerFiles]) ignored.delete(resultPointKey(item));
    return corrections.filter(ids => {
      const key = Retest.key(...ids);
      return !ignored.has(key) || !stillPassed.has(key);
    });
  }

  function currentHandoff(row, sections, additions) {
    if (!row.retest_handoff) return undefined;
    const handoff = JSON.parse(row.retest_handoff), fingerprints = pointFingerprints(row);
    handoff.points = handoff.points.filter(item => fingerprints.get(Retest.key(item.sectionId, item.rowId)) === item.fingerprint);
    handoff.pending = handoff.pending.filter(ids => fingerprints.has(Retest.key(...ids)));
    const selected = correctionScope(row, sections, handoff);
    if (selected) {
      const corrections = [...selected, ...additions].map(ids => [Retest.key(...ids), ids]);
      handoff.corrections = [...new Map(corrections.filter(([key]) => fingerprints.has(key))).values()];
    }
    return handoff;
  }

  function archiveRound(connection, row, now, returning = false) {
    const { answers, answerFiles } = publicationAnswers(row.id);
    const manifest = JSON.parse(row.manifest_json);
    const snapshot = pointHistory.decorate(row.id, JSON.parse(row.snapshot_json));
    const report = { ...snapshot, id: row.id, edition: pointHistory.edition(row.id), createdAt: row.published_at || row.ready_at,
      files: manifest.map(({ id, name, type, size }) => ({ id, name, type, size })),
      answers, answerFiles, canReply: false, workflow: { ...workflowState(row, null, false), archived: true } };
    let handoff = null;
    if (returning) {
      const state = report.workflow, review = Retest.review(state);
      const fingerprints = pointFingerprints(row);
      const next = {
        points: Retest.effectiveResults(state, answers).map(result => ({ ...result, fingerprint: fingerprints.get(Retest.key(result.sectionId, result.rowId)) })),
        pending: review.pending,
      };
      // A finished retest can be reopened for any point in the published checklist.
      if (!state.finishedAt) {
        const corrections = [...review.issues, ...review.pending];
        if (!corrections.length) {
          const scoped = Retest.scopedPoints(snapshot.sections, snapshot.defaultStatuses, state.handoff);
          const verified = state.results.filter(Retest.hasRetestEntry).map(result => [result.sectionId, result.rowId]);
          corrections.push(...(scoped.length ? scoped : verified.length ? verified : Retest.scopedPoints(snapshot.sections, [], state.handoff)));
        }
        const ignored = untouchedPassedAdditions(report);
        next.corrections = corrections.filter(ids => !ignored.has(Retest.key(...ids)));
        next.correctionsReviewed = true;
      }
      handoff = JSON.stringify(next);
      state.returnedAt = now;
    }
    connection.prepare("INSERT INTO shared_retest_rounds VALUES(?,?,?)").run(row.id, row.round_no, JSON.stringify(report));
    const file = connection.prepare("INSERT INTO shared_retest_round_files VALUES(?,?,?,?,?,?,?,?)");
    for (const item of manifest) file.run(row.id,row.round_no,"files",item.id,item.name,item.size,item.bucketId,item.key);
    const visible = new Set(answerFiles.map(item => item.id));
    for (const item of connection.prepare("SELECT * FROM shared_report_answer_files WHERE publication_id=? AND deleted_at IS NULL AND retest_round IS NULL").all(row.id)) {
      if (visible.has(item.id)) file.run(row.id,row.round_no,"answer-files",item.id,item.name,item.size,item.bucket_id,item.object_key);
    }
    // Clearing by revision keeps old editors from overwriting a fresh round and preserves the point history.
    connection.prepare(`UPDATE shared_report_answers SET revision=revision+1,status='unreviewed',comment='',comment_document=NULL,
      updated_at=? WHERE publication_id=?`).run(now, row.id);
    connection.prepare("UPDATE shared_report_answer_files SET deleted_at=?,history_retained=1 WHERE publication_id=? AND deleted_at IS NULL AND retest_round IS NULL").run(now, row.id);
    connection.prepare("DELETE FROM shared_retest_results WHERE publication_id=?").run(row.id);
    connection.prepare(`UPDATE shared_publications SET round_no=round_no+1,corrections_closed_at=NULL,retest_finished_at=NULL,
      retest_required=NULL,retest_started_at=NULL,retest_outcome=NULL,retest_handoff=? WHERE id=?`).run(handoff, row.id);
  }

  async function readArchivedRound(request, response, row, round, fileKind, fileId) {
    const { id, round_no: currentRound } = row;
    if (!Number.isSafeInteger(round) || round <= 0 || round >= currentRound) fail(404, "Раунд недоступен.");
    if (fileId) {
      const file = db().prepare(`SELECT name,size,bucket_id AS bucketId,object_key AS key FROM shared_retest_round_files
        WHERE publication_id=? AND round=? AND kind=? AND id=?`).get(id, round, fileKind, fileId);
      return fileResponse(response, file);
    }
    const item = db().prepare("SELECT report_json FROM shared_retest_rounds WHERE publication_id=? AND round=?").get(id, round);
    if (!item) fail(404, "Раунд недоступен.");
    const account = await workflowAccount(request, row);
    const latest = publication(id);
    if (latest.revoked_at) fail(404, "Публикация недоступна");
    const report = JSON.parse(item.report_json);
    Object.assign(report.workflow, workflowSource(latest, account));
    report.workflow.rounds = roundNumbers(latest.round_no);
    report.workflow.currentRound = latest.round_no;
    if (round > 1) report.workflow.history = workflowHistory({ id, round_no: round }, report.sections);
    sendJson(response, 200, { ok: true, report });
  }

  function roundNumbers(current) {
    return Array.from({ length: current }, (_, index) => index + 1);
  }

  function requireOpenCorrections(row) {
    if (row.corrections_closed_at) fail(409, "Передано на проверку. Обновите страницу для просмотра текущего этапа.", "CORRECTIONS_CLOSED");
  }

  async function workflowAccount(request, row) {
    if (!row.author_id || projectAccess?.(request, row)) return null;
    if (publisherIdentity) return (await publisherIdentity(request))?.id;
    return (await reportAccount?.session(request))?.id;
  }

  function workflowPhase(row) {
    if (row.retest_finished_at) return "finished";
    if (row.retest_started_at) return "retest";
    return row.corrections_closed_at ? "ready" : "corrections";
  }

  function reversibleRetest(row, edition) {
    if (row.round_no < 2 || workflowPhase(row) !== "corrections") return null;
    const archived = db().prepare("SELECT report_json FROM shared_retest_rounds WHERE publication_id=? AND round=?")
      .get(row.id, row.round_no - 1);
    if (!archived) return null;
    const report = JSON.parse(archived.report_json);
    const previous = report.workflow;
    if (previous.phase !== "retest" || !previous.returnedAt || report.edition?.version !== edition) return null;
    const changed = db().prepare(`SELECT 1 FROM shared_report_answers WHERE publication_id=?
      AND (updated_at<>? OR status<>'unreviewed' OR comment<>'' OR comment_document IS NOT NULL)
      UNION ALL SELECT 1 FROM shared_report_answer_files WHERE publication_id=? AND retest_round IS NULL AND deleted_at IS NULL LIMIT 1`)
      .get(row.id, previous.returnedAt, row.id);
    return changed ? null : report;
  }

  function resumeRetest(connection, row, report, now) {
    const previous = report.workflow;
    const restoreAnswer = connection.prepare(`UPDATE shared_report_answers SET status=?,comment=?,comment_document=?,revision=revision+1,updated_at=?
      WHERE publication_id=? AND section_id=? AND row_id=? RETURNING *`);
    for (const answer of report.answers) {
      const point = pointHistory.point(row.id, answer);
      const restored = restoreAnswer.get(answer.status, answer.comment, answer.commentDocument ? JSON.stringify(answer.commentDocument) : null,
        answer.updatedAt, row.id, point.answer_section_id, point.answer_row_id);
      if (!restored) fail(409, "Не удалось восстановить ответ участника.");
      pointHistory.recordAnswerAuthor(restored, answer.authorName);
    }
    connection.prepare(`UPDATE shared_report_answer_files SET deleted_at=NULL
      WHERE publication_id=? AND retest_round IS NULL AND id IN
      (SELECT id FROM shared_retest_round_files WHERE publication_id=? AND round=? AND kind='answer-files')`)
      .run(row.id, row.id, previous.round);
    const restoreResult = connection.prepare(`INSERT INTO shared_retest_results
      (publication_id,section_id,row_id,status,comment,revision,updated_at,comment_document) VALUES(?,?,?,?,?,?,?,?)`);
    for (const result of previous.results) {
      restoreResult.run(row.id, result.sectionId, result.rowId, result.status, result.comment, result.revision + 1,
        result.updatedAt, result.commentDocument ? JSON.stringify(result.commentDocument) : null);
    }
    const added = new Set((previous.addedAfterClose || []).map(ids => Retest.key(...ids)));
    const required = previous.required.filter(ids => !added.has(Retest.key(...ids)));
    connection.prepare(`UPDATE shared_publications SET round_no=?,corrections_closed_at=?,retest_started_at=?,
      retest_required=?,retest_handoff=?,published_update_at=?,workflow_revision=workflow_revision+1 WHERE id=?`)
      .run(previous.round, previous.closedAt, previous.startedAt || previous.closedAt, JSON.stringify(required),
        previous.handoff ? JSON.stringify(previous.handoff) : null, now, row.id);
    connection.prepare("DELETE FROM shared_retest_round_files WHERE publication_id=? AND round=?").run(row.id, previous.round);
    connection.prepare("DELETE FROM shared_retest_rounds WHERE publication_id=? AND round=?").run(row.id, previous.round);
  }

  function workflowHistory(row, sections) {
    const ids = new Map(), keys = new Map(), entries = new Map();
    for (const section of sections) for (const point of section.rows) {
      const key = Retest.key(section.id, point.id);
      keys.set(key, point.pointId);
      if (point.pointId) ids.set(point.pointId, key);
    }
    for (const archive of db().prepare("SELECT round,report_json FROM shared_retest_rounds WHERE publication_id=? AND round<? ORDER BY round")
      .iterate(row.id, row.round_no)) {
      const report = JSON.parse(archive.report_json);
      const stored = Retest.roundEntries(report.answers, report.workflow.results, { ...report.workflow, answerFiles: report.answerFiles });
      for (const section of report.sections) for (const point of section.rows) {
        const key = Retest.key(section.id, point.id);
        const sameKey = keys.has(key) && (!keys.get(key) || !point.pointId);
        const target = ids.get(point.pointId) || (sameKey ? key : null);
        const events = stored.get(key);
        if (!target || !events) continue;
        if (!entries.has(target)) entries.set(target, []);
        entries.get(target).push({ round: archive.round, entries: events });
      }
    }
    return [...entries].map(([key, rounds]) => {
      const [sectionId, rowId] = JSON.parse(key);
      return { sectionId, rowId, rounds };
    });
  }

  function workflowSource(row, account) {
    if (!row.author_id || row.author_id !== account) return {};
    const sourceId = row.storage_prefix?.split("/").at(-2);
    const publicId = /^[a-f0-9]{7,8}$/.test(sourceId) ? sourceId : undefined;
    const editorPath = row.source_cloud_id ? "/cloud-report/" + row.source_cloud_id : publicId && "/report/" + publicId;
    return editorPath ? { publicId, editorPath } : {};
  }

  function workflowState(row, account, canReply, sections, edition) {
    if (!row.author_id) return null;
    const author = row.author_id === account;
    const phase = workflowPhase(row);
    const previous = edition && author && reversibleRetest(row, edition.version)?.workflow;
    const undoHandoff = previous ? { phase: "retest", round: previous.round, at: previous.returnedAt }
      : phase === "ready" && (author || canReply) ? { phase: "corrections", round: row.round_no, at: row.corrections_closed_at }
        : undefined;
    const results = row.corrections_closed_at ? db().prepare(`SELECT section_id AS sectionId,row_id AS rowId,status,comment,
      revision,updated_at AS updatedAt,comment_document AS document FROM shared_retest_results WHERE publication_id=? ORDER BY section_id,row_id`).all(row.id)
      .map(({ document, ...result }) => ({ ...result, ...(document && { commentDocument: JSON.parse(document) }) })) : [];
    const files = row.retest_started_at ? db().prepare(`SELECT * FROM shared_report_answer_files WHERE publication_id=?
      AND retest_round=? AND deleted_at IS NULL`).all(row.id, row.round_no).map(presentAnswerFile) : [];
    const points = sections || JSON.parse(row.snapshot_json).sections;
    const additions = roundAdditions(row, points);
    const handoff = currentHandoff(row, points, additions);
    const frozen = JSON.parse(row.retest_required || "[]");
    const frozenKeys = new Set(frozen.map(ids => Retest.key(...ids)));
    const addedAfterClose = row.corrections_closed_at ? additions.filter(ids => !frozenKeys.has(Retest.key(...ids))) : [];
    // Earlier versions could omit returned points when freezing the required list.
    const retained = handoff?.corrections || frozen;
    const required = row.corrections_closed_at
      ? Retest.scopedPoints(points, [], { corrections: [...retained, ...additions] })
      : [];
    return { handoff, round: row.round_no, rounds: roundNumbers(row.round_no), phase, revision: row.workflow_revision, undoHandoff,
      outcome: row.retest_outcome, ...(sections && row.round_no > 1 && { history: workflowHistory(row, sections) }),
      closedAt: row.corrections_closed_at, startedAt: row.retest_started_at, finishedAt: row.retest_finished_at, author,
      canClose: !row.corrections_closed_at && Boolean(row.ready_at) && (author || canReply),
      required, results, files, ...(additions.length && { additions }), ...(addedAfterClose.length && { addedAfterClose }),
      ...workflowSource(row, account) };
  }

  async function changeWorkflow(request, id, action) {
    requireJson(request);
    const initial = authorize(request, id);
    if (initial.row.revoked_at) fail(404, "Публикация недоступна");
    const account = await workflowAccount(request, initial.row);
    const body = await readJson(request, 128 * 1024);
    return withWriteTransaction(connection => {
      const { row, canReply } = authorize(request, id);
      if (row.revoked_at) fail(404, "Публикация недоступна");
      checkRound(request, row);
      const author = Boolean(account && row.author_id === account);
      const developerAction = action === "close-corrections" || action === "undo-handoff" && workflowPhase(row) === "ready";
      if (!row.author_id || !(author || developerAction && canReply)) fail(403, "Это действие доступно автору публикации.");
      if (body.edition && body.edition !== pointHistory.edition(row.id, body.edition).version)
        fail(409, "Чек-лист изменился. Обновите страницу перед сменой этапа.");
      const now = new Date().toISOString();
      if (action === "undo-handoff") {
        const updatedAt = new Date(Math.max(Date.now(), (Date.parse(row.published_update_at) || 0) + 1)).toISOString();
        if (workflowPhase(row) === "ready" && body.at === row.corrections_closed_at) {
          connection.prepare(`UPDATE shared_publications SET corrections_closed_at=NULL,retest_required=NULL,
            published_update_at=?,workflow_revision=workflow_revision+1 WHERE id=?`).run(updatedAt, id);
        } else {
          const previous = reversibleRetest(row, body.edition);
          if (!previous || body.at !== previous.workflow.returnedAt)
            fail(409, "Этап изменился или в нём уже есть новые ответы, вложения либо правки чек-листа.");
          resumeRetest(connection, row, previous, updatedAt);
        }
      } else if (action === "include-all-corrections") {
        requireOpenCorrections(row);
        if (!row.ready_at) fail(409, "Дождитесь загрузки всех вложений.");
        const handoff = JSON.parse(row.retest_handoff || "null");
        if (handoff?.corrections) {
          const { sections } = JSON.parse(row.snapshot_json);
          handoff.corrections = Retest.scopedPoints(sections);
          handoff.correctionsReviewed = true;
          connection.prepare("UPDATE shared_publications SET retest_handoff=? WHERE id=?").run(JSON.stringify(handoff), id);
        }
      } else if (action === "close-corrections") {
        if (!row.ready_at) fail(409, "Дождитесь загрузки всех вложений.");
        if (!row.corrections_closed_at) {
          const { answers, answerFiles } = publicationAnswers(id);
          const snapshot = JSON.parse(row.snapshot_json);
          const additions = roundAdditions(row, snapshot.sections);
          const required = Retest.requiredPoints(snapshot.sections, answers, answerFiles, currentHandoff(row, snapshot.sections, additions), snapshot.defaultStatuses);
          const included = Retest.scopedPoints(snapshot.sections, [], { corrections: [...required, ...additions] });
          connection.prepare("UPDATE shared_publications SET corrections_closed_at=?,retest_required=? WHERE id=?")
            .run(now, JSON.stringify(included), id);
        }
      } else if (!row.corrections_closed_at) fail(409, "Сначала завершите доработку.");
      else if (action === "start-retest") {
        if (row.retest_finished_at) fail(409, "Ретест уже завершён.");
        connection.prepare("UPDATE shared_publications SET retest_started_at=COALESCE(retest_started_at,?) WHERE id=?").run(now, id);
      } else if (!row.retest_started_at) fail(409, "Сначала начните ретест.");
      else if (action === "return-to-corrections") {
        if ((body.reopenFinished === true) !== Boolean(row.retest_finished_at))
          fail(409, "Этап изменился. Обновите страницу перед возвратом.");
        const state = workflowState(row, account, canReply);
        if (body.revision !== state.results.reduce((sum, result) => sum + result.revision, 0))
          fail(409, "Результаты изменились. Обновите страницу перед возвратом.");
        archiveRound(connection, row, now, true);
        const updatedAt = new Date(Math.max(Date.now(), (Date.parse(row.published_update_at) || 0) + 1)).toISOString();
        connection.prepare("UPDATE shared_publications SET published_update_at=? WHERE id=?").run(updatedAt, id);
      } else if (action === "retest-result") {
        if (row.retest_finished_at) fail(409, "Ретест уже завершён.");
        const sectionId = identifier(body?.sectionId), rowId = identifier(body?.rowId);
        requirePoint(row, sectionId, rowId);
        if ((body.status !== "" && !Retest.outcomes.includes(body.status)) || !Number.isSafeInteger(body.revision) || body.revision < 0)
          fail(400, "Некорректный результат или версия ретеста.");
        const comment = str(body.comment, maxCommentLength);
        const existing = connection.prepare("SELECT revision,comment_document FROM shared_retest_results WHERE publication_id=? AND section_id=? AND row_id=?")
          .get(id, sectionId, rowId);
        if ((existing?.revision || 0) !== body.revision) fail(409, "Сохранённая версия ретеста изменилась.", "RETEST_RESULT_CHANGED");
        const document = body.commentDocument === undefined ? existing?.comment_document ?? null
          : commentDocumentJson(body.commentDocument, fileId => {
            const file = answerFile(id, fileId, row.round_no);
            return file?.section_id === sectionId && file.row_id === rowId && !file.deleted_at ? file : null;
          });
        const result = { sectionId, rowId, status: body.status, comment, revision: body.revision + 1, updatedAt: now,
          ...(document && { commentDocument: JSON.parse(document) }) };
        connection.prepare(`INSERT INTO shared_retest_results
          (publication_id,section_id,row_id,status,comment,revision,updated_at,comment_document) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(publication_id,section_id,row_id) DO UPDATE SET status=excluded.status,comment=excluded.comment,
          revision=excluded.revision,updated_at=excluded.updated_at,comment_document=excluded.comment_document`)
          .run(id,sectionId,rowId,result.status,comment,result.revision,now,document);
        return { result };
      } else if (!row.retest_finished_at) {
        const state = workflowState(row, account, canReply);
        const review = Retest.review(state);
        const outcome = body.outcome || "passed";
        if (!["passed", "qualified"].includes(outcome)) fail(400, "Выберите итог ретеста.");
        if (outcome === "qualified" && !review.qualified) fail(409, "Итог с замечаниями недоступен для текущих результатов.");
        if (body.revision !== state.results.reduce((total, result) => total + result.revision, 0))
          fail(409, "Результаты изменились в другой вкладке. Обновите страницу перед завершением.");
        connection.prepare("UPDATE shared_publications SET retest_finished_at=?,retest_outcome=? WHERE id=?").run(now, outcome, id);
      }
      return { ok: true };
    });
  }

  function authorizeAnswer(request, id) {
    requireJson(request);
    const { row, canReply } = authorize(request, id);
    if (row.revoked_at) fail(404, "Публикация недоступна");
    if (!canReply) fail(403, "Эта ссылка даёт доступ только на просмотр");
    checkRound(request, row);
    requireOpenCorrections(row);
    return row;
  }

  function requirePoint(row, sectionId, rowId) {
    const sections = JSON.parse(row.snapshot_json).sections;
    const handoff = !row.corrections_closed_at && row.retest_handoff && JSON.parse(row.retest_handoff);
    const selected = correctionScope(row, sections, handoff);
    if (selected && !selected.some(ids => ids[0] === sectionId && ids[1] === rowId) &&
        !roundAdditions(row, sections).some(ids => ids[0] === sectionId && ids[1] === rowId))
      fail(409, "Этот пункт не отправлен на текущую доработку.");

    const section = sections.find((item) => item.id === sectionId);
    if (!section?.rows.some((item) => item.id === rowId)) fail(404, "Пункт не найден");
  }

  async function answer(request, id) {
    authorizeAnswer(request, id);
    const body = await readJson(request, 128 * 1024);
    const profile = answerProfile ? await answerProfile(request) : (await reportAccount?.session(request).catch(() => null))?.profile;
    const authorName = profileName(profile);
    return withWriteTransaction(() => {
      const row = authorizeAnswer(request, id);
      const sectionId = identifier(body?.sectionId);
      const rowId = identifier(body?.rowId);
      const { revision } = body;
      const status = normalizeAnswerStatus(body.status);
      const comment = str(body.comment, maxCommentLength);
      if (!answerStatuses.has(status) || !Number.isSafeInteger(revision) || revision < 0) fail(400, "Некорректный статус или версия ответа");
      const point = pointHistory.point(id, { pointId: body.pointId, sectionId, rowId });
      pointHistory.checkContext(point, body);
      if (point.section_id !== sectionId || point.row_id !== rowId) fail(409, "Пункт перемещён. Обновите отчёт.", "POINT_CONTEXT_CHANGED");
      requirePoint(row, sectionId, rowId);
      const commentDocument = commentDocumentJson(body.commentDocument, fileId => {
        const file = answerFile(id, fileId);
        return file?.section_id === point.answer_section_id && file.row_id === point.answer_row_id && !file.deleted_at ? file : null;
      });
      const preserveDocument = body.commentDocument === undefined ? 1 : 0;
      return writeAnswer(row, { sectionId: point.answer_section_id, rowId: point.answer_row_id, revision, status, comment, commentDocument, authorName,
        context: { ...pointHistory.currentContext(point), inferred: body.pointSnapshotId === undefined || body.contextConfirmed === false ? 1 : 0 } }, preserveDocument);
    });
  }

  function writeAnswer(row, { sectionId, rowId, revision, status, comment, commentDocument, context, authorName }, preserveDocument = 0) {
    const { id, round_no: round } = row;
    const now = new Date().toISOString();
    const changed = revision === 0
      ? db().prepare(`INSERT INTO shared_report_answers
          (publication_id,section_id,row_id,status,comment,comment_document,revision,updated_at,
            context_version_id,context_section_id,context_row_id,context_point_id,context_inferred)
          SELECT ?,?,?,?,?,?,1,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM shared_publications WHERE id=? AND revoked_at IS NULL AND corrections_closed_at IS NULL AND round_no=?)
          ON CONFLICT DO NOTHING RETURNING *`).get(id, sectionId, rowId, status, comment, commentDocument, now,
            context?.versionId ?? null, context?.sectionId ?? null, context?.rowId ?? null, context?.pointId ?? null, context?.inferred ?? 1, id, round)
      : db().prepare(`UPDATE shared_report_answers SET status=?,comment=?,
          comment_document=CASE WHEN ? AND comment=? THEN comment_document ELSE ? END,
          revision=revision+1,updated_at=?,context_version_id=?,context_section_id=?,context_row_id=?,context_point_id=?,context_inferred=?
          WHERE publication_id=? AND section_id=? AND row_id=? AND revision=?
          AND EXISTS (SELECT 1 FROM shared_publications WHERE id=? AND revoked_at IS NULL AND corrections_closed_at IS NULL AND round_no=?) RETURNING *`)
        .get(status, comment, preserveDocument, comment, commentDocument, now, context?.versionId ?? null, context?.sectionId ?? null,
          context?.rowId ?? null, context?.pointId ?? null, context?.inferred ?? 1, id, sectionId, rowId, revision, id, round);
    if (!changed) fail(409, "Ответ уже изменился. Загрузите актуальную версию пункта.");
    pointHistory.recordAnswerAuthor(changed, authorName);
    return pointHistory.describeAnswer(changed, false);
  }

  function versionFileIds(version) {
    const ids = new Set();
    function walk(value) {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        if (value.tag === "attachment") ids.add(value.id);
        if (value.children) walk(value.children);
      }
    }
    walk(JSON.parse(version.comment_document || "null"));
    return ids;
  }

  function versionFiles(id, sectionId, rowId, versions) {
    const ids = new Set(versions.flatMap(version => [...versionFileIds(version)]));
    return db().prepare("SELECT * FROM shared_report_answer_files WHERE publication_id=? AND section_id=? AND row_id=? AND retest_round IS NULL")
      .all(id, sectionId, rowId).filter(file => ids.has(file.id));
  }

  function answerHistory(request, id) {
    const query = new URL(request.url, requestOrigin(request)).searchParams;
    const point = pointHistory.point(id, { pointId: query.get("pointId"), sectionId: query.get("sectionId"), rowId: query.get("rowId") }, false);
    const sectionId = point.answer_section_id, rowId = point.answer_row_id;
    const before = query.has("beforeRevision") ? Number(query.get("beforeRevision")) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(before) || before < 1) fail(400, "Некорректная версия ответа");
    // Old points remain recoverable through history even if a publication update hid them.
    const versions = db().prepare(`SELECT * FROM shared_report_answer_versions
      WHERE publication_id=? AND section_id=? AND row_id=? AND revision<? ORDER BY revision DESC LIMIT 51`)
      .all(id, sectionId, rowId, before);
    const page = require("./shared-point-history").boundedPage(versions, version => pointHistory.describeAnswer(version));
    return { versions: page.items,
      files: versionFiles(id, sectionId, rowId, versions.slice(0, page.items.length)).map(file => ({ ...answerFileFromRow(file), available: !file.deleted_at || Boolean(file.history_retained) })),
      nextBeforeRevision: page.more ? page.items.at(-1).revision : null };
  }

  async function restoreAnswer(request, id) {
    authorizeAnswer(request, id);
    const body = await readJson(request, 4096);
    const sectionId = identifier(body?.sectionId), rowId = identifier(body?.rowId);
    if (!Number.isSafeInteger(body.revision) || body.revision < 0 || !Number.isSafeInteger(body.sourceRevision) || body.sourceRevision < 1) {
      fail(400, "Некорректная версия ответа");
    }
    return withWriteTransaction(connection => {
      const currentRow = authorizeAnswer(request, id);
      const point = pointHistory.point(id, { pointId: body.pointId, sectionId, rowId });
      pointHistory.checkContext(point, body);
      if (point.section_id !== sectionId || point.row_id !== rowId) fail(409, "Пункт перемещён. Обновите отчёт.", "POINT_CONTEXT_CHANGED");
      requirePoint(currentRow, sectionId, rowId);
      const storageSection = point.answer_section_id, storageRow = point.answer_row_id;
      const source = connection.prepare(`SELECT * FROM shared_report_answer_versions
        WHERE publication_id=? AND section_id=? AND row_id=? AND revision=?`).get(id, storageSection, storageRow, body.sourceRevision);
      if (!source) fail(404, "Версия ответа не найдена");
      const attachments = versionFiles(id, storageSection, storageRow, [source]);
      if (attachments.length !== versionFileIds(source).size || attachments.some(file => file.deleted_at && !file.history_retained)) {
        fail(409, "Вложение этой версии удалено до включения истории. Текст можно скопировать из истории ответа.");
      }
      const selectedFiles = versionFileIds(source);
      for (const file of connection.prepare(`SELECT * FROM shared_report_answer_files
        WHERE publication_id=? AND section_id=? AND row_id=? AND deleted_at IS NULL AND retest_round IS NULL`).all(id, storageSection, storageRow)) {
        if (selectedFiles.has(file.id)) continue;
        const retained = fileHasHistory(id, file);
        connection.prepare(`UPDATE shared_report_answer_files SET deleted_at=?,history_retained=? WHERE publication_id=? AND id=?`)
          .run(new Date().toISOString(), Number(Boolean(retained)), id, file.id);
        if (!retained) connection.prepare("INSERT OR IGNORE INTO shared_report_storage_cleanup (bucket_id,object_key) VALUES (?,?)")
          .run(file.bucket_id, file.object_key);
      }
      for (const file of attachments.filter(file => file.deleted_at)) {
        checkAnswerFileQuota(id, storageSection, storageRow, file.size);
        connection.prepare("UPDATE shared_report_answer_files SET deleted_at=NULL WHERE publication_id=? AND id=?").run(id, file.id);
        connection.prepare("DELETE FROM shared_report_storage_cleanup WHERE bucket_id=? AND object_key=?").run(file.bucket_id, file.object_key);
      }
      const answer = writeAnswer(currentRow, { sectionId: storageSection, rowId: storageRow, revision: body.revision, status: normalizeAnswerStatus(source.status),
        comment: source.comment, commentDocument: source.comment_document, authorName: pointHistory.answerAuthor(source),
        context: pointHistory.restoreContext(source) });
      return { answer, files: connection.prepare(`SELECT * FROM shared_report_answer_files
        WHERE publication_id=? AND section_id=? AND row_id=? AND deleted_at IS NULL AND retest_round IS NULL`).all(id, storageSection, storageRow).map(presentAnswerFile) };
    });
  }

  function answerFile(id, fileId, retestRound = null) {
    return db().prepare("SELECT * FROM shared_report_answer_files WHERE publication_id = ? AND id = ? AND retest_round IS ?")
      .get(id, fileId, retestRound);
  }

  function presentAnswerFile(file) {
    if (file.retest_round !== null) return { ...answerFileFromRow(file), retestRound: file.retest_round };
    const point = db().prepare("SELECT section_id,row_id FROM shared_report_points WHERE publication_id=? AND answer_section_id=? AND answer_row_id=?")
      .get(file.publication_id, file.section_id, file.row_id);
    return answerFileFromRow(point ? { ...file, section_id: point.section_id, row_id: point.row_id } : file);
  }

  function fileHasHistory(id, file) {
    if (db().prepare("SELECT 1 FROM shared_retest_round_files WHERE bucket_id=? AND object_key=? LIMIT 1")
      .get(file.bucket_id, file.object_key)) return true;
    return db().prepare(`SELECT 1 FROM shared_report_answer_versions v, json_tree(v.comment_document) node
      WHERE v.publication_id=? AND v.section_id=? AND v.row_id=? AND node.key='id' AND node.value=? LIMIT 1`)
      .get(id, file.section_id, file.row_id, file.id);
  }

  function repeatAnswerFile(existing, file, sectionId, rowId) {
    if (existing.deleted_at) fail(410, "Вложение уже удалено");
    if (existing.section_id !== sectionId || existing.row_id !== rowId || existing.sha256 !== file.sha256 ||
        existing.name !== file.name || existing.type !== file.type) fail(409, "Это вложение уже загружено с другими данными");
    return presentAnswerFile(existing);
  }

  function checkAnswerFileQuota(id, sectionId, rowId, size, retestRound = null) {
    const quota = db().prepare(`SELECT COUNT(*) FILTER (WHERE section_id = ? AND row_id = ?) AS point_count,
      COUNT(*) AS report_count, COALESCE(SUM(size), 0) AS total
      FROM shared_report_answer_files WHERE publication_id = ? AND deleted_at IS NULL AND retest_round IS ?`).get(sectionId, rowId, id, retestRound);
    if (quota.point_count >= maxAnswerFilesPerPoint) fail(413, "К одному пункту можно прикрепить до 10 файлов");
    if (quota.report_count >= maxAnswerFiles) fail(413, "К ответам в отчёте можно прикрепить до 250 файлов");
    if (quota.total + size > maxAnswerFileTotal) fail(413, "Вложения к ответам превышают 100 МиБ");
  }

  function authorizeRetestFile(request, id, account) {
    if (request.method === "POST") requireJson(request);
    const { row } = authorize(request, id);
    if (row.revoked_at) fail(404, "Публикация недоступна");
    checkRound(request, row);
    if (!row.author_id || row.author_id !== account) fail(403, "Это действие доступно автору публикации.");
    if (workflowPhase(row) !== "retest") fail(409, "Вложения можно изменить только в открытом ретесте.");
    return row;
  }

  async function handleRetestFile(request, id, fileId) {
    const { row } = authorize(request, id);
    const account = await workflowAccount(request, row);
    if (!fileId) return uploadAnswerFile(request, id, account ?? "");
    const file = withWriteTransaction(connection => {
      const current = authorizeRetestFile(request, id, account);
      const attachment = answerFile(id, fileId, current.round_no);
      if (!attachment) fail(404, "Вложение не найдено");
      connection.prepare("UPDATE shared_report_answer_files SET deleted_at=COALESCE(deleted_at,?) WHERE publication_id=? AND id=?")
        .run(new Date().toISOString(), id, fileId);
      connection.prepare("INSERT OR IGNORE INTO shared_report_storage_cleanup(bucket_id,object_key) VALUES(?,?)")
        .run(attachment.bucket_id, attachment.object_key);
      return attachment;
    });
    await removeQueuedObject(storage(), { bucketId: file.bucket_id, key: file.object_key });
  }

  async function uploadAnswerFile(request, id, retestAccount) {
    const retest = retestAccount !== undefined;
    const row = retest ? authorizeRetestFile(request, id, retestAccount) : authorizeAnswer(request, id);
    const retestRound = retest ? row.round_no : null;
    const account = retest ? { id: retestAccount }
      : publisherIdentity ? await publisherIdentity(request) : reportAccount && await requireReportAccount(request);
    const authorName = retest ? null : profileName(answerProfile ? await answerProfile(request) : account?.profile);
    if (activeAnswerUploads >= maxAnswerUploads) fail(503, "Сервер уже загружает вложения. Повторите позже.");
    activeAnswerUploads++;
    try {
      const body = await readJson(request, Math.ceil(maxAnswerFileBytes / 3) * 4 + 16 * 1024);
      const requestedSection = identifier(body?.sectionId), requestedRow = identifier(body?.rowId);
      const point = pointHistory.point(id, { pointId: body.pointId, sectionId: requestedSection, rowId: requestedRow });
      pointHistory.checkContext(point, body);
      if (point.section_id !== requestedSection || point.row_id !== requestedRow) fail(409, "Пункт перемещён. Обновите отчёт.", "POINT_CONTEXT_CHANGED");
      requirePoint(row, requestedSection, requestedRow);
      const sectionId = retest ? requestedSection : point.answer_section_id;
      const rowId = retest ? requestedRow : point.answer_row_id;
      const file = attachmentPayload(body, maxAnswerFileBytes, "Размер вложения к ответу превышает 10 МиБ");
      if (!file.size) fail(400, "Нельзя прикрепить пустой файл");
      if (publication(id)?.revoked_at) fail(404, "Публикация недоступна");
      const existing = answerFile(id, file.id, retestRound);
      if (existing) return repeatAnswerFile(existing, file, sectionId, rowId);
      checkAnswerFileQuota(id, sectionId, rowId, file.size, retestRound);

      requireStorageWrites(account?.id);
      const bucket = storage();
      // Each attempt owns its object. Cleaning up a failed race cannot delete the winner's object.
      const prefix = row.storage_prefix || storagePrefix(id, null, storageIssueKey(JSON.parse(row.snapshot_json).issueUrl));
      const reference = { bucketId: bucket.activeBucketId, key: `${prefix}/answers/${randomUUID()}` };
      let saved;
      try {
        try {
          await bucket.put(reference.key, file.bytes, { bucketId: reference.bucketId });
        } catch {
          fail(502, "Не удалось сохранить вложение. Повторите загрузку.");
        }
        saved = withWriteTransaction(connection => {
          if (retest) authorizeRetestFile(request, id, retestAccount);
          if (publication(id)?.workflow_revision !== row.workflow_revision)
            fail(409, "Этап изменился. Обновите страницу перед загрузкой.", "ROUND_CHANGED");
          const currentPoint = pointHistory.point(id, { pointId: point.point_id });
          pointHistory.checkContext(currentPoint, body);
          if (currentPoint.section_id !== requestedSection || currentPoint.row_id !== requestedRow) fail(409, "Пункт перемещён. Обновите отчёт.", "POINT_CONTEXT_CHANGED");
          const phase = retest ? "retest_started_at IS NOT NULL AND retest_finished_at IS NULL" : "corrections_closed_at IS NULL";
          return connection.prepare(`INSERT INTO shared_report_answer_files
          (publication_id,id,section_id,row_id,name,type,size,sha256,bucket_id,object_key,retest_round,author_name)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?
          WHERE EXISTS (SELECT 1 FROM shared_publications WHERE id = ? AND COALESCE(published_at, ready_at) IS NOT NULL AND revoked_at IS NULL AND ${phase} AND round_no = ?)
            AND (SELECT COUNT(*) FROM shared_report_answer_files WHERE publication_id = ? AND section_id = ? AND row_id = ? AND deleted_at IS NULL AND retest_round IS ?) < ?
            AND (SELECT COUNT(*) < ? AND COALESCE(SUM(size), 0) + ? <= ?
              FROM shared_report_answer_files WHERE publication_id = ? AND deleted_at IS NULL AND retest_round IS ?)
          ON CONFLICT DO NOTHING RETURNING *`).get(id, file.id, sectionId, rowId, file.name, file.type, file.size,
          file.sha256, reference.bucketId, reference.key, retestRound, authorName, id, row.round_no, id, sectionId, rowId, retestRound, maxAnswerFilesPerPoint,
          maxAnswerFiles, file.size, maxAnswerFileTotal, id, retestRound);
        });
        if (saved) return presentAnswerFile(saved);

        const current = publication(id);
        if (!(current?.published_at || current?.ready_at) || current.revoked_at) fail(404, "Публикация недоступна");
        const concurrent = answerFile(id, file.id, retestRound);
        if (concurrent) return repeatAnswerFile(concurrent, file, sectionId, rowId);
        checkAnswerFileQuota(id, sectionId, rowId, file.size, retestRound);
        fail(409, "Не удалось сохранить вложение. Повторите загрузку.");
      } finally {
        if (!saved) {
          try { await bucket.remove(reference); } catch { /* The attempt was never linked to the report. */ }
        }
      }
    } finally {
      activeAnswerUploads--;
    }
  }

  async function deleteAnswerFile(request, id, fileId) {
    const file = answerFile(id, fileId);
    if (!file) fail(404, "Вложение не найдено");
    const retained = withWriteTransaction(connection => {
      const current = publication(id);
      requireOpenCorrections(current);
      checkRound(request, current);
      const keep = file.history_retained || fileHasHistory(id, file);
      connection.prepare(`UPDATE shared_report_answer_files SET deleted_at = COALESCE(deleted_at, ?),
        history_retained=CASE WHEN deleted_at IS NULL THEN ? ELSE history_retained END
        WHERE publication_id = ? AND id = ?`).run(new Date().toISOString(), Number(Boolean(keep)), id, fileId);
      if (!keep) connection.prepare(`INSERT OR IGNORE INTO shared_report_storage_cleanup (bucket_id, object_key)
        VALUES (?, ?)`).run(file.bucket_id, file.object_key);
      return keep;
    });
    if (retained) return;
    if (!await removeQueuedObject(storage(), { bucketId: file.bucket_id, key: file.object_key })) {
      fail(502, "Не удалось удалить файл из хранилища. Повторите удаление.");
    }
  }

  async function restorePoint(request, id) {
    requireJson(request);
    let access = authorize(request, id);
    if (!access.owner || access.row.revoked_at) fail(403, "Вернуть пункт в публикацию может только владелец ссылки");
    if (!access.row.ready_at) fail(409, "Дождитесь завершения публикации перед восстановлением пунктов");
    const authorId = await requirePublisher(request);
    checkPublicationAuthor(access.row, authorId, reportToken(request));
    const body = await readJson(request, 4096);
    const pointId = identifier(body?.pointId);
    if (!Number.isSafeInteger(body.publicationVersionId) || body.publicationVersionId < 1 ||
      body.contextVersionId !== undefined && (!Number.isSafeInteger(body.contextVersionId) || body.contextVersionId < 1)) {
      fail(400, "Некорректная версия публикации");
    }
    const prepared = pointHistory.restoration(id, pointId, body.contextVersionId);
    if ((prepared.snapshot.publicationKind === "remarks") !== (prepared.point.section_id === "qa-remarks") ||
        (prepared.snapshot.publicationKind === "remarks" && prepared.snapshot.sections.length !== 1)) {
      fail(409, "Верните прежний состав публикации перед восстановлением из архива.");
    }
    for (const file of prepared.references) {
      try {
        const remote = await storage().get({ bucketId: file.bucketId, key: file.key });
        await remote.body?.cancel();
      } catch { fail(409, "Вложение снимка недоступно. Пункт и ответы остались в архиве."); }
    }
    return withWriteTransaction(connection => {
      access = authorize(request, id);
      checkRound(request, access.row);
      requireOpenCorrections(access.row);
      if (!access.owner || access.row.revoked_at) fail(404, "Публикация недоступна");
      checkPublicationAuthor(access.row, authorId, reportToken(request));
      requirePublishingAllowed(authorId);
      if (pointHistory.latest(id) !== body.publicationVersionId) fail(409, "Отчёт уже изменился. Обновите архив перед восстановлением.");
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(access.row.published_update_at) || 0) + 1)).toISOString();
      connection.prepare("UPDATE shared_publications SET snapshot_json=?,manifest_json=?,published_update_at=? WHERE id=?")
        .run(JSON.stringify(prepared.snapshot), JSON.stringify(prepared.manifest), updatedAt, id);
      pointHistory.sync(id);
      return { publicationVersionId: pointHistory.latest(id), updatedAt };
    });
  }

  async function copyArchivedAnswer(request, id) {
    authorizeAnswer(request, id);
    const body = await readJson(request, 4096);
    authorizeAnswer(request, id);
    const sourceId = identifier(body?.pointId), targetId = identifier(body?.targetPointId);
    if (sourceId === targetId || !Number.isSafeInteger(body.revision) || body.revision < 0 ||
      !Number.isSafeInteger(body.sourceRevision) || body.sourceRevision < 1) fail(400, "Некорректные пункты или версии ответа");
    return withWriteTransaction(connection => {
      const row = authorizeAnswer(request, id);
      const source = pointHistory.point(id, { pointId: sourceId }, false);
      const target = pointHistory.point(id, { pointId: targetId });
      pointHistory.checkContext(target, body);
      requirePoint(row, target.section_id, target.row_id);
      const old = connection.prepare(`SELECT * FROM shared_report_answer_versions
        WHERE publication_id=? AND section_id=? AND row_id=? AND revision=?`)
        .get(id, source.answer_section_id, source.answer_row_id, body.sourceRevision);
      if (!old) fail(404, "Версия ответа не найдена");
      const attachments = versionFiles(id, source.answer_section_id, source.answer_row_id, [old]);
      if (attachments.length !== versionFileIds(old).size || attachments.some(file => file.deleted_at && !file.history_retained)) {
        fail(409, "Вложение исходного ответа недоступно. Ответ остался в архиве.");
      }
      for (const file of connection.prepare(`SELECT * FROM shared_report_answer_files
        WHERE publication_id=? AND section_id=? AND row_id=? AND deleted_at IS NULL AND retest_round IS NULL`).all(id, target.answer_section_id, target.answer_row_id)) {
        const retained = fileHasHistory(id, file);
        connection.prepare("UPDATE shared_report_answer_files SET deleted_at=?,history_retained=? WHERE publication_id=? AND id=?")
          .run(new Date().toISOString(), Number(Boolean(retained)), id, file.id);
        if (!retained) connection.prepare("INSERT OR IGNORE INTO shared_report_storage_cleanup(bucket_id,object_key) VALUES(?,?)")
          .run(file.bucket_id, file.object_key);
      }
      const replacements = new Map();
      for (const file of attachments) {
        checkAnswerFileQuota(id, target.answer_section_id, target.answer_row_id, file.size);
        const nextId = randomUUID(); replacements.set(file.id, nextId);
        connection.prepare(`INSERT INTO shared_report_answer_files
          (publication_id,id,section_id,row_id,name,type,size,sha256,bucket_id,object_key,author_name)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, nextId, target.answer_section_id, target.answer_row_id,
          file.name, file.type, file.size, file.sha256, file.bucket_id, file.object_key, file.author_name);
      }
      const document = JSON.parse(old.comment_document || "null");
      function remap(nodes) {
        for (const node of nodes || []) if (node && typeof node === "object") {
          if (node.tag === "attachment") node.id = replacements.get(node.id);
          if (node.children) remap(node.children);
        }
      }
      remap(document);
      const copied = writeAnswer(row, { sectionId: target.answer_section_id, rowId: target.answer_row_id,
        revision: body.revision, status: normalizeAnswerStatus(old.status), comment: old.comment,
        commentDocument: document ? JSON.stringify(document) : null, authorName: pointHistory.answerAuthor(old),
        context: pointHistory.restoreContext(old) });
      return { answer: copied };
    });
  }

  async function fileResponse(response, file) {
    if (!file) fail(404, "Вложение не найдено");
    let remote;
    try {
      remote = await storage().get({ bucketId: file.bucketId, key: file.key });
    } catch {
      fail(502, "Вложение временно недоступно");
    }
    const name = encodeURIComponent(file.name.toWellFormed()).replace(/[!'()*]/g, (character) =>
      "%" + character.charCodeAt(0).toString(16).toUpperCase());
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${name}`,
      "Content-Length": file.size,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    if (!remote.body) return response.end();
    await pipeline(Readable.fromWeb(remote.body), response).catch(() => response.destroy());
  }

  if (configPath && cleanupIntervalMs) setInterval(drainStorageCleanup, cleanupIntervalMs).unref();

  return async function handle(request, response, pathname) {
    const method = request.method;
    if (/^\/shared-report\/[a-f0-9]{32}$/.test(pathname) && (method === "GET" || method === "HEAD")) {
      await showPage(request, response);
      return true;
    }
    if (pathname !== api && !pathname.startsWith(api + "/")) return false;
    if (request.headers.origin && request.headers.origin !== requestOrigin(request)) fail(403, "Запрос с другого сайта отклонён");
    if (pathname === api + "/account" && method === "GET") {
      sendJson(response, 200, { ok: true, publishableKey: reportAccount?.publishableKey || "" });
      return true;
    }
    if (pathname === api + "/availability" && method === "GET") {
      const trusted = trustedPublisher(request);
      const account = publisherIdentity ? await publisherIdentity(request) : configPath && !trusted && await reportAccount?.session(request);
      const { configured, enabled, publishEnabled } = publicationSettings.get();
      const personal = publicationSettings.getUser(account?.id);
      sendJson(response, 200, {
        ok: true,
        enabled: configured,
        ...(configured && !publishEnabled && { publicationPaused: true }),
        ...(personal.publish === "deny" && { publicationDenied: true }),
        ...(configured && (!enabled || !personal.uploadsEnabled) && { uploadsPaused: true }),
        requiresPublishToken: publisherIdentity ? !account?.id : !trusted && (reportAccount ? !(account?.canPublish || personal.publish === "allow") : !authorSession(request)),
        ...(configPath && reportAccount && { publishableKey: reportAccount.publishableKey, signedIn: Boolean(account) }),
      });
      return true;
    }
    if (pathname === api + "/author-invite" && method === "POST") {
      await redeemInvite(request, response);
      sendJson(response, 200, { ok: true });
      return true;
    }
    if (pathname === api + "/prepare" && method === "POST") {
      sendJson(response, 200, { ok: true, ...await preparePublication(request) });
      return true;
    }
    if (method === "POST" && (pathname === api + "/upload-batch" || pathname === api + "/upload-file")) {
      const start = performance.now();
      const result = await uploadPublicationFiles(request, pathname.endsWith("/upload-file"));
      response.setHeader("Server-Timing", `attachment-upload;dur=${(performance.now() - start).toFixed(1)}`);
      sendJson(response, 200, { ok: true, ...result });
      return true;
    }
    if (method === "POST" && (pathname === api + "/confirm-file" || pathname === api + "/complete")) {
      const confirmingFile = pathname.endsWith("/confirm-file");
      const start = performance.now();
      const result = await completePublication(request, confirmingFile);
      if (confirmingFile) response.setHeader("Server-Timing", `attachment-confirmation;dur=${(performance.now() - start).toFixed(1)}`);
      sendJson(response, 200, { ok: true, ...result });
      return true;
    }
    if (pathname === api && method === "POST") {
      sendJson(response, 201, { ok: true, publication: await publish(request) });
      return true;
    }
    if (pathname === api + "/recover" && method === "POST") {
      sendJson(response, 200, { ok: true, publication: await recover(request) });
      return true;
    }

    const pointFile = /^\/api\/shared-reports\/([a-f0-9]{32})\/point-files\/(\d+)\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
    if (pointFile && method === "GET") {
      const [, id, versionId, fileId] = pointFile;
      const { row, canReply } = authorize(request, id);
      if (!canReply || row.revoked_at) fail(404, "Вложение недоступно");
      const record = pointHistory.file(id, Number(versionId), fileId);
      const file = record ? JSON.parse(record.value) : null;
      if (file && !row.ready_at && !verifiedFiles(id, [file]).has(fileId)) fail(404, "Вложение ещё не опубликовано");
      await fileResponse(response, file);
      return true;
    }
    const match = /^\/api\/shared-reports\/([a-f0-9]{32})(?:\/(include-all-corrections|close-corrections|undo-handoff|start-retest|return-to-corrections|retest-result|finish-retest|answers|restore-answer|answer-history|point-archive|point-history|restore-point|copy-answer|answer-files|retest-files|attachment-status|changes|author)|\/(files|answer-files|retest-files)\/([a-zA-Z0-9_-]{1,80}))?$/.exec(pathname);
    if (!match) fail(404, "Публикация недоступна");
    const [, id, action, fileKind, fileId] = match;
    if (method === "POST" && ["include-all-corrections", "close-corrections", "undo-handoff", "start-retest", "return-to-corrections", "retest-result", "finish-retest"].includes(action)) {
      sendJson(response, 200, { ok: true, ...await changeWorkflow(request, id, action) });
      return true;
    }
    if (action === "answers" && method === "POST") {
      sendJson(response, 200, { ok: true, answer: await answer(request, id) });
      return true;
    }
    if (action === "restore-answer" && method === "POST") {
      sendJson(response, 200, { ok: true, ...await restoreAnswer(request, id) });
      return true;
    }
    if (action === "restore-point" && method === "POST") {
      sendJson(response, 200, { ok: true, ...await restorePoint(request, id) });
      return true;
    }
    if (action === "copy-answer" && method === "POST") {
      sendJson(response, 200, { ok: true, ...await copyArchivedAnswer(request, id) });
      return true;
    }
    if (action === "retest-files" && method === "POST") {
      sendJson(response, 200, { ok: true, file: await handleRetestFile(request, id) });
      return true;
    }
    if (fileKind === "retest-files" && method === "DELETE") {
      await handleRetestFile(request, id, fileId);
      sendJson(response, 200, { ok: true });
      return true;
    }
    if (action === "answer-files" && method === "POST") {
      sendJson(response, 200, { ok: true, file: await uploadAnswerFile(request, id) });
      return true;
    }

    const { row, owner, canReply } = authorize(request, id);
    if (method === "DELETE" && !action && !fileKind && owner) {
      if (publisherIdentity) checkPublicationAuthor(row, (await publisherIdentity(request))?.id, reportToken(request));
      revokePublication(id);
      sendJson(response, 200, { ok: true });
      await drainStorageCleanup();
      return true;
    }
    if (row.revoked_at) fail(404, "Публикация недоступна");
    if (method === "GET" && ["point-archive", "point-history"].includes(action)) {
      if (!canReply) fail(403, "Архив доступен по ссылке с правом ответа");
      const query = new URL(request.url, requestOrigin(request)).searchParams;
      sendJson(response, 200, { ok: true, canRestorePoints: owner && !row.corrections_closed_at,
        ...(action === "point-archive" ? pointHistory.archive(id, query) : pointHistory.pointHistory(id, query)) });
      return true;
    }
    if (method === "GET" && action === "answer-history") {
      if (!canReply) fail(403, "История ответа доступна по ссылке с правом ответа");
      sendJson(response, 200, { ok: true, ...answerHistory(request, id) });
      return true;
    }
    const pinnedRound = new URL(request.url, requestOrigin(request)).searchParams.get("round");
    if (method === "GET" && !action && pinnedRound !== null && Number(pinnedRound) !== row.round_no) {
      await readArchivedRound(request, response, row, Number(pinnedRound), fileKind, fileId);
      return true;
    }
    if (method === "GET" && action === "author") {
      if (!owner) fail(404, "Публикация недоступна");
      const showPhase = new URL(request.url, requestOrigin(request)).searchParams.has("workflow") && row.author_id;
      const account = showPhase && await workflowAccount(request, row);
      let email = "";
      if (authorEmail && row.author_id && !new URL(request.url, requestOrigin(request)).searchParams.has("phaseOnly")) {
        try { email = await authorEmail(row.author_id); }
        catch { if (!showPhase) fail(503, "Не удалось определить аккаунт публикации."); }
      }
      const latest = showPhase && publication(id);
      if (latest?.revoked_at) fail(404, "Публикация недоступна");
      sendJson(response, 200, { ok: true, email, ...(latest && {
        round: latest.round_no, phase: workflowPhase(latest), outcome: latest.retest_outcome, author: Boolean(account && account === latest.author_id),
      }) });
      return true;
    }
    if (method === "GET" && action === "changes") {
      const params = new URL(request.url, requestOrigin(request)).searchParams;
      sendJson(response, 200, { ok: true, edition: pointHistory.edition(id, params.get("known"), params.get("base")),
        ...(row.author_id && { workflow: { round: row.round_no, revision: row.workflow_revision } }) });
      return true;
    }
    if (method === "GET" && action === "attachment-status") {
      const manifest = JSON.parse(row.manifest_json);
      const verified = row.ready_at ? null : verifiedFiles(id, manifest);
      const pending = manifest.filter(file => verified && !verified.has(file.id)).map(file => file.id);
      sendJson(response, 200, { ok: true, pending });
      return true;
    }
    if (method === "DELETE" && fileKind === "answer-files" && fileId && canReply) {
      checkRound(request, row);
      requireOpenCorrections(row);
      await deleteAnswerFile(request, id, fileId);
      sendJson(response, 200, { ok: true });
      return true;
    }
    if (method === "GET" && fileKind === "retest-files") {
      const attachment = db().prepare(`SELECT * FROM shared_report_answer_files WHERE publication_id=? AND id=?
        AND retest_round IS NOT NULL AND deleted_at IS NULL`).get(id, fileId);
      await fileResponse(response, attachment && { name: attachment.name, size: attachment.size,
        bucketId: attachment.bucket_id, key: attachment.object_key });
      return true;
    }
    if (method === "GET" && fileId) {
      const attachment = fileKind === "answer-files" ? answerFile(id, fileId) : undefined;
      const attachmentPoint = attachment && db().prepare(`SELECT active FROM shared_report_points
        WHERE publication_id=? AND answer_section_id=? AND answer_row_id=?`).get(id, attachment.section_id, attachment.row_id);
      const file = fileKind === "answer-files"
        ? attachment && (attachmentPoint?.active || canReply) && (!attachment.deleted_at || canReply && attachment.history_retained)
          && { name: attachment.name, size: attachment.size, bucketId: attachment.bucket_id, key: attachment.object_key }
        : JSON.parse(row.manifest_json).find((item) => item.id === fileId);
      if (fileKind === "files" && file && !row.ready_at && !verifiedFiles(id, [file]).has(fileId)) fail(404, "Вложение ещё не опубликовано");
      await fileResponse(response, file);
      return true;
    }
    if (method === "GET" && !action) {
      const account = await workflowAccount(request, row);
      const fresh = publication(id);
      if (fresh.revoked_at) fail(404, "Публикация недоступна");
      if (fresh.round_no !== row.round_no || fresh.published_update_at !== row.published_update_at || fresh.workflow_revision !== row.workflow_revision ||
          fresh.retest_handoff !== row.retest_handoff || fresh.corrections_closed_at !== row.corrections_closed_at ||
          fresh.retest_finished_at !== row.retest_finished_at || fresh.retest_started_at !== row.retest_started_at)
        fail(409, "Этап отчёта изменился. Обновите страницу.");
      const manifest = JSON.parse(row.manifest_json);
      const verified = row.ready_at ? null : verifiedFiles(id, manifest);
      const files = manifest.map(({ id, name, type, size }) => ({ id, name, type, size, ...(verified && !verified.has(id) && { pending: true }) }));
      const { answers, answerFiles, rawAnswers } = publicationAnswers(id);
      const snapshot = pointHistory.decorate(id, JSON.parse(row.snapshot_json));
      const edition = pointHistory.edition(id);
      const workflow = workflowState(row, account, canReply, snapshot.sections, edition);
      const { configured, enabled } = publicationSettings.get();
      sendJson(response, 200, { ok: true, report: { ...snapshot, id, edition, createdAt: row.published_at || row.ready_at,
        files, canReply: canReply && !row.corrections_closed_at, answers, answerFiles, ...(workflow && { workflow }), ...(canReply && { pointStates: rawAnswers.map(answer => pointHistory.describeAnswer(answer, true, false)),
          archivedPointCount: pointHistory.archivedCount(id), canRestorePoints: owner && !row.corrections_closed_at, publicationVersionId: pointHistory.latest(id) }),
        ...(configured && !enabled && { uploadsPaused: true }) } });
      return true;
    }
    fail(403, "Ссылка не разрешает это действие");
  };
}

module.exports = { reportToken, initializeSharing, createReportSharing, createPublicationSettings, createAuthorInvite, revokeAuthorAccess };
