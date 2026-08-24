/**
 * Detección de secuencias numéricas en nombres de archivo.
 * Ejemplo: page001.jpg … page200.jpg → una secuencia de 200.
 */

const SEQUENCE_PATTERN = /^(.*?)(\d+)(\.[^.]+)?$/;

/**
 * @param {string} filename
 * @returns {{ prefix: string, index: number, width: number, ext: string } | null}
 */
export function parseSequenceName(filename) {
  if (!filename) return null;
  const match = filename.match(SEQUENCE_PATTERN);
  if (!match) return null;
  return {
    prefix: match[1],
    index: Number(match[2]),
    width: match[2].length,
    ext: match[3] || "",
  };
}

function sequenceKey(image, parsed) {
  let dir = "";
  try {
    const url = new URL(image.url);
    dir = url.origin + url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
  } catch {
    dir = image.domain || "";
  }
  return `${dir}|${parsed.prefix}|${parsed.width}|${parsed.ext}`;
}

/**
 * Detecta secuencias de al menos `minLength` elementos.
 *
 * @param {object[]} images
 * @param {number} [minLength=3]
 * @returns {Array<{
 *   id: string,
 *   prefix: string,
 *   ext: string,
 *   start: number,
 *   end: number,
 *   count: number,
 *   width: number,
 *   ids: string[],
 *   startName: string,
 *   endName: string,
 * }>}
 */
export function detectSequences(images, minLength = 3) {
  const buckets = new Map();

  for (const image of images) {
    const parsed = parseSequenceName(image.filename);
    if (!parsed) continue;
    const key = sequenceKey(image, parsed);
    if (!buckets.has(key)) {
      buckets.set(key, {
        key,
        prefix: parsed.prefix,
        ext: parsed.ext,
        width: parsed.width,
        members: [],
      });
    }
    buckets.get(key).members.push({ image, index: parsed.index });
  }

  const sequences = [];

  for (const bucket of buckets.values()) {
    const unique = new Map();
    for (const member of bucket.members) {
      if (!unique.has(member.index)) unique.set(member.index, member);
    }
    const ordered = [...unique.values()].sort((a, b) => a.index - b.index);
    if (ordered.length < minLength) continue;

    let run = [ordered[0]];
    const flush = () => {
      if (run.length < minLength) return;
      const start = run[0];
      const end = run[run.length - 1];
      sequences.push({
        id: `${bucket.key}:${start.index}-${end.index}`,
        prefix: bucket.prefix,
        ext: bucket.ext,
        start: start.index,
        end: end.index,
        count: run.length,
        width: bucket.width,
        ids: run.map((item) => item.image.id),
        startName: start.image.filename,
        endName: end.image.filename,
      });
    };

    for (let i = 1; i < ordered.length; i += 1) {
      const prev = ordered[i - 1];
      const curr = ordered[i];
      if (curr.index === prev.index + 1) {
        run.push(curr);
      } else {
        flush();
        run = [curr];
      }
    }
    flush();
  }

  sequences.sort((a, b) => b.count - a.count);
  return sequences;
}

/**
 * @param {number} index
 * @param {number} width
 * @returns {string}
 */
export function padIndex(index, width) {
  return String(index).padStart(width, "0");
}
