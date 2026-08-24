/**
 * Agrupación y ordenamiento del listado de imágenes.
 */

import { GROUP_BY, MIME_LABELS, SORT_FIELDS } from "../shared/constants.js";
import { mimeLabel } from "../utils/mimeUtils.js";

/**
 * @param {object[]} images
 * @param {string} field
 * @param {"asc" | "desc"} direction
 * @returns {object[]}
 */
export function sortImages(images, field = SORT_FIELDS.DATE, direction = "desc") {
  const sign = direction === "asc" ? 1 : -1;
  const copy = images.slice();

  copy.sort((a, b) => {
    const av = a[field];
    const bv = b[field];

    if (field === SORT_FIELDS.SIZE) {
      return ((av || 0) - (bv || 0)) * sign;
    }

    const as = av == null ? "" : String(av).toLowerCase();
    const bs = bv == null ? "" : String(bv).toLowerCase();
    if (as < bs) return -1 * sign;
    if (as > bs) return 1 * sign;
    return 0;
  });

  return copy;
}

/**
 * @param {object[]} images
 * @param {string} groupBy
 * @param {Record<number, string>} [tabTitles]
 * @returns {{ key: string, label: string, items: object[] }[]}
 */
export function groupImages(images, groupBy = GROUP_BY.NONE, tabTitles = {}) {
  if (!groupBy || groupBy === GROUP_BY.NONE) {
    return [{ key: "all", label: "Todas", items: images }];
  }

  const buckets = new Map();

  for (const image of images) {
    const { key, label } = groupKey(image, groupBy, tabTitles);
    if (!buckets.has(key)) buckets.set(key, { key, label, items: [] });
    buckets.get(key).items.push(image);
  }

  return [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function groupKey(image, groupBy, tabTitles) {
  if (groupBy === GROUP_BY.DOMAIN) {
    const domain = image.domain || "desconocido";
    return { key: `domain:${domain}`, label: domain };
  }

  if (groupBy === GROUP_BY.TAB) {
    const tabId = image.tabId ?? -1;
    const title = tabTitles[tabId] || image.pageUrl || `Pestaña ${tabId}`;
    return { key: `tab:${tabId}`, label: title };
  }

  if (groupBy === GROUP_BY.MIME) {
    const mime = image.contentType || "image/*";
    return { key: `mime:${mime}`, label: MIME_LABELS[mime] || mimeLabel(mime) };
  }

  return { key: "all", label: "Todas" };
}
