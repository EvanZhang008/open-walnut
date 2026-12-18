/**
 * The size of a string in UTF-8 bytes, without making anything to measure it.
 *
 * `new Blob([s]).size` gives the same number, but making a Blob is not free: in Chromium each
 * one is registered with the browser process by a synchronous call, so the page's main thread
 * waits for another process just to learn a length. Count here instead. A Blob is for bytes that
 * go somewhere (an upload, a download, the clipboard); tests/web/no-blob-to-measure-guard.test.ts
 * fails when one is made only to read its size.
 */

/**
 * The UTF-8 byte length of `s`, as a Blob, a fetch body or a socket frame carries it: a surrogate
 * pair is 4 bytes, and a surrogate with no partner counts as U+FFFD (3 bytes). No copy is made.
 */
export function utf8ByteLength(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const unit = s.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Whether `s` is at most `maxBytes` in UTF-8. The length alone settles most calls (a UTF-16 unit
 * is 1 to 3 bytes), so the bytes are counted only for a string near the limit.
 */
export function fitsUtf8Bytes(s: string, maxBytes: number): boolean {
  if (s.length * 3 <= maxBytes) return true;
  if (s.length > maxBytes) return false;
  return utf8ByteLength(s) <= maxBytes;
}
