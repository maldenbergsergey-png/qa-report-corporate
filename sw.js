// Corporate navigation ALWAYS reaches the server's existing session gate.
// No editor HTML, user data, login responses or API results are cached.
const CACHE_NAME = 'qa-report-corporate-assets-v398';
const SHELL = [
  "/popup-motion.css?v=1",
  "/remarks.css?v=23", "/remarks.js?v=7", "/remarks-ui.js?v=18",
  "/share-exclusions.js?v=4", "/share-exclusions.css?v=5",
  "/checklist-tags.js?v=17", "/checklist-tags.css?v=23",
  "/history-controls.js?v=4", "/history-controls.css?v=6",
  "/task-context.js?v=1", "/task-context-ui.js?v=8", "/task-context.css?v=14",
  "/personal-mcp-settings.js?v=5",
  "/project-mcp-settings.js?v=5",
  "/corporate-profile.js?v=1",
  "/dialog-controls.css?v=3", "/ui-radius.css?v=1", "/ui-kit.css?v=18", "/ui-select.js?v=4", "/mcp-settings.css?v=7", "/mcp-settings.js?v=6", "/shared-mcp-setup.js?v=11",
  "/personal-cloud-client.js?v=3",
  "/shared-table-layout.js?v=10", "/shared-comment-editor.js?v=7", "/retest.js?v=13", "/retest-timeline.css?v=2",
  "/status-palette.css?v=2",
  "/jira-upload-client.js?v=1",
  "/usage.js?v=2",
  "/bug-report.js?v=7", "/bug-rich-editor.js?v=9", "/bug-report-ui.js?v=41", "/tracker-links.js?v=6", "/bug-attachment-analysis.js?v=2",
  "/vendor/jszip/jszip.min.js", "/vendor/pdfjs/pdf.min.mjs", "/vendor/pdfjs/pdf.worker.min.mjs",
  "/bug-wizard.css?v=29",
  "/jira-publication.js?v=9",
  "/dictation-input.js?v=5",
  "/bug-voice-input.js?v=5",
  "/draft-storage-worker.js?v=5",
  "/history-content.js?v=3",
  "/report-text-format.js?v=1",
  "/report-file.js?v=19",
  "/file-preview.js?v=4",
  "/import-options.js?v=8", "/import-wizard.js?v=9",
  "/attachment-limits.js?v=1",
  "/jira-attachment-reuse.js?v=7",
  "/attachment-import.js?v=6", "/local-import-client.js?v=15",
  "/checklist-table.js?v=4",
  "/icons/icon-192.png?v=2", "/icons/icon-512.png?v=2",
  "/icons/brand-light.png?v=2", "/icons/brand-dark.png",
  '/report-view.css?v=25', '/report-navigation.js?v=1', '/report-view.js?v=37', '/styles.css?v=231', '/app.js?v=280', '/pwa.js?v=7',
  '/jira-markup-import.js?v=15', '/checklist-selection.js?v=7',
  '/checklist-numbering.js?v=4', '/release-notes.js?v=295',
  '/favicon.svg?v=2', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png',
];
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Reject redirects to login: they must never become cached JavaScript.
    const responses = await Promise.all(SHELL.map(async url => {
      const response = await fetch(new Request(url, { cache: 'reload', credentials: 'same-origin', redirect: 'error' }));
      if (!response.ok) throw new Error('Incomplete application update');
      return [url, response];
    }));
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(responses.map(([url, response]) => cache.put(url, response)));
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('qa-report-corporate-assets-') && name !== CACHE_NAME) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => new Response(
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>QA Report — требуется подключение</title><body><h1>Не удалось подключиться к серверу</h1><p>Для открытия корпоративного редактора необходимо проверить вход. Локальные данные не удалены.</p><p>Восстановите подключение и обновите страницу.</p><a href="/">Попробовать снова</a></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'" } }
    )));
    return;
  }
  // Even cached code is served only after the original server authorizes it.
  const key = url.pathname + url.search;
  if (!SHELL.includes(key)) return;
  event.respondWith((async () => {
    const response = await fetch(event.request);
    if (!response.ok || response.redirected) return response;
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(key) || response;
  })());
});
self.addEventListener('message', event => {
  if (event.data?.type !== 'APPLY_UPDATE' || !event.ports[0]) return;
  event.waitUntil((async () => {
    event.ports[0].postMessage({ ok: true });
    await self.skipWaiting();
  })());
});
