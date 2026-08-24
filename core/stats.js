/**
 * Estadísticas agregadas del conjunto de imágenes.
 */

import { mimeLabel } from "../utils/mimeUtils.js";

/**
 * @param {object[]} images
 * @returns {{
 *   total: number,
 *   selected: number,
 *   local: number,
 *   totalBytes: number,
 *   byMime: Record<string, number>,
 * }}
 */
export function computeStats(images) {
  const byMime = {};
  let totalBytes = 0;
  let selected = 0;
  let local = 0;

  for (const image of images) {
    const label = mimeLabel(image.contentType);
    byMime[label] = (byMime[label] || 0) + 1;
    if (typeof image.size === "number") totalBytes += image.size;
    if (image.selected) selected += 1;
    if (image.locallyAvailable) local += 1;
  }

  return {
    total: images.length,
    selected,
    local,
    totalBytes,
    byMime,
  };
}
