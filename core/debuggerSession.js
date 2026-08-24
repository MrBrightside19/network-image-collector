/**
 * Sesión única de chrome.debugger por pestaña.
 * Network capture y Page.getResourceContent comparten el attach
 * para no pisarse ni soltar la sesión a mitad de una descarga.
 */

const PROTOCOL = "1.3";
/** @type {Map<number, { ours: boolean }>} */
const attached = new Map();
let chain = Promise.resolve();

export function sendCommand(tabId, method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result || {});
    });
  });
}

export function isAttachedByUs(tabId) {
  return attached.get(tabId)?.ours === true;
}

export function markDetached(tabId) {
  attached.delete(tabId);
}

function attachOnce(tabId) {
  const existing = attached.get(tabId);
  if (existing?.ours) return Promise.resolve("ours");
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, PROTOCOL, () => {
      const error = chrome.runtime.lastError;
      if (!error) {
        attached.set(tabId, { ours: true });
        resolve("ours");
        return;
      }
      const message = error.message || "";
      if (message.includes("Already attached")) {
        attached.set(tabId, { ours: false });
        resolve("foreign");
        return;
      }
      reject(new Error(message));
    });
  });
}

export function ensureAttached(tabId) {
  if (!chrome.debugger?.attach || !tabId || tabId < 0) {
    return Promise.resolve("none");
  }
  const run = chain.then(() => attachOnce(tabId));
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export function detachIfOurs(tabId) {
  if (!isAttachedByUs(tabId)) {
    attached.delete(tabId);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      void chrome.runtime.lastError;
      attached.delete(tabId);
      resolve();
    });
  });
}
