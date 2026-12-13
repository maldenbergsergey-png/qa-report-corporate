(function () {
  "use strict";
  async function requestJob(api, path, payload, isCurrent) {
    if (!isCurrent()) throw new Error("Диктовка отменена");
    const queued = await api(path, { method: "POST", body: JSON.stringify(payload) });
    const deadline = Date.now() + 180000;
    while (isCurrent() && Date.now() < deadline) {
      const value = await api(`/api/agent/jobs/${queued.jobId}`);
      if (!isCurrent()) break;
      if (value.job.status === "completed") return value.job.result;
      if (["failed", "expired"].includes(value.job.status)) throw new Error(value.job.error || "Connect не завершил действие");
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (!isCurrent()) throw new Error("Диктовка отменена");
    throw new Error("Connect не завершил действие. Проверьте подключение и повторите диктовку.");
  }

  function init({ api, capture, insert, setup, notify, beforeStart = () => {} }) {
    const button = document.getElementById("dictationButton"), toolbar = button.closest(".editor-toolbar");
    const status = document.getElementById("dictationStatus");
    const meter = document.getElementById("dictationMeter"), time = document.getElementById("dictationTime");
    const bars = [...meter.querySelectorAll(".dictation-wave span")];
    const cancel = document.getElementById("dictationCancel"), recovery = document.getElementById("dictationRecovery"), result = document.getElementById("dictationResult");
    const pendingLabels = {
      starting: "Подключаем микрофон…",
      stopping: "Завершаем запись…",
      transcribing: "Распознаём речь…",
      processing: "Приводим текст в порядок…",
    };
    let phase = "idle", attempt = 0, candidate = null, target = null, speech, delivering = false;
    const busy = () => phase === "recording" || Boolean(pendingLabels[phase]);
    function state(next) {
      if (phase === next) return;
      phase = next;
      toolbar.dataset.dictationPhase = phase;
      const recording = phase === "recording";
      const pending = pendingLabels[phase];
      const label = pending || (recording ? "Остановить запись" : "Надиктовать текст");
      button.setAttribute("aria-disabled", String(Boolean(pending)));
      button.setAttribute("aria-label", label);
      button.title = label;
      status.textContent = recording ? "Идёт запись" : pending || "";
      meter.hidden = !recording;
      if (recording) {
        time.textContent = "0:00";
        bars.forEach(bar => bar.style.removeProperty("--dictation-level"));
      }
      const returnFocus = !busy() && document.activeElement === cancel;
      cancel.hidden = !busy();
      if (!busy()) {
        target?.editor?.classList.remove("dictation-target");
        target = null;
      }
      if (returnFocus) button.focus();
    }
    function fail(message, offerSetup = false) {
      state("error");
      const action = offerSetup ? { label: "Настройки", icon: "settings", run: setup } : undefined;
      notify(message, offerSetup ? 8000 : 5000, action);
    }
    const job = (path, payload, id) => requestJob(api, path, payload, () => id === attempt);
    async function clipboard(text) {
      try { await navigator.clipboard.writeText(text); return true; }
      catch { return false; }
    }
    async function receive(text) {
      const id = attempt; delivering = true; let warning = "";
      try {
        if (typeof text !== "string" || !text.trim()) throw new Error("Речь не распознана. Повторите диктовку.");
        if (speech.processing && speech.processing !== "none") {
          state("processing");
          try {
            const refined = await job("/api/ai/refine", { text, selection: speech.selection }, id);
            if (typeof refined.text !== "string" || !refined.text.trim() || refined.text.length > 20000) throw new Error("ИИ не вернул готовый текст");
            text = refined.text;
          }
          catch (error) { if (id !== attempt) return; warning = `Без обработки: ${error.message}`; }
        }
        if (id !== attempt) return;
        // Keep a recoverable copy until insertion or clipboard access has succeeded.
        result.value = text;
        const inserted = target && insert(target, text);
        const copied = !inserted && await clipboard(text);
        if (id !== attempt) return;
        recovery.hidden = Boolean(inserted || copied);
        if (recovery.hidden) result.value = "";
        state("idle");
        const message = inserted ? "Текст вставлен" : copied ? "Текст скопирован в буфер обмена" : "Текст готов. Нажмите «Скопировать текст»";
        notify(warning ? `${message}. ${warning}` : message, warning ? 5000 : 2500);
      } catch (error) { if (id === attempt) { recovery.hidden = !result.value; fail(error.message); } }
      finally { if (id === attempt) delivering = false; }
    }
    const voice = new window.QaReportVoiceInput.VoiceInput({
      onText: receive,
      onState: value => {
        if (delivering) return;
        if (value.phase === "idle" && !busy()) return;
        if (value.phase === "error") { fail(value.text); return; }
        state(value.phase);
        if (value.phase === "idle" && value.text) notify(value.text, 5000);
      },
      onMeter: ({ elapsed, levels, available }) => {
        if (phase !== "recording") return;
        const seconds = Math.min(180, Math.floor(elapsed));
        const displayTime = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
        if (time.textContent !== displayTime) time.textContent = displayTime;
        if (available) levels.slice(-bars.length).forEach((level, index) => {
          bars[index].style.setProperty("--dictation-level", 0.18 + level * 0.82);
        });
      },
      transcribe: (audio, selection) => job("/api/ai/transcribe", { audio, selection }, attempt),
    });
    button.addEventListener("click", async () => {
      if (phase === "recording") { voice.stop(); return; }
      if (busy()) return;
      // An uncopied result must never be discarded by another recording.
      if (!recovery.hidden) { result.focus(); return; }
      beforeStart();
      const id = ++attempt; target = candidate; target?.editor?.classList.add("dictation-target");
      state("starting");
      try {
        const settings = await job("/api/ai/profiles", {}, id);
        if (id !== attempt) return;
        speech = settings.speech;
        if (!speech) throw new Error("Обновите QA Report Connect для диктовки.");
        if (!speech.available) throw new Error(speech.reason || "Настройте распознавание речи в Connect.");
        if (speech.processingAvailable === false) throw new Error("Выберите модель ИИ по умолчанию для обработки диктовки в Connect.");
        await voice.start(speech);
      } catch (error) { if (id === attempt) fail(error.message, true); }
    });
    function abort(showNotice = true) {
      if (!busy()) return;
      attempt++;
      delivering = false;
      voice.cancel();
      state("idle");
      if (showNotice) notify("Диктовка отменена");
    }
    cancel.addEventListener("click", () => abort());
    document.addEventListener("keydown", event => { if (event.key === "Escape" && busy()) { event.preventDefault(); abort(); } });
    window.addEventListener("pagehide", () => abort(false));
    document.addEventListener("selectionchange", () => { if (!busy() && document.activeElement?.matches(".cell-editor, .intro-editor, .section-title")) { candidate = capture(); } });
    document.addEventListener("focusin", event => {
      if (busy()) return;
      if (event.target.matches(".cell-editor, .intro-editor, .section-title")) candidate = capture();
      else if (!toolbar.contains(event.target)) candidate = null;
    });
    document.addEventListener("pointerdown", event => {
      if (busy()) return;
      if (event.target.closest("#dictationButton")) candidate = capture() || candidate;
      else if (!event.target.closest(".cell-editor, .intro-editor, .section-title, .editor-toolbar")) candidate = null;
    });
    document.getElementById("dictationCopy").addEventListener("click", async () => {
      if (await clipboard(result.value)) {
        result.value = "";
        recovery.hidden = true;
        state("idle");
        button.focus();
        notify("Текст скопирован в буфер обмена");
      } else {
        result.focus();
        result.select();
        fail("Скопируйте выделенный текст с помощью Ctrl+C или ⌘C");
      }
    });
    document.getElementById("dictationDiscard").addEventListener("click", () => {
      result.value = "";
      recovery.hidden = true;
      state("idle");
      button.focus();
    });
    return { cancel: abort };
  }
  window.QaReportDictation = { init, requestJob };
})();
