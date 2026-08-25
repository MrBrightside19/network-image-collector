/**
 * Captura el cuerpo original de las imágenes en Firefox.
 * Chrome MV3 no expone el body con webRequest; Firefox sí, con filterResponseData.
 * El filtro debe reescribir los bytes a la página; si no, la imagen no se pinta.
 */

import { ingestNetworkBody, isCapturePaused } from "./imageCollector.js";
import { guessMimeFromUrl, isImageResource, sniffImageMime } from "../utils/mimeUtils.js";
import { hasFilterResponseData } from "../shared/env.js";

const MAX_BODY_BYTES = 40 * 1024 * 1024;
const FILTER_TYPES = ["image", "object", "xmlhttprequest", "media", "other"];

function concatChunks(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function shouldIntercept(details) {
  if (isCapturePaused()) return false;
  if (details.tabId < 0 && details.tabId !== -1) return false;
  if (details.method && details.method !== "GET") return false;
  return isImageResource({
    type: details.type,
    url: details.url,
    contentType: guessMimeFromUrl(details.url),
  });
}

function attachFilter(details) {
  let filter;
  try {
    filter = chrome.webRequest.filterResponseData(details.requestId);
  } catch {
    return;
  }

  const chunks = [];
  let total = 0;
  let truncated = false;

  filter.ondata = (event) => {
    try {
      filter.write(event.data);
    } catch {
      return;
    }
    if (truncated) return;
    const chunk = new Uint8Array(event.data);
    if (total + chunk.byteLength > MAX_BODY_BYTES) {
      truncated = true;
      chunks.length = 0;
      return;
    }
    chunks.push(chunk);
    total += chunk.byteLength;
  };

  const finish = () => {
    try {
      filter.disconnect();
    } catch {
      try {
        filter.close();
      } catch {
        /* ya cerrado */
      }
    }
    if (truncated || isCapturePaused() || !chunks.length) return;
    const bytes = concatChunks(chunks);
    if (!bytes.byteLength) return;
    const sniffed = sniffImageMime(bytes);
    const contentType = sniffed || guessMimeFromUrl(details.url) || "image/*";
    if (!sniffed && details.type !== "image" && !contentType.startsWith("image/")) return;
    ingestNetworkBody({
      url: details.url,
      tabId: details.tabId,
      pageUrl: details.originUrl || details.documentUrl || details.initiator || "",
      buffer: bytes,
      contentType,
      size: bytes.byteLength,
    }).catch(() => {});
  };

  filter.onstop = finish;
  filter.onerror = () => {
    try {
      filter.disconnect();
    } catch {
      /* ignore */
    }
  };
}

export function initFirefoxStreamCapture() {
  if (!hasFilterResponseData()) return;

  const listener = (details) => {
    if (!shouldIntercept(details)) return;
    attachFilter(details);
  };

  const filter = { urls: ["<all_urls>"], types: FILTER_TYPES };
  try {
    chrome.webRequest.onBeforeRequest.addListener(listener, filter, ["blocking"]);
  } catch {
    chrome.webRequest.onBeforeRequest.addListener(listener, filter);
  }
}
