/**
 * Lee el cuerpo de un recurso ya cargado en la pestaña (Page.getResourceContent),
 * el equivalente a Guardar desde el preview de Network.
 * Se adjunta el debugger solo durante la lectura y se suelta al terminar,
 * para no dejar el aviso de depuración fijo en el navegador.
 */

import { decodeBase64 } from "../utils/mimeUtils.js";

const PROTOCOL = "1.3";
let queue = Promise.resolve();

function sendCommand(tabId, method, params = {}) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result || {});
    });
  });
}

function urlsLooselyEqual(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const left = new URL(a);
    const right = new URL(b);
    left.hash = "";
    right.hash = "";
    if (left.toString() === right.toString()) return true;
    return left.origin + left.pathname === right.origin + right.pathname;
  } catch {
    return a.split("#")[0] === b.split("#")[0];
  }
}

function collectResources(frameTree, acc = []) {
  if (!frameTree) return acc;
  const frameId = frameTree.frame?.id;
  for (const resource of frameTree.resources || []) {
    acc.push({
      frameId,
      url: resource.url,
      mimeType: resource.mimeType,
      type: resource.type,
    });
  }
  for (const child of frameTree.childFrames || []) collectResources(child, acc);
  return acc;
}

function attach(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, PROTOCOL, () => {
      const error = chrome.runtime.lastError;
      if (!error) {
        resolve("ours");
        return;
      }
      const message = error.message || "";
      if (message.includes("Already attached")) resolve("foreign");
      else reject(new Error(message));
    });
  });
}

function detach(tabId) {
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function decodeContent(result) {
  if (!result?.content) return null;
  const bytes = result.base64Encoded
    ? decodeBase64(result.content)
    : new TextEncoder().encode(result.content);
  return bytes?.byteLength ? bytes : null;
}

async function readOne(tabId, tree, url) {
  const resources = collectResources(tree.frameTree);
  const match = resources.find((item) => urlsLooselyEqual(item.url, url));
  const frameId = match?.frameId || tree.frameTree?.frame?.id;
  if (!frameId) return null;
  const result = await sendCommand(tabId, "Page.getResourceContent", {
    frameId,
    url: match?.url || url,
  });
  const bytes = decodeContent(result);
  if (!bytes) return null;
  return { bytes, mimeType: match?.mimeType || "" };
}

async function withPageSession(tabId, fn) {
  if (!chrome.debugger?.attach || !tabId || tabId < 0) return null;
  const run = queue.then(async () => {
    let mode = "none";
    try {
      mode = await attach(tabId);
      await sendCommand(tabId, "Page.enable");
      const tree = await sendCommand(tabId, "Page.getResourceTree");
      return await fn(tree);
    } catch {
      return null;
    } finally {
      if (mode === "ours") await detach(tabId);
    }
  });
  queue = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * @param {number} tabId
 * @param {string} url
 * @returns {Promise<{ bytes: Uint8Array, mimeType: string } | null>}
 */
export async function getPageResourceBytes(tabId, url) {
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return null;
  return withPageSession(tabId, (tree) => readOne(tabId, tree, url));
}

/**
 * Una sola adjunció por pestaña para varias URLs.
 * @param {number} tabId
 * @param {string[]} urls
 * @returns {Promise<Map<string, { bytes: Uint8Array, mimeType: string }>>}
 */
export async function getPageResourceBytesBatch(tabId, urls) {
  const found = new Map();
  const unique = [...new Set((urls || []).filter((url) => url && !url.startsWith("data:") && !url.startsWith("blob:")))];
  if (!unique.length) return found;

  const result = await withPageSession(tabId, async (tree) => {
    const map = new Map();
    for (const url of unique) {
      try {
        const item = await readOne(tabId, tree, url);
        if (item) map.set(url, item);
      } catch {
        /* recurso concreto no disponible */
      }
    }
    return map;
  });
  return result || found;
}
