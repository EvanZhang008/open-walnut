/**
 * A live session's saved tail reaches its file at most once every TRANSCRIPT_FILE_GAP_MS
 * (src/core/projection-cache.ts writeTranscriptCache `spaced`).
 *
 * 2026-12-22: the sweep builds each working session's tail once a minute, and every build that
 * differed by a row wrote the whole file again (about 130 KB): 1,125 writes and 146 MB an hour for
 * about 20 sessions, though only this process reads the files while it runs. Pinned here: an hour of
 * work is a few writes; every reader here and the companion still get each minute's tail; and what
 * the file must hold when it is what is left: after a stop of the session, a stop of the server, and
 * a crash.
 *
 * Real: session records, the exports, the sweep, the cache files, the memo. Mocked: constants (temp
 * dirs), the '__local__' daemon file reader, the upload to the companion (its payloads are kept).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

const uploads = vi.hoisted(() => [] as Array<{ kind: string; wire: string }>)
vi.mock('../../src/constants.js', () => createMockConstants('walnut-transcript-spaced'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/cloud-ingest.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/cloud-ingest.js')>()),
  cloudIngestResting: () => false,
  postToCloudIngest: async (kind: string, wire: string) => { uploads.push({ kind, wire }); return 'sent' },
}))

import { CLAUDE_HOME } from '../../src/constants.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { exportSessionProjection, exportSessionTranscripts, readSessionTranscript, _resetTranscriptSweepForTesting, type SessionTranscript } from '../../src/core/session-projection.js'
import {
  TRANSCRIPT_FILE_GAP_MS, flushProjectionFiles, transcriptCachePath, writeTranscriptCache, writeTranscriptCacheIf, _resetProjectionCacheForTesting,
} from '../../src/core/projection-cache.js'
import { _resetTranscriptExportMemoForTesting, _restartTranscriptExportMemoForTesting, _setTailSourceKeysForTesting } from '../../src/core/transcript-export-memo.js'
import { _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js'

const CWD = '/Users/test/transcript-spaced'
const MINUTE = 60_000
const jsonlPath = (sid: string): string => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
let seq = 0
const line = (role: 'user' | 'assistant', text: string): string => JSON.stringify({
  type: role, uuid: `${role}-${++seq}`, timestamp: new Date(Date.now()).toISOString(),
  message: role === 'user' ? { role, content: [{ type: 'text', text }] } : { id: `msg-${seq}`, role, content: [{ type: 'text', text }] },
})
/** A row of a working session's tail: about 1.2 KB, so 100 of them make the live tail's size. */
const row = (text: string): string => `${text} ${'the Acme fleet took the new build; '.repeat(34)}`

async function sweep(): Promise<number> {
  await exportSessionProjection()
  _resetTranscriptSweepForTesting()
  return exportSessionTranscripts()
}
const lastOf = (t: SessionTranscript | null): string | undefined => t?.messages.at(-1)?.text.split(' ')[0]
const onDisk = async (sid: string): Promise<string | undefined> => lastOf(JSON.parse(await fs.readFile(transcriptCachePath(sid), 'utf8')) as SessionTranscript)
const read = async (sid: string): Promise<string | undefined> => lastOf(await readSessionTranscript(sid))
const uploaded = (sid: string): string[] => uploads.filter((u) => u.kind === 'transcript-upsert').map((u) => JSON.parse(u.wire) as { sid: string; data: SessionTranscript }).filter((p) => p.sid === sid).map((p) => lastOf(p.data)!)
const tailWrites = (): { writes: number; bytes: number } => diskWritesSince().filter((r) => r.kind.startsWith('transcripts/')).reduce((n, r) => ({ writes: n.writes + r.writes, bytes: n.bytes + r.bytes }), { writes: 0, bytes: 0 })

async function working(sid: string, rows = 3): Promise<void> {
  await createSessionRecord(sid, '', '', CWD, { title: 'Acme rollout', initialProcessStatus: 'running' })
  await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
  await fs.writeFile(jsonlPath(sid), [line('user', 'ship the Acme rollout'), ...Array.from({ length: rows }, (_, i) => line('assistant', row(`start-${i}`)))].join('\n') + '\n')
}
const says = (sid: string, word: string): Promise<void> => fs.appendFile(jsonlPath(sid), line('assistant', row(word)) + '\n')
/** What a process that died leaves: the files, and nothing it held in memory. */
function crash(): void {
  _resetProjectionCacheForTesting()
  _restartTranscriptExportMemoForTesting()
}

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  _resetProjectionCacheForTesting()
  await _resetTranscriptExportMemoForTesting()
  _setTailSourceKeysForTesting(async () => new Map())
  _resetDiskWritesForTesting()
  uploads.length = 0
})
afterEach(() => { _resetProjectionCacheForTesting(); vi.useRealTimers() })

describe('a live session\'s saved tail', () => {
  it('an hour of work writes the file once per gap, and every minute\'s tail is read and uploaded', async () => {
    const sid = 'sess-spaced-hour'
    await working(sid, 110)
    for (let minute = 0; minute < 60; minute++) {
      await says(sid, `minute-${minute}`)
      await sweep()
      expect(await read(sid)).toBe(`minute-${minute}`)
      await vi.waitFor(() => expect(uploaded(sid).at(-1)).toBe(`minute-${minute}`))
      await vi.advanceTimersByTimeAsync(MINUTE)
    }
    await flushProjectionFiles()
    expect(uploaded(sid)).toHaveLength(60)
    const { writes, bytes } = tailWrites()
    const size = (await fs.stat(transcriptCachePath(sid))).size
    expect(size).toBeGreaterThan(110_000)
    // One at the start, one per gap, and the flush's.
    expect(writes).toBeLessThanOrEqual(2 + 60 * MINUTE / TRANSCRIPT_FILE_GAP_MS)
    expect(bytes).toBeLessThan(9 * size)
    expect(await onDisk(sid)).toBe('minute-59')
  })

  it('a build that changed nothing while the tail waits counts as its save: no write and no second upload', async () => {
    const sid = 'sess-spaced-same'
    await working(sid)
    await sweep()
    await says(sid, 'waits')
    await sweep()
    await sweep()
    await sweep()
    expect(await onDisk(sid)).toBe('start-2')
    expect(await read(sid)).toBe('waits')
    await vi.waitFor(() => expect(uploaded(sid)).toEqual(['start-2', 'waits']))
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_FILE_GAP_MS)
    await flushProjectionFiles()
    expect(await onDisk(sid)).toBe('waits')
    _resetDiskWritesForTesting()
    // Landed: the file is that save, and a pass over the same rows leaves it alone.
    await sweep()
    await flushProjectionFiles()
    expect(tailWrites().writes).toBe(0)
  })

  it('a session that stops has its last tail in the file at the next sweep', async () => {
    const sid = 'sess-spaced-stop'
    await working(sid)
    await sweep()
    await says(sid, 'last-words')
    await sweep()
    expect(await onDisk(sid)).toBe('start-2')
    // The transcript is gone with its session, so the tail in memory is the only copy.
    await fs.rm(jsonlPath(sid))
    await updateSessionRecord(sid, { process_status: 'stopped' })
    await sweep()
    expect(await onDisk(sid)).toBe('last-words')
    expect(await read(sid)).toBe('last-words')
  })

  it('the server\'s stop writes what waits, and the next start neither writes nor reads it again', async () => {
    const sid = 'sess-spaced-restart'
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.map((id) => [id, 'k1'])))
    await working(sid)
    await sweep()
    await says(sid, 'before-stop')
    await sweep()
    await sweep()
    await flushProjectionFiles()
    expect(await onDisk(sid)).toBe('before-stop')
    crash() // what is left after a stop is what is on disk
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.map((id) => [id, 'k1'])))
    _resetDiskWritesForTesting()
    const reads = vi.spyOn(fs, 'readFile')
    await sweep()
    expect(reads.mock.calls.filter(([p]) => String(p) === jsonlPath(sid))).toEqual([])
    reads.mockRestore()
    await flushProjectionFiles()
    expect(tailWrites().writes).toBe(0)
  })
})

describe('a crash while a tail waits', () => {
  it('a live session: the older file is never vouched for, and the first sweep brings the newest back', async () => {
    const sid = 'sess-spaced-crash'
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.map((id) => [id, 'k1'])))
    await working(sid)
    await sweep()
    await sweep()
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.map((id) => [id, 'k2'])))
    await says(sid, 'unsaved')
    await sweep()
    await sweep()
    crash()
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.map((id) => [id, 'k2'])))
    expect(await read(sid)).toBe('start-2')
    await sweep()
    expect(await read(sid)).toBe('unsaved')
    expect(uploaded(sid).at(-1)).toBe('unsaved')
  })

  it('a session that ended with it: its file says a time before its end, so its archive is rebuilt', async () => {
    const sid = 'sess-spaced-crash-end'
    await working(sid)
    await sweep()
    await vi.advanceTimersByTimeAsync(MINUTE)
    await says(sid, 'final-reply')
    await updateSessionRecord(sid, { lastActiveAt: new Date().toISOString() })
    await sweep()
    crash()
    await updateSessionRecord(sid, { process_status: 'stopped' })
    await sweep()
    expect(await onDisk(sid)).toBe('final-reply')
  })
})

describe('the other writers of a tail\'s file', () => {
  const tail = (word: string, at: string): SessionTranscript => ({ version: 1, sessionId: 'sess-spaced-other', exportedAt: at, truncated: false, messages: [{ role: 'assistant', text: word, timestamp: at }] })
  const sid = 'sess-spaced-other'

  it('a frame the companion receives is written at once, over a tail that waits', async () => {
    await writeTranscriptCache(sid, tail('one', '2026-12-22T10:00:00.000Z'), { spaced: true })
    await writeTranscriptCache(sid, tail('two', '2026-12-22T10:01:00.000Z'), { spaced: true })
    expect(await onDisk(sid)).toBe('one')
    await writeTranscriptCache(sid, tail('pushed', '2026-12-22T10:02:00.000Z'))
    expect(await onDisk(sid)).toBe('pushed')
    await flushProjectionFiles()
    expect(await onDisk(sid)).toBe('pushed')
  })

  it('a repair of the file never answers for it while a newer tail waits', async () => {
    await writeTranscriptCache(sid, tail('one', '2026-12-22T10:00:00.000Z'))
    const raw = await fs.readFile(transcriptCachePath(sid), 'utf8')
    await writeTranscriptCache(sid, tail('two', '2026-12-22T10:01:00.000Z'), { spaced: true })
    expect(await writeTranscriptCacheIf(sid, raw, tail('repaired', '2026-12-22T10:00:00.000Z'))).toBe(false)
    await flushProjectionFiles()
    expect(await onDisk(sid)).toBe('two')
  })
})
