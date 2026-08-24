/**
 * Constantes compartidas de Network Image Collector.
 * Fuente única de MIME types, métodos de captura y claves de persistencia.
 */

export const EXTENSION_NAME = "Network Image Collector";

/** Tipos MIME de imagen soportados. Extensible: añadir aquí y en MIME_LABELS. */
export const SUPPORTED_MIME_TYPES = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

export const MIME_LABELS = Object.freeze({
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/jpg": "JPEG",
  "image/webp": "WEBP",
  "image/gif": "GIF",
  "image/svg+xml": "SVG",
  "image/avif": "AVIF",
  "image/bmp": "BMP",
  "image/x-icon": "ICO",
  "image/vnd.microsoft.icon": "ICO",
});

export const IMAGE_EXTENSIONS = Object.freeze([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
  "avif",
  "bmp",
  "ico",
]);

/**
 * Jerarquía de captura (P0 Capture Once, Use Many).
 * Nivel 5 solo cuando el resto es técnicamente imposible.
 */
export const CAPTURE_METHODS = Object.freeze({
  LOCAL_COPY: "local-copy",
  BLOB: "blob",
  DOM: "dom",
  DOM_CANVAS: "dom-canvas",
  DATA_URL: "data-url",
  BROWSER_CACHE: "browser-cache",
  NETWORK: "network",
  NETWORK_BODY: "network-body",
});

export const CAPTURE_METHOD_LABELS = Object.freeze({
  "local-copy": "Copia local",
  blob: "Blob local",
  dom: "DOM",
  "dom-canvas": "DOM (canvas)",
  "data-url": "Data URL",
  "browser-cache": "Caché del navegador",
  network: "Solicitud adicional",
  "network-body": "Network (cuerpo original)",
});

export const GROUP_BY = Object.freeze({
  NONE: "none",
  DOMAIN: "domain",
  TAB: "tab",
  MIME: "mime",
});

export const SORT_FIELDS = Object.freeze({
  DATE: "capturedAt",
  NAME: "filename",
  DOMAIN: "domain",
  SIZE: "size",
  MIME: "contentType",
});

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: "nic.settings",
  SESSION: "nic.session",
  PAUSED: "nic.paused",
  COLLECTIONS: "nic.collections",
  HISTORY: "nic.history",
  TELEMETRY: "nic.telemetry",
});

export const DEFAULT_SETTINGS = Object.freeze({
  theme: "dark",
  paused: true,
  regexEnabled: false,
  groupBy: GROUP_BY.NONE,
  sortField: SORT_FIELDS.DATE,
  sortDirection: "desc",
  mimeFilters: [],
  domainFilter: "",
});

export const IDB_NAME = "nic-local-resources";
export const IDB_VERSION = 1;
export const IDB_STORE = "blobs";
export const IDB_URL_INDEX = "byUrl";

export const MAX_SESSION_IMAGES = 20000;
export const THUMBNAIL_MAX_EDGE = 96;
export const PREVIEW_MAX_EDGE = 720;
export const SEARCH_DEBOUNCE_MS = 180;
export const PERSIST_DEBOUNCE_MS = 400;
export const VIRTUAL_ROW_HEIGHT = 56;
export const VIRTUAL_OVERSCAN = 8;

export const DOWNLOAD_CONCURRENCY = 3;
export const DOWNLOAD_FOLDER = "NetworkImageCollector";
