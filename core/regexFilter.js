/**
 * Búsqueda textual y filtrado por expresión regular.
 * Una regex inválida nunca debe tumbar la UI: se reporta y se ignora.
 */

/**
 * @param {string} pattern
 * @param {string} [flags]
 * @returns {{ regex: RegExp | null, error: string | null }}
 */
export function compileRegex(pattern, flags = "i") {
  if (!pattern) return { regex: null, error: null };
  try {
    return { regex: new RegExp(pattern, flags), error: null };
  } catch {
    return { regex: null, error: "Regex inválida" };
  }
}

/**
 * @param {object} image
 * @param {string} query
 * @returns {boolean}
 */
export function matchesTextQuery(image, query) {
  if (!query) return true;
  const haystack = [
    image.filename,
    image.url,
    image.domain,
    image.contentType,
    image.pageUrl,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  return haystack.includes(query.toLowerCase());
}

/**
 * @param {object} image
 * @param {RegExp} regex
 * @returns {boolean}
 */
export function matchesRegex(image, regex) {
  if (!regex) return true;
  const fields = [image.filename, image.url, image.domain, image.contentType];
  return fields.some((field) => field && regex.test(field));
}

/**
 * Aplica búsqueda, regex, dominio y tipo MIME.
 *
 * @param {object[]} images
 * @param {{
 *   query?: string,
 *   regexEnabled?: boolean,
 *   regexPattern?: string,
 *   domainFilter?: string,
 *   mimeFilters?: string[],
 * }} filters
 * @returns {{ items: object[], regexError: string | null }}
 */
export function applyFilters(images, filters = {}) {
  const {
    query = "",
    regexEnabled = false,
    regexPattern = "",
    domainFilter = "",
    mimeFilters = [],
  } = filters;

  let regex = null;
  let regexError = null;

  if (regexEnabled && regexPattern) {
    const compiled = compileRegex(regexPattern);
    regex = compiled.regex;
    regexError = compiled.error;
  }

  const mimeSet = new Set(mimeFilters.filter(Boolean));

  const items = images.filter((image) => {
    if (domainFilter && image.domain !== domainFilter) return false;
    if (mimeSet.size) {
      const mime = (image.contentType || "").split(";")[0].trim().toLowerCase();
      const normalized = mime === "image/jpg" ? "image/jpeg" : mime;
      if (!mimeSet.has(normalized) && !mimeSet.has(mime)) return false;
    }
    if (regexEnabled) {
      if (regexError) return true;
      return matchesRegex(image, regex);
    }
    return matchesTextQuery(image, query);
  });

  return { items, regexError };
}
