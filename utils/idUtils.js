/**
 * Identificadores estables y hashing ligero de URLs.
 */

/**
 * @returns {string}
 */
export function createId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `nic_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Normaliza URL para deduplicación (sin hash de fragmento).
 * @param {string} url
 * @returns {string}
 */
export function normalizeUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url.split("#")[0];
  }
}

/**
 * Extrae hostname sin www.
 * @param {string} url
 * @returns {string}
 */
export function extractDomain(url) {
  if (!url) return "";
  if (url.startsWith("data:")) return "data";
  if (url.startsWith("blob:")) return "blob";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
