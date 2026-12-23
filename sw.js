// Corporate navigation ALWAYS reaches the server's existing session gate.
// No editor HTML, user data, login responses or API results are cached.
const CACHE_NAME = 'qa-report-corporate-assets-v402';
const SHELL = [
  "/popup-motion.css?v=1",
  "/remarks.css?v=23", "/remarks.js?v=7", "/remarks-ui.js?v=18",
  "/share-exclusions.js?v=4", "/share-exclusions.css?v=5",
  "/checklist-tags.js?v=17", "/checklist-tags.css?v=23",
  "/history-controls.js?v=4", "/history-controls.css?v=6",
  "/task-context.js?v=1", "/task-context-ui.js?v=8", "/task-context.css?v=14",
  "/personal-mcp-settings.js?v=6",
  "/project-mcp-settings.js?v=6",
  "/corporate-profile.js?v=1",
  "/dialog-controls.css?v=3", "/ui-radius.css?v=1", "/ui-kit.css?v=18", "/ui-select.js?v=4", "/mcp-settings.css?v=7", "/mcp-settings.js?v=6", "/shared-mcp-setup.js?v=11",
  "/personal-cloud-client.js?v=4",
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
  "/attachment-import.js?v=6", "/local-import-client.js?v=16",
  "/checklist-table.js?v=4",
  "/icons/icon-192.png?v=2", "/icons/icon-512.png?v=2",
  "/icons/brand-light.png?v=2", "/icons/brand-dark.png",
  '/report-view.css?v=25', '/report-navigation.js?v=1', '/report-view.js?v=37', '/styles.css?v=231', '/app.js?v=282', '/pwa.js?v=7',
  '/jira-markup-import.js?v=15', '/checklist-selection.js?v=7',
  '/checklist-numbering.js?v=4', '/release-notes.js?v=299',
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
    event.respondWith(fetch(event.request).catch(offlineResponse));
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

// This page has to render before login, without fetching or exposing cached assets.
// Keep the markup static. tests/pwa.test.js verifies the two inline CSP hashes.
function offlineResponse() {
  return new Response(OFFLINE_PAGE, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; " +
        "style-src 'sha256-mVF4qh1YS4qfOu+VPcnRvQEtWmxX/ohrqI0sBw1Ojx8='; script-src 'sha256-hr7HSgiWeCGW0Qc4Fl+CRT1O5SmTXhuQVt4Q4c+3jSk='",
    },
  });
}

const OFFLINE_PAGE = `<!doctype html>
<html lang="ru" data-theme="graphite">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Нет связи с сервером — QA Report</title>
<script>
  try {
    const sharedTheme = location.pathname.startsWith('/shared-report/') && localStorage.getItem('qa-report-shared-theme');
    const theme = [sharedTheme, localStorage.getItem('qa-report-theme')]
      .find(value => ['light', 'graphite', 'dark'].includes(value));
    if (theme) document.documentElement.dataset.theme = theme;
  } catch {
    // Keep the application default when storage is unavailable.
  }
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelector('button').addEventListener('click', () => location.reload());
  });
</script>
<style>
* {box-sizing:border-box}
:root {
  color-scheme:light;
  --canvas:#f4f6fa; --surface:white; --line:#e2e7f0; --ink:#142948; --text:#52647f;
  --button:#0c66e4; --hover:#0055cc; --label:#fff;
  --shadow:0 16px 42px -15px #172b4d24,0 3px 9px -5px #14294814;
  --glow:#e5efff; --dots:#94bafa; --page-base:#e4efff; --page-top:white;
}
:root[data-theme="graphite"], :root[data-theme="dark"] {
  color-scheme:dark;
  --canvas:#17191d; --surface:#20242a; --line:#343940; --ink:#f5f8ff; --text:#b5bfcd;
  --button:#ff6363; --hover:#ff8080; --label:#17191d;
  --shadow:0 16px 42px -15px #05080c8c,0 3px 9px -5px #070a0e66;
  --glow:#364461; --dots:#57739f; --page-base:#abc9fc; --page-top:#f7fbff;
}
:root[data-theme="dark"] {
  --canvas:#111827; --surface:#1d2635; --line:#38485f; --ink:#e6edf7; --text:#b5c3d5;
  --button:#579dff; --hover:#85b8ff; --label:#111827;
}
body {
  margin:0; min-height:100vh; min-height:100svh; display:grid; place-items:center;
  padding:24px 16px; background:var(--canvas); color:var(--ink);
  font:16px/1.5 Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}
main {width:min(100%,484px);text-align:center;padding-bottom:5vh}
header {display:flex;align-items:center;justify-content:center;gap:7px;
  margin-bottom:24px;font-size:23px;letter-spacing:-.04em;font-weight:750}
.logo {width:60px;height:38px;color:var(--ink)}
[data-theme="light"] .logo {color:#002653}
section {border:1px solid var(--line);border-radius:23px;box-shadow:var(--shadow);
  padding:36px 24px 42px;background:var(--surface)}
.art {display:block; width:212px;max-width:100%;height:auto;margin:0 auto 19px}
h1 {font-size:clamp(22px,5.8vw,30px);line-height:1.2;letter-spacing:-.035em;font-weight:740;margin:0}
p {color:var(--text);margin:13px auto 26px;max-width:330px;font-size:17px;line-height:1.5;text-wrap:balance}
button {
  display:inline-flex;align-items:center;justify-content:center;gap:9px;
  min-height:48px;padding:10px 23px;font:inherit;font-weight:600;
  border:0;border-radius:11px;cursor:pointer;background:var(--button);color:var(--label);
  transition:transform 140ms cubic-bezier(.2,.8,.2,1)
}
button:focus-visible {outline:3px solid var(--button);outline-offset:4px}
@media(hover:hover) and (pointer:fine){button:hover {background:var(--hover)}}
@media(prefers-reduced-motion:no-preference){button:active:not(:focus-visible){transform:scale(.97)}}
@media(max-width:470px){
  section {padding:29px 16px 33px;border-radius:20px}
  header {margin-bottom:17px;font-size:21px}
  .art {width:184px;margin-bottom:16px}
  p {font-size:16px;margin:12px auto 23px}
}
@media(max-height:565px){main{padding-bottom:0}header{margin-bottom:12px}.art{width:142px}section{padding-block:18px}}
</style>
</head>
<body>
<main>
  <header>
    <svg class="logo" role="img" aria-label="QA" viewBox="0 0 60 38" fill="none">
      <path fill="currentColor" d="M28 13 37 2.8C40 .6 45 1 47 5l12 25q1 3-2 3h-3q-2 0-3-2L42 12q-.9-2-2-.3L30 26Z"/>
      <ellipse cx="17.6" cy="18.5" rx="13.1" ry="12.6" stroke="currentColor" stroke-width="6.4"/>
      <path fill="currentColor" d="m21 30 5-5 9 10q1 2-1 2h-4q-2 0-3-1Z"/>
      <g stroke="#009aff" stroke-linecap="round">
        <path stroke-width="4.4" d="m13 18.6 3.3 3.4 6.6-6.5"/>
        <path stroke-width="3.8" d="M37.5 24h7m-8 5h9"/>
      </g>
    </svg>Report
  </header>
  <section>
    <svg class="art" aria-hidden="true" viewBox="0 0 212 146" fill="none" stroke-linejoin="round" stroke-linecap="round">
      <defs>
        <linearGradient id="paper" x1=".26" y1="0" x2=".72" y2="1">
          <stop stop-color="var(--page-top)"/><stop offset="1" stop-color="var(--page-base)"/>
        </linearGradient>
        <linearGradient id="back" x1="0" y1="0" x2=".9" y2="1">
          <stop stop-color="#a8cfff"/><stop offset="1" stop-color="#4585e9"/>
        </linearGradient>
        <linearGradient id="red" x1="0" x2=".75" y1="0" y2="1">
          <stop stop-color="#ff826f"/><stop offset="1" stop-color="#e53846"/>
        </linearGradient>
        <radialGradient id="shadow"><stop stop-color="#174b9c" stop-opacity=".16"/><stop offset="1" stop-color="#174b9c" stop-opacity="0"/></radialGradient>
      </defs>
      <circle cx="105" cy="71" r="65" fill="var(--glow)"/>
      <ellipse cx="105" cy="137" rx="68" ry="8" fill="url(#shadow)"/>
      <g stroke="var(--dots)" stroke-width="2.4">
        <path d="M32 42h10m-5-5v10m131-22h7m-3.5-3.5v7M19 92h6m-3-3v6m161-20h8m-4-4v8"/>
        <circle cx="156" cy="10" r="1"/><circle cx="44" cy="114" r="1.6"/><circle cx="179" cy="53" r="1.4"/>
      </g>
      <g transform="rotate(9 106 70)">
        <rect x="73" y="21" width="73" height="97" rx="11" fill="url(#back)" stroke="#5c99f0" stroke-width="1.5"/>
      </g>
      <g transform="rotate(-8 100 70)">
        <path d="M62 29a11 11 0 0 1 11-11h42l23 23v64a11 11 0 0 1-11 11H73a11 11 0 0 1-11-11Z" fill="url(#paper)" stroke="#5593ec" stroke-width="2"/>
        <path d="M115 18v15a8 8 0 0 0 8 8h15Z" fill="#bfdaff" stroke="#5593ec" stroke-width="2"/>
        <path d="M77 38h22" stroke="#397fe3" stroke-width="5"/>
        <path d="m76 58 4 4 7-8m-11 22 4 4 7-8" stroke="#2776e7" stroke-width="3.6"/>
        <path d="M96 59h26M96 77h26M96 95h13" stroke="#89b6f5" stroke-width="4.5"/>
        <rect x="77" y="90" width="9" height="9" rx="2.5" stroke="#89b6f5" stroke-width="2.5"/>
      </g>
      <circle cx="140" cy="102" r="28" fill="url(#red)" stroke="var(--surface)" stroke-width="4"/>
      <g transform="translate(124 86) scale(1.3333)" stroke="white" stroke-width="2">
        <path d="m2 2 20 20M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.1-2.75M2 9.5a15 15 0 0 1 4.3-2.8M10.5 5.2A15 15 0 0 1 22 9.5m-6.4 1.1A10 10 0 0 1 19 13"/>
        <circle cx="12" cy="20" r="1.35" fill="white" stroke="none"/>
      </g>
    </svg>
    <h1>Нет связи с сервером</h1>
    <p>Проверьте корпоративный VPN<br>и&nbsp;подключение к&nbsp;интернету.</p>
    <button type="button">
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 3v6h-6M21 9l-2.65-3.05A8.8 8.8 0 1 0 20.6 15"/>
      </svg>Попробовать снова
    </button>
  </section>
</main>
</body>
</html>`;
