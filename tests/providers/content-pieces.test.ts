/**
 * A daemon update's delta is cut where its bytes say (src/providers/content-pieces.ts), so the next
 * build's delta, the same text with an edit somewhere, shares most of its pieces with the last one,
 * whatever moved by how much. 2026-12-10: none of 62 MB of changed blocks matched at their offsets
 * between two builds an hour apart, and each Mac deploy sent the whole 36 MB delta again.
 *
 * MACHINE SAFETY: in memory only.
 */
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { createPieceCutter, namePiece, PIECE_NAME, PIECE_RULES, pieceEnd, piecesSha256 } from '../../src/providers/content-pieces.js'

const cutAll = (data: Buffer, step = 70_001): Buffer[] => {
  const c = createPieceCutter()
  const out: Buffer[] = []
  for (let at = 0; at < data.length; at += step) out.push(...c.push(data.subarray(at, at + step)))
  return [...out, ...c.end()]
}
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')

describe('content pieces', () => {
  const data = crypto.randomBytes(3_000_000)

  it('cuts the same bytes the same way however they arrive, within the size bounds, and loses nothing', () => {
    const a = cutAll(data, 70_001)
    const b = cutAll(data, 1_000_000)
    expect(a.map(sha)).toEqual(b.map(sha))
    expect(Buffer.concat(a).equals(data)).toBe(true)
    for (const p of a.slice(0, -1)) {
      expect(p.length).toBeGreaterThanOrEqual(PIECE_RULES.minBytes)
      expect(p.length).toBeLessThanOrEqual(PIECE_RULES.maxBytes)
    }
    // About the mean size: 3 MB is some tens of pieces, not a handful nor thousands.
    expect(a.length).toBeGreaterThan(3_000_000 / (PIECE_RULES.minBytes + PIECE_RULES.avgBytes) / 3)
    expect(a.length).toBeLessThan(3_000_000 / PIECE_RULES.minBytes)
  })

  it('the cutter cuts where pieceEnd cuts the whole stream, and copies only a piece that spans pushes, once', () => {
    const whole: Buffer[] = []
    for (let start = 0; start < data.length;) {
      const end = pieceEnd(data, start, PIECE_RULES, true)
      whole.push(data.subarray(start, end))
      start = end
    }
    for (const step of [1_000, 7_777, 70_001, data.length]) {
      let copied = 0
      const c = createPieceCutter(PIECE_RULES, (n) => { copied += n })
      const out: Buffer[] = []
      for (let at = 0; at < data.length; at += step) out.push(...c.push(data.subarray(at, at + step)))
      out.push(...c.end())
      expect(out.map((p) => p.length)).toEqual(whole.map((p) => p.length))
      expect(out.map(sha)).toEqual(whole.map(sha))
      // 2026-12-16: every push joined what was held and copied the unfinished piece out again.
      expect(copied).toBeLessThanOrEqual(data.length)
      if (step === data.length) expect(copied).toBe(0)
    }
  })

  it('an insert changes only the pieces near it', () => {
    const at = 1_500_000
    const edited = Buffer.concat([data.subarray(0, at), Buffer.from('a few bytes the next commit added'), data.subarray(at)])
    const before = new Set(cutAll(data).map(sha))
    const after = cutAll(edited)
    const fresh = after.filter((p) => !before.has(sha(p)))
    expect(fresh.length).toBeGreaterThan(0)
    expect(fresh.length).toBeLessThanOrEqual(3)
  })

  it('a piece that cannot end yet waits for more bytes, and the last one ends with the stream', () => {
    const short = data.subarray(0, PIECE_RULES.minBytes - 1)
    expect(pieceEnd(short, 0)).toBe(-1)
    expect(pieceEnd(short, 0, PIECE_RULES, true)).toBe(short.length)
    expect(pieceEnd(data, 0)).toBeLessThanOrEqual(PIECE_RULES.maxBytes)
  })

  it('each piece is its own gzip member named by its sha256, and the members unpack as one stream', async () => {
    const pieces = await Promise.all(cutAll(data.subarray(0, 400_000)).map(namePiece))
    for (const p of pieces) {
      expect(p.name).toMatch(PIECE_NAME)
      expect(p.name).toBe(`p_${sha(p.gz)}`)
    }
    const joined = Buffer.concat(pieces.map((p) => p.gz))
    expect(zlib.gunzipSync(joined).equals(data.subarray(0, 400_000))).toBe(true)
    expect(await piecesSha256(pieces)).toBe(sha(joined))
    // The same bytes gzip to the same member: a name is stable across builds of this server.
    expect((await namePiece(cutAll(data.subarray(0, 400_000))[0]!)).name).toBe(pieces[0]!.name)
  })
})
