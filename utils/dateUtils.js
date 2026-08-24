/**
 * Formato de fechas para UI, exportaciones e historial.
 */

const DISPLAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/**
 * @returns {string} ISO-8601
 */
export function nowIso() {
  return new Date().toISOString();
}

/**
 * @param {string | number | Date | undefined} value
 * @returns {string}
 */
export function formatDateTime(value) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return DISPLAY_FORMAT.format(date);
}

/**
 * @param {string | number | Date | undefined} value
 * @returns {string}
 */
export function formatDate(value) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().slice(0, 10);
}
