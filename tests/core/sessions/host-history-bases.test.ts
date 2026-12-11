/**
 * A host's delta bases (src/core/sessions/host-history-bases.ts) outlive a restart of its server: the
 * row hashes of the versions it answered are written to its disk, and the first lookup after the
 * restart loads them. The file is a cache: one in another format, or not readable, is ignored, and
 * the bounds hold across the load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-bases'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  ROW_HASH_MAX_TOTAL, ROW_HASH_MAX_VERSIONS, ROW_HASH_PER_OWNER, ROW_HASH_SINGLE_IDLE_MS, _forgetAnswerBasesForTesting, answeredRowsOf, baseOwnerOf, flushAnswerBases, noteAnswered,
} from '../../../src/core/sessions/host-history-bases.js'

const file = () => path.join(WALNUT_HOME as string, 'cache', 'host-history-bases.bin')
const hashes = (...words: number[]) => Uint32Array.from(words)
/** This host's server stops (its stop writes the bases) and starts again. */
async function restart(): Promise<void> {
  await flushAnswerBases()
  _forgetAnswerBasesForTesting({ restartOnly: true })
}

beforeEach(async () => {
  _forgetAnswerBasesForTesting()
  await flushAnswerBases()
})
afterEach(async () => {
  _forgetAnswerBasesForTesting()
  await flushAnswerBases()
})

describe('a host\'s delta bases outlive its restart', () => {
  it('a version answered before the restart is found after it, with the same row hashes', async () => {
    noteAnswered('v-one', hashes(1, 2, 3, 4))
    noteAnswered('v-two', hashes(5, 6))
    await restart()
    expect([...(await answeredRowsOf('v-one'))!]).toEqual([1, 2, 3, 4])
    expect([...(await answeredRowsOf('v-two'))!]).toEqual([5, 6])
    expect(await answeredRowsOf('v-none')).toBeUndefined()
  })

  it('what this run answered before the load stays, and stays the newest', async () => {
    for (let i = 0; i < ROW_HASH_MAX_VERSIONS; i++) noteAnswered(`old-${i}`, hashes(i, i))
    await restart()
    // Answered after the restart, before anything asked for an old one: a new one, and one the file has too.
    noteAnswered('fresh', hashes(7, 7))
    noteAnswered(`old-${ROW_HASH_MAX_VERSIONS - 1}`, hashes(ROW_HASH_MAX_VERSIONS - 1, ROW_HASH_MAX_VERSIONS - 1))
    expect([...(await answeredRowsOf('fresh'))!]).toEqual([7, 7])
    // The bound holds across the load: the oldest kept one went to make room for it.
    expect(await answeredRowsOf('old-0')).toBeUndefined()
    expect(await answeredRowsOf(`old-${ROW_HASH_MAX_VERSIONS - 1}`)).toBeDefined()
  })

  it('a version a leader keeps confirming (`same`) is the newest in the file too: a restart at the cap keeps it', async () => {
    for (let i = 0; i < ROW_HASH_MAX_VERSIONS; i++) noteAnswered(`v-${i}`, hashes(i, i))
    await flushAnswerBases()
    // An idle session's poll: the host answers v-0 `same` again, and again.
    noteAnswered('v-0', hashes(0, 0))
    await restart()
    noteAnswered('v-new', hashes(9, 9))
    expect(await answeredRowsOf('v-0')).toBeDefined()
    expect(await answeredRowsOf('v-1')).toBeUndefined()
  })

  it('a file in another format, or cut short, is ignored', async () => {
    await fsp.mkdir(path.dirname(file()), { recursive: true })
    const header = (h: unknown) => { const j = Buffer.from(JSON.stringify(h)); const n = Buffer.alloc(4); n.writeUInt32LE(j.length, 0); return Buffer.concat([n, j]) }
    const rows = Buffer.from(Uint32Array.from([1, 2]).buffer)
    // Another format, a header that is not JSON, one that names more rows than the file holds, and another row hash.
    for (const bytes of [Buffer.concat([header({ f: 999, versions: [['v-x', 1]] }), rows]), Buffer.from('not a bases file'), Buffer.concat([header({ f: 1, h: 'sha1-64', versions: [['v-x', 4]] }), rows]), Buffer.concat([header({ f: 1, h: 'another-hash', versions: [['v-x', 1]] }), rows])]) {
      await fsp.writeFile(file(), bytes)
      _forgetAnswerBasesForTesting({ restartOnly: true })
      expect(await answeredRowsOf('v-x')).toBeUndefined()
    }
    // The same file in this format is read.
    await fsp.writeFile(file(), Buffer.concat([header({ f: 1, h: 'sha1-64', versions: [['v-x', 1]] }), rows]))
    _forgetAnswerBasesForTesting({ restartOnly: true })
    expect([...(await answeredRowsOf('v-x'))!]).toEqual([1, 2])
  })

  it('a host that never kept a file answers no base, and a write leaves none half done', async () => {
    _forgetAnswerBasesForTesting({ restartOnly: true })
    expect(await answeredRowsOf('v-one')).toBeUndefined()
    noteAnswered('v-one', hashes(1, 2))
    await flushAnswerBases()
    const names = await fsp.readdir(path.dirname(file()))
    expect(names.filter((n) => n.startsWith('host-history-bases'))).toEqual(['host-history-bases.bin'])
  })

  it('a write that failed is written again: the next flush (a timer, or the stop) still has the bases to write', async () => {
    // A folder where the file goes: the atomic write's rename onto it fails.
    await fsp.mkdir(path.join(file(), 'blocker'), { recursive: true })
    noteAnswered('v-kept', hashes(7, 8))
    await flushAnswerBases()
    await expect(fsp.stat(path.join(file(), 'blocker'))).resolves.toBeTruthy()
    await fsp.rm(file(), { recursive: true, force: true })
    await restart()
    expect(await answeredRowsOf('v-kept')).toEqual(hashes(7, 8))
  })
})

/**
 * 2026-12-11: clouddev's 256 versions were full 30 minutes after its server restarted, with 46k of
 * 200k rows: every poll of a live session made a version, a quiet session's base was gone within
 * minutes, and 54 reads in that half hour answered whole (59 MB on the link back to the leader).
 */
describe('live sessions\' polls never push out a quiet session\'s base', () => {
  /** An hour of a page's polls, one each 5 s, of `live` sessions whose every poll found a new turn. */
  function anHourOfLivePolls(live: number, rows = 180): void {
    for (let poll = 0; poll < 720; poll++) {
      for (let s = 0; s < live; s++) {
        const owner = baseOwnerOf(`live-${s}`, 'readSessionHistory', [{ skipSubagents: true }])
        noteAnswered(`live-${s}-v${poll}`, new Uint32Array(rows * 2).fill(poll), owner)
      }
    }
  }
  const quiet = baseOwnerOf('quiet', 'readSessionHistory', [{ skipSubagents: true }])

  it('30 live sessions polled for an hour: the quiet session keeps its base, and each live one its newest few', async () => {
    noteAnswered('quiet-v1', hashes(1, 2, 3, 4), quiet)
    anHourOfLivePolls(30)
    expect([...(await answeredRowsOf('quiet-v1'))!]).toEqual([1, 2, 3, 4])
    // A live session's newest versions are kept (a leader holds the last one it took), its old ones went.
    expect(await answeredRowsOf('live-7-v719')).toBeDefined()
    expect(await answeredRowsOf(`live-7-v${719 - ROW_HASH_PER_OWNER + 1}`)).toBeDefined()
    expect(await answeredRowsOf(`live-7-v${719 - ROW_HASH_PER_OWNER}`)).toBeUndefined()
  })

  it('the quiet session\'s base outlives the host server\'s restart in the middle of it', async () => {
    noteAnswered('quiet-v1', hashes(1, 2, 3, 4), quiet)
    anHourOfLivePolls(30)
    await restart()
    // The first reads after the restart, of the live sessions, come before the quiet one is asked for.
    anHourOfLivePolls(5)
    expect([...(await answeredRowsOf('quiet-v1'))!]).toEqual([1, 2, 3, 4])
  })

  it('past the row bound the oldest version of a read with more than one goes first, then the oldest of all', async () => {
    const perVersion = Math.floor(ROW_HASH_MAX_TOTAL / 3) // three fit, a fourth is past the bound
    const big = (n: number) => new Uint32Array(perVersion * 2).fill(n)
    noteAnswered('quiet-v1', big(1), quiet)
    const busy = baseOwnerOf('busy', 'readSessionHistory', [])
    noteAnswered('busy-v1', big(2), busy)
    noteAnswered('busy-v2', big(3), busy)
    // A fourth version: past the row bound. busy-v1 goes, never the quiet session's one older base.
    noteAnswered('other-v1', big(4), baseOwnerOf('other', 'readSessionHistory', []))
    expect(await answeredRowsOf('busy-v1')).toBeUndefined()
    // (Each lookup that finds a base uses it: quiet-v1, then busy-v2, become the newest.)
    expect(await answeredRowsOf('quiet-v1')).toBeDefined()
    expect(await answeredRowsOf('busy-v2')).toBeDefined()
    // Each read down to one: now the least recently used of all goes, other-v1.
    noteAnswered('fifth-v1', big(5), baseOwnerOf('fifth', 'readSessionHistory', []))
    expect(await answeredRowsOf('other-v1')).toBeUndefined()
    expect(await answeredRowsOf('quiet-v1')).toBeDefined()
    expect(await answeredRowsOf('fifth-v1')).toBeDefined()
  })

  it('a file written before owners still loads, each version its own', async () => {
    await fsp.mkdir(path.dirname(file()), { recursive: true })
    const j = Buffer.from(JSON.stringify({ f: 1, h: 'sha1-64', versions: [['old-a', 1], ['old-b', 1]] }))
    const n = Buffer.alloc(4); n.writeUInt32LE(j.length, 0)
    await fsp.writeFile(file(), Buffer.concat([n, j, Buffer.from(Uint32Array.from([1, 2, 3, 4]).buffer)]))
    _forgetAnswerBasesForTesting({ restartOnly: true })
    anHourOfLivePolls(2)
    expect([...(await answeredRowsOf('old-a'))!]).toEqual([1, 2])
    expect([...(await answeredRowsOf('old-b'))!]).toEqual([3, 4])
  })

  it('a base in use moves to the newest end: a leader whose answers since were all lost still gets a delta of the one it holds', async () => {
    const live = baseOwnerOf('live', 'readSessionHistory', [])
    noteAnswered('live-v0', hashes(0, 0), live)
    // The leader holds v0; each later poll's answer (v1, v2, ...) is lost on the way back, and its next poll asks with v0 again.
    for (let v = 1; v <= 10; v++) {
      expect(await answeredRowsOf('live-v0'), `poll ${v}`).toBeDefined()
      noteAnswered(`live-v${v}`, hashes(v, v), live)
    }
    expect(await answeredRowsOf('live-v0')).toBeDefined()
  })

  it('past the row bound a lone version idle for hours (a session long over) goes before a live read\'s older one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const perVersion = Math.floor(ROW_HASH_MAX_TOTAL / 3)
      const big = (n: number) => new Uint32Array(perVersion * 2).fill(n)
      noteAnswered('over-v1', big(1), baseOwnerOf('over', 'readSessionHistory', []))
      vi.setSystemTime(Date.now() + ROW_HASH_SINGLE_IDLE_MS)
      const live = baseOwnerOf('live', 'readSessionHistory', [])
      noteAnswered('live-v1', big(2), live)
      noteAnswered('live-v2', big(3), live)
      // A fourth version: past the row bound.
      noteAnswered('live-v3', big(4), live)
      expect(await answeredRowsOf('over-v1')).toBeUndefined()
      expect(await answeredRowsOf('live-v1')).toBeDefined()
      expect(await answeredRowsOf('live-v2')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a lone version\'s idle time outlives the host server\'s restart (a server that restarts every few hours still lets it go first)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const perVersion = Math.floor(ROW_HASH_MAX_TOTAL / 3)
      const big = (n: number) => new Uint32Array(perVersion * 2).fill(n)
      noteAnswered('over-v1', big(1), baseOwnerOf('over', 'readSessionHistory', []))
      vi.setSystemTime(Date.now() + ROW_HASH_SINGLE_IDLE_MS / 2)
      await restart()
      vi.setSystemTime(Date.now() + ROW_HASH_SINGLE_IDLE_MS / 2)
      await restart()
      const live = baseOwnerOf('live', 'readSessionHistory', [])
      noteAnswered('live-v1', big(2), live)
      noteAnswered('live-v2', big(3), live)
      noteAnswered('live-v3', big(4), live)
      expect(await answeredRowsOf('over-v1')).toBeUndefined()
      expect(await answeredRowsOf('live-v1')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
