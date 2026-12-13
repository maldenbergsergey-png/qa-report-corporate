(function (root) {
  "use strict";

  function isStandalone() {
    return root.matchMedia("(display-mode: standalone)").matches || root.navigator.standalone === true;
  }

  function appUrl(href) {
    try {
      const url = new URL(href, root.location.href);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
      return url.origin === root.location.origin ? url : null;
    } catch { return null; }
  }

  function isReportLink(href) {
    const url = appUrl(href);
    return Boolean(url && /^\/(?:report\/[a-f0-9]{7,8}|cloud-report\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|shared-report\/[a-f0-9]{32})$/i.test(url.pathname));
  }

  function openPage(href) {
    const url = appUrl(href);
    if (!url) return;
    if (!isStandalone()) {
      // Create the tab before following the link so Chrome keeps it in the browser.
      const tab = root.open("about:blank", "_blank");
      if (tab) {
        tab.opener = null;
        const link = tab.document.createElement("a");
        link.href = url.href;
        link.rel = "noreferrer";
        link.click();
        return;
      }
    }
    root.location.assign(url.href);
  }

  function isPlainClick(event) {
    return !event.defaultPrevented && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  }

  function followLink(event, link = event.currentTarget) {
    if (!isPlainClick(event) || !link.hasAttribute("href")) return;
    event.preventDefault();
    openPage(link.href);
  }

  // Links in rendered report content still use native navigation for external URLs and downloads.
  document.addEventListener("click", event => {
    const link = event.target.closest?.('a[target="_blank"][href]:not([download])');
    if (link && isReportLink(link.href)) followLink(event, link);
  });

  root.QaReportNavigation = { isReportLink, openPage, followLink };
})(window);
