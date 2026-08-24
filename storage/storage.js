/**
 * Persistencia sobre chrome.storage.local / session.
 * Configuración, historial y colecciones van a local.
 * El listado de la sesión activa vive en session (sobrevive al sleep del SW).
 */

import { DEFAULT_SETTINGS, STORAGE_KEYS } from "../shared/constants.js";

async function localGet(key, fallback) {
  const result = await chrome.storage.local.get(key);
  return result[key] ?? fallback;
}

async function localSet(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

async function loadCapturePaused() {
  if (!chrome.storage.session) return true;
  const result = await chrome.storage.session.get(STORAGE_KEYS.PAUSED);
  if (!Object.prototype.hasOwnProperty.call(result, STORAGE_KEYS.PAUSED)) return true;
  return Boolean(result[STORAGE_KEYS.PAUSED]);
}

async function saveCapturePaused(paused) {
  if (!chrome.storage.session) return;
  await chrome.storage.session.set({ [STORAGE_KEYS.PAUSED]: Boolean(paused) });
}

/**
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function loadSettings() {
  const stored = await localGet(STORAGE_KEYS.SETTINGS, null);
  const { paused: _legacy, ...rest } = stored || {};
  return { ...DEFAULT_SETTINGS, ...rest, paused: await loadCapturePaused() };
}

/**
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 */
export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  const paused = Boolean(next.paused);
  const { paused: _drop, ...localSettings } = next;
  await localSet(STORAGE_KEYS.SETTINGS, localSettings);
  await saveCapturePaused(paused);
  return { ...localSettings, paused };
}

/**
 * @returns {Promise<Array>}
 */
export async function loadSessionImages() {
  if (!chrome.storage.session) return [];
  const result = await chrome.storage.session.get(STORAGE_KEYS.SESSION);
  return result[STORAGE_KEYS.SESSION] || [];
}

/**
 * @param {Array} images
 */
export async function saveSessionImages(images) {
  if (!chrome.storage.session) return;
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION]: images });
}

export async function clearSessionImages() {
  if (!chrome.storage.session) return;
  await chrome.storage.session.remove(STORAGE_KEYS.SESSION);
}

/**
 * @returns {Promise<Array>}
 */
export async function loadCollections() {
  return localGet(STORAGE_KEYS.COLLECTIONS, []);
}

/**
 * @param {Array} collections
 */
export async function saveCollections(collections) {
  await localSet(STORAGE_KEYS.COLLECTIONS, collections);
}

/**
 * @returns {Promise<Array>}
 */
export async function loadHistory() {
  return localGet(STORAGE_KEYS.HISTORY, []);
}

/**
 * @param {Array} history
 */
export async function saveHistory(history) {
  await localSet(STORAGE_KEYS.HISTORY, history);
}

/**
 * @returns {Promise<{ localDownloads: number, networkDownloads: number }>}
 */
export async function loadTelemetry() {
  return localGet(STORAGE_KEYS.TELEMETRY, {
    localDownloads: 0,
    networkDownloads: 0,
  });
}

/**
 * @param {"local" | "network"} kind
 */
export async function recordDownloadTelemetry(kind) {
  const current = await loadTelemetry();
  if (kind === "local") current.localDownloads += 1;
  else current.networkDownloads += 1;
  await localSet(STORAGE_KEYS.TELEMETRY, current);
  return current;
}

export async function clearTelemetry() {
  await localSet(STORAGE_KEYS.TELEMETRY, { localDownloads: 0, networkDownloads: 0 });
}
