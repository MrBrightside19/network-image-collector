/**
 * Detección de entorno (Chrome vs Firefox) y APIs opcionales.
 */

export function chromeNs(name) {
  try {
    return chrome[name];
  } catch {
    return undefined;
  }
}

export function isFirefox() {
  try {
    return typeof browser !== "undefined" && typeof browser.runtime?.getBrowserInfo === "function";
  } catch {
    return false;
  }
}

export function hasDebugger() {
  return typeof chromeNs("debugger")?.attach === "function";
}

export function hasOffscreen() {
  return typeof chromeNs("offscreen")?.createDocument === "function";
}

export function hasFilterResponseData() {
  return typeof chrome.webRequest?.filterResponseData === "function";
}
