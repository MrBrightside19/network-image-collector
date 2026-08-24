/**
 * Formato de tamaños y números para estadísticas y listados.
 */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * @param {number | undefined | null} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1);
  const value = bytes / 1024 ** exp;
  const digits = exp === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${BYTE_UNITS[exp]}`;
}

/**
 * @param {number | undefined | null} value
 * @returns {string}
 */
export function formatCount(value) {
  if (value == null || Number.isNaN(value)) return "0";
  return new Intl.NumberFormat().format(value);
}
