/**
 * Colecciones nombradas e historial de sesiones.
 */

import { createId } from "../utils/idUtils.js";
import { nowIso } from "../utils/dateUtils.js";
import {
  loadCollections,
  saveCollections,
  loadHistory,
  saveHistory,
} from "../storage/storage.js";

function summarizeImages(images) {
  const domains = new Map();
  for (const image of images) {
    const domain = image.domain || "desconocido";
    domains.set(domain, (domains.get(domain) || 0) + 1);
  }
  const principal = [...domains.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    count: images.length,
    domain: principal ? principal[0] : "",
  };
}

function toSnapshot(image) {
  return {
    id: image.id,
    url: image.url,
    filename: image.filename,
    contentType: image.contentType,
    size: image.size,
    domain: image.domain,
    pageUrl: image.pageUrl,
    tabId: image.tabId,
    capturedAt: image.capturedAt,
    selected: Boolean(image.selected),
    locallyAvailable: Boolean(image.locallyAvailable),
    captureMethod: image.captureMethod,
    reusedWithoutNetwork: Boolean(image.reusedWithoutNetwork),
  };
}

/**
 * @param {string} name
 * @param {object[]} images
 */
export async function saveCollection(name, images) {
  const collections = await loadCollections();
  const summary = summarizeImages(images);
  const collection = {
    id: createId(),
    name: (name || "Colección").trim(),
    createdAt: nowIso(),
    count: summary.count,
    domain: summary.domain,
    images: images.map(toSnapshot),
  };
  collections.unshift(collection);
  await saveCollections(collections);
  return collection;
}

export async function listCollections() {
  return loadCollections();
}

export async function deleteCollection(id) {
  const collections = await loadCollections();
  const next = collections.filter((item) => item.id !== id);
  await saveCollections(next);
  return next;
}

export async function clearAllCollections() {
  await saveCollections([]);
}

/**
 * @param {string} name
 * @param {object[]} images
 */
export async function saveHistorySnapshot(name, images) {
  const history = await loadHistory();
  const summary = summarizeImages(images);
  const entry = {
    id: createId(),
    name: (name || "Sesión").trim(),
    date: nowIso(),
    count: summary.count,
    domain: summary.domain,
  };
  history.unshift(entry);
  await saveHistory(history.slice(0, 100));
  return entry;
}

export async function listHistory() {
  return loadHistory();
}

export async function clearAllHistory() {
  await saveHistory([]);
}
