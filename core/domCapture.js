/**
 * Pide al content script de cada frame una copia ya renderizada.
 * chrome.tabs.sendMessage sin frameId se queda con la primera respuesta
 * (a menudo un iframe vacío → ok: false).
 */

import { MSG } from "../shared/messages.js";

async function listFrameIds(tabId) {
  if (chrome.webNavigation?.getAllFrames) {
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      if (frames?.length) {
        return frames
          .slice()
          .sort((a, b) => (a.frameId === 0 ? -1 : b.frameId === 0 ? 1 : a.frameId - b.frameId))
          .map((frame) => frame.frameId);
      }
    } catch {
      /* permiso o pestaña cerrada */
    }
  }
  return [0];
}

/**
 * @param {number} tabId
 * @param {string} url
 * @param {string} [contentType]
 * @returns {Promise<object | null>}
 */
export async function requestDomCapture(tabId, url, contentType) {
  if (!tabId || tabId < 0) return null;
  const message = {
    type: MSG.REQUEST_DOM_CAPTURE,
    url,
    contentType,
  };
  const frameIds = await listFrameIds(tabId);
  for (const frameId of frameIds) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, message, { frameId });
      if (response?.ok && response.buffer) return response;
    } catch {
      /* no hay content script en este frame */
    }
  }
  return null;
}
