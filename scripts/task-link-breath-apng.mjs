#!/usr/bin/env bun
// Prints the image a working task link's dot is masked with (web/src/styles/working-pulse.css,
// its mask box image), as a data URI: an animated PNG whose alpha is the dot's breath.
//
// The breath: full at the start, down to 55% in 16 even steps over the first second, back up in 16
// over the next, without end: 32 frames, 2 s in all. A frame's time is a whole number of
// milliseconds, 63 and 62 in turn: Chromium reads a PNG frame's time in whole milliseconds, so
// frames of 62.5 ms played as 62 and a breath took 1.984 s (2026-12-16, the period fitted to timed
// shots of one dot: 1,980 ms against the old keyframes' 2,005). The image holds no color (white,
// with that alpha), so the dot keeps the color its stylesheet gives it. Run it again only when the
// breath itself changes, and paste what it prints over the value in working-pulse.css:
//   bun scripts/task-link-breath-apng.mjs
// tests/web/working-pulse-guard.test.ts reads the value back, frame by frame and byte by byte.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

export const BREATH = { steps: 16, low: 0.55, periodMs: 2000, size: 4 }

/** The alpha of each frame, 0 to 255: down from full to `low`, then back up, one step a frame. */
export function breathAlphas({ steps, low } = BREATH) {
  const down = Array.from({ length: steps }, (_, k) => 1 - (1 - low) * k / steps)
  const up = Array.from({ length: steps }, (_, k) => low + (1 - low) * k / steps)
  return [...down, ...up].map((a) => Math.round(a * 255))
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b }
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b }
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'ascii'), data]); return Buffer.concat([u32(data.length), body, u32(crc32(body))]) }

/** How long each frame shows, in whole milliseconds that add up to the period. */
export function breathFrameMs({ steps, periodMs } = BREATH) {
  const step = periodMs / (2 * steps)
  return Array.from({ length: 2 * steps }, (_, i) => Math.round((i + 1) * step) - Math.round(i * step))
}

export function breathApng(breath = BREATH) {
  const { size } = breath
  const alphas = breathAlphas(breath)
  const frameMs = breathFrameMs(breath)
  // 8 bit gray with alpha: each row is a filter byte, then `size` pixels of (white, alpha).
  const frame = (alpha) => zlib.deflateSync(Buffer.from(Array.from({ length: size }, () => [0, ...Array.from({ length: size }, () => [255, alpha]).flat()]).flat()), { level: 9 })
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]
  parts.push(chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 4, 0, 0, 0])])))
  // Every frame, played without end.
  parts.push(chunk('acTL', Buffer.concat([u32(alphas.length), u32(0)])))
  let seq = 0
  alphas.forEach((alpha, i) => {
    // A frame's time, as a count of thousandths of a second; the frame replaces the one before.
    parts.push(chunk('fcTL', Buffer.concat([u32(seq++), u32(size), u32(size), u32(0), u32(0), u16(frameMs[i]), u16(1000), Buffer.from([0, 0])])))
    parts.push(i === 0 ? chunk('IDAT', frame(alpha)) : chunk('fdAT', Buffer.concat([u32(seq++), frame(alpha)])))
  })
  parts.push(chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(parts)
}

// Run as a script (not imported by the test), wherever the repo lies and whatever runs it: a path
// with a space in it prints too, and one that reaches this file through a symbolic link (node names
// the file itself there, the command line the link: both are followed to the file).
const asScript = () => {
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1])) } catch { return false }
}
if (process.argv[1] && asScript()) process.stdout.write(`data:image/png;base64,${breathApng().toString('base64')}\n`)
