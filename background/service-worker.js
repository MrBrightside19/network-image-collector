/**
 * Service Worker — orquestador de Network Image Collector.
 * Escucha red, mantiene estado de sesión y sincroniza la UI por puerto.
 */

import { MSG } from "../shared/messages.js";
import { loadSettings, saveSettings, loadTelemetry } from "../storage/storage.js";
import { clearAllResources, deleteResources, getResourcePayload, getThumbPayload } from "../core/localResourceManager.js";
import {
  applySelection,
  clearSession,
  deleteByIds,
  getImage,
  getImages,
  getImagesByIds,
  ingestDomCapture,
  ingestDomUrls,
  ingestNetworkBody,
  initImageCollector,
  invertSelection,
  replaceSession,
  restoreSession,
  selectAll,
  setCapturePaused,
  setSelected,
  subscribe,
} from "../core/imageCollector.js";
import { downloadByIds, ensureResourcePayload, resolveResourcePayload } from "../core/downloadManager.js";
import { initNetworkBodyCapture, setNetworkCapturePaused } from "../core/networkBodyCapture.js";
import { initFirefoxStreamCapture } from "../core/firefoxStreamCapture.js";
import { toCsv, toJson } from "../core/exportManager.js";
import { computeStats } from "../core/stats.js";
import {
  clearAllCollections,
  clearAllHistory,
  deleteCollection,
  listCollections,
  listHistory,
  saveCollection,
  saveHistorySnapshot,
} from "../core/collectionManager.js";

/** @type {Set<chrome.runtime.Port>} */
const uiPorts = new Set();
const keepalivePorts = new Set();
let broadcastTimer = 0;

async function buildState() {
  const images = getImages();
  const [settings, collections, history, telemetry] = await Promise.all([
    loadSettings(),
    listCollections(),
    listHistory(),
    loadTelemetry(),
  ]);
  return {
    images,
    settings,
    stats: computeStats(images),
    collections: collections.map(({ images: _omit, ...rest }) => rest),
    history,
    telemetry,
  };
}

async function broadcastState() {
  if (!uiPorts.size) return;
  const state = await buildState();
  for (const port of uiPorts) {
    try {
      port.postMessage({ type: MSG.STATE, ...state });
    } catch {
      uiPorts.delete(port);
    }
  }
}

function scheduleBroadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    broadcastState().catch(() => {});
  }, 120);
}

subscribe((payload) => {
  if (payload?.type === MSG.SELECTION_PATCH) {
    for (const port of uiPorts) {
      try {
        port.postMessage(payload);
      } catch {
        uiPorts.delete(port);
      }
    }
    return;
  }
  scheduleBroadcast();
});

async function notifyTabsPaused(paused) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map((tab) => {
      if (tab.id == null) return Promise.resolve();
      return chrome.tabs.sendMessage(tab.id, { type: MSG.SET_CAPTURE_PAUSED, paused }).catch(() => {
        void chrome.runtime.lastError;
      });
    }),
  );
}

async function applyCapturePaused(paused) {
  setCapturePaused(paused);
  await setNetworkCapturePaused(paused);
  await notifyTabsPaused(paused);
}

initImageCollector();
initFirefoxStreamCapture();
initNetworkBodyCapture();

restoreSession().then(async () => {
  const settings = await loadSettings();
  await applyCapturePaused(Boolean(settings.paused));
  await broadcastState();
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "keepalive") {
    keepalivePorts.add(port);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      keepalivePorts.delete(port);
    });
    return;
  }
  if (port.name !== "ui") return;
  uiPorts.add(port);
  buildState().then((state) => {
    try {
      port.postMessage({ type: MSG.STATE, ...state });
    } catch {
      void chrome.runtime.lastError;
      uiPorts.delete(port);
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    uiPorts.delete(port);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === MSG.GET_HAR_CONTENT) return;
  handleMessage(message, sender)
    .then((result) => sendResponse(result ?? { ok: true }))
    .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
  return true;
});

async function handleMessage(message, sender) {
  const type = message?.type;
  if (!type) return { ok: false, error: "Mensaje vacío" };

  switch (type) {
    case MSG.GET_STATE:
      return { ok: true, ...(await buildState()) };

    case MSG.SET_SETTINGS: {
      const settings = await saveSettings(message.patch || {});
      if (Object.prototype.hasOwnProperty.call(message.patch || {}, "paused")) {
        await applyCapturePaused(Boolean(settings.paused));
      }
      await broadcastState();
      return { ok: true, settings };
    }

    case MSG.TOGGLE_SELECT: {
      const image = getImage(message.id);
      if (image) setSelected(message.id, !image.selected);
      return { ok: true };
    }

    case MSG.SET_SELECTION:
      setSelected(message.id, Boolean(message.selected));
      return { ok: true };

    case MSG.SELECT_ALL:
      selectAll(true);
      return { ok: true };

    case MSG.DESELECT_ALL:
      selectAll(false);
      return { ok: true };

    case MSG.INVERT_SELECTION:
      invertSelection();
      return { ok: true };

    case MSG.SELECT_IDS:
      applySelection(message.ids || [], true);
      return { ok: true };

    case MSG.DESELECT_IDS:
      applySelection(message.ids || [], false);
      return { ok: true };

    case MSG.RESOLVE_RESOURCE: {
      const resource = await resolveResourcePayload(message.id);
      return { ok: true, resource };
    }

    case MSG.DOWNLOAD_IDS:
      await downloadByIds(message.ids || [], (progress) => {
        for (const port of uiPorts) {
          try {
            port.postMessage({ type: MSG.DOWNLOAD_PROGRESS, ...progress });
          } catch {
            uiPorts.delete(port);
          }
        }
      });
      await broadcastState();
      return { ok: true };

    case MSG.EXPORT_JSON: {
      const images = message.ids ? getImagesByIds(message.ids) : getImages();
      return { ok: true, content: toJson(images), filename: "images.json" };
    }

    case MSG.EXPORT_CSV: {
      const images = message.ids ? getImagesByIds(message.ids) : getImages();
      return { ok: true, content: toCsv(images), filename: "images.csv" };
    }

    case MSG.DELETE_IDS:
      deleteByIds(message.ids || []);
      await deleteResources(message.ids || []);
      return { ok: true };

    case MSG.CLEAR_SESSION: {
      if (message.saveHistory) {
        await saveHistorySnapshot(message.name || "Sesión", getImages());
      }
      await clearSession();
      await clearAllResources();
      return { ok: true };
    }

    case MSG.SAVE_COLLECTION: {
      const source = message.ids ? getImagesByIds(message.ids) : getImages().filter((img) => img.selected);
      const collection = await saveCollection(message.name, source.length ? source : getImages());
      await broadcastState();
      return { ok: true, collection };
    }

    case MSG.LOAD_COLLECTION: {
      const collections = await listCollections();
      const collection = collections.find((item) => item.id === message.id);
      if (!collection) return { ok: false, error: "Colección no encontrada" };
      replaceSession(collection.images || []);
      return { ok: true };
    }

    case MSG.DELETE_COLLECTION: {
      await deleteCollection(message.id);
      await broadcastState();
      return { ok: true };
    }

    case MSG.LIST_COLLECTIONS:
      return { ok: true, collections: await listCollections() };

    case MSG.CLEAR_COLLECTIONS:
      await clearAllCollections();
      await broadcastState();
      return { ok: true };

    case MSG.SAVE_HISTORY_SNAPSHOT: {
      const entry = await saveHistorySnapshot(message.name || "Sesión", getImages());
      await broadcastState();
      return { ok: true, entry };
    }

    case MSG.LIST_HISTORY:
      return { ok: true, history: await listHistory() };

    case MSG.CLEAR_HISTORY:
      await clearAllHistory();
      await broadcastState();
      return { ok: true };

    case MSG.GET_RESOURCE:
      return { ok: true, resource: await getResourcePayload(message.id, message.url) };

    case MSG.GET_THUMB:
      return { ok: true, resource: await getThumbPayload(message.id, message.url) };

    case MSG.INGEST_NETWORK_BODY:
      await ingestNetworkBody({
        url: message.url,
        tabId: message.tabId ?? sender.tab?.id ?? -1,
        pageUrl: sender.tab?.url || "",
        buffer: message.buffer,
        base64: message.base64,
        text: message.text,
        contentType: message.contentType,
        statusCode: message.statusCode,
        size: message.size,
      });
      return { ok: true };

    case MSG.ENSURE_RESOURCE:
      return { ok: true, resource: await ensureResourcePayload(message.id) };

    case MSG.CAPTURE_URLS:
      await ingestDomUrls(sender.tab?.id ?? -1, sender.tab?.url || message.pageUrl || "", message.entries || []);
      return { ok: true };

    case MSG.DOM_CAPTURE:
      await ingestDomCapture({
        url: message.url,
        tabId: sender.tab?.id ?? -1,
        pageUrl: sender.tab?.url || "",
        buffer: message.buffer,
        contentType: message.contentType,
        method: message.method,
      });
      return { ok: true };

    case MSG.GET_TAB_TITLES: {
      const tabs = await chrome.tabs.query({});
      const titles = {};
      for (const tab of tabs) {
        if (tab.id != null) titles[tab.id] = tab.title || tab.url || `Pestaña ${tab.id}`;
      }
      return { ok: true, titles };
    }

    default:
      return { ok: false, error: `Tipo no soportado: ${type}` };
  }
}
