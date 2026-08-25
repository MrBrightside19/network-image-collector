/**
 * Lee el cuerpo de un recurso ya cargado (Page.getResourceContent).
 * Reutiliza la sesión de debugger de la pestaña activa si existe.
 */

import { decodeBase64 } from "../utils/mimeUtils.js";
import { detachIfOurs, ensureAttached, sendCommand } from "./debuggerSession.js";
import { getNetworkCaptureTabId } from "./networkBodyCapture.js";
import { chromeNs } from "../shared/env.js";

function urlsLooselyEqual(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const left = new URL(a);
    const right = new URL(b);
    left.hash = "";
    right.hash = "";
    if (left.toString() === right.toString()) return true;
    if (left.origin + left.pathname === right.origin + right.pathname) return true;
    return decodeURIComponent(left.pathname) === decodeURIComponent(right.pathname)
      && left.origin === right.origin;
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
  const tries = match
    ? [{ frameId: match.frameId, url: match.url, mimeType: match.mimeType }]
    : [{ frameId: tree.frameTree?.frame?.id, url, mimeType: "" }];

  for (const item of tries) {
    if (!item.frameId) continue;
    try {
      const result = await sendCommand(tabId, "Page.getResourceContent", {
        frameId: item.frameId,
        url: item.url,
      });
      const bytes = decodeContent(result);
      if (bytes) return { bytes, mimeType: item.mimeType || "" };
    } catch {
      /* frame o URL concreta no disponible */
    }
  }
  return null;
}

async function withPageSession(tabId, fn) {
  if (!tabId || tabId < 0) return null;
  let mode = "none";
  try {
    mode = await ensureAttached(tabId);
    if (mode === "none") return null;
    await sendCommand(tabId, "Page.enable");
    const tree = await sendCommand(tabId, "Page.getResourceTree");
    return await fn(tree);
  } catch {
    return null;
  } finally {
    if (mode === "ours" && tabId !== getNetworkCaptureTabId()) {
      await detachIfOurs(tabId);
    }
  }
}

export async function getPageResourceBytes(tabId, url) {
  if (!chromeNs("debugger")?.attach) return null;
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return null;
  return withPageSession(tabId, (tree) => readOne(tabId, tree, url));
}

export async function getPageResourceBytesBatch(tabId, urls) {
  const found = new Map();
  if (!chromeNs("debugger")?.attach) return found;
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
