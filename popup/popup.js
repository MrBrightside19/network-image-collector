/**
 * Popup / vista expandida de Network Image Collector.
 * Lista virtualizada, filtros combinados, preview y acciones masivas.
 */

import { CAPTURE_METHOD_LABELS, SEARCH_DEBOUNCE_MS, VIRTUAL_OVERSCAN, VIRTUAL_ROW_HEIGHT } from "../shared/constants.js";
import { MSG } from "../shared/messages.js";
import { applyFilters } from "../core/regexFilter.js";
import { groupImages, sortImages } from "../core/grouping.js";
import { triggerTextDownload } from "../core/exportManager.js";
import { formatDateTime } from "../utils/dateUtils.js";
import { formatBytes, formatCount } from "../utils/formatUtils.js";
import { mimeLabel, toUint8Array, bytesFromNetworkPayload } from "../utils/mimeUtils.js";

const GROUP_ROW_HEIGHT = 32;
const thumbCache = new Map();
const previewCache = new Map();
const pendingThumbs = new Set();
const failedThumbs = new Set();

const ui = {
  html: document.documentElement,
  search: document.getElementById("search"),
  regexEnabled: document.getElementById("regex-enabled"),
  regexError: document.getElementById("regex-error"),
  filterDomain: document.getElementById("filter-domain"),
  filterMime: document.getElementById("filter-mime"),
  groupBy: document.getElementById("group-by"),
  sortField: document.getElementById("sort-field"),
  sortDir: document.getElementById("sort-dir"),
  statsTotal: document.getElementById("stat-total"),
  statsLocal: document.getElementById("stat-local"),
  statsSize: document.getElementById("stat-size"),
  statsMimes: document.getElementById("stat-mimes"),
  viewport: document.getElementById("list-viewport"),
  spacer: document.getElementById("list-spacer"),
  window: document.getElementById("list-window"),
  empty: document.getElementById("empty-state"),
  checkVisible: document.getElementById("check-visible"),
  previewEmpty: document.getElementById("preview-empty"),
  previewContent: document.getElementById("preview-content"),
  previewImage: document.getElementById("preview-image"),
  previewMissing: document.getElementById("preview-missing"),
  previewPane: document.getElementById("preview-pane"),
  resizeHandle: document.getElementById("resize-handle"),
  status: document.getElementById("status-line"),
  pauseBtn: document.getElementById("btn-pause"),
  pauseBadge: document.getElementById("pause-badge"),
  promptDialog: document.getElementById("prompt-dialog"),
  promptForm: document.getElementById("prompt-form"),
  promptTitle: document.getElementById("prompt-title"),
  promptInput: document.getElementById("prompt-input"),
  libraryDialog: document.getElementById("library-dialog"),
  collectionsList: document.getElementById("collections-list"),
  historyList: document.getElementById("history-list"),
};

const state = {
  images: [],
  settings: { paused: true },
  stats: { total: 0, selected: 0, local: 0, totalBytes: 0, byMime: {} },
  collections: [],
  history: [],
  telemetry: { localDownloads: 0, networkDownloads: 0 },
  tabTitles: {},
  query: "",
  activeId: null,
  rows: [],
};

let port = null;
let searchTimer = 0;
let previewToken = 0;

function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

function visibleImageIds() {
  return state.rows.filter((row) => row.type === "image").map((row) => row.image.id);
}

function filteredImages() {
  const mime = ui.filterMime.value;
  const { items, regexError } = applyFilters(state.images, {
    query: state.query,
    regexEnabled: ui.regexEnabled.checked,
    regexPattern: ui.search.value.trim(),
    domainFilter: ui.filterDomain.value,
    mimeFilters: mime ? [mime] : [],
  });
  ui.regexError.hidden = !regexError;
  return items;
}

function buildRows() {
  const filtered = filteredImages();
  const sorted = sortImages(filtered, ui.sortField.value, state.settings.sortDirection || "desc");
  const groups = groupImages(sorted, ui.groupBy.value, state.tabTitles);
  const rows = [];
  const grouped = ui.groupBy.value !== "none";

  for (const group of groups) {
    if (grouped) {
      rows.push({ type: "group", key: group.key, label: `${group.label} (${group.items.length})`, height: GROUP_ROW_HEIGHT });
    }
    for (const image of group.items) {
      rows.push({ type: "image", image, height: VIRTUAL_ROW_HEIGHT });
    }
  }

  let offset = 0;
  for (const row of rows) {
    row.top = offset;
    offset += row.height;
  }
  state.rows = rows;
  ui.spacer.style.height = `${offset}px`;
  ui.empty.hidden = rows.length > 0;
  if (!rows.length) {
    ui.empty.textContent = state.settings.paused ? EMPTY_PAUSED : EMPTY_IDLE;
  }
  renderVirtual();
  syncVisibleCheckbox();
}

function rowAtOffset(scrollTop) {
  let low = 0;
  let high = state.rows.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const row = state.rows[mid];
    if (row.top + row.height <= scrollTop) low = mid + 1;
    else if (row.top > scrollTop) high = mid - 1;
    else return mid;
  }
  return Math.max(0, low);
}

function renderVirtual() {
  const scrollTop = ui.viewport.scrollTop;
  const viewH = ui.viewport.clientHeight || 300;
  if (!state.rows.length) {
    ui.window.replaceChildren();
    return;
  }
  const start = Math.max(0, rowAtOffset(scrollTop) - VIRTUAL_OVERSCAN);
  let end = start;
  const limit = scrollTop + viewH;
  while (end < state.rows.length && state.rows[end].top < limit) end += 1;
  end = Math.min(state.rows.length, end + VIRTUAL_OVERSCAN);

  const slice = state.rows.slice(start, end);
  ui.window.style.transform = `translateY(${slice[0]?.top || 0}px)`;
  ui.window.replaceChildren(...slice.map(renderRow));
  for (const row of slice) {
    if (row.type === "image" && row.image.locallyAvailable) requestThumb(row.image.id, row.image.url);
  }
}

function thumbSrc(image) {
  return thumbCache.get(image.id) || "";
}

function blobFromPayload(payload, mime) {
  const bytes = bytesFromNetworkPayload(payload) || toUint8Array(payload?.buffer ?? payload?.bytes);
  if (!bytes?.byteLength) return null;
  const type = payload?.contentType || mime || "image/jpeg";
  if (type === "image/*" || type === "application/octet-stream") {
    return new Blob([bytes], { type: "image/jpeg" });
  }
  return new Blob([bytes], { type });
}

function previewSrcFromResource(resource, mime) {
  const blob = blobFromPayload(resource, mime);
  if (blob) return URL.createObjectURL(blob);
  if (resource?.base64) {
    const type = resource.contentType && resource.contentType !== "image/*"
      ? resource.contentType
      : "image/jpeg";
    return `data:${type};base64,${resource.base64}`;
  }
  return "";
}

function renderRow(row) {
  if (row.type === "group") {
    const group = document.createElement("div");
    group.className = "row-group";
    group.textContent = row.label;
    return group;
  }
  const image = row.image;
  const rowEl = document.createElement("div");
  rowEl.className = "row";
  if (image.selected) rowEl.classList.add("is-selected");
  if (image.id === state.activeId) rowEl.classList.add("is-active");
  rowEl.dataset.id = image.id;
  rowEl.dataset.kind = "image";

  const label = document.createElement("label");
  label.className = "check-all";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.setAttribute("data-select", image.id);
  checkbox.checked = Boolean(image.selected);
  label.append(checkbox);

  const fileCell = document.createElement("div");
  fileCell.className = "file-cell";
  const src = thumbSrc(image);
  if (src) {
    const img = document.createElement("img");
    img.className = "thumb";
    img.alt = "";
    img.src = src;
    img.referrerPolicy = "no-referrer";
    fileCell.append(img);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "thumb";
    placeholder.setAttribute("aria-hidden", "true");
    fileCell.append(placeholder);
  }
  const name = document.createElement("span");
  name.className = "name";
  name.title = image.filename || "";
  name.textContent = image.filename || "";
  fileCell.append(name);

  const meta = document.createElement("span");
  meta.className = "col-meta";
  meta.title = image.url || "";
  meta.textContent = `${image.domain} · ${mimeLabel(image.contentType)} · ${formatBytes(image.size)}`;

  const dl = document.createElement("span");
  dl.className = "dl-cell";
  dl.append(downloadBadge(image));

  rowEl.append(label, fileCell, meta, dl);
  return rowEl;
}

function downloadBadge(image) {
  const span = document.createElement("span");
  span.className = "dl-badge";
  if (image.downloadStatus === "ok") {
    const name = image.downloadFilename || image.filename || "";
    span.classList.add("ok");
    span.title = `Guardada en Descargas/NetworkImageCollector/${name}`;
    span.textContent = "OK";
  } else if (image.downloadStatus === "error") {
    span.classList.add("err");
    span.title = image.downloadError || "Error";
    span.textContent = "ERR";
  } else {
    span.title = "Aún no se ha descargado";
    span.textContent = "—";
  }
  return span;
}

function downloadLabel(image) {
  if (image.downloadStatus === "ok") {
    return `Descargada · NetworkImageCollector/${image.downloadFilename || image.filename}`;
  }
  if (image.downloadStatus === "error") {
    return `Error · ${image.downloadError || "falló"}`;
  }
  return "Sin descargar";
}

async function requestThumb(id, url) {
  if (thumbCache.has(id) || pendingThumbs.has(id) || failedThumbs.has(id)) return;
  pendingThumbs.add(id);
  try {
    const response = await send(MSG.GET_THUMB, { id, url });
    const src = previewSrcFromResource(response?.resource);
    if (!src) {
      failedThumbs.add(id);
      return;
    }
    thumbCache.set(id, src);
    const cell = ui.window.querySelector(`.row[data-id="${id}"] .thumb`);
    if (!cell) return;
    if (cell.tagName === "IMG") {
      cell.src = thumbCache.get(id);
    } else {
      const node = document.createElement("img");
      node.className = "thumb";
      node.alt = "";
      node.src = thumbCache.get(id);
      cell.replaceWith(node);
    }
  } catch {
    failedThumbs.add(id);
  } finally {
    pendingThumbs.delete(id);
  }
}

function renderStats() {
  ui.statsTotal.textContent = formatCount(state.stats.total);
  ui.statsLocal.textContent = formatCount(state.stats.local);
  ui.statsSize.textContent = formatBytes(state.stats.totalBytes);
  ui.statsMimes.replaceChildren(
    ...Object.entries(state.stats.byMime)
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => {
        const chip = document.createElement("span");
        chip.className = "mime-chip";
        const text = document.createElement("span");
        text.textContent = label;
        const strong = document.createElement("strong");
        strong.textContent = formatCount(count);
        chip.append(text, strong);
        return chip;
      }),
  );
}

function renderDomainAndMimeFilters() {
  const domains = [...new Set(state.images.map((img) => img.domain).filter(Boolean))].sort();
  const mimes = [...new Set(state.images.map((img) => {
    const mime = (img.contentType || "").split(";")[0].trim().toLowerCase();
    return mime === "image/jpg" ? "image/jpeg" : mime;
  }).filter(Boolean))].sort();

  fillSelect(ui.filterDomain, domains, "Todos");
  fillSelect(ui.filterMime, mimes, "Todos", mimeLabel);
}

function fillSelect(select, values, allLabel, labelFn = (v) => v) {
  if (document.activeElement === select) return;
  const signature = values.join("\0");
  if (select.dataset.sig === signature) return;
  select.dataset.sig = signature;
  const current = select.value;
  const all = document.createElement("option");
  all.value = "";
  all.textContent = allLabel;
  select.replaceChildren(all);
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = labelFn(value);
    select.append(option);
  }
  if ([...select.options].some((opt) => opt.value === current)) select.value = current;
}

const EMPTY_IDLE = "Navega cualquier página. Las imágenes detectadas aparecerán aquí. El preview usa la copia ya recibida, sin pedirla otra vez.";
const EMPTY_PAUSED = "Captura en pausa. Pulsa Activar en la barra superior cuando quieras detectar imágenes.";

function applyPauseUi() {
  const paused = Boolean(state.settings.paused);
  ui.html.dataset.paused = paused ? "true" : "false";
  ui.pauseBtn.textContent = paused ? "Activar" : "Pausar";
  ui.pauseBtn.title = paused
    ? "Activar la detección de imágenes"
    : "Pausar la detección de imágenes";
  ui.pauseBtn.classList.toggle("is-paused", paused);
  ui.pauseBadge.hidden = !paused;
  if (!state.rows.length) {
    ui.empty.textContent = paused ? EMPTY_PAUSED : EMPTY_IDLE;
  }
}

function applySettingsToControls() {
  const s = state.settings;
  const active = document.activeElement;
  if (active !== ui.regexEnabled) ui.regexEnabled.checked = Boolean(s.regexEnabled);
  if (active !== ui.groupBy) ui.groupBy.value = s.groupBy || "none";
  if (active !== ui.sortField) ui.sortField.value = s.sortField || "capturedAt";
  ui.sortDir.textContent = (s.sortDirection || "desc") === "asc" ? "↑" : "↓";
  ui.html.dataset.theme = s.theme || "dark";
  if (s.domainFilter && active !== ui.filterDomain) ui.filterDomain.value = s.domainFilter;
  applyPauseUi();
}

function persistSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  send(MSG.SET_SETTINGS, { patch });
}

function syncVisibleCheckbox() {
  const ids = visibleImageIds();
  if (!ids.length) {
    ui.checkVisible.checked = false;
    ui.checkVisible.indeterminate = false;
    return;
  }
  const selected = ids.filter((id) => state.images.find((img) => img.id === id)?.selected).length;
  ui.checkVisible.checked = selected === ids.length;
  ui.checkVisible.indeterminate = selected > 0 && selected < ids.length;
}

async function showPreview(id) {
  const token = ++previewToken;
  state.activeId = id;
  const image = state.images.find((item) => item.id === id);
  if (!image) return;
  ui.previewEmpty.hidden = true;
  ui.previewContent.hidden = false;
  fillPreviewMeta(image);

  const cached = previewCache.get(id);
  if (cached) {
    applyPreviewSrc(cached);
    return;
  }

  showPreviewMissing(false);
  try {
    let response = await send(MSG.GET_RESOURCE, { id, url: image.url });
    let src = previewSrcFromResource(response?.resource);
    if (!src) {
      response = await send(MSG.ENSURE_RESOURCE, { id });
      src = previewSrcFromResource(response?.resource);
    }
    if (token !== previewToken || state.activeId !== id) return;
    if (!src) {
      if (!ui.previewImage.getAttribute("src")) showPreviewMissing(true);
      return;
    }
    previewCache.set(id, src);
    if (!thumbCache.has(id)) {
      thumbCache.set(id, src);
      failedThumbs.delete(id);
    }
    applyPreviewSrc(src);
  } catch {
    if (token !== previewToken) return;
    if (!ui.previewImage.getAttribute("src")) showPreviewMissing(true);
  }
}

function applyPreviewSrc(src) {
  if (!src) {
    ui.previewImage.removeAttribute("src");
    ui.previewImage.classList.add("is-hidden");
    showPreviewMissing(true);
    return;
  }
  showPreviewMissing(false);
  ui.previewImage.classList.remove("is-hidden");
  ui.previewImage.onload = () => {
    ui.previewImage.classList.remove("is-hidden");
    showPreviewMissing(false);
  };
  ui.previewImage.onerror = () => {
    ui.previewImage.classList.add("is-hidden");
    showPreviewMissing(true);
  };
  ui.previewImage.src = src;
}

function showPreviewMissing(missing) {
  ui.previewMissing.hidden = !missing;
}

function fillPreviewMeta(image) {
  document.getElementById("pv-name").textContent = image.filename;
  document.getElementById("pv-url").textContent = image.url;
  document.getElementById("pv-domain").textContent = image.domain || "—";
  document.getElementById("pv-mime").textContent = image.contentType || "—";
  document.getElementById("pv-date").textContent = formatDateTime(image.capturedAt);
  document.getElementById("pv-size").textContent = formatBytes(image.size);
  document.getElementById("pv-method").textContent = CAPTURE_METHOD_LABELS[image.captureMethod] || image.captureMethod || "Pendiente";
  document.getElementById("pv-local").textContent = image.locallyAvailable ? "Sí" : "No";
  document.getElementById("pv-download").textContent = downloadLabel(image);
}

function setStatus(text) {
  ui.status.textContent = text || "";
}

function askName(title, fallback) {
  return new Promise((resolve) => {
    ui.promptTitle.textContent = title;
    ui.promptInput.value = fallback;
    const onCancel = () => {
      cleanup();
      resolve(null);
    };
    const onSubmit = (event) => {
      event.preventDefault();
      const value = ui.promptInput.value.trim();
      cleanup();
      ui.promptDialog.close();
      resolve(value || fallback);
    };
    const cleanup = () => {
      ui.promptForm.removeEventListener("submit", onSubmit);
      document.getElementById("prompt-cancel").removeEventListener("click", onCancel);
    };
    ui.promptForm.addEventListener("submit", onSubmit);
    document.getElementById("prompt-cancel").addEventListener("click", () => {
      ui.promptDialog.close();
      onCancel();
    });
    ui.promptDialog.showModal();
    ui.promptInput.focus();
    ui.promptInput.select();
  });
}

function libraryItem(item, extraMeta, actions) {
  const li = document.createElement("li");
  const info = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = item.name || "";
  const meta = document.createElement("div");
  meta.className = "col-meta";
  meta.textContent = extraMeta;
  info.append(title, meta);
  li.append(info);
  if (actions) li.append(actions);
  return li;
}

function renderLibrary() {
  if (!state.collections.length) {
    const empty = document.createElement("li");
    empty.textContent = "Sin colecciones";
    ui.collectionsList.replaceChildren(empty);
  } else {
    ui.collectionsList.replaceChildren(
      ...state.collections.map((item) => {
        const actions = document.createElement("span");
        const open = document.createElement("button");
        open.type = "button";
        open.setAttribute("data-load-collection", item.id);
        open.textContent = "Abrir";
        const del = document.createElement("button");
        del.type = "button";
        del.className = "danger";
        del.setAttribute("data-del-collection", item.id);
        del.textContent = "Eliminar";
        actions.append(open, del);
        return libraryItem(
          item,
          `${formatCount(item.count)} · ${item.domain || ""}`,
          actions,
        );
      }),
    );
  }

  if (!state.history.length) {
    const empty = document.createElement("li");
    empty.textContent = "Sin historial";
    ui.historyList.replaceChildren(empty);
  } else {
    ui.historyList.replaceChildren(
      ...state.history.map((item) => libraryItem(
        item,
        `${formatDateTime(item.date)} · ${formatCount(item.count)} · ${item.domain || ""}`,
      )),
    );
  }
}

function idsSignature(list) {
  return (list || []).map((img) => img.id).join("\n");
}

function patchVisibleRows() {
  const byId = new Map(state.images.map((img) => [img.id, img]));
  for (const row of ui.window.querySelectorAll(".row[data-id]")) {
    const image = byId.get(row.getAttribute("data-id"));
    if (!image) continue;
    row.classList.toggle("is-selected", Boolean(image.selected));
    row.classList.toggle("is-active", image.id === state.activeId);
    const checkbox = row.querySelector("[data-select]");
    if (checkbox && document.activeElement !== checkbox) checkbox.checked = Boolean(image.selected);
    const badge = row.querySelector(".dl-cell");
    if (badge) badge.replaceChildren(downloadBadge(image));
    if (image.locallyAvailable) {
      failedThumbs.delete(image.id);
      requestThumb(image.id, image.url);
    }
  }
  syncVisibleCheckbox();
}

function applyState(payload) {
  const nextImages = payload.images || [];
  const sameIds = idsSignature(state.images) === idsSignature(nextImages);
  state.images = nextImages;
  state.settings = payload.settings || state.settings;
  state.stats = payload.stats || state.stats;
  state.collections = payload.collections || [];
  state.history = payload.history || [];
  state.telemetry = payload.telemetry || state.telemetry;
  applySettingsToControls();
  renderStats();
  renderDomainAndMimeFilters();
  if (sameIds) patchVisibleRows();
  else buildRows();
  if (state.activeId) {
    const current = state.images.find((item) => item.id === state.activeId);
    if (current) {
      fillPreviewMeta(current);
      if (current.locallyAvailable && !previewCache.has(current.id)) {
        showPreview(current.id);
      }
    }
  }
  const tel = state.telemetry;
  if (tel && (tel.localDownloads || tel.networkDownloads)) {
    setStatus(`Descargas locales: ${tel.localDownloads} · Con red: ${tel.networkDownloads}`);
  }
}

function selectedIds() {
  return state.images.filter((img) => img.selected).map((img) => img.id);
}

function filteredIds() {
  return filteredImages().map((img) => img.id);
}

async function exportIds(ids, kind) {
  if (!ids.length) {
    setStatus("No hay imágenes para exportar.");
    return;
  }
  const type = kind === "csv" ? MSG.EXPORT_CSV : MSG.EXPORT_JSON;
  const response = await send(type, { ids });
  if (!response?.ok) return;
  const mime = kind === "csv" ? "text/csv" : "application/json";
  triggerTextDownload(response.content, mime, response.filename);
  setStatus(`Exportadas ${ids.length} imágenes.`);
}

async function downloadIds(ids) {
  if (!ids.length) {
    setStatus("No hay imágenes para descargar.");
    return;
  }
  setStatus(`Descargando 0/${ids.length}…`);
  await send(MSG.DOWNLOAD_IDS, { ids });
}

function bindEvents() {
  ui.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = ui.search.value.trim();
      if (ui.regexEnabled.checked) persistSettings({ regexEnabled: true });
      buildRows();
    }, SEARCH_DEBOUNCE_MS);
  });

  ui.regexEnabled.addEventListener("change", () => {
    persistSettings({ regexEnabled: ui.regexEnabled.checked });
    buildRows();
  });

  ui.filterDomain.addEventListener("change", () => {
    persistSettings({ domainFilter: ui.filterDomain.value });
    buildRows();
  });
  ui.filterMime.addEventListener("change", () => buildRows());
  ui.groupBy.addEventListener("change", () => {
    persistSettings({ groupBy: ui.groupBy.value });
    buildRows();
  });
  ui.sortField.addEventListener("change", () => {
    persistSettings({ sortField: ui.sortField.value });
    buildRows();
  });
  ui.sortDir.addEventListener("click", () => {
    const next = (state.settings.sortDirection || "desc") === "asc" ? "desc" : "asc";
    persistSettings({ sortDirection: next });
    ui.sortDir.textContent = next === "asc" ? "↑" : "↓";
    buildRows();
  });

  ui.viewport.addEventListener("scroll", () => renderVirtual(), { passive: true });

  ui.viewport.addEventListener("click", (event) => {
    const select = event.target.closest("[data-select]");
    if (select) {
      const id = select.getAttribute("data-select");
      const selected = select.checked;
      const image = state.images.find((item) => item.id === id);
      if (image) image.selected = selected;
      select.closest(".row")?.classList.toggle("is-selected", selected);
      send(MSG.SET_SELECTION, { id, selected });
      return;
    }
    const row = event.target.closest(".row[data-id]");
    if (row) showPreview(row.getAttribute("data-id"));
  });

  ui.checkVisible.addEventListener("change", () => {
    const ids = visibleImageIds();
    send(ui.checkVisible.checked ? MSG.SELECT_IDS : MSG.DESELECT_IDS, { ids });
  });

  document.getElementById("btn-theme").addEventListener("click", () => {
    const next = (state.settings.theme || "dark") === "dark" ? "light" : "dark";
    persistSettings({ theme: next });
    ui.html.dataset.theme = next;
  });

  ui.pauseBtn.addEventListener("click", () => {
    const paused = !state.settings.paused;
    persistSettings({ paused });
    applyPauseUi();
    setStatus(
      paused
        ? "Captura en pausa. No se detectarán imágenes nuevas."
        : "Captura activa. Recarga el sitio para capturar las imágenes de esta carga.",
    );
  });

  document.getElementById("btn-expand").addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("popup/popup.html?mode=tab") });
  });

  document.getElementById("preview-download").addEventListener("click", () => {
    if (state.activeId) downloadIds([state.activeId]);
  });

  document.querySelector(".actions").addEventListener("click", async (event) => {
    const action = event.target.closest("[data-action]")?.getAttribute("data-action");
    if (!action) return;
    const visible = visibleImageIds();
    const filtered = filteredIds();
    const selected = selectedIds();

    switch (action) {
      case "select-all":
        return send(MSG.SELECT_ALL);
      case "deselect-all":
        return send(MSG.DESELECT_ALL);
      case "invert":
        return send(MSG.INVERT_SELECTION);
      case "select-visible":
        return send(MSG.SELECT_IDS, { ids: visible });
      case "deselect-visible":
        return send(MSG.DESELECT_IDS, { ids: visible });
      case "select-filtered":
        return send(MSG.SELECT_IDS, { ids: filtered });
      case "deselect-filtered":
        return send(MSG.DESELECT_IDS, { ids: filtered });
      case "download-selected":
        return downloadIds(selected);
      case "download-visible":
        return downloadIds(visible);
      case "download-filtered":
        return downloadIds(filtered);
      case "export-json":
        return exportIds(selected.length ? selected : filtered, "json");
      case "export-csv":
        return exportIds(selected.length ? selected : filtered, "csv");
      case "save-collection": {
        const name = await askName("Nombre de la colección", "Nueva colección");
        if (!name) return;
        return send(MSG.SAVE_COLLECTION, { name, ids: selected.length ? selected : filtered });
      }
      case "save-history": {
        const name = await askName("Nombre de la sesión", "Sesión");
        if (!name) return;
        return send(MSG.SAVE_HISTORY_SNAPSHOT, { name });
      }
      case "manage-library":
        renderLibrary();
        ui.libraryDialog.showModal();
        return;
      case "delete-selected":
        return send(MSG.DELETE_IDS, { ids: selected });
      case "delete-visible":
        return send(MSG.DELETE_IDS, { ids: visible });
      case "clear-session":
        return send(MSG.CLEAR_SESSION, { saveHistory: true, name: "Sesión" });
      default:
        return;
    }
  });

  ui.libraryDialog.addEventListener("click", async (event) => {
    const loadId = event.target.getAttribute("data-load-collection");
    const delId = event.target.getAttribute("data-del-collection");
    if (loadId) {
      await send(MSG.LOAD_COLLECTION, { id: loadId });
      ui.libraryDialog.close();
    }
    if (delId) {
      await send(MSG.DELETE_COLLECTION, { id: delId });
      renderLibrary();
    }
  });

  document.getElementById("clear-collections").addEventListener("click", async () => {
    await send(MSG.CLEAR_COLLECTIONS);
    renderLibrary();
  });
  document.getElementById("clear-history").addEventListener("click", async () => {
    await send(MSG.CLEAR_HISTORY);
    renderLibrary();
  });
  document.getElementById("library-close").addEventListener("click", () => ui.libraryDialog.close());

  bindResize();
}

function bindResize() {
  let dragging = false;
  ui.resizeHandle.addEventListener("mousedown", (event) => {
    dragging = true;
    event.preventDefault();
  });
  window.addEventListener("mousemove", (event) => {
    if (!dragging) return;
    const rect = document.querySelector(".workspace").getBoundingClientRect();
    const width = Math.min(Math.max(rect.right - event.clientX, 200), rect.width * 0.5);
    ui.previewPane.style.width = `${width}px`;
    document.documentElement.style.setProperty("--preview-w", `${width}px`);
  });
  window.addEventListener("mouseup", () => {
    dragging = false;
  });
}

function connect() {
  port = chrome.runtime.connect({ name: "ui" });
  port.onMessage.addListener((message) => {
    if (message.type === MSG.SELECTION_PATCH) {
      const image = state.images.find((item) => item.id === message.id);
      if (image) image.selected = message.selected;
      patchVisibleRows();
      return;
    }
    if (message.type === MSG.STATE || message.type === MSG.IMAGES_UPDATED) {
      applyState(message);
    }
    if (message.type === MSG.DOWNLOAD_PROGRESS) {
      const extra = message.error ? ` · ${message.error}` : "";
      const mark = message.ok === false ? "error" : "ok";
      if (message.done >= message.total) {
        setStatus(`Descarga finalizada: ${message.total} recurso(s). Revisa la columna Descarga (OK/ERR).${extra}`);
      } else {
        setStatus(`Descargando ${message.done}/${message.total}: ${message.filename} (${mark})${extra}`);
      }
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    setTimeout(connect, 500);
  });
}

async function init() {
  if (new URLSearchParams(location.search).get("mode") === "tab") {
    document.documentElement.classList.add("mode-tab");
    document.body.classList.add("mode-tab");
    document.getElementById("btn-expand").hidden = true;
  }
  bindEvents();
  connect();
  const titles = await send(MSG.GET_TAB_TITLES);
  if (titles?.titles) state.tabTitles = titles.titles;
  const initial = await send(MSG.GET_STATE);
  if (initial?.ok) applyState(initial);
}

init();
