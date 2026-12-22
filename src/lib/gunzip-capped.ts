/**
 * Gunzip off the event loop (zlib's thread pool) with a hard cap on what comes out: a broken or
 * hostile input never unpacks past `maxBytes` (zlib fails it, ERR_BUFFER_TOO_LARGE).
 *
 * The output chunk is 1 MiB, not zlib's default 16 KB: each chunk is one hop to the thread pool and
 * one turn of the event loop back, so a 4 MiB answer took 256 turns of a loop that may be busy
 * (measured 2026-12-22 with 4 ms a turn: 844 ms at the default, 14 ms at 1 MiB).
 */
import zlib from 'node:zlib'

export const ZLIB_CHUNK = 1024 * 1024

export function gunzipCapped(packed: Buffer, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.gunzip(packed, { maxOutputLength: Math.max(1, maxBytes), chunkSize: ZLIB_CHUNK }, (err, out) => (err ? reject(err) : resolve(out)))
  })
}
