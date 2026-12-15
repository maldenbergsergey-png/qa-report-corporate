/* Shared publication planning. A filename alone never proves file identity. */
(function (root) {
  "use strict";
  function issueIdentity(value) {
    try {
      const url = new URL(value); const match = url.pathname.match(/^(.*?)\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?$/i);
      if (!match || !["http:","https:"].includes(url.protocol) || url.username || url.password) return "";
      return `${url.origin}${match[1]}/browse/${match[2].toUpperCase()}`;
    } catch { return ""; }
  }
  function sourceUrl(value, issueUrl) {
    try { const url = new URL(value, issueUrl); return value && url.origin === new URL(issueUrl).origin && !url.username && !url.password && ["http:","https:"].includes(url.protocol) ? url.href : ""; } catch { return ""; }
  }
  function attachmentKind(node) {
    if (node.matches("img, .cell-image, .jira-image-placeholder")) return "image";
    const href = node.getAttribute("href") || "";
    let url;
    try { url = new URL(href, "https://attachment.invalid"); } catch {}
    const jiraLink = node.tagName === "A" && /\/(?:secure\/attachment\/|rest\/api\/(?:2|3)\/attachment\/(?:content|thumbnail)\/)/i.test(url?.pathname || "");
    if (!jiraLink && !node.matches('.cell-file, .jira-file-placeholder, .jira-attachment-reference, video, audio, a[download], a[data-attachment-id], a[data-jira-id], a[data-jira-name], a[data-file-name], a[href^="data:"], a[href^="blob:"]')) return null;
    const data = node.dataset;
    const mime = data.mimeType || (data.dataUrl || href).match(/^data:([^;,]+)/i)?.[1] || "";
    if (/^image\//i.test(mime) || data.jiraKind === "image") return "image";
    if (mime && !/^application\/octet-stream$/i.test(mime)) return "file";
    let name = data.fileName || data.jiraName || node.getAttribute("download") || url?.pathname || "";
    try { name = decodeURIComponent(name); } catch {}
    if (/\.(?:png|apng|jpe?g|gif|webp|svg|bmp|ico|tiff?|avif|heic|heif)(?:[?#].*)?$/i.test(name)
      || /\.(?:png|apng|jpe?g|gif|webp|svg|bmp|ico|tiff?|avif|heic|heif)$/i.test(node.textContent.trim())) return "image";
    return "file";
  }
  function read(node) {
    const dataUrl = node.tagName === "IMG" ? node.getAttribute("src") || "" : node.dataset.dataUrl || "";
    return { attachmentId:node.dataset.attachmentId, name:node.dataset.fileName || node.dataset.jiraName || node.getAttribute("alt") || "file",
      external: /^https?:/i.test(dataUrl),
      type:node.dataset.mimeType || "application/octet-stream", dataUrl:dataUrl.startsWith("data:") ? dataUrl : "",
      source:{ issueUrl:issueIdentity(node.dataset.jiraSourceIssue), id:node.dataset.jiraId || "", name:node.dataset.jiraName || "", url:node.dataset.jiraUrl || "", hash:node.dataset.jiraSourceHash || "", kind:attachmentKind(node) || "file" } };
  }
  const key = asset => JSON.stringify([asset.attachmentId,asset.dataUrl,asset.source.issueUrl,asset.source.id]);
  function collect(value) {
    const assets = new Map();
    const htmls = [value.intro, ...(value.sections || []).flatMap(section => (section.rows || []).flatMap(row => Object.values(row.cells || {})))];
    for (const html of htmls) {
      const template = document.createElement("template"); template.innerHTML = html || "";
      for (const node of template.content.querySelectorAll("img[data-attachment-id], .cell-file[data-attachment-id]")) {
        const asset = read(node);
        if (!asset.external && (asset.dataUrl || asset.source.id || node.classList.contains("jira-attachment-reference"))) assets.set(key(asset), asset);
      }
    }
    return [...assets.values()];
  }
  async function digest(dataUrl) {
    const match = String(dataUrl).match(/^data:([^;,]+);base64,([a-z0-9+/=]*)$/i);
    if (!match) throw new Error("Некорректные локальные данные файла");
    let bytes;
    if (typeof Uint8Array.fromBase64 === "function") bytes = Uint8Array.fromBase64(match[2]);
    else { const raw = atob(match[2]); bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); }
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(n=>n.toString(16).padStart(2,"0")).join("");
    return {hash, dataBase64:match[2], type:match[1], size:bytes.length};
  }
  function uniqueName(original, names) {
    const name = String(original || "file").replace(/[\r\n\u0000/\\]/g,"_");
    if (![...names].some(value=>value.toLowerCase()===name.toLowerCase())) { names.add(name); return name; }
    const dot=name.lastIndexOf("."); const stem=dot>0?name.slice(0,dot):name, ext=dot>0?name.slice(dot):"";
    let n=2; while([...names].some(value=>value.toLowerCase()===`${stem} (${n})${ext}`.toLowerCase())) n++;
    const chosen=`${stem} (${n})${ext}`; names.add(chosen);return chosen;
  }
  function normalizeLinks(values) {
    if (!Array.isArray(values)) return [];
    return values.filter(value => value && typeof value.attachmentId === "string" && value.attachmentId
      && ["string", "number"].includes(typeof value.id) && String(value.id) && issueIdentity(value.issueUrl)
      && (value.hash === "" || /^[a-f0-9]{64}$/.test(value.hash || "")))
      .map(value => ({ attachmentId: value.attachmentId, id: String(value.id), issueUrl: issueIdentity(value.issueUrl),
        hash: value.hash, ...(value.exactUrl === true && { exactUrl: true }), filename: String(value.filename || ""), content: sourceUrl(value.content, value.issueUrl) }));
  }
  function remember(value, changes) {
    const entries = new Map();
    for (const link of [...normalizeLinks(value.jiraAttachmentLinks), ...normalizeLinks(changes)]) {
      entries.set(JSON.stringify([link.attachmentId, link.issueUrl, link.hash]), link);
    }
    // Metadata only: no file bytes, credentials or remote requests.
    value.jiraAttachmentLinks = [...entries.values()].slice(-10000);
  }
  async function plan(assets, { issueUrl, attachments, loadSource, signal, links = [], stopOnUnlinked = false }) {
    const target = issueIdentity(issueUrl); if (!target) throw new Error("Некорректная задача для публикации");
    if (!Array.isArray(attachments)) throw new Error("Не удалось проверить вложения Jira");
    const remote = new Map(attachments.map(file=>[String(file.id),file]));
    const names = new Set(attachments.map(file=>file.filename)); const nameCounts = new Map();
    attachments.forEach(file=>nameCounts.set(file.filename,(nameCounts.get(file.filename)||0)+1));
    const reused = new Map(), uploads = new Map(), downloads = new Map(), hashes = new Map();
    const getDigest = data => { if (!hashes.has(data)) hashes.set(data,digest(data)); return hashes.get(data); };
    const confirmedLinks = normalizeLinks(links).filter(link => link.issueUrl === target);
    const fitsSize = (file, bytes) => !bytes || file.size == null || !Number.isSafeInteger(Number(file.size)) || Number(file.size) === bytes.size;
    const localSources = new Map();
    for (const asset of assets) if (asset.dataUrl && asset.source.issueUrl && asset.source.id) {
      const bytes = await getDigest(asset.dataUrl);
      if (bytes.hash === asset.source.hash) localSources.set(`${asset.source.issueUrl}#${asset.source.id}`, asset.dataUrl);
    }
    for (const asset of assets) {
      signal?.throwIfAborted?.();
      const original = { key:key(asset), attachmentId:asset.attachmentId };
      let bytes = asset.dataUrl ? await getDigest(asset.dataUrl) : null;
      signal?.throwIfAborted?.();
      const current = asset.source.issueUrl === target ? remote.get(asset.source.id) : null;
      const unchanged = !bytes || (asset.source.hash && asset.source.hash === bytes.hash);
      const use = (file, hash = bytes?.hash || asset.source.hash) => {
        const exactUrl = nameCounts.get(file.filename) > 1;
        if (exactUrl && !sourceUrl(file.content, target)) {
          throw new Error(`В задаче несколько вложений с именем «${file.filename}». Не удалось получить точную ссылку на нужное вложение. Замените его в отчёте файлом с другим именем.`);
        }
        if (!reused.has(String(file.id))) reused.set(String(file.id),{...file, originals:[], hash, issueUrl:target, exactUrl});
        reused.get(String(file.id)).hash ||= hash;
        reused.get(String(file.id)).originals.push(original);
      };
      if (current && unchanged) { use(current); continue; }
      const remembered = confirmedLinks.find(link => link.attachmentId === asset.attachmentId
        && (bytes ? link.hash === bytes.hash : (!asset.source.issueUrl || asset.source.issueUrl === target) && (!asset.source.id || asset.source.id === link.id)));
      const rememberedFile = remembered && remote.get(remembered.id);
      if (rememberedFile && fitsSize(rememberedFile, bytes)) { use(rememberedFile, remembered.hash); continue; }
      // Previous versions stored ID/name/URL without an issue or local hash.
      // The saved ID must still belong to this task; a name is never sufficient.
      const legacy = remote.get(asset.source.id);
      const savedUrl = sourceUrl(asset.source.url, target);
      const sameLegacyTarget = asset.source.issueUrl === target || (!asset.source.issueUrl && savedUrl
        && savedUrl === sourceUrl(legacy?.content, target));
      if (legacy && (!bytes || !asset.source.hash || asset.source.hash === bytes.hash) && sameLegacyTarget && fitsSize(legacy, bytes)) { use(legacy); continue; }
      const filename = asset.source.name || asset.name;
      const nameConflict = nameCounts.has(filename);
      if (stopOnUnlinked && !asset.source.issueUrl && !remembered && (asset.source.id || nameConflict)
        && !confirmedLinks.some(link => link.attachmentId !== asset.attachmentId && link.filename === filename)) {
        if (nameConflict) {
          throw new Error(`В задаче уже есть файл «${filename}». Не удалось подтвердить его связь с вложением в отчёте. Замените вложение файлом с другим именем или восстановите прежнее вложение импортом из связанного комментария.`);
        }
        throw new Error(`Не удалось подтвердить связь вложения «${asset.name}» с файлом в задаче. Замените вложение локальным файлом или восстановите его импортом из связанного комментария.`);
      }
      if (!bytes) {
        if (!asset.source.issueUrl || !asset.source.id) throw new Error(`Не удалось определить исходное вложение «${asset.name}». Импортируйте его из Jira ещё раз`);
        const sourceKey=`${asset.source.issueUrl}#${asset.source.id}`;
        if (!downloads.has(sourceKey)) downloads.set(sourceKey,localSources.has(sourceKey) ? Promise.resolve(localSources.get(sourceKey)) : loadSource(asset.source));
        let data;
        try { data=await downloads.get(sourceKey); }
        catch(error) { if (error?.name === "AbortError") throw error; throw new Error(`Не удалось получить «${asset.name}» из исходной Jira: ${error.message}`); }
        bytes=await getDigest(data);
      }
      // Identical content with the same original name is uploaded once per publication.
      const uploadKey=JSON.stringify([asset.name,bytes.hash]);
      if (!uploads.has(uploadKey)) uploads.set(uploadKey,{attachmentId:crypto.randomUUID(),name:uniqueName(asset.name,names),type:bytes.type,dataBase64:bytes.dataBase64,hash:bytes.hash,issueUrl:target,originals:[]});
      uploads.get(uploadKey).originals.push(original);
    }
    return {reused:[...reused.values()],uploads:[...uploads.values()]};
  }
  function bindings(entries) {
    return entries.flatMap(entry=>(entry.originals || []).map(original=>({...entry,key:original.key,attachmentId:original.attachmentId,originals:undefined})));
  }
  function applyRoot(container, changes) {
    const byKey = new Map(changes.map(change=>[change.key,change]));
      for (const node of container.querySelectorAll("img[data-attachment-id], .cell-file[data-attachment-id]")) {
        const change=byKey.get(key(read(node)));if(!change)continue;
        node.dataset.jiraId=String(change.id);node.dataset.jiraName=change.filename;
        node.dataset.jiraUrl=sourceUrl(change.content,change.issueUrl);
        node.dataset.jiraSourceIssue=issueIdentity(change.issueUrl);node.dataset.jiraSourceHash=change.hash || "";
        if(change.exactUrl) node.dataset.jiraExactUrl="true";else delete node.dataset.jiraExactUrl;
      }
  }
  function apply(value, changes) {
    const html = content => {
      const template=document.createElement("template");template.innerHTML=content || "";
      applyRoot(template.content, changes);
      return template.innerHTML;
    };
    remember(value, changes);
    value.intro=html(value.intro);
    for(const section of value.sections || [])for(const row of section.rows || [])for(const column of Object.keys(row.cells || {}))row.cells[column]=html(row.cells[column]);
  }
  // Remark editors deliberately strip Jira attributes. Reapply the confirmed
  // links only to the ephemeral export, never to the original rich text.
  function applyPublicationLinks(section, source) {
    const target = issueIdentity(source.issueUrl);
    const links = new Map(normalizeLinks(source.jiraAttachmentLinks)
      .filter(link => link.issueUrl === target).map(link => [link.attachmentId, link]));
    if (!links.size) return;
    const value = { sections: [section] };
    const changes = collect(value).flatMap(asset => {
      const link = links.get(asset.attachmentId);
      return link ? [{ ...link, key: key(asset) }] : [];
    });
    if (changes.length) apply(value, changes);
  }
  root.QaReportJiraReuse={applyPublicationLinks,issueIdentity,sourceUrl,attachmentKind,collect,digest,uniqueName,normalizeLinks,remember,plan,bindings,apply,applyRoot};
})(typeof window === "undefined" ? globalThis : window);
