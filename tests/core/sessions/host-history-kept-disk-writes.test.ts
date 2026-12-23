/**
 * How often a kept host answer is written to disk (src/core/sessions/host-history-kept-disk.ts).
 *
 * 2026-12-10: the live server replaced these files 419 times (154 MB) in the five minutes around
 * one restart and 36 times (17 MB) in five quiet minutes. The stop before a restart wrote every
 * copy, and the first poll after the start wrote each again two seconds later, because a new
 * process had written none of them; after that each live session's copy was written every five
 * minutes. Pinned here: a copy read back from its file waits a whole interval for its next write,
 * the interval is an hour, a copy the leader let go of is written within minutes, the stop still
 * writes the newest, and each write is counted in the server's disk-write tally. What must not
 * change with it: the host's `same` after a restart still moves the file's last use, and a copy
 * that was dropped is written soon when its answer comes again.
 *
 * Later the same day: 35 files replaced in five minutes, each with an answer of the version it
 * already held or one that differed only by the transcript's size (the windows of one growing
 * session, answered whole again after the leader let go of them). Pinned: an answer of the version
 * its file holds, written or read back, is not written again; a file that went is written again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-disk-writes'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  _keptWriteDueInForTesting, _resetKeptAnswersForTesting, flushKeptAnswers, forgetKeptAnswer, keptAnswerDropped, loadKeptAnswer, pruneKeptAnswers, saveKeptAnswer, touchKeptAnswer,
  KEPT_DISK_DROPPED_WRITE_MS, KEPT_DISK_FIRST_WRITE_MS, KEPT_DISK_WRITE_EVERY_MS, type KeptOnDisk,
} from '../../../src/core/sessions/host-history-kept-disk.js'
import { versionOfRows, versionOfValueJson } from '../../../src/core/sessions/host-history-delta.js'
import { _resetDiskWritesForTesting, diskWritesSince, diskWritesSkipped } from '../../../src/core/observability/disk-writes.js'

const HOST = 'remote-dev'
const KEY = 'sid-1\u0000readSessionHistoryTail\u0000[]'
const dir = () => path.join(WALNUT_HOME as string, 'cache', 'host-answers')
/** A small answer that is not rows, stamped with the version the host would give it. */
function copyOf(text: string): KeptOnDisk {
  const value = { text }
  const json = JSON.stringify(value)
  return { version: versionOfValueJson(json), chars: json.length, wire: { k: 'v', value } }
}
const dueIn = () => _keptWriteDueInForTesting(HOST, KEY)
/** This server restarts: its stop writes what is due, and the new process has written nothing yet. */
async function restart(): Promise<void> {
  await flushKeptAnswers()
  await _resetKeptAnswersForTesting()
}

beforeEach(async () => { await fsp.mkdir(WALNUT_HOME as string, { recursive: true }); await _resetKeptAnswersForTesting({ files: true }); _resetDiskWritesForTesting() })
afterEach(async () => { await _resetKeptAnswersForTesting({ files: true }); await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true }) })

describe('how often a kept host answer is written to disk', () => {
  it('a new answer is written soon, and the next change of it an hour after that write', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).toBeLessThanOrEqual(KEPT_DISK_FIRST_WRITE_MS)
    await flushKeptAnswers()
    expect(dueIn()).toBeNull()
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    expect(dueIn()).toBeGreaterThan(KEPT_DISK_WRITE_EVERY_MS - 60_000)
    expect(KEPT_DISK_WRITE_EVERY_MS).toBeGreaterThanOrEqual(60 * 60_000)
  })

  it('after a restart a copy read back from its file is not written again two seconds after the first poll (2026-12-10)', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.version).toBe(copyOf('one').version)
    // The first poll after the start: the session moved on while the server was down.
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    expect(dueIn()).toBeGreaterThan(KEPT_DISK_WRITE_EVERY_MS - 60_000)
    // An answer this process never read from disk (none there) is still written soon.
    const other = 'sid-2\u0000readSessionHistoryTail\u0000[]'
    saveKeptAnswer(HOST, other, copyOf('new'))
    expect(_keptWriteDueInForTesting(HOST, other)).toBeLessThanOrEqual(KEPT_DISK_FIRST_WRITE_MS)
  })

  it('the host\'s `same` after a restart still moves the file\'s last use: a copy read back is not a copy just touched', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await restart()
    const [name] = (await fsp.readdir(dir())).filter((n) => n.endsWith(".jsonl"))
    const file = path.join(dir(), name!)
    const longAgo = new Date(Date.now() - 25 * 60_000)
    fs.utimesSync(file, longAgo, longAgo)
    await loadKeptAnswer(HOST, KEY)
    touchKeptAnswer(HOST, KEY)
    // Its last use moved off the stamp of 25 minutes ago.
    await vi.waitFor(() => expect(fs.statSync(file).mtimeMs).toBeGreaterThan(longAgo.getTime()))
  })

  it('a copy that was dropped (wrong, or torn on disk) is written soon when its answer comes again', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    forgetKeptAnswer(HOST, KEY)
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    expect(dueIn()).toBeLessThanOrEqual(KEPT_DISK_FIRST_WRITE_MS)
    await restart()
    // Torn: the load drops the file, and the answer read again is written soon.
    const [name] = (await fsp.readdir(dir())).filter((n) => n.endsWith(".jsonl"))
    await fsp.writeFile(path.join(dir(), name!), 'not a copy')
    expect(await loadKeptAnswer(HOST, KEY)).toBeNull()
    saveKeptAnswer(HOST, KEY, copyOf('three'))
    expect(dueIn()).toBeLessThanOrEqual(KEPT_DISK_FIRST_WRITE_MS)
  })

  it('the stop writes the newest copy, whatever its write still waited for', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    saveKeptAnswer(HOST, KEY, copyOf('three'))
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual({ k: 'v', value: { text: 'three' } })
  })

  it('a copy whose answer the leader let go of is written within minutes of its last write, not at the end of the hour', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    keptAnswerDropped('another key')
    expect(dueIn()).toBeGreaterThan(KEPT_DISK_WRITE_EVERY_MS - 60_000)
    keptAnswerDropped(KEY)
    expect(dueIn()).toBeLessThanOrEqual(KEPT_DISK_DROPPED_WRITE_MS)
    expect(dueIn()).toBeGreaterThan(KEPT_DISK_DROPPED_WRITE_MS - 60_000)
    // Never later than it already was: a copy due in two seconds stays due then.
    const fresh = 'sid-3\u0000readSessionHistoryTail\u0000[]'
    saveKeptAnswer(HOST, fresh, copyOf('new'))
    keptAnswerDropped(fresh)
    expect(_keptWriteDueInForTesting(HOST, fresh)).toBeLessThanOrEqual(KEPT_DISK_FIRST_WRITE_MS)
  })

  it('each write is counted in the disk-write tally, by its bytes', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    const [name] = (await fsp.readdir(dir())).filter((n) => n.endsWith(".jsonl"))
    const size = (await fsp.stat(path.join(dir(), name!))).size
    expect(diskWritesSince().filter((r) => r.kind.endsWith('.jsonl'))).toEqual([{ kind: 'host-answers/<id>.jsonl', bytes: size, writes: 1 }])
  })

  it('an answer of the version its file already holds is not written again, written or read back (2026-12-10)', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    _resetDiskWritesForTesting()
    // The leader let go of it and the host answered it whole again: the same version.
    keptAnswerDropped(KEY)
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).toBeNull()
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.version).toBe(copyOf('one').version)
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).toBeNull()
    await flushKeptAnswers()
    expect(diskWritesSince()).toEqual([])
    expect(diskWritesSkipped().writes).toBe(2)
    // A newer copy waiting gives way when the answer is back to what the file holds.
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    expect(dueIn()).not.toBeNull()
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).toBeNull()
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.wire).toEqual({ k: 'v', value: { text: 'one' } })
  })

  it('a file that went (forgotten, pruned) is written again when its answer comes again', async () => {
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    forgetKeptAnswer(HOST, KEY)
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).not.toBeNull()
    await flushKeptAnswers()
    expect(await pruneKeptAnswers({ maxAgeMs: -1 })).toBe(1)
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).not.toBeNull()
    await restart()
    expect((await loadKeptAnswer(HOST, KEY))?.version).toBe(copyOf('one').version)
  })

  it('a write in flight, a load that raced a forget, or rows edited in place never leave a version noted that the file does not hold', async () => {
    // Saved while the write of a newer copy is in flight: the file may hold that one, so it is queued.
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    await flushKeptAnswers()
    saveKeptAnswer(HOST, KEY, copyOf('two'))
    const writing = flushKeptAnswers()
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).not.toBeNull()
    await writing
    await restart()
    // A load reads the file, and the file goes before the load ends: its version is not noted.
    const load = loadKeptAnswer(HOST, KEY)
    forgetKeptAnswer(HOST, KEY)
    await load
    await flushKeptAnswers()
    saveKeptAnswer(HOST, KEY, copyOf('one'))
    expect(dueIn()).not.toBeNull()
    await restart()
    // A row a consumer edited in place before the write: the file is not the version, so the next
    // answer of that version is written again.
    const head = { k: 'rows' as const }
    const rows = [{ role: 'user', text: 'hello' }]
    const version = await versionOfRows(head, rows as never)
    const rowsCopy: KeptOnDisk = { version, chars: 40, wire: { ...head, rows } as never }
    saveKeptAnswer(HOST, KEY, rowsCopy)
    rows[0]!.text = 'edited'
    await flushKeptAnswers()
    saveKeptAnswer(HOST, KEY, { version, chars: 40, wire: { ...head, rows: [{ role: 'user', text: 'hello' }] } as never })
    expect(dueIn()).not.toBeNull()
  })
})
