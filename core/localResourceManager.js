/**
 * Local Resource Manager
 *
 * Gestiona copias reutilizables (blobs) en IndexedDB.
 * Prioridad P0: Capture Once, Use Many.
 */

import { IDB_NAME, IDB_STORE, IDB_URL_INDEX, IDB_VERSION, PREVIEW_MAX_EDGE, THUMBNAIL_MAX_EDGE } from "../shared/constants.js";
import { encodeBase64, sniffImageMime, toUint8Array } from "../utils/mimeUtils.js";

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, IDB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const store = db.createObjectStore(IDB_STORE, { keyPath: "id" });
        store.createIndex(IDB_URL_INDEX, "url", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });

  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("IndexedDB aborted"));
  });
}

/**
 * @param {{ id: string, url: string, blob: Blob, contentType: string, captureMethod: string, capturedAt: string }} record
 */
export async function storeResource(record) {
  const db = await openDb();
  const tx = db.transaction(IDB_STORE, "readwrite");
  tx.objectStore(IDB_STORE).put({
    id: record.id,
    url: record.url,
    blob: record.blob,
    contentType: record.contentType,
    captureMethod: record.captureMethod,
    capturedAt: record.capturedAt,
    size: record.blob?.size ?? 0,
  });
  await txDone(tx);
}

/**
 * @param {string} id
 * @returns {Promise<object | null>}
 */
export async function getResourceById(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const request = tx.objectStore(IDB_STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

/**
 * @param {string} url
 * @returns {Promise<object | null>}
 */
export async function getResourceByUrl(url) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const request = tx.objectStore(IDB_STORE).index(IDB_URL_INDEX).get(url);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

/**
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function hasResource(id) {
  const record = await getResourceById(id);
  return Boolean(record?.blob);
}

/**
 * @param {string[]} ids
 */
export async function deleteResources(ids) {
  if (!ids?.length) return;
  const db = await openDb();
  const tx = db.transaction(IDB_STORE, "readwrite");
  const store = tx.objectStore(IDB_STORE);
  for (const id of ids) store.delete(id);
  await txDone(tx);
}

export async function clearAllResources() {
  const db = await openDb();
  const tx = db.transaction(IDB_STORE, "readwrite");
  tx.objectStore(IDB_STORE).clear();
  await txDone(tx);
}

/**
 * Serializa bytes pequeños para la UI (base64). No envía el archivo original.
 */
function payloadFromBytes(bytes, extra = {}) {
  if (!bytes?.byteLength) return null;
  return {
    base64: encodeBase64(bytes),
    contentType: extra.contentType || "image/jpeg",
    captureMethod: extra.captureMethod,
    size: extra.size ?? bytes.byteLength,
  };
}

async function rasterize(blob, maxEdge, quality) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height, 1));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Sin contexto de canvas");
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/jpeg", quality });
}

/**
 * Miniatura o preview JPEG. El popup nunca recibe el archivo original.
 * @param {string} id
 * @param {number} [maxEdge]
 * @param {string} [url]
 */
export async function getDisplayPayload(id, maxEdge = THUMBNAIL_MAX_EDGE, url) {
  let record = await getResourceById(id);
  if (!record?.blob && url) record = await getResourceByUrl(url);
  if (!record?.blob) return null;

  try {
    const out = await rasterize(record.blob, maxEdge, maxEdge > 200 ? 0.86 : 0.72);
    const bytes = toUint8Array(await out.arrayBuffer());
    return payloadFromBytes(bytes, {
      contentType: "image/jpeg",
      captureMethod: record.captureMethod,
      size: out.size,
    });
  } catch {
    const bytes = toUint8Array(await record.blob.arrayBuffer());
    if (!bytes?.byteLength || bytes.byteLength > 1_200_000) return null;
    const contentType = sniffImageMime(bytes) || record.contentType || record.blob.type || "image/jpeg";
    return payloadFromBytes(bytes, {
      contentType,
      captureMethod: record.captureMethod,
      size: bytes.byteLength,
    });
  }
}

export async function getResourcePayload(id, url) {
  return getDisplayPayload(id, PREVIEW_MAX_EDGE, url);
}

export async function getThumbPayload(id, url) {
  return getDisplayPayload(id, THUMBNAIL_MAX_EDGE, url);
}
