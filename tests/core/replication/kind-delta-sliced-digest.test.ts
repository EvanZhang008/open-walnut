/**
 * A leader's round works out its manifest's digest a slice of rows at a time (kind-delta.ts
 * manifestDigestSliced): each row is a sha1, and the tasks' 6,500 rows took 20 to 29 ms of CPU in one
 * stretch, the longest hold of the round (2026-12-03). The digest must stay byte for byte what the
 * follower works out (kind-follower.ts rowSetDigest), or every round falls back to a manifest.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { manifestDigest, manifestDigestSliced } from '../../../src/core/replication/kind-delta.js'
import { HASH_SLICE } from '../../../src/core/replication/kind.js'
import { _entryHashesComputedForTesting, entryHash48, entryHash48Fresh } from '../../../src/core/replication/search-digest.js'
import { rowSetDigest } from '../../../src/core/replication/kind-follower.js'
import type { KindManifest } from '../../../src/core/replication/kind-leader.js'

const manifestOf = (n: number, dupe = false): KindManifest<unknown> => {
  const entries = Array.from({ length: n }, (_, i) => ({ k: `t${i}`, h: `h${(i * 7) % 13}` }))
  if (dupe) entries.push({ k: 't3', h: 'later' }) // a key twice: the later one counts, as before
  return { entries, hash: `m${n}`, byKey: new Map() }
}

describe('a manifest digest worked out in slices', () => {
  it('is the same digest as in one go, ordered or not, with a duplicate key, and empty', async () => {
    for (const n of [0, 1, HASH_SLICE - 1, HASH_SLICE, HASH_SLICE * 3 + 7]) {
      for (const ordered of [false, true]) {
        for (const dupe of [false, true]) {
          expect(await manifestDigestSliced(manifestOf(n, dupe), ordered)).toBe(manifestDigest(manifestOf(n, dupe), ordered))
        }
      }
    }
  })

  it('gives the loop a turn every slice, and works a manifest out once', async () => {
    const m = manifestOf(HASH_SLICE * 4 + 1)
    let pauses = 0
    const d = await manifestDigestSliced(m, true, async () => { pauses++ })
    expect(pauses).toBe(4)
    expect(await manifestDigestSliced(m, true, async () => { pauses++ })).toBe(d)
    expect(pauses).toBe(4)
  })

  it('the leader\'s delta round takes the sliced digest, never the one-go digest', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/core/replication/kind-delta.ts'), 'utf8')
    const at = src.indexOf('export async function runDeltaRound<')
    expect(at).toBeGreaterThan(0)
    const body = src.slice(at, src.indexOf('\n}\n', at))
    expect(body).toMatch(/await manifestDigestSliced\(/)
    expect(body).not.toMatch(/[^d]manifestDigest\(/)
  })

  // 2026-12-04, the Mac: every round digested each kind's rows afresh for each target, a sha1 per
  // row (about 13 MB a round over 8,600 tasks, some 137 rounds each 5 minutes).
  it('a new manifest of the same rows hashes only the rows that changed, to the same digest the follower works out', async () => {
    const rows = Array.from({ length: 1_000 }, (_, i) => ({ k: `memo-t${i}`, h: `h${i}` }))
    const m1: KindManifest<unknown> = { entries: rows, hash: 'a', byKey: new Map() }
    await manifestDigestSliced(m1, true, async () => {})
    const before = _entryHashesComputedForTesting()
    const changed = rows.map((e, i) => (i % 100 === 0 ? { k: e.k, h: `${e.h}-new` } : { ...e }))
    // Its keys each once (byKey names them all): summed straight, no map of every row.
    const m2: KindManifest<unknown> = { entries: changed, hash: 'b', byKey: new Map(changed.map((e) => [e.k, {}])) }
    const d2 = await manifestDigestSliced(m2, true, async () => {})
    expect(_entryHashesComputedForTesting() - before).toBe(10)
    const hashes = Object.fromEntries(changed.map((e) => [e.k, e.h]))
    for (const ordered of [false, true]) {
      const follower = rowSetDigest(changed.map((e) => e.k), hashes, ordered)
      expect(manifestDigest({ ...m2, hash: `c${ordered}` }, ordered)).toBe(follower)
      expect(await manifestDigestSliced({ ...m2, hash: `d${ordered}` }, ordered, async () => {})).toBe(follower)
      // The same rows through the map (byKey not naming them all) give the same digest.
      expect(manifestDigest({ entries: changed, hash: `e${ordered}`, byKey: new Map() }, ordered)).toBe(follower)
    }
  })

  it('a remembered hash is the hash worked out afresh, and a changed value is never the old one', () => {
    for (let i = 0; i < 200; i++) {
      const k = `fresh-${i % 17}`, v = `v${i}`
      expect(entryHash48(k, v)).toBe(entryHash48Fresh(k, v))
      expect(entryHash48(k, v)).toBe(entryHash48Fresh(k, v))
    }
  })

  it('a key named twice with byKey filled goes through the map: the later one counts, as the follower counts it', async () => {
    const entries = [{ k: 'dup-a', h: '1' }, { k: 'dup-b', h: '2' }, { k: 'dup-a', h: '3' }]
    const byKey = new Map<string, unknown>(entries.map((e) => [e.k, {}]))
    const follower = rowSetDigest(['dup-a', 'dup-b', 'dup-a'], { 'dup-a': '3', 'dup-b': '2' })
    expect(manifestDigest({ entries, hash: 'dup1', byKey })).toBe(follower)
    expect(await manifestDigestSliced({ entries, hash: 'dup2', byKey }, false, async () => {})).toBe(follower)
    expect(follower.startsWith('2.')).toBe(true)
  })
})
