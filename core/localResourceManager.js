/**
 * Local Resource Manager
 *
 * Gestiona copias reutilizables (blobs) en IndexedDB.
 * Prioridad P0: Capture Once, Use Many.
 */

import { IDB_NAME, IDB_STORE, IDB_URL_INDEX, IDB_VERSION, THUMBNAIL_MAX_EDGE } from "../shared/constants.js";
import { sniffImageMime, toUint8Array } from "../utils/mimeUtils.js";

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
 * Serializa un blob a ArrayBuffer para enviarlo a la UI.
 * @param {string} id
 * @returns {Promise<{ buffer: ArrayBuffer, contentType: string, captureMethod: string, size: number } | null>}
 */
export async function getResourcePayload(id) {
  const record = await getResourceById(id);
  if (!record?.blob) return null;
  const buffer = await record.blob.arrayBuffer();
  const bytes = toUint8Array(buffer);
  const contentType = sniffImageMime(bytes) || record.contentType || record.blob.type || "application/octet-stream";
  return {
    buffer,
    contentType,
    captureMethod: record.captureMethod,
    size: record.blob.size,
  };
}

/**
 * Miniatura pequeña para la lista. No envía el archivo original a la UI.
 * @param {string} id
 */
export async function getThumbPayload(id) {
  const record = await getResourceById(id);
  if (!record?.blob) return null;
  const blob = record.blob;
  if (blob.size <= 48 * 1024) return getResourcePayload(id);

  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
    return {
      buffer: await out.arrayBuffer(),
      contentType: "image/jpeg",
      captureMethod: record.captureMethod,
      size: out.size,
    };
  } catch {
    return null;
  }
}
