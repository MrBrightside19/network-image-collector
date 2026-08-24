/**
 * Exportación JSON / CSV de metadatos de imágenes.
 */

import { sanitizeFilename } from "../utils/filenameUtils.js";

/**
 * @param {object[]} images
 * @returns {string}
 */
export function toJson(images) {
  const payload = images.map((image) => ({
    filename: image.filename,
    url: image.url,
    domain: image.domain,
    mime: image.contentType,
    size: image.size ?? null,
    pageUrl: image.pageUrl,
    capturedAt: image.capturedAt,
    captureMethod: image.captureMethod ?? null,
    locallyAvailable: Boolean(image.locallyAvailable),
  }));
  return JSON.stringify(payload, null, 2);
}

/**
 * @param {object[]} images
 * @returns {string}
 */
export function toCsv(images) {
  const header = "filename,url,domain,mime,size,pageUrl,capturedAt,captureMethod,locallyAvailable";
  const rows = images.map((image) =>
    [
      csvCell(image.filename),
      csvCell(image.url),
      csvCell(image.domain),
      csvCell(image.contentType),
      csvCell(image.size ?? ""),
      csvCell(image.pageUrl),
      csvCell(image.capturedAt),
      csvCell(image.captureMethod ?? ""),
      csvCell(image.locallyAvailable ? "true" : "false"),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * @param {string} contents
 * @param {string} mime
 * @param {string} filename
 */
export function triggerTextDownload(contents, mime, filename) {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sanitizeFilename(filename);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
