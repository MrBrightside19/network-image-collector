/**
 * Content script (solo lectura).
 * No modifica el DOM de la página ni su comportamiento.
 *
 * Captura copias locales SIN nueva petición de red:
 * - data: / blob: ya en memoria
 * - fetch same-origin con cache: 'only-if-cached' (sin ir a red si no está en caché)
 * - canvas del <img> ya renderizado (sin red; re-codifica manteniendo JPEG/WEBP/PNG)
 */

const MSG = {
  CAPTURE_URLS: "CAPTURE_URLS",
  REQUEST_DOM_CAPTURE: "REQUEST_DOM_CAPTURE",
  DOM_CAPTURE: "DOM_CAPTURE",
  SET_CAPTURE_PAUSED: "SET_CAPTURE_PAUSED",
};

const SCAN_DEBOUNCE_MS = 600;
const MAX_BATCH = 200;
const MIN_CAPTURE_EDGE = 24;

let scanTimer = 0;
let capturePaused = true;
let dead = false;
const capturing = new Set();
const isTopFrame = window === window.top;
let keepalivePort = null;
let keepaliveTimer = 0;
let observer = null;

function isContextValid() {
  if (dead) return false;
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    dead = true;
    return false;
  }
}

function consumeLastError() {
  try {
    if (!chrome.runtime?.id) {
      dead = true;
      return;
    }
    void chrome.runtime.lastError;
  } catch {
    dead = true;
  }
}

function tearDown() {
  dead = true;
  capturePaused = true;
  clearTimeout(scanTimer);
  clearTimeout(keepaliveTimer);
  scanTimer = 0;
  keepaliveTimer = 0;
  try {
    observer?.disconnect();
  } catch {
    /* observer ya inactivo */
  }
  if (keepalivePort) {
    const port = keepalivePort;
    keepalivePort = null;
    try {
      port.disconnect();
    } catch {
      /* el canal ya estaba cerrado */
    }
  }
}

function stopKeepalive() {
  clearTimeout(keepaliveTimer);
  keepaliveTimer = 0;
  if (!keepalivePort) {
    consumeLastError();
    return;
  }
  const port = keepalivePort;
  keepalivePort = null;
  try {
    port.disconnect();
  } catch {
    /* el canal ya estaba cerrado (bfcache, SW, navegación) */
  }
  consumeLastError();
  if (dead) tearDown();
}

function connectKeepalive() {
  if (!isContextValid()) {
    tearDown();
    return;
  }
  if (!isTopFrame || capturePaused || keepalivePort) return;
  if (document.visibilityState !== "visible") return;
  try {
    const port = chrome.runtime.connect({ name: "keepalive" });
    keepalivePort = port;
    port.onDisconnect.addListener(() => {
      consumeLastError();
      if (keepalivePort === port) keepalivePort = null;
      if (!isContextValid()) {
        tearDown();
        return;
      }
      if (capturePaused || document.visibilityState !== "visible") return;
      clearTimeout(keepaliveTimer);
      keepaliveTimer = setTimeout(connectKeepalive, 800);
    });
  } catch {
    consumeLastError();
    keepalivePort = null;
    if (!isContextValid()) {
      tearDown();
      return;
    }
    if (!capturePaused && document.visibilityState === "visible") {
      keepaliveTimer = setTimeout(connectKeepalive, 1500);
    }
  }
}

function isSkippableUrl(url) {
  if (!url) return true;
  if (url.startsWith("chrome://") || url.startsWith("chrome-extension://")) return true;
  if (url.startsWith("about:") || url.startsWith("moz-extension://")) return true;
  return false;
}

function collectCssBackgroundUrls(element) {
  const urls = [];
  try {
    const style = getComputedStyle(element);
    const bg = `${style.backgroundImage} ${style.maskImage}`;
    const regex = /url\(["']?([^"')]+)["']?\)/g;
    let match;
    while ((match = regex.exec(bg))) {
      urls.push(match[1]);
    }
  } catch {
    /* getComputedStyle puede fallar en elementos extraños */
  }
  return urls;
}

function collectImageUrls() {
  const found = [];
  const seen = new Set();

  const add = (raw, extra = {}) => {
    try {
      if (!raw || isSkippableUrl(raw)) return;
      let url = raw;
      try {
        url = new URL(raw, document.baseURI).toString();
      } catch {
        return;
      }
      if (seen.has(url)) return;
      seen.add(url);
      found.push({ url, ...extra });
    } catch {
      /* página en teardown o contexto de extensión invalidado */
    }
  };

  for (const img of document.images) {
    add(img.currentSrc || img.src, {
      width: img.naturalWidth || undefined,
      height: img.naturalHeight || undefined,
    });
    if (img.srcset) {
      for (const part of img.srcset.split(",")) {
        add(part.trim().split(/\s+/)[0]);
      }
    }
  }

  for (const source of document.querySelectorAll("source[srcset], source[src]")) {
    if (source.srcset) {
      for (const part of source.srcset.split(",")) add(part.trim().split(/\s+/)[0]);
    }
    if (source.src) add(source.src);
  }

  for (const image of document.querySelectorAll("image, image[*|href]")) {
    add(image.getAttribute("href") || image.getAttribute("xlink:href") || image.href?.baseVal);
  }

  for (const el of document.querySelectorAll("[style]")) {
    for (const url of collectCssBackgroundUrls(el)) add(url);
  }

  return found;
}

function sendQuiet(payload) {
  if (!isContextValid()) {
    tearDown();
    return;
  }
  try {
    chrome.runtime.sendMessage(payload, () => {
      if (!isContextValid()) {
        tearDown();
        return;
      }
      consumeLastError();
    });
  } catch {
    tearDown();
  }
}

function reportUrls() {
  if (capturePaused || !isContextValid()) return;
  let entries = [];
  try {
    entries = collectImageUrls().slice(0, MAX_BATCH);
  } catch {
    tearDown();
    return;
  }
  if (!entries.length) return;
  sendQuiet({
    type: MSG.CAPTURE_URLS,
    pageUrl: location.href,
    entries,
  });
}

function scheduleScan() {
  if (capturePaused || !isContextValid()) return;
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    reportUrls();
    pumpAutoCapture();
  }, SCAN_DEBOUNCE_MS);
}

function normalizeCaptureUrl(url) {
  try {
    const parsed = new URL(url, document.baseURI);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return String(url || "").split("#")[0];
  }
}

function urlFilename(url) {
  try {
    const name = decodeURIComponent(new URL(url, document.baseURI).pathname.split("/").pop() || "");
    return name.split("?")[0];
  } catch {
    return "";
  }
}

function urlsMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = normalizeCaptureUrl(a);
  const nb = normalizeCaptureUrl(b);
  if (na === nb) return true;
  try {
    const ua = new URL(na);
    const ub = new URL(nb);
    if (ua.origin + ua.pathname === ub.origin + ub.pathname) return true;
  } catch {
    /* ignore */
  }
  const fa = urlFilename(a);
  const fb = urlFilename(b);
  return Boolean(fa && fa === fb && fa.length > 4);
}

function findMatchingElement(targetUrl) {
  const matches = [];
  for (const img of document.images) {
    const candidates = [img.currentSrc, img.src];
    if (img.srcset) {
      for (const part of img.srcset.split(",")) candidates.push(part.trim().split(/\s+/)[0]);
    }
    if (candidates.some((src) => urlsMatch(src, targetUrl))) {
      matches.push(img);
    }
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    return matches.find((img) => img.naturalWidth > 0) || matches[0];
  }
  const targetName = urlFilename(targetUrl);
  if (!targetName) return null;
  const byName = [...document.images].filter((img) => urlFilename(img.currentSrc || img.src) === targetName);
  return byName.length === 1 ? byName[0] : null;
}

function encodeSpec(url, hintMime) {
  const mime = String(hintMime || "").toLowerCase();
  const lower = String(url || "").toLowerCase();
  if (mime.includes("jpeg") || mime.includes("jpg") || /\.jpe?g(\?|#|$)/.test(lower)) {
    return { type: "image/jpeg", quality: 0.92 };
  }
  if (mime.includes("webp") || /\.webp(\?|#|$)/.test(lower)) {
    return { type: "image/webp", quality: 0.92 };
  }
  if (mime.includes("gif") || /\.gif(\?|#|$)/.test(lower)) {
    return { type: "image/png" };
  }
  return { type: "image/png" };
}

async function captureDataUrl(url) {
  const comma = url.indexOf(",");
  if (comma === -1) return null;
  const header = url.slice(5, comma);
  const payload = url.slice(comma + 1);
  const mime = header.split(";")[0] || "image/png";
  const isBase64 = /;base64/i.test(header);
  const binary = isBase64 ? atob(payload) : decodeURIComponent(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { buffer: bytes.buffer, contentType: mime, method: "data-url" };
}

async function captureBlobUrl(url) {
  const response = await fetch(url);
  const blob = await response.blob();
  const buffer = await blob.arrayBuffer();
  return { buffer, contentType: blob.type || "application/octet-stream", method: "blob" };
}

/**
 * Misma origen + caché HTTP de la pestaña: bytes originales, sin ir al CDN.
 */
async function captureFromPageCache(url) {
  let parsed;
  try {
    parsed = new URL(url, document.baseURI);
  } catch {
    return null;
  }
  if (parsed.origin !== location.origin) return null;
  const response = await fetch(url, {
    method: "GET",
    cache: "only-if-cached",
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
  });
  if (!response.ok) return null;
  const blob = await response.blob();
  if (!blob.size) return null;
  const buffer = await blob.arrayBuffer();
  return {
    buffer,
    contentType: blob.type || "application/octet-stream",
    method: "browser-cache",
  };
}

/**
 * Lee píxeles del <img> ya mostrado. No genera tráfico.
 * Recodifica en el MIME original (JPEG se guarda como JPEG, no como PNG).
 */
async function captureFromCanvas(img, url, hintMime) {
  if (!img.naturalWidth || !img.naturalHeight) return null;
  if (img.naturalWidth < MIN_CAPTURE_EDGE && img.naturalHeight < MIN_CAPTURE_EDGE) return null;
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  ctx.drawImage(img, 0, 0);
  const spec = encodeSpec(url, hintMime);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, spec.type, spec.quality));
  if (!blob || !blob.size) return null;
  const buffer = await blob.arrayBuffer();
  return { buffer, contentType: blob.type || spec.type, method: "dom-canvas" };
}

function toBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function packCapture(result) {
  if (!result?.buffer) return null;
  const base64 = toBase64(result.buffer);
  if (!base64) return null;
  return {
    contentType: result.contentType,
    method: result.method,
    base64,
  };
}

async function captureUrl(url, hintMime) {
  if (!url || isSkippableUrl(url)) return null;
  if (capturing.has(url)) return null;
  capturing.add(url);
  try {
    if (url.startsWith("data:image/")) return await captureDataUrl(url);
    if (url.startsWith("blob:")) return await captureBlobUrl(url);

    const fromCache = await captureFromPageCache(url).catch(() => null);
    if (fromCache) return fromCache;

    const img = findMatchingElement(url);
    if (img) {
      return await captureFromCanvas(img, url, hintMime);
    }
    return null;
  } catch {
    return null;
  } finally {
    capturing.delete(url);
  }
}

function setPaused(paused) {
  if (!isContextValid()) {
    tearDown();
    return;
  }
  capturePaused = Boolean(paused);
  if (capturePaused) {
    clearTimeout(scanTimer);
    observer?.disconnect();
    stopKeepalive();
    return;
  }
  startScanning();
  connectKeepalive();
}

try {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    if (message?.type === MSG.SET_CAPTURE_PAUSED) {
      setPaused(message.paused);
      sendResponse({ ok: true });
      return;
    }
    if (message?.type !== MSG.REQUEST_DOM_CAPTURE) return;
    captureUrl(message.url, message.contentType)
      .then((result) => {
        if (!isContextValid()) return;
        const packed = packCapture(result);
        if (!packed) {
          sendResponse({ ok: false });
          return;
        }
        sendResponse({ ok: true, ...packed });
      })
      .catch(() => {
        try {
          sendResponse({ ok: false });
        } catch {
          tearDown();
        }
      });
    return true;
  });
} catch {
  tearDown();
}

const autoCaptured = new Set();
let autoRunning = 0;
const AUTO_LIMIT = 2;

function pumpAutoCapture() {
  if (capturePaused || !isContextValid()) return;
  if (autoRunning >= AUTO_LIMIT) return;
  const next = [...document.images].find((img) => {
    const url = img.currentSrc || img.src;
    return url && !autoCaptured.has(url) && !capturing.has(url) && img.naturalWidth >= MIN_CAPTURE_EDGE;
  });
  if (!next) return;
  const url = next.currentSrc || next.src;
  autoCaptured.add(url);
  autoRunning += 1;
  captureUrl(url, "")
    .then((result) => {
      if (!isContextValid()) return;
      const packed = packCapture(result);
      if (!packed) return;
      sendQuiet({
        type: MSG.DOM_CAPTURE,
        url,
        ...packed,
      });
    })
    .catch(() => {})
    .finally(() => {
      autoRunning -= 1;
      pumpAutoCapture();
    });
}

observer = new MutationObserver(() => {
  if (!isContextValid()) {
    tearDown();
    return;
  }
  scheduleScan();
});

try {
  chrome.storage.session.get("nic.paused", (result) => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    consumeLastError();
    if (result?.["nic.paused"] === false) {
      setPaused(false);
    }
  });
} catch {
  tearDown();
}

function startScanning() {
  if (capturePaused || !isContextValid()) return;
  scheduleScan();
  if (document.readyState === "complete") {
    scheduleScan();
  } else {
    window.addEventListener("load", scheduleScan, { once: true });
  }
  if (document.documentElement) {
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "style", "href"],
    });
  }
}

if (isTopFrame) {
  window.addEventListener("pagehide", () => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    stopKeepalive();
  });
  window.addEventListener("freeze", () => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    stopKeepalive();
  });
  window.addEventListener("pageshow", () => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    connectKeepalive();
  });
  document.addEventListener("visibilitychange", () => {
    if (!isContextValid()) {
      tearDown();
      return;
    }
    if (document.visibilityState === "visible") connectKeepalive();
    else stopKeepalive();
  });
}
