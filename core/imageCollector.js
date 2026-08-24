/**
 * Image Collector
 *
 * Detecta recursos de imagen vía webRequest y orquesta la captura local
 * siguiendo Capture Once, Use Many:
 *   1. Cuerpo original de red (DevTools Network, sin nueva petición)
 *   2. Copia local (IndexedDB)
 *   3. DOM / canvas
 * No se vuelve a pedir la imagen al origen.
 */

import {
  CAPTURE_METHODS,
  MAX_SESSION_IMAGES,
  PERSIST_DEBOUNCE_MS,
} from "../shared/constants.js";
import { MSG } from "../shared/messages.js";
import { createId, extractDomain, normalizeUrl } from "../utils/idUtils.js";
import { extractFilename } from "../utils/filenameUtils.js";
import { nowIso } from "../utils/dateUtils.js";
import { blobFromBytes, guessMimeFromUrl, isImageResource, normalizeMime, bytesFromNetworkPayload } from "../utils/mimeUtils.js";
import { requestDomCapture } from "./domCapture.js";
import {
  getResourceByUrl,
  storeResource,
} from "./localResourceManager.js";
import { loadSessionImages, saveSessionImages } from "../storage/storage.js";

/** @type {Map<string, object>} id → image */
const images = new Map();
/** @type {Map<string, string>} normalizedUrl → id */
const urlIndex = new Map();
/** @type {Set<(payload: object) => void>} */
const listeners = new Set();

let persistTimer = 0;
let notifyTimer = 0;
const NOTIFY_DEBOUNCE_MS = 160;
const CAPTURE_LIMIT = 2;
let captureRunning = 0;
let capturePaused = true;
/** @type {object[]} */
const captureQueue = [];

function headerValue(headers, name) {
  if (!headers) return "";
  const needle = name.toLowerCase();
  const found = headers.find((header) => header.name.toLowerCase() === needle);
  return found?.value || "";
}

function parseSize(details) {
  const length = headerValue(details.responseHeaders, "content-length");
  if (!length) return undefined;
  const size = Number(length);
  return Number.isFinite(size) && size >= 0 ? size : undefined;
}

function contentTypeOf(details) {
  return (
    normalizeMime(headerValue(details.responseHeaders, "content-type")) ||
    guessMimeFromUrl(details.url)
  );
}

function flushNotify() {
  notifyTimer = 0;
  const list = getImages();
  for (const listener of listeners) listener({ type: MSG.IMAGES_UPDATED, images: list });
}

function notify(immediate = false) {
  schedulePersist();
  updateBadge(images.size);
  if (immediate) {
    clearTimeout(notifyTimer);
    notifyTimer = 0;
    flushNotify();
    return;
  }
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(flushNotify, NOTIFY_DEBOUNCE_MS);
}

function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    saveSessionImages(getImages()).catch(() => {});
  }, PERSIST_DEBOUNCE_MS);
}

function updateBadge(count) {
  if (capturePaused) {
    chrome.action.setBadgeBackgroundColor({ color: "#cca700" });
    chrome.action.setBadgeText({ text: "II" });
    chrome.action.setTitle({ title: "Network Image Collector (en pausa)" });
    return;
  }
  const text = count > 9999 ? "9999+" : count ? String(count) : "";
  chrome.action.setBadgeBackgroundColor({ color: "#3b82f6" });
  chrome.action.setBadgeText({ text });
  chrome.action.setTitle({ title: "Network Image Collector" });
}

export function isCapturePaused() {
  return capturePaused;
}

export function setCapturePaused(paused) {
  capturePaused = Boolean(paused);
  if (capturePaused) captureQueue.length = 0;
  updateBadge(images.size);
}

function upsertImage(partial, { preferExisting = true } = {}) {
  const url = normalizeUrl(partial.url);
  if (!url) return null;

  const existingId = urlIndex.get(url);
  if (existingId && images.has(existingId)) {
    const current = images.get(existingId);
    const merged = {
      ...current,
      ...partial,
      id: current.id,
      url,
      selected: current.selected,
      locallyAvailable: current.locallyAvailable || partial.locallyAvailable,
      captureMethod: current.captureMethod || partial.captureMethod,
      reusedWithoutNetwork: current.reusedWithoutNetwork || partial.reusedWithoutNetwork,
      downloadStatus: current.downloadStatus,
      downloadFilename: current.downloadFilename,
      downloadError: current.downloadError,
      seenCount: (current.seenCount || 1) + 1,
    };
    if (preferExisting && partial.size && !current.size) merged.size = partial.size;
    images.set(current.id, merged);
    return merged;
  }

  if (images.size >= MAX_SESSION_IMAGES) return null;

  const id = partial.id || createId();
  const image = {
    id,
    url,
    filename: partial.filename || extractFilename(url),
    contentType: partial.contentType || guessMimeFromUrl(url) || "image/*",
    statusCode: partial.statusCode,
    size: partial.size,
    domain: partial.domain || extractDomain(url),
    pageUrl: partial.pageUrl || "",
    tabId: partial.tabId ?? -1,
    capturedAt: partial.capturedAt || nowIso(),
    selected: Boolean(partial.selected),
    locallyAvailable: Boolean(partial.locallyAvailable),
    captureMethod: partial.captureMethod || null,
    reusedWithoutNetwork: Boolean(partial.reusedWithoutNetwork),
    downloadStatus: partial.downloadStatus || null,
    downloadFilename: partial.downloadFilename || null,
    downloadError: partial.downloadError || null,
    seenCount: 1,
  };
  images.set(id, image);
  urlIndex.set(url, id);
  return image;
}

async function markLocal(id, method, reusedWithoutNetwork, size, contentType) {
  const image = images.get(id);
  if (!image) return;
  if (
    image.locallyAvailable &&
    image.captureMethod === method &&
    (size == null || image.size === size) &&
    (!contentType || image.contentType === contentType)
  ) {
    return;
  }
  images.set(id, {
    ...image,
    locallyAvailable: true,
    captureMethod: method,
    reusedWithoutNetwork,
    size: size ?? image.size,
    contentType: contentType || image.contentType,
  });
  notify();
}

async function persistBlob(image, blob, method, reusedWithoutNetwork) {
  if (!blob || !blob.size) return false;
  const typed = blobFromBytes(await blob.arrayBuffer(), blob.type || image.contentType);
  await storeResource({
    id: image.id,
    url: image.url,
    blob: typed,
    contentType: typed.type,
    captureMethod: method,
    capturedAt: nowIso(),
  });
  await markLocal(image.id, method, reusedWithoutNetwork, typed.size, typed.type);
  return true;
}

/**
 * Nivel 3: pide al content script una copia desde el DOM (canvas, blob, data URL).
 * No genera una nueva petición al servidor de origen.
 * @param {object} image
 */
async function captureFromDom(image) {
  const response = await requestDomCapture(image.tabId, image.url, image.contentType);
  if (!response?.ok) return false;
  const bytes = bytesFromNetworkPayload(response);
  if (!bytes?.byteLength) return false;
  const blob = blobFromBytes(bytes, response.contentType || image.contentType);
  const method = response.method || CAPTURE_METHODS.DOM;
  return persistBlob(image, blob, method, method !== CAPTURE_METHODS.NETWORK);
}

/**
 * Intenta obtener una copia reutilizable sin nueva solicitud de red.
 * No ejecuta el nivel 5 aquí: eso queda reservado al momento de descargar.
 * @param {object} image
 */
async function captureReusableCopy(image) {
  const existing = await getResourceByUrl(image.url);
  if (existing?.blob) {
    if (existing.id !== image.id) {
      await storeResource({
        ...existing,
        id: image.id,
        captureMethod: CAPTURE_METHODS.LOCAL_COPY,
      });
    }
    await markLocal(image.id, CAPTURE_METHODS.LOCAL_COPY, true, existing.blob.size);
    return;
  }

  if (await captureFromDom(image)) return;
}

function handleCompleted(details) {
  if (capturePaused) return;
  if (details.tabId < 0 && details.tabId !== -1) return;
  if (details.statusCode && details.statusCode >= 400) return;

  const contentType = contentTypeOf(details);
  if (!isImageResource({ type: details.type, url: details.url, contentType })) return;

  const image = upsertImage({
    url: details.url,
    filename: extractFilename(details.url),
    contentType: contentType || guessMimeFromUrl(details.url) || "image/*",
    statusCode: details.statusCode,
    size: parseSize(details),
    domain: extractDomain(details.url),
    pageUrl: details.initiator || details.documentUrl || "",
    tabId: details.tabId,
    capturedAt: nowIso(),
  });

  if (!image) return;
  notify();
  enqueueCapture(image);
}

function enqueueCapture(image) {
  if (!image || image.locallyAvailable) return;
  captureQueue.push(image);
  pumpCapture();
}

function pumpCapture() {
  while (captureRunning < CAPTURE_LIMIT && captureQueue.length) {
    const image = captureQueue.shift();
    if (!image || image.locallyAvailable) continue;
    captureRunning += 1;
    captureReusableCopy(image)
      .catch(() => {})
      .finally(() => {
        captureRunning -= 1;
        pumpCapture();
      });
  }
}

/**
 * Ingesta de URLs descubiertas en el DOM (complementa webRequest).
 * @param {number} tabId
 * @param {string} pageUrl
 * @param {Array<{ url: string, width?: number, height?: number }>} entries
 */
export async function ingestDomUrls(tabId, pageUrl, entries) {
  if (capturePaused) return;
  let changed = false;

  for (const entry of entries || []) {
    const url = normalizeUrl(entry.url);
    if (!url) continue;
    if (!isImageResource({ url, contentType: guessMimeFromUrl(url), type: "image" }) && !url.startsWith("blob:") && !url.startsWith("data:image/")) {
      continue;
    }

    const existed = urlIndex.has(url);
    const image = upsertImage({
      url,
      filename: extractFilename(url),
      contentType: guessMimeFromUrl(url) || "image/*",
      domain: extractDomain(url),
      pageUrl,
      tabId,
      capturedAt: nowIso(),
    });
    if (!image) continue;
    changed = true;
    if (!existed && !image.locallyAvailable) enqueueCapture(image);
  }

  if (changed) notify();
}

/**
 * Cuerpo original de la respuesta de red (equivalente a Network → preview → Guardar).
 * @param {{ url: string, tabId: number, pageUrl?: string, buffer: ArrayBuffer|Uint8Array, contentType?: string, statusCode?: number, size?: number }} payload
 */
export async function ingestNetworkBody(payload) {
  if (capturePaused) return null;
  const image = upsertImage({
    url: payload.url,
    filename: extractFilename(payload.url),
    contentType: payload.contentType || guessMimeFromUrl(payload.url) || "image/*",
    statusCode: payload.statusCode,
    size: payload.size,
    domain: extractDomain(payload.url),
    pageUrl: payload.pageUrl || "",
    tabId: payload.tabId,
    capturedAt: nowIso(),
  });
  if (!image) return null;
  const bytes = bytesFromNetworkPayload(payload);
  if (!bytes?.byteLength) return null;
  const blob = blobFromBytes(bytes, payload.contentType || image.contentType);
  await persistBlob(image, blob, CAPTURE_METHODS.NETWORK_BODY, true);
  return image;
}

/**
 * Almacena un blob enviado por el content script.
 * @param {{ url: string, tabId: number, pageUrl?: string, buffer: ArrayBuffer, contentType?: string, method?: string }} payload
 */
export async function ingestDomCapture(payload) {
  if (capturePaused) return null;
  const image = upsertImage({
    url: payload.url,
    filename: extractFilename(payload.url),
    contentType: payload.contentType || guessMimeFromUrl(payload.url) || "image/*",
    domain: extractDomain(payload.url),
    pageUrl: payload.pageUrl || "",
    tabId: payload.tabId,
    capturedAt: nowIso(),
  });
  if (!image) return null;
  const bytes = bytesFromNetworkPayload(payload);
  if (!bytes?.byteLength) return null;
  const blob = blobFromBytes(bytes, payload.contentType || image.contentType);
  const method = payload.method || CAPTURE_METHODS.DOM;
  await persistBlob(image, blob, method, method !== CAPTURE_METHODS.NETWORK);
  return image;
}

export function getImages() {
  return [...images.values()];
}

export function getImage(id) {
  return images.get(id) || null;
}

export function getImagesByIds(ids) {
  return ids.map((id) => images.get(id)).filter(Boolean);
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markDownloadResult(id, result) {
  const image = images.get(id);
  if (!image) return;
  images.set(id, {
    ...image,
    downloadStatus: result.ok ? "ok" : "error",
    downloadFilename: result.filename || image.downloadFilename || null,
    downloadError: result.ok ? null : (result.error || "Error de descarga"),
    downloadedAt: result.ok ? new Date().toISOString() : image.downloadedAt,
  });
  notify();
}

export function setSelected(id, selected) {
  const image = images.get(id);
  const value = Boolean(selected);
  if (!image || image.selected === value) return;
  images.set(id, { ...image, selected: value });
  schedulePersist();
  for (const listener of listeners) listener({ type: MSG.SELECTION_PATCH, id, selected: value });
}

export function applySelection(ids, selected) {
  const set = new Set(ids);
  for (const [id, image] of images) {
    if (set.has(id)) images.set(id, { ...image, selected: Boolean(selected) });
  }
  notify(true);
}

export function selectAll(selected) {
  for (const [id, image] of images) {
    images.set(id, { ...image, selected: Boolean(selected) });
  }
  notify(true);
}

export function invertSelection() {
  for (const [id, image] of images) {
    images.set(id, { ...image, selected: !image.selected });
  }
  notify(true);
}

export function deleteByIds(ids) {
  for (const id of ids) {
    const image = images.get(id);
    if (!image) continue;
    images.delete(id);
    if (urlIndex.get(image.url) === id) urlIndex.delete(image.url);
  }
  notify(true);
}

export function replaceSession(list) {
  images.clear();
  urlIndex.clear();
  for (const image of list || []) {
    images.set(image.id, { ...image });
    urlIndex.set(normalizeUrl(image.url), image.id);
  }
  notify(true);
}

export async function clearSession() {
  images.clear();
  urlIndex.clear();
  notify(true);
  await saveSessionImages([]);
}

export async function restoreSession() {
  const stored = await loadSessionImages();
  images.clear();
  urlIndex.clear();
  for (const image of stored) {
    images.set(image.id, image);
    urlIndex.set(normalizeUrl(image.url), image.id);
  }
  updateBadge(images.size);
}

export function initImageCollector() {
  chrome.webRequest.onCompleted.addListener(
    handleCompleted,
    {
      urls: ["<all_urls>"],
      types: ["image", "object", "xmlhttprequest", "media", "other"],
    },
    ["responseHeaders"],
  );
}

export async function markResourceLocal(id, method, reusedWithoutNetwork, size, contentType) {
  await markLocal(id, method, reusedWithoutNetwork, size, contentType);
}
