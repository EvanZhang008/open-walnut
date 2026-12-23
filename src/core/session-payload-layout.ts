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
 *   - Its keys keep the record's own order (JSON.stringify), and a record update moves the keys
 *     whose value it changes to the end of the record (assignToTail). The values written once
 *     (the tool and command lists) settle in front at fixed offsets, the ones that change often
 *     at the end, so a change shifts only the bytes of the values changed since. The order is
 *     the record's: a row decoded and written again, here or on another server, keeps it, and so
 *     does the copy hash of every row (replication/kinds/sessions.ts hashes in key order).
 *   - A large payload ends in spaces (JSON allows trailing whitespace; JSON.parse, json_valid and
 *     json_extract read it as before), so a write whose text is a little shorter or longer than
 *     the stored one keeps its byte length: the row keeps its size and is rewritten in place.
 *   - It begins with spaces too (2026-12-22): the row's other columns lie before it, so one of them a
 *     byte longer (what the session is doing, its status and reason, a title) moved every page of the
 *     payload, 10 pages a write where a payload field takes 3; about a quarter of the live row writes
 *     changed one. The spaces in front give the bytes back: the text begins where it began. Only a
 *     payload of several pages has them (LEAD_MIN_BYTES).
 *
 * An older build reads both (it parses the text) and writes its own text once per row (its
 * compare sees the spaces); this build pads that row again on its next write. A text compare of
 * two payloads drops the spaces around them (trim): the spaces alone never make a write.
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

/** The spaces in front of a payload that takes a new place: what the columns before it may grow by. */
export const PAD_LEAD_BYTES = 256
/** Below this many bytes most of the row is on its own page, which a write rewrites anyway: no spaces in front. */
export const LEAD_MIN_BYTES = 4_096

/** A stored payload's UTF-8 bytes, its spaces included, and how many of them stand in front. */
export interface StoredPayload { bytes: number; lead: number }

/**
 * The text a write stores for payload `content` (JSON, no spaces around it) over a stored payload
 * (null: none stored, or not known) when the row's other columns take `shift` bytes more than they
 * did: the same place and the same end while that leaves room in front, and between a quarter of the
 * headroom and three times it behind, else the content with fresh spaces. So a growing payload takes a
 * new length about once per 3/4 of its headroom, a text an older build wrote (no spaces) gets its
 * headroom on its first write here, and one that shrank a lot gives the space back.
 */
export function paddedPayload(content: string, stored: StoredPayload | null, shift = 0): string {
  const bytes = Buffer.byteLength(content, 'utf8')
  const headroom = payloadHeadroom(bytes)
  if (headroom === 0) return content
  if (stored !== null) {
    const lead = stored.lead - shift
    const tail = stored.bytes - shift - lead - bytes
    if (lead >= 0 && lead <= 3 * PAD_LEAD_BYTES && tail >= headroom / 4 && tail <= 3 * headroom) return ' '.repeat(lead) + content + ' '.repeat(tail)
  }
  return ' '.repeat(bytes < LEAD_MIN_BYTES ? 0 : PAD_LEAD_BYTES) + content + ' '.repeat(headroom)
}

/**
 * Object.assign(target, patch), except that a key whose value the patch changes moves to the end of
 * `target` (a key it sets to what it was, or adds, lands as Object.assign leaves it).
 */
export function assignToTail<T extends object>(target: T, patch: Partial<T>): T {
  const t = target as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    const value = (patch as Record<string, unknown>)[key];
    if (key in t && t[key] !== value && JSON.stringify(t[key]) !== JSON.stringify(value)) delete t[key];
    t[key] = value;
  }
  return target;
}
