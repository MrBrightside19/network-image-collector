/**
 * Utilidades de tipos MIME e identificación de recursos de imagen.
 */

import { IMAGE_EXTENSIONS, MIME_LABELS, SUPPORTED_MIME_TYPES } from "../shared/constants.js";

const MIME_SET = new Set(SUPPORTED_MIME_TYPES);
const EXT_SET = new Set(IMAGE_EXTENSIONS);

const EXT_TO_MIME = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
});

const MIME_TO_EXT = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
});

/**
 * Normaliza un Content-Type (sin parámetros charset/boundary).
 * @param {string | undefined | null} header
 * @returns {string}
 */
export function normalizeMime(header) {
  if (!header || typeof header !== "string") return "";
  return header.split(";")[0].trim().toLowerCase();
}

/**
 * @param {string | undefined | null} mime
 * @returns {boolean}
 */
export function isSupportedMime(mime) {
  const normalized = normalizeMime(mime);
  if (!normalized) return false;
  if (MIME_SET.has(normalized)) return true;
  return normalized.startsWith("image/");
}

/**
 * Extrae extensión de una URL o nombre de archivo.
 * @param {string} urlOrName
 * @returns {string}
 */
export function getExtension(urlOrName) {
  if (!urlOrName) return "";
  const clean = urlOrName.split("?")[0].split("#")[0];
  const dot = clean.lastIndexOf(".");
  if (dot === -1) return "";
  return clean.slice(dot + 1).toLowerCase();
}

/**
 * @param {string} url
 * @returns {boolean}
 */
export function isImageUrl(url) {
  if (!url || typeof url !== "string") return false;
  if (url.startsWith("data:image/")) return true;
  if (url.startsWith("blob:")) return true;
  return EXT_SET.has(getExtension(url));
}

/**
 * Infiere MIME a partir de URL cuando el encabezado no está disponible.
 * @param {string} url
 * @returns {string}
 */
export function guessMimeFromUrl(url) {
  if (url?.startsWith("data:image/")) {
    return normalizeMime(url.slice(5).split(",")[0]);
  }
  const ext = getExtension(url);
  return EXT_TO_MIME[ext] || "";
}

/**
 * Etiqueta corta para UI (PNG, JPEG, …).
 * @param {string} mime
 * @returns {string}
 */
export function mimeLabel(mime) {
  const normalized = normalizeMime(mime);
  return MIME_LABELS[normalized] || (normalized ? normalized.replace("image/", "").toUpperCase() : "IMG");
}

/**
 * Detecta el tipo real por cabecera mágica, no por la URL.
 * @param {ArrayBuffer | ArrayBufferView} data
 * @returns {string}
 */
export function sniffImageMime(data) {
  const bytes = toUint8Array(data);
  if (!bytes || bytes.length < 12) return "";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  const ascii = String.fromCharCode(...bytes.subarray(0, 64));
  if (ascii.includes("<svg") || ascii.includes("<?xml")) return "image/svg+xml";
  return "";
}

/**
 * @param {string} mime
 * @returns {string}
 */
export function extensionForMime(mime) {
  return MIME_TO_EXT[normalizeMime(mime)] || "";
}

/**
 * @param {ArrayBuffer | ArrayBufferView | unknown} data
 * @returns {Uint8Array | null}
 */
export function toUint8Array(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data.byteLength ? data : null;
  if (data instanceof ArrayBuffer) return data.byteLength ? new Uint8Array(data) : null;
  if (ArrayBuffer.isView(data) && data.byteLength) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === "string") {
    try {
      const decoded = decodeBase64(data);
      return decoded.byteLength ? decoded : null;
    } catch {
      return null;
    }
  }
  if (Array.isArray(data) && data.length) return Uint8Array.from(data);
  if (typeof data === "object") {
    if (data.buffer instanceof ArrayBuffer && data.buffer.byteLength) {
      const offset = Number(data.byteOffset) || 0;
      const length = Number(data.byteLength) || data.buffer.byteLength;
      return new Uint8Array(data.buffer, offset, length);
    }
    if (Object.prototype.toString.call(data) === "[object ArrayBuffer]" && data.byteLength) {
      return new Uint8Array(data);
    }
    if (typeof data.length === "number" && data.length > 0 && typeof data[0] === "number") {
      return Uint8Array.from(data);
    }
  }
  return null;
}

/**
 * @param {string} value
 * @returns {Uint8Array}
 */
export function decodeBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * @param {ArrayBuffer | ArrayBufferView | Uint8Array} data
 * @returns {string}
 */
export function encodeBase64(data) {
  const bytes = toUint8Array(data);
  if (!bytes?.byteLength) return "";
  let binary = "";
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * @param {{ buffer?: ArrayBuffer|Uint8Array, base64?: string, text?: string }} payload
 * @returns {Uint8Array | null}
 */
export function bytesFromNetworkPayload(payload) {
  if (!payload) return null;
  if (payload.base64) return decodeBase64(payload.base64);
  if (payload.text) {
    try {
      const decoded = decodeBase64(payload.text);
      if (decoded.byteLength && sniffImageMime(decoded)) return decoded;
    } catch {
      /* no era base64 */
    }
    return new TextEncoder().encode(payload.text);
  }
  return toUint8Array(payload.buffer);
}

/**
 * @param {ArrayBuffer | ArrayBufferView} data
 * @param {string} mime
 * @returns {Blob}
 */
export function blobFromBytes(data, mime) {
  const bytes = toUint8Array(data);
  if (!bytes?.byteLength) throw new Error("Buffer de imagen vacío o inválido");
  const sniffed = sniffImageMime(bytes);
  const type = sniffed || normalizeMime(mime) || "application/octet-stream";
  return new Blob([bytes], { type });
}

/**
 * Determina si un recurso de red debe tratarse como imagen.
 * @param {{ type?: string, url?: string, contentType?: string }} details
 * @returns {boolean}
 */
export function isImageResource(details) {
  if (!details) return false;
  if (isSupportedMime(details.contentType)) return true;
  if (details.type === "image") return true;
  return isImageUrl(details.url);
}
