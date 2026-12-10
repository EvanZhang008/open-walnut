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
  ROW_HASH_MAX_VERSIONS, _forgetAnswerBasesForTesting, answeredRowsOf, flushAnswerBases, noteAnswered,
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
