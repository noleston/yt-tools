const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open } = window.__TAURI__.dialog;

let queue = [];
let isProcessing = false;
let processedCount = 0;
let totalComments = 0;
let totalReplies = 0;
let theme = "dark";
let outputDir = "";
let queueRemovalTimer = null;
let queueRemovalCommitTimer = null;
let processingQueueIndexes = [];
let successSoundEnabled = false;
let successAudio = null;

const $ = id => document.getElementById(id);
const queueListEl = $("queue-list");
const emptyStateEl = $("empty-state");
const queueTopActionsEl = document.querySelector(".queue-top-actions");
const progressFill = $("progress-fill");
const progressDetails = $("progress-details");
const progressText = $("progress-text");
const statQueueEl = $("stat-queue");
const statusIndicator = $("status-indicator");
const heroStatusText = $("hero-status-text");
const logArea = $("log-area");
const previewArea = $("preview-area");
const resultsTbody = $("results-tbody");
const modalSettings = $("modal-settings");
const logPanel = $("log-panel");
const queueFooter = $("queue-footer");
const btnToggleLog = $("btn-toggle-log");
const btnSettings = $("btn-settings-advanced");
const btnStart = $("btn-start");
const btnStop = $("btn-stop");
const formatSelect = $("select-format");
const formatSelectWrap = $("format-select-wrap");
const formatSelectTrigger = $("format-select-trigger");
const formatSelectValue = $("format-select-value");
const formatSelectMenu = $("format-select-menu");
const sortSelect = $("select-sort");
const sortSelectWrap = $("sort-select-wrap");
const sortSelectTrigger = $("sort-select-trigger");
const sortSelectValue = $("sort-select-value");
const sortSelectMenu = $("sort-select-menu");
const chkSuccessSound = $("chk-success-sound");
const customSelects = [];

function escHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function extractVideoId(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be" || host === "www.youtu.be") {
      return parsed.pathname.replace(/^\/+/, "") || url.trim();
    }
    if (host.includes("youtube.com")) {
      return parsed.searchParams.get("v") || url.trim();
    }
  } catch (_) {}
  return url.trim();
}

function getQueueItemByUrl(url) {
  const normalized = url.trim();
  const videoId = extractVideoId(normalized);
  return queue.find(item => item.url === normalized || extractVideoId(item.url) === videoId);
}

function getQueueItemByProcessingIndex(index) {
  if (!Number.isInteger(index) || index < 0) return null;
  const queueIndex = processingQueueIndexes[index];
  if (!Number.isInteger(queueIndex)) return null;
  return queue[queueIndex] || null;
}

function setQueueItemTitle(url, title) {
  const item = getQueueItemByUrl(url);
  if (!item || !title) return false;
  const nextTitle = title.trim();
  const shouldAnimate = !item.title && nextTitle;
  item.title = nextTitle;
  if (shouldAnimate) {
    item.titleJustResolved = true;
  }
  return true;
}

function setQueueItemTitleByProcessingIndex(index, title) {
  const item = getQueueItemByProcessingIndex(index);
  if (!item || !title) return false;
  const nextTitle = title.trim();
  const shouldAnimate = !item.title && nextTitle;
  item.title = nextTitle;
  if (shouldAnimate) {
    item.titleJustResolved = true;
  }
  return true;
}

function markQueueItemStatus(url, status) {
  const item = getQueueItemByUrl(url);
  if (!item) return false;
  item.status = status;
  return true;
}

function markQueueItemStatusByProcessingIndex(index, status) {
  const item = getQueueItemByProcessingIndex(index);
  if (!item) return false;
  item.status = status;
  return true;
}

function getFirstQueueItemByStatus(status) {
  return queue.find(item => item.status === status) || null;
}

function getCurrentWindowLabel() {
  return (
    window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ??
    window.__TAURI_INTERNALS__?.metadata?.currentWebview?.windowLabel ??
    "main"
  );
}

async function saveState() {
  try {
    await invoke("nole_save_state", {
      state: {
        theme,
        outputDir: $("input-outdir").value,
        format: $("select-format").value,
        successSoundEnabled,
      },
    });
  } catch (_) {}
}

async function initSuccessAudio() {
  successAudio = new Audio("./success.mp3");
  successAudio.preload = "auto";
  successAudio.volume = 0.2;
}

function playSuccessSound() {
  if (!successSoundEnabled || !successAudio) return;

  try {
    successAudio.pause();
    successAudio.currentTime = 0;
    const playPromise = successAudio.play();
    if (playPromise?.catch) {
      playPromise.catch(() => {});
    }
  } catch (_) {}
}

function applyTheme(nextTheme, { persist = true } = {}) {
  theme = nextTheme;
  document.documentElement.setAttribute("data-theme", theme);
  $("btn-theme").classList.toggle("is-active", theme === "dark");
  $("btn-theme").title = theme === "dark" ? "Переключить на светлое оформление" : "Переключить на тёмное оформление";
  if (persist) {
    saveState();
  }
}

function toggleTheme() {
  applyTheme(theme === "dark" ? "light" : "dark");
}

function setLogVisibility(visible) {
  logPanel.hidden = !visible;
  btnToggleLog.classList.toggle("is-active", visible);
  btnToggleLog.setAttribute("aria-pressed", String(visible));
  btnToggleLog.title = visible ? "Скрыть журнал" : "Показать журнал";
}

function openSettings() {
  modalSettings.classList.add("is-open");
  btnSettings.classList.add("is-active");
}

function closeSettings() {
  modalSettings.classList.remove("is-open");
  btnSettings.classList.remove("is-active");
}

function syncCustomSelectUi(select, valueEl, menu) {
  const selectedOption = select.options[select.selectedIndex];
  if (!selectedOption) return;

  valueEl.textContent = selectedOption.textContent;
  [...menu.querySelectorAll(".format-select-option")].forEach(option => {
    option.setAttribute("aria-selected", String(option.dataset.value === select.value));
  });
}

function closeCustomSelect(wrap, trigger) {
  wrap.classList.remove("is-open");
  trigger.setAttribute("aria-expanded", "false");
}

function openCustomSelect(wrap, trigger) {
  wrap.classList.add("is-open");
  trigger.setAttribute("aria-expanded", "true");
}

function setupCustomSelect({ select, wrap, trigger, valueEl, menu, onChange }) {
  const api = {
    wrap,
    isOpen() {
      return wrap.classList.contains("is-open");
    },
    close() {
      closeCustomSelect(wrap, trigger);
    },
    sync() {
      syncCustomSelectUi(select, valueEl, menu);
    },
  };

  trigger.addEventListener("click", () => {
    const opening = !api.isOpen();
    customSelects.forEach(item => {
      if (item !== api) {
        item.close();
      }
    });
    if (opening) {
      openCustomSelect(wrap, trigger);
    } else {
      api.close();
    }
  });

  [...menu.querySelectorAll(".format-select-option")].forEach(option => {
    option.addEventListener("click", () => {
      if (select.value !== option.dataset.value) {
        select.value = option.dataset.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        api.sync();
      }
      api.close();
    });
  });

  select.addEventListener("change", () => {
    api.sync();
    onChange?.();
  });

  customSelects.push(api);
  return api;
}

function setProcessingButtons(processing) {
  btnStart.hidden = processing;
  btnStop.hidden = !processing;
}

function setProgress(percent, active = true) {
  progressFill.classList.toggle("is-indeterminate", active);
  progressFill.style.width = active ? "36%" : "0%";
  queueFooter.classList.toggle("is-active", active);
  progressDetails.classList.toggle("is-visible", active);
}

function setProgressText(text) {
  progressText.textContent = text;
}

function setProgressMeta(current, total) {
  const safeCurrent = Math.max(0, current);
  if (statQueueEl) {
    statQueueEl.textContent = String(queue.length);
  }

  const summary = document.querySelector(".status-summary");
  if (summary) {
    summary.innerHTML = `<span id="stat-processed">${safeCurrent}</span> видео · <span id="stat-comments">${totalComments}</span> комментариев`;
  }
}

function setHeroStatus(text, status = "idle") {
  if (statusIndicator) {
    statusIndicator.className = `status-indicator status-${status}`;
  }

  if (heroStatusText) {
    heroStatusText.textContent = text;
  }
}

function updateStats() {
  $("stat-processed").textContent = processedCount;
  $("stat-comments").textContent = totalComments;
}

function animateCounter(element, target) {
  const start = parseInt(element.textContent, 10) || 0;
  if (start === target) return;

  const step = Math.ceil(Math.abs(target - start) / 12);
  let current = start;
  const timer = setInterval(() => {
    current += target > current ? step : -step;
    if ((target > start && current >= target) || (target < start && current <= target)) {
      current = target;
      clearInterval(timer);
    }
    element.textContent = current;
  }, 30);
}

function renderQueue() {
  const statusLabels = {
    pending: "Ожидает",
    running: "В работе",
    done: "Успешно",
    error: "Ошибка",
  };

  queueListEl.innerHTML = "";

  queue.forEach(item => {
    const row = document.createElement("div");
    row.className = `queue-item status-${item.status}`;
    if (item.titleJustResolved) {
      row.classList.add("is-title-resolved");
    }
    row.dataset.url = item.url;
    row.innerHTML = `
      <div class="queue-item-main">
        <div class="queue-item-title">${escHtml(item.title || item.url)}</div>
        ${item.title ? `<div class="queue-item-url">${escHtml(item.url)}</div>` : ""}
      </div>
      <div class="queue-status-text">${statusLabels[item.status] || item.status}</div>
    `;
    queueListEl.appendChild(row);
    item.titleJustResolved = false;
  });

  const isEmpty = queue.length === 0;
  emptyStateEl.hidden = false;
  queueListEl.hidden = false;
  emptyStateEl.classList.toggle("is-visible", isEmpty);
  queueListEl.classList.toggle("is-hidden", isEmpty);
  queueTopActionsEl?.classList.toggle("is-visible", !isEmpty);
  if (statQueueEl) {
    statQueueEl.textContent = String(queue.length);
  }
}

function clearQueueRemovalTimer() {
  if (queueRemovalTimer) {
    clearTimeout(queueRemovalTimer);
    queueRemovalTimer = null;
  }

  if (queueRemovalCommitTimer) {
    clearTimeout(queueRemovalCommitTimer);
    queueRemovalCommitTimer = null;
  }
}

function animateDoneRowsRemoval(urls, { delay = 2200 } = {}) {
  if (!urls.length) return;

  clearQueueRemovalTimer();

  queueRemovalTimer = setTimeout(() => {
    urls.forEach(url => {
      const row = queueListEl.querySelector(`.queue-item[data-url="${CSS.escape(url)}"]`);
      if (row) {
        row.classList.add("is-removing");
      }
    });

    queueRemovalCommitTimer = setTimeout(() => {
      queue = queue.filter(item => !urls.includes(item.url));
      renderQueue();
      queueRemovalCommitTimer = null;
    }, 280);

    queueRemovalTimer = null;
  }, delay);
}

function maybeRemoveDoneRows() {
  const doneUrls = queue.filter(item => item.status === "done").map(item => item.url);
  if (!doneUrls.length) return;

  const hasErrors = queue.some(item => item.status === "error");
  const hasPendingWork = queue.some(item => item.status === "pending" || item.status === "running");
  const allSuccessful = queue.length > 0 && queue.every(item => item.status === "done");

  if (queue.length === 1 && doneUrls.length === 1 && allSuccessful) {
    animateDoneRowsRemoval(doneUrls);
    return;
  }

  if (!hasErrors && !hasPendingWork && allSuccessful) {
    animateDoneRowsRemoval(doneUrls, { delay: 2500 });
  }
}

function log(message) {
  logArea.value += `${message}\n`;
  logArea.scrollTop = logArea.scrollHeight;
}

async function fetchVideoTitle(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (!(host.includes("youtube.com") || host.includes("youtu.be"))) {
      return "";
    }
  } catch (_) {
    return "";
  }

  const endpoints = [
    `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
    `https://noembed.com/embed?url=${encodeURIComponent(url)}`,
  ];

  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint);
      if (!response.ok) continue;
      const payload = await response.json();
      const title = typeof payload.title === "string" ? payload.title.trim() : "";
      if (title) return title;
    } catch (_) {}
  }

  return "";
}

async function probeQueueItemTitle(url) {
  const item = getQueueItemByUrl(url);
  if (!item || item.titleRequested || item.title) return;

  item.titleRequested = true;

  const title = await fetchVideoTitle(url);
  if (!title) {
    log(`[TITLE] Не удалось получить название: ${url}`);
    return;
  }

  if (setQueueItemTitle(url, title)) {
    renderQueue();
  }
}

function addUrl(url) {
  const normalized = url.trim();
  if (!normalized || normalized.startsWith("#")) return;
  if (!queue.find(item => item.url === normalized)) {
    queue.push({ url: normalized, status: "pending", title: "", titleRequested: false });
    probeQueueItemTitle(normalized);
    log(`[ADD] ${normalized}`);
  }
}

function processBulkInput() {
  const value = $("input-bulk").value;
  if (!value) return;

  value.split("\n").forEach(addUrl);
  $("input-bulk").value = "";
  renderQueue();
}

async function loadState() {
  try {
    const state = await invoke("nole_load_state");
    if (!state) return;

    if (state.theme) {
      applyTheme(state.theme, { persist: false });
    }

    if (state.outputDir) {
      $("input-outdir").value = state.outputDir;
      outputDir = state.outputDir;
    }

    if (state.format) {
      const option = [...document.querySelectorAll("#select-format option")].find(item => item.value === state.format);
      if (option) option.selected = true;
    }

    successSoundEnabled = Boolean(state.successSoundEnabled);
    chkSuccessSound.checked = successSoundEnabled;
  } catch (_) {}
}

async function startProcessing() {
  processBulkInput();
  if (isProcessing || queue.length === 0) return;

  const exportComments = $("chk-comments").checked;
  const exportSubtitles = $("chk-subtitles").checked;
  if (!exportComments && !exportSubtitles) {
    alert("Выберите хотя бы один тип экспорта: комментарии или субтитры.");
    return;
  }

  isProcessing = true;
  processingQueueIndexes = queue
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.status !== "done")
    .map(({ index }) => index);
  queue.forEach(item => {
    if (item.status !== "done") item.status = "pending";
  });
  if (queue[0]) {
    queue[0].status = "running";
  }
  renderQueue();
  setProcessingButtons(true);
  setHeroStatus(`Подготовка к экспорту ${queue.length} видео...`, "running");
  setProgress(0, true);
  setProgressText("Запуск...");
  setProgressMeta(0, queue.length);

  const options = {
    urls: queue.filter(item => item.status !== "done").map(item => item.url),
    format: $("select-format").value,
    sort: $("select-sort").value,
    limit: parseInt($("select-limit").value, 10) || null,
    requestSleep: parseInt($("input-req-sleep").value, 10) || 20,
    betweenSleep: parseInt($("input-between-sleep").value, 10) || 500,
    outdir: $("input-outdir").value || outputDir,
    exportComments,
    exportSubtitles,
    writeMaster: $("chk-master").checked,
    writeSummary: $("chk-summary").checked,
  };

  try {
    await invoke("nole_process", { options });
  } catch (error) {
    log(`[ERR] ${error}`);
    setHeroStatus("Произошла ошибка", "error");
  }

  isProcessing = false;
  setProcessingButtons(false);
  setProgress(100, false);
}

$("btn-theme").addEventListener("click", toggleTheme);
btnSettings.addEventListener("click", openSettings);
$("btn-close-settings").addEventListener("click", closeSettings);
btnToggleLog.addEventListener("click", () => setLogVisibility(logPanel.hidden));
btnStart.addEventListener("click", startProcessing);
btnStop.addEventListener("click", async () => {
  try {
    await invoke("nole_stop");
    isProcessing = false;
    processingQueueIndexes = [];
    queue.forEach(item => {
      if (item.status === "running") {
        item.status = "pending";
      }
    });
    renderQueue();
    setProcessingButtons(false);
    setProgress(0, false);
    setProgressText("Остановлено");
    setHeroStatus("Остановлено пользователем", "idle");
    log("[STOP] Остановлено пользователем");
  } catch (error) {
    log(`[ERR] stop: ${error}`);
  }
});

modalSettings.addEventListener("click", event => {
  if (event.target === modalSettings) {
    closeSettings();
  }
});

window.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    let closedSelect = false;
    customSelects.forEach(selectApi => {
      if (selectApi.isOpen()) {
        selectApi.close();
        closedSelect = true;
      }
    });
    if (closedSelect) return;
  }

  if (event.key === "Escape" && modalSettings.classList.contains("is-open")) {
    closeSettings();
  }
});

document.addEventListener("click", event => {
  customSelects.forEach(selectApi => {
    if (!selectApi.wrap.contains(event.target)) {
      selectApi.close();
    }
  });
});

$("input-bulk").addEventListener("change", processBulkInput);
$("input-bulk").addEventListener("paste", () => {
  setTimeout(processBulkInput, 100);
});

$("btn-paste").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) return;
    text.split("\n").forEach(addUrl);
    renderQueue();
    log("[PASTE] Вставлено ссылок из буфера обмена");
  } catch (error) {
    log(`[ERR] paste: ${error}`);
  }
});

$("btn-load-file").addEventListener("click", async () => {
  const selected = await open({ multiple: false, filters: [{ name: "Text", extensions: ["txt"] }] });
  if (!selected) return;

  try {
    const urls = await invoke("nole_load_file", { path: selected });
    urls.forEach(addUrl);
    renderQueue();
    log(`[LOAD] загружено: ${urls.length} ссылок из файла`);
  } catch (error) {
    log(`[ERR] load_file: ${error}`);
  }
});

$("btn-clear").addEventListener("click", () => {
  clearQueueRemovalTimer();
  queue = [];
  processedCount = 0;
  totalComments = 0;
  totalReplies = 0;
  setProgress(0, false);
  setProgressText("Нет активной задачи");
  setHeroStatus("Готово к работе", "idle");
  updateStats();
  renderQueue();
  log("[CLEAR] Очередь очищена");
});

$("btn-pick-dir").addEventListener("click", async () => {
  const selected = await open({ directory: true, multiple: false });
  if (!selected) return;

  $("input-outdir").value = selected;
  outputDir = selected;
  saveState();
});

chkSuccessSound.addEventListener("change", () => {
  successSoundEnabled = chkSuccessSound.checked;
  saveState();
});

$("input-outdir").addEventListener("input", () => {
  outputDir = $("input-outdir").value;
  saveState();
});

const formatSelectApi = setupCustomSelect({
  select: formatSelect,
  wrap: formatSelectWrap,
  trigger: formatSelectTrigger,
  valueEl: formatSelectValue,
  menu: formatSelectMenu,
  onChange: () => saveState(),
});

const sortSelectApi = setupCustomSelect({
  select: sortSelect,
  wrap: sortSelectWrap,
  trigger: sortSelectTrigger,
  valueEl: sortSelectValue,
  menu: sortSelectMenu,
});

$("btn-about").addEventListener("click", () => {
  alert("Nole Toolkit\n\nЭкспортирует комментарии, ответы и субтитры YouTube в TXT или Markdown.");
});

$("btn-window-minimize").addEventListener("click", async () => {
  await invoke("plugin:window|minimize", { label: getCurrentWindowLabel() });
});

$("btn-window-close").addEventListener("click", async () => {
  await invoke("plugin:window|close", { label: getCurrentWindowLabel() });
});

window.openUrl = url => {
  invoke("nole_open_file", { path: url });
};

listen("log", event => {
  log(event.payload);
});

listen("progress", event => {
  const { current, total, text, url, stage, index } = event.payload;

  if (url && stage === "started") {
    queue.forEach(item => {
      if (item.status === "running") item.status = "pending";
    });
    if (!markQueueItemStatusByProcessingIndex(index, "running") && !markQueueItemStatus(url, "running")) {
      const firstPendingItem = getFirstQueueItemByStatus("pending");
      if (firstPendingItem) {
        firstPendingItem.status = "running";
      }
    }
    renderQueue();
  }

  if (url && stage === "completed") {
    if (!markQueueItemStatusByProcessingIndex(index, "done") && !markQueueItemStatus(url, "done")) {
      const runningItem = getFirstQueueItemByStatus("running");
      if (runningItem) {
        runningItem.status = "done";
      }
    }
    renderQueue();
    maybeRemoveDoneRows();
  }

  setProgress(0, true);
  setProgressText(text);
  setProgressMeta(current, total);
  setHeroStatus(text, "running");
});

listen("preview", event => {
  previewArea.value = event.payload;
});

listen("item_done", event => {
  const itemDone = event.payload;
  if (!markQueueItemStatusByProcessingIndex(itemDone.index, "done") && !markQueueItemStatus(itemDone.url, "done")) {
    const runningItem = getFirstQueueItemByStatus("running");
    if (runningItem) {
      runningItem.status = "done";
      if (itemDone.title) {
        runningItem.title = itemDone.title;
      }
    }
  } else {
    if (!setQueueItemTitleByProcessingIndex(itemDone.index, itemDone.title)) {
      setQueueItemTitle(itemDone.url, itemDone.title);
    }
  }
  renderQueue();
  if (processingQueueIndexes.length <= 1) {
    playSuccessSound();
  }
  maybeRemoveDoneRows();

  processedCount += 1;
  totalComments += itemDone.comments || 0;
  totalReplies += itemDone.replies || 0;
  animateCounter($("stat-processed"), processedCount);
  animateCounter($("stat-comments"), totalComments);
});

listen("finished", event => {
  const payload = event.payload;
  setHeroStatus(`Готово. Экспортировано ${payload.processed} видео`, "done");
  setProgressText(`Завершено. Обработано: ${payload.processed}`);
  log(`[DONE] Обработано: ${payload.processed}, комментарии: ${payload.comments}, ответы: ${payload.replies}`);
  setProgressMeta(payload.processed, payload.processed);
  setProgress(0, true);

  let doneCount = queue.filter(item => item.status === "done").length;
  let missingDone = Math.max(0, payload.processed - doneCount);

  queue.forEach(item => {
    if (item.status === "running") {
      item.status = "done";
      doneCount += 1;
      missingDone = Math.max(0, payload.processed - doneCount);
    }
  });

  if (missingDone > 0) {
    queue.forEach(item => {
      if (missingDone > 0 && item.status === "pending") {
        item.status = "done";
        missingDone -= 1;
      }
    });
  }

  renderQueue();

  const hasErrors = queue.some(item => item.status === "error");
  const allDone = queue.length > 0 && queue.every(item => item.status === "done");
  if (processingQueueIndexes.length > 1 && allDone && !hasErrors) {
    playSuccessSound();
  }

  if ($("chk-open-after").checked) {
    invoke("nole_open_directory", { path: $("input-outdir").value });
  }

  maybeRemoveDoneRows();
  setTimeout(() => setProgress(0, false), 450);
  processingQueueIndexes = [];
});

listen("item_error", event => {
  const itemError = event.payload;
  if (!markQueueItemStatusByProcessingIndex(itemError.index, "error")) {
    markQueueItemStatus(itemError.url, "error");
  }
  renderQueue();
  log(`[ERR] ${itemError.url} | ${itemError.message}`);
});

listen("worker_error", event => {
  log(`[ERR] ${event.payload}`);
  setHeroStatus("Ошибка воркера", "error");
});

async function init() {
  await initSuccessAudio();
  await loadState();
  formatSelectApi.sync();
  sortSelectApi.sync();

  if (!$("input-outdir").value) {
    $("input-outdir").value = "../exports";
    outputDir = "../exports";
  }

  if (!document.documentElement.getAttribute("data-theme")) {
    const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    applyTheme(systemTheme, { persist: false });
  }

  setLogVisibility(false);
  setProcessingButtons(false);
  setProgress(0, false);
  setProgressText("Ожидание...");
  setHeroStatus("Готово к работе", "idle");
  updateStats();
  renderQueue();
}

init();
