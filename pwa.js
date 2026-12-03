(() => {
  const button = document.getElementById("installAppButton");
  let installPrompt;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
    button.hidden = false;
  });
  button.addEventListener("click", async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    button.hidden = true;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch (error) {
      console.warn("Не удалось открыть установку QA Report", error);
    }
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    button.hidden = true;
  });
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch((error) => {
      console.warn("Не удалось подготовить QA Report к автономной работе", error);
    });
  }
})();

(() => {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const button = document.getElementById('updateAppButton');
  const label = document.getElementById('updateAppLabel');
  const announcement = document.getElementById('updateAppAnnouncement');
  const container = document.getElementById('updateAppContainer');
  const backgroundDelay = 60_000;
  let pageController = navigator.serviceWorker.controller;
  let registration;
  let applying = false;
  let lastCheck = 0;
  let hiddenSince = document.visibilityState === 'hidden' ? Date.now() : null;
  let autoTimer;
  const hasUpdate = () => {
    const controller = navigator.serviceWorker.controller;
    return Boolean(controller && (registration?.waiting || (pageController && pageController !== controller)));
  };
  const scheduleAutomaticUpdate = (retryDelay = 0) => {
    clearTimeout(autoTimer);
    if (applying || hiddenSince === null || !hasUpdate() || navigator.onLine === false) return;
    const delay = Math.max(retryDelay, backgroundDelay - (Date.now() - hiddenSince));
    autoTimer = setTimeout(() => void applyUpdate(true), delay);
  };
  const reveal = () => {
    if (!hasUpdate()) return;
    if (container.hidden) announcement.textContent = 'Доступна новая версия QA Report. Можно обновиться сейчас или позже.';
    button.hidden = false;
    container.hidden = false;
    scheduleAutomaticUpdate();
  };
  const check = () => {
    if (applying || !registration || navigator.onLine === false || Date.now() - lastCheck < 60_000) return;
    lastCheck = Date.now();
    registration.update().then(reveal).catch(() => {});
  };
  navigator.serviceWorker.ready.then(reg => {
    registration = reg;
    reveal();
    const observe = () => {
      const installing = reg.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed') {
          reveal();
          // The registration's waiting reference can settle after statechange.
          setTimeout(reveal, 0);
        }
      });
    };
    reg.addEventListener('updatefound', observe);
    observe();
    // register() already checks at startup; avoid overlapping update jobs.
    lastCheck = Date.now();
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // First installation does not require a reload. A later activation in
    // another tab leaves this page running its own build until it's safe.
    pageController ||= navigator.serviceWorker.controller;
    reveal();
  });
  window.addEventListener('online', () => { scheduleAutomaticUpdate(); check(); });
  document.addEventListener('visibilitychange', () => {
    hiddenSince = document.visibilityState === 'hidden' ? Date.now() : null;
    scheduleAutomaticUpdate();
    check();
  });
  setInterval(check, 15 * 60 * 1000);

  const waitForInstallation = worker => new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      worker.removeEventListener('statechange', changed);
    };
    const changed = () => {
      if (worker.state === 'installed' || worker.state === 'activated') {
        cleanup(); resolve();
      } else if (worker.state === 'redundant') {
        cleanup(); reject(new Error('Не удалось загрузить последнюю версию. Проверьте подключение и попробуйте снова.'));
      }
    };
    const timer = setTimeout(() => {
      cleanup(); reject(new Error('Загрузка обновления заняла слишком много времени. Попробуйте снова.'));
    }, 60000);
    worker.addEventListener('statechange', changed);
    changed();
  });
  const activate = worker => new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const cleanup = () => {
      clearTimeout(timer);
      channel.port1.close();
      navigator.serviceWorker.removeEventListener('controllerchange', changed);
      worker.removeEventListener('statechange', changed);
    };
    const changed = () => {
      if (navigator.serviceWorker.controller === worker && worker.state === 'activated') {
        cleanup(); resolve();
      } else if (worker.state === 'redundant') {
        cleanup(); reject(new Error('Не удалось завершить обновление. Попробуйте снова.'));
      }
    };
    const timer = setTimeout(() => {
      cleanup(); reject(new Error('Не удалось завершить обновление. Попробуйте снова.'));
    }, 15000);
    navigator.serviceWorker.addEventListener('controllerchange', changed);
    worker.addEventListener('statechange', changed);
    channel.port1.onmessage = ({ data }) => {
      if (!data.ok) { cleanup(); reject(new Error(data.message)); }
    };
    if (worker.state === 'installed') worker.postMessage({ type: 'APPLY_UPDATE' }, [channel.port2]);
    changed();
  });

  async function latestWorker() {
    // Replace an older waiting build with the latest complete server build.
    try {
      await registration.update();
    } catch {
      throw new Error('Не удалось проверить последнюю версию. Проверьте подключение и попробуйте снова.');
    }
    if (registration.installing) await waitForInstallation(registration.installing);
    // Let the registration publish its waiting/active reference after statechange.
    await new Promise(resolve => setTimeout(resolve, 0));
    const worker = registration.waiting || registration.active;
    if (!worker) throw new Error('Не удалось подготовить обновление. Попробуйте снова.');
    return worker;
  }

  async function applyUpdate(automatic) {
    if (applying || !registration) return;
    const idleSince = hiddenSince;
    const safeInBackground = () => idleSince !== null && idleSince === hiddenSince &&
      document.visibilityState === 'hidden' && Date.now() - idleSince >= backgroundDelay &&
      navigator.onLine !== false && window.canAutoApplyPwaUpdate?.();
    if (automatic && (!hasUpdate() || !safeInBackground())) {
      scheduleAutomaticUpdate(backgroundDelay);
      return;
    }
    applying = true;
    let reloading = false;
    clearTimeout(autoTimer);
    const shell = document.querySelector('.app-shell');
    const wasInert = shell.inert;
    if (!automatic) {
      button.disabled = true;
      label.textContent = 'Обновляем…';
      shell.inert = true;
    }
    try {
      if (!window.preparePwaUpdate) throw new Error('Редактор ещё загружается. Попробуйте снова.');
      let worker, stillSaved;
      if (automatic) {
        worker = await latestWorker();
        if (!safeInBackground() || !hasUpdate()) return;
        if (window.canReloadPwaPage && !await window.canReloadPwaPage()) return;
        if (!safeInBackground()) return;
        stillSaved = await window.preparePwaUpdate();
        if (!safeInBackground() || !stillSaved()) return;
      } else {
        await window.preparePwaUpdate();
        worker = await latestWorker();
      }
      await activate(worker);
      if (automatic) {
        if (!safeInBackground() || !stillSaved()) return;
        window.rememberPwaViewport();
      }
      window.location.reload();
      reloading = true;
    } catch (error) {
      if (!automatic) {
        announcement.textContent = error.message;
        window.showToast?.(error.message, 8000);
        label.textContent = 'Обновить';
        button.disabled = false;
      }
    } finally {
      if (!automatic) shell.inert = wasInert;
      applying = reloading;
      if (!reloading) scheduleAutomaticUpdate(backgroundDelay);
    }
  }
  button.addEventListener('click', () => applyUpdate(false));
})();

document.getElementById('confirmUpdateAppButton').addEventListener('click', () => document.getElementById('updateAppButton').click());
