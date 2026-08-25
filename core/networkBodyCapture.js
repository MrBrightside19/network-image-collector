/**
 * Captura el cuerpo original de las imágenes en la pestaña activa,
 * igual que DevTools → Network → getContent, sin tener F12 abierto.
 *
 * Chrome muestra un aviso amarillo solo en esa pestaña (no en todo el navegador).
 * Si DevTools está abierto, el attach falla y captura el panel de DevTools.
 */

import { ingestNetworkBody } from "./imageCollector.js";
import { decodeBase64, isImageResource, normalizeMime } from "../utils/mimeUtils.js";
import { detachIfOurs, ensureAttached, isAttachedByUs, markDetached, sendCommand } from "./debuggerSession.js";
import { chromeNs } from "../shared/env.js";

const pending = new Map();
let activeTabId = -1;
let capturePaused = true;

function pendingKey(tabId, requestId) {
  return `${tabId}:${requestId}`;
}

function isHttpUrl(url) {
  return Boolean(url && (url.startsWith("http://") || url.startsWith("https://")));
}

function isImageNetworkResponse(params) {
  const mime = normalizeMime(params.response?.mimeType);
  const url = params.response?.url || "";
  const type = params.type;
  if (type === "Image") return true;
  return isImageResource({ type: type === "Image" ? "image" : type, url, contentType: mime });
}

function decodeBody(body, base64Encoded) {
  if (base64Encoded) return decodeBase64(body || "");
  return new TextEncoder().encode(body || "");
}

async function enableNetwork(tabId) {
  await sendCommand(tabId, "Network.enable", {
    maxResourceBufferSize: 50 * 1024 * 1024,
    maxTotalBufferSize: 150 * 1024 * 1024,
  });
  await sendCommand(tabId, "Page.enable").catch(() => {});
}

async function focusTab(tabId) {
  if (capturePaused) return;
  if (!tabId || tabId < 0) return;
  if (activeTabId === tabId && isAttachedByUs(tabId)) return;

  if (activeTabId > 0 && activeTabId !== tabId) {
    await detachIfOurs(activeTabId);
    pending.clear();
  }
  activeTabId = tabId;

  try {
    const mode = await ensureAttached(tabId);
    if (mode !== "ours") return;
    await enableNetwork(tabId);
  } catch {
    /* DevTools u otro debugger tiene la pestaña */
  }
}

async function captureBody(tabId, requestId) {
  const key = pendingKey(tabId, requestId);
  const info = pending.get(key);
  if (!info) return;

  let result;
  try {
    result = await sendCommand(tabId, "Network.getResponseBody", { requestId });
  } catch {
    pending.delete(key);
    return;
  }
  pending.delete(key);
  if (info.status && info.status >= 400) return;

  const bytes = decodeBody(result.body || "", Boolean(result.base64Encoded));
  if (!bytes?.byteLength) return;

  let pageUrl = "";
  try {
    const tab = await chrome.tabs.get(tabId);
    pageUrl = tab?.url || "";
  } catch {
    /* pestaña cerrada */
  }

  await ingestNetworkBody({
    url: info.url,
    tabId,
    pageUrl,
    buffer: bytes,
    contentType: info.mimeType,
    statusCode: info.status,
    size: bytes.byteLength,
  });
}

function onEvent(source, method, params) {
  if (capturePaused) return;
  const tabId = source.tabId;
  if (!tabId) return;

  if (method === "Network.responseReceived") {
    if (!isImageNetworkResponse(params)) return;
    pending.set(pendingKey(tabId, params.requestId), {
      url: params.response.url,
      mimeType: normalizeMime(params.response.mimeType) || params.response.mimeType,
      status: params.response.status,
    });
    return;
  }

  if (method === "Network.loadingFinished") {
    if (!pending.has(pendingKey(tabId, params.requestId))) return;
    captureBody(tabId, params.requestId).catch(() => {});
    return;
  }

  if (method === "Network.loadingFailed") {
    pending.delete(pendingKey(tabId, params.requestId));
  }
}

async function attachActive() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id && isHttpUrl(tab.url || tab.pendingUrl)) {
    await focusTab(tab.id);
  }
}

export function initNetworkBodyCapture() {
  const api = chromeNs("debugger");
  if (!api?.attach) return;

  api.onEvent.addListener(onEvent);
  api.onDetach.addListener((source, reason) => {
    if (source.tabId) markDetached(source.tabId);
    if (capturePaused || reason === "canceled_by_user") return;
    if (source.tabId === activeTabId && reason !== "target_closed") {
      setTimeout(() => focusTab(source.tabId), 400);
    }
  });

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    chrome.tabs.get(tabId).then((tab) => {
      if (isHttpUrl(tab?.url)) focusTab(tabId);
    }).catch(() => {});
  });

  chrome.webNavigation?.onBeforeNavigate.addListener((details) => {
    if (details.frameId === 0 && details.tabId === activeTabId && isHttpUrl(details.url)) {
      pending.clear();
      focusTab(details.tabId);
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (tab.active && changeInfo.status === "loading" && isHttpUrl(tab.url)) {
      focusTab(tabId);
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === activeTabId) activeTabId = -1;
    markDetached(tabId);
  });
}

export async function setNetworkCapturePaused(paused) {
  capturePaused = Boolean(paused);
  if (capturePaused) {
    pending.clear();
    const tabId = activeTabId;
    activeTabId = -1;
    if (tabId > 0) await detachIfOurs(tabId);
    return;
  }
  await attachActive();
}

export function getNetworkCaptureTabId() {
  return activeTabId;
}
