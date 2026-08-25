/**
 * Descargas desde la copia ya recibida (cuerpo de red o DOM).
 * Nunca genera una petición nueva al origen.
 */

import { MSG } from "../shared/messages.js";
import { CAPTURE_METHODS, DOWNLOAD_CONCURRENCY, DOWNLOAD_FOLDER, PREVIEW_MAX_EDGE } from "../shared/constants.js";
import { uniquifyFilename, filenameForMime } from "../utils/filenameUtils.js";
import { recordDownloadTelemetry } from "../storage/storage.js";
import { getResourceById, getResourceByUrl, storeResource, getDisplayPayload } from "./localResourceManager.js";
import { getImage, ingestNetworkBody, markDownloadResult, markResourceLocal } from "./imageCollector.js";
import { nowIso } from "../utils/dateUtils.js";
import { blobFromBytes, encodeBase64, bytesFromNetworkPayload, sniffImageMime, toUint8Array } from "../utils/mimeUtils.js";
import { requestDomCapture } from "./domCapture.js";
import { getPageResourceBytes, getPageResourceBytesBatch } from "./pageResourceCapture.js";
import { hasOffscreen, chromeNs } from "../shared/env.js";

async function blobFromLocal(image) {
  const byId = await getResourceById(image.id);
  if (byId?.blob) return { blob: byId.blob, method: byId.captureMethod || CAPTURE_METHODS.LOCAL_COPY };
  const byUrl = await getResourceByUrl(image.url);
  if (byUrl?.blob) return { blob: byUrl.blob, method: CAPTURE_METHODS.LOCAL_COPY };
  return null;
}

async function blobFromDom(image) {
  try {
    const response = await requestDomCapture(image.tabId, image.url, image.contentType);
    if (!response?.ok) return null;
    const bytes = bytesFromNetworkPayload(response);
    if (!bytes?.byteLength) return null;
    const blob = blobFromBytes(bytes, response.contentType || image.contentType);
    await storeResource({
      id: image.id,
      url: image.url,
      blob,
      contentType: blob.type,
      captureMethod: response.method || CAPTURE_METHODS.DOM,
      capturedAt: nowIso(),
    });
    return { blob, method: response.method || CAPTURE_METHODS.DOM };
  } catch {
    return null;
  }
}

async function persistCaptured(image, blob, method) {
  await storeResource({
    id: image.id,
    url: image.url,
    blob,
    contentType: blob.type,
    captureMethod: method,
    capturedAt: nowIso(),
  });
  return { blob, method, reusedWithoutNetwork: true };
}

async function blobFromDevtoolsHar(image) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: MSG.GET_HAR_CONTENT,
      url: image.url,
    });
    const bytes = bytesFromNetworkPayload(response);
    if (!response?.ok || !bytes?.byteLength) return null;
    const blob = blobFromBytes(bytes, response.contentType || image.contentType);
    return persistCaptured(image, blob, CAPTURE_METHODS.NETWORK_BODY);
  } catch {
    return null;
  }
}

async function blobFromPageResource(image) {
  const captured = await getPageResourceBytes(image.tabId, image.url);
  if (!captured?.bytes?.byteLength) return null;
  const blob = blobFromBytes(captured.bytes, captured.mimeType || image.contentType);
  return persistCaptured(image, blob, CAPTURE_METHODS.NETWORK_BODY);
}

/**
 * 1) Copia local  2) DOM  3) HAR de DevTools  4) recurso ya cargado en la pestaña.
 */
export async function resolveBlob(image) {
  const local = await blobFromLocal(image);
  if (local) {
    return { ...local, reusedWithoutNetwork: true };
  }

  const dom = await blobFromDom(image);
  if (dom) {
    return { ...dom, reusedWithoutNetwork: true };
  }

  const har = await blobFromDevtoolsHar(image);
  if (har) return har;

  const page = await blobFromPageResource(image);
  if (page) return page;

  throw new Error(
    "No hay copia local de esta imagen. Activa la extensión y recarga la pestaña para capturar las imágenes, o abre las herramientas de desarrollador (F12) antes de que carguen.",
  );
}

async function prefetchMissingBodies(images) {
  const missingByTab = new Map();
  for (const image of images) {
    if (!image || image.tabId < 0) continue;
    const local = await blobFromLocal(image);
    if (local) continue;
    const list = missingByTab.get(image.tabId) || [];
    list.push(image);
    missingByTab.set(image.tabId, list);
  }

  for (const [tabId, list] of missingByTab) {
    const captured = await getPageResourceBytesBatch(tabId, list.map((item) => item.url));
    for (const image of list) {
      const item = captured.get(image.url)
        || [...captured.entries()].find(([url]) => url.split("?")[0] === image.url.split("?")[0])?.[1];
      if (!item?.bytes?.byteLength) continue;
      try {
        await ingestNetworkBody({
          url: image.url,
          tabId: image.tabId,
          pageUrl: image.pageUrl,
          buffer: item.bytes,
          contentType: item.mimeType || image.contentType,
          size: item.bytes.byteLength,
        });
      } catch {
        /* se intentará de nuevo en resolveBlob */
      }
    }
  }
}

/**
 * Resuelve el recurso y lo serializa para que la UI lo descargue con blob URL
 * (el service worker no puede crear object URLs).
 * @param {string} id
 */
export async function resolveResourcePayload(id) {
  const image = getImage(id);
  if (!image) throw new Error("Imagen no encontrada");
  const resolved = await resolveBlob(image);
  const bytes = toUint8Array(await resolved.blob.arrayBuffer());
  if (!bytes?.byteLength) throw new Error("La copia local está vacía");
  const mime = sniffImageMime(bytes) || resolved.blob.type || image.contentType || "application/octet-stream";
  const blob = blobFromBytes(bytes, mime);
  await markResourceLocal(image.id, resolved.method, resolved.reusedWithoutNetwork, blob.size);
  await recordDownloadTelemetry(resolved.reusedWithoutNetwork ? "local" : "network");
  return {
    buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    contentType: blob.type,
    filename: filenameForMime(image.filename || "image", blob.type),
    method: resolved.method,
    reusedWithoutNetwork: resolved.reusedWithoutNetwork,
    size: blob.size,
  };
}

/**
 * Obtiene bytes locales o desde el DOM. No registra telemetría de descarga
 * y no habla con el servidor de origen.
 * @param {string} id
 */
export async function ensureResourcePayload(id) {
  const image = getImage(id);
  if (!image) return null;
  let resolved = await blobFromLocal(image);
  if (!resolved) resolved = await blobFromDom(image);
  if (!resolved) resolved = await blobFromDevtoolsHar(image);
  if (!resolved) resolved = await blobFromPageResource(image);
  if (!resolved?.blob) return null;
  const bytes = toUint8Array(await resolved.blob.arrayBuffer());
  if (!bytes?.byteLength) return null;
  const mime = sniffImageMime(bytes) || resolved.blob.type || image.contentType;
  const blob = blobFromBytes(bytes, mime);
  await markResourceLocal(image.id, resolved.method, true, blob.size, blob.type);
  return getDisplayPayload(image.id, PREVIEW_MAX_EDGE, image.url);
}

let offscreenPort = null;
const offscreenWaiters = new Map();
let requestSeq = 0;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "offscreen") return;
  offscreenPort = port;
  port.onMessage.addListener((message) => {
    const waiter = offscreenWaiters.get(message.requestId);
    if (!waiter) return;
    offscreenWaiters.delete(message.requestId);
    if (message.ok) waiter.resolve(message.url);
    else waiter.reject(new Error(message.error || "Fallo al crear blob"));
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (offscreenPort === port) offscreenPort = null;
  });
});

async function ensureOffscreen() {
  const api = chromeNs("offscreen");
  if (!api?.createDocument) {
    throw new Error("Este navegador no admite documentos offscreen");
  }
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
    });
    if (contexts.length && offscreenPort) return;
  } else if (offscreenPort) {
    return;
  }
  try {
    await api.createDocument({
      url: "offscreen/offscreen.html",
      reasons: ["BLOBS"],
      justification: "Generar blob URLs para descargar copias locales sin nueva solicitud de red",
    });
  } catch (error) {
    const message = String(error?.message || error);
    if (!message.includes("exists") && !message.includes("Only a single offscreen")) throw error;
  }
  const started = Date.now();
  while (!offscreenPort && Date.now() - started < 4000) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!offscreenPort) throw new Error("No se pudo iniciar el documento offscreen");
}

async function waitForDownload(downloadId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(() => reject(new Error("Tiempo de espera agotado"))), 120000);

    function finish(fn) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      fn();
    }

    function onChanged(delta) {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === "complete") finish(() => resolve(delta));
      else if (delta.state?.current === "interrupted") {
        finish(() => reject(new Error(delta.error?.current || "Descarga interrumpida")));
      }
    }

    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id: downloadId }).then((items) => {
      const current = items[0];
      if (current?.state === "complete") finish(() => resolve(current));
      else if (current?.state === "interrupted") {
        finish(() => reject(new Error(current.error || "Descarga interrumpida")));
      }
    }).catch((error) => finish(() => reject(error)));
  });
}

async function createOffscreenBlobUrl(base64, contentType) {
  await ensureOffscreen();
  const requestId = `blob_${Date.now()}_${(requestSeq += 1)}`;
  const result = new Promise((resolve, reject) => {
    offscreenWaiters.set(requestId, { resolve, reject });
  });
  offscreenPort.postMessage({
    type: "OFFSCREEN_CREATE_BLOB",
    requestId,
    base64,
    contentType,
  });
  return result;
}

function revokeOffscreenBlobUrl(url) {
  if (!url || !offscreenPort) return;
  try {
    offscreenPort.postMessage({ type: "OFFSCREEN_REVOKE_BLOB", url });
  } catch {
    /* el documento offscreen puede haberse cerrado */
  }
}

async function startDownload(buffer, contentType, filename) {
  if (!chrome.downloads?.download) {
    throw new Error("La API chrome.downloads no está disponible en este contexto");
  }
  const bytes = toUint8Array(buffer);
  if (!bytes?.byteLength) throw new Error("Buffer de imagen vacío");
  const mime = contentType || "application/octet-stream";
  const base64 = encodeBase64(bytes);
  const target = `${DOWNLOAD_FOLDER}/${filename}`;

  let downloadId = null;
  try {
    downloadId = await chrome.downloads.download({
      url: `data:${mime};base64,${base64}`,
      filename: target,
      saveAs: false,
      conflictAction: "uniquify",
    });
  } catch {
    downloadId = null;
  }

  let blobUrl = "";
  let localBlobUrl = "";
  if (downloadId == null) {
    if (hasOffscreen()) {
      blobUrl = await createOffscreenBlobUrl(base64, mime);
    } else {
      localBlobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    }
    downloadId = await chrome.downloads.download({
      url: blobUrl || localBlobUrl,
      filename: target,
      saveAs: false,
      conflictAction: "uniquify",
    });
  }

  if (downloadId == null) throw new Error("No se inició la descarga");
  try {
    await waitForDownload(downloadId);
    return downloadId;
  } finally {
    if (blobUrl) setTimeout(() => revokeOffscreenBlobUrl(blobUrl), 15000);
    if (localBlobUrl) setTimeout(() => URL.revokeObjectURL(localBlobUrl), 15000);
  }
}

/**
 * @param {string[]} ids
 * @param {(progress: object) => void} [onProgress]
 */
export async function downloadByIds(ids, onProgress) {
  const used = new Set();
  let done = 0;
  const total = ids.length;
  const queue = ids.slice();
  await prefetchMissingBodies(ids.map((id) => getImage(id)).filter(Boolean));

  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      const image = getImage(id);
      if (!image) {
        done += 1;
        onProgress?.({ done, total, filename: id, method: "", error: "No encontrada" });
        continue;
      }
      let filename = image.filename || "image";
      try {
        const payload = await resolveResourcePayload(id);
        filename = uniquifyFilename(payload.filename || image.filename || "image", used);
        await startDownload(payload.buffer, payload.contentType, filename);
        markDownloadResult(id, { ok: true, filename });
        done += 1;
        onProgress?.({
          done,
          total,
          id,
          filename,
          method: payload.method,
          reusedWithoutNetwork: payload.reusedWithoutNetwork,
          ok: true,
        });
      } catch (error) {
        markDownloadResult(id, {
          ok: false,
          filename,
          error: error?.message || "Error de descarga",
        });
        done += 1;
        onProgress?.({
          done,
          total,
          id,
          filename,
          method: CAPTURE_METHODS.NETWORK,
          error: error?.message || "Error de descarga",
          ok: false,
        });
      }
    }
  }

  const n = Math.min(DOWNLOAD_CONCURRENCY, Math.max(ids.length, 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
}
