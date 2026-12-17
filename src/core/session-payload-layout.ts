/**
 * The byte layout of a session row's `payload` (session-db.ts putSessionRow), chosen so a write
 * that changes a few small fields rewrites only the last page or two of a large row.
 *
 * Why (2026-12-17): sessions.sqlite took about 2.2 GB of the server's disk writes a day, about
 * 31,000 row writes of a 25 KB payload, 12 pages a write in the write-ahead log alone. Most
 * writes change one small field (turnEnds, a summary, consumedOffset, a cost watermark), and
 * SQLite rewrites such a row in place, only the pages whose bytes changed, when the row keeps its
 * size; any other size moves the row to new pages, all of them written again. And a change in
 * the middle of the text shifts every byte after it, so every page after it differs too.
 *
 * So the text is laid out in two ways that every reader of a payload already accepts:
 *
 *   - Its top-level keys go largest value first, by size class (a power of two of the value's
 *     JSON length), then by name. The big values written once (the tool and command lists) sit
 *     in front at fixed offsets, the small ones that change often at the end: a change of one
 *     shifts only the bytes of the values smaller than it.
 *   - A large payload ends in spaces (JSON allows trailing whitespace; JSON.parse, json_valid and
 *     json_extract read it as before), so a write whose text is a little shorter or longer than
 *     the stored one keeps its byte length: the row keeps its size and is rewritten in place.
 *
 * An older build reads both (it parses the text), and writes its own text once per row (its
 * compare sees a different text); this build lays that row out again on its next write. A text
 * compare of two payloads drops the trailing spaces (rtrim): the layout alone never makes a write.
 * Guard: tests/core/session-row-hot-field-write-bytes.test.ts.
 */

/** Below this many bytes the row stays on its own page whatever its size: no padding. */
export const PAD_MIN_BYTES = 2_048;

/** The spaces a payload of `bytes` bytes gets when it takes a new size: about 1/16 of it, 256 B to 2 KiB. */
export function payloadHeadroom(bytes: number): number {
  if (bytes < PAD_MIN_BYTES) return 0;
  const h = Math.min(2_048, Math.max(256, Math.ceil(bytes / 16)));
  return Math.ceil(h / 64) * 64;
}

/** The JSON text of a payload object, its top-level keys largest value first (see above). */
export function payloadText(payload: Record<string, unknown>): string {
  const entries: Array<{ key: string; json: string; size: number }> = [];
  for (const key of Object.keys(payload)) {
    const json = JSON.stringify(payload[key]);
    // undefined, a function or a symbol: JSON.stringify leaves such a member out too.
    if (json === undefined) continue;
    entries.push({ key, json, size: 31 - Math.clz32(json.length) });
  }
  entries.sort((a, b) => b.size - a.size || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  let out = '{';
  for (let i = 0; i < entries.length; i++) out += (i ? ',' : '') + JSON.stringify(entries[i].key) + ':' + entries[i].json;
  return out + '}';
}

/**
 * The text a write stores for payload `content` (payloadText's, no trailing space) over a stored
 * payload of `storedBytes` UTF-8 bytes (null: none stored, or not known): the stored length while
 * it leaves between a quarter of the headroom and three times it empty, else the content with fresh
 * headroom. So a growing payload takes a new length about once per 3/4 of its headroom, a text an
 * older build wrote (no spaces) gets its headroom on its first write here, and one that shrank a
 * lot gives the space back.
 */
export function paddedPayload(content: string, storedBytes: number | null): string {
  const bytes = Buffer.byteLength(content, 'utf8');
  const headroom = payloadHeadroom(bytes);
  if (headroom === 0) return content;
  if (storedBytes !== null && storedBytes - bytes >= headroom / 4 && storedBytes - bytes <= 3 * headroom) return content + ' '.repeat(storedBytes - bytes);
  return content + ' '.repeat(headroom);
}
