/**
 * Extracción y saneo de nombres de archivo a partir de URLs.
 */

/**
 * @param {string} url
 * @returns {string}
 */
export function extractFilename(url) {
  if (!url) return "image";

  if (url.startsWith("data:")) {
    const mime = url.slice(5).split(";")[0] || "image";
    const ext = mime.split("/")[1]?.split("+")[0] || "bin";
    return `inline.${ext}`;
  }

  try {
    const parsed = new URL(url, "https://placeholder.invalid");
    const segments = parsed.pathname.split("/").filter(Boolean);
    let last = segments.pop() || "image";
    last = decodeURIComponent(last);
    last = last.split("?")[0].split("#")[0];
    if (!last || last === "/") return fallbackFromHost(parsed.hostname);
    return sanitizeFilename(last);
  } catch {
    const stripped = url.split("?")[0].split("#")[0];
    const last = stripped.split("/").filter(Boolean).pop();
    return sanitizeFilename(last || "image");
  }
}

/**
 * @param {string} name
 * @returns {string}
 */
export function sanitizeFilename(name) {
  const cleaned = String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "image";
  return cleaned.length > 180 ? cleaned.slice(0, 180) : cleaned;
}

/**
 * Asegura un nombre único dentro de un conjunto ya usado.
 * @param {string} filename
 * @param {Set<string>} used
 * @returns {string}
 */
export function uniquifyFilename(filename, used) {
  if (!used.has(filename)) {
    used.add(filename);
    return filename;
  }
  const dot = filename.lastIndexOf(".");
  const base = dot === -1 ? filename : filename.slice(0, dot);
  const ext = dot === -1 ? "" : filename.slice(dot);
  let i = 2;
  let candidate = `${base} (${i})${ext}`;
  while (used.has(candidate)) {
    i += 1;
    candidate = `${base} (${i})${ext}`;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Ajusta la extensión al MIME real (p. ej. bytes PNG no se guardan como .jpg).
 * @param {string} filename
 * @param {string} mime
 * @returns {string}
 */
export function filenameForMime(filename, mime) {
  const safe = sanitizeFilename(filename || "image");
  const ext = ({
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
  })[String(mime || "").split(";")[0].trim().toLowerCase()];
  if (!ext) return safe;
  const current = safe.includes(".") ? safe.slice(safe.lastIndexOf(".") + 1).toLowerCase() : "";
  if (ext === "jpg" && (current === "jpg" || current === "jpeg")) return safe;
  if (current === ext) return safe;
  const base = current ? safe.slice(0, safe.lastIndexOf(".")) : safe;
  return `${base}.${ext}`;
}

function fallbackFromHost(hostname) {
  const host = (hostname || "image").replace(/^www\./, "");
  return sanitizeFilename(host);
}
