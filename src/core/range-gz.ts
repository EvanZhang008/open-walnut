/**
 * The bytes of an `fs.readRange` answer: `dataGz` (fs-read-range-gz-v1, gzip, base64) or
 * `data` (base64). Unpacked off the event loop (zlib's thread pool), at most the bytes the
 * daemon said it read, so a corrupt or oversized answer cannot grow past the range asked for.
 */
import { gunzipCapped } from '../lib/gunzip-capped.js'

export async function rangeBytes(res: Record<string, unknown>, bytesRead: number): Promise<Buffer> {
  if (typeof res.dataGz !== 'string') return Buffer.from(res.data as string, 'base64')
  const packed = Buffer.from(res.dataGz, 'base64')
  const out = await gunzipCapped(packed, bytesRead)
  if (out.length !== bytesRead) throw new Error(`fs.readRange: gzipped range unpacked to ${out.length} bytes, not ${bytesRead}`)
  return out
}
