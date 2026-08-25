/**
 * Detección de entorno (Chrome vs Firefox) y APIs opcionales.
 */

export function isFirefox() {
  try {
    return typeof browser !== "undefined" && typeof browser.runtime?.getBrowserInfo === "function";
  } catch {
    return false;
  }
}

export function hasDebugger() {
  return Boolean(chrome.debugger?.attach);
}

export function hasOffscreen() {
  return Boolean(chrome.offscreen?.createDocument);
}

export function hasFilterResponseData() {
  return typeof chrome.webRequest?.filterResponseData === "function";
}
