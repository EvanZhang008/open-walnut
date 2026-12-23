/**
 * The transcript sweep touches only what moved (transcript-export-memo.ts).
 * 2026-11-24: on the Mac's data every once-a-minute pass parsed the saved copies of 952 stopped
 * sessions and rewrote and pushed the tails of 111 alive ones whose content had not changed.
 *
 * 2026-11-30: every pass still READ each alive session's transcript to learn nothing had moved, a
 * remote one about 1 MB of host answer whenever its kept copy had left the history budget (about
 * 320 in a server's first 10 minutes, the garbage that grew its heap to 2 GB): a pass now reads
 * only the tails whose source (the host's transcript key, the row) moved, and that survives a restart.
 *
 * Real: session records, the projection export, the sweep and its reads of JSONL on disk.
 * Mocked: constants (temp dirs), the '__local__' daemon file reader, and in the source tests the
 * hosts' transcript keys (a fake that says what the host's stat would).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-transcript-export-memo'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME } from '../../src/constants.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { exportSessionProjection, exportSessionTranscripts, readSessionTranscript, _resetTranscriptSweepForTesting } from '../../src/core/session-projection.js'
import { flushProjectionFiles, transcriptCachePath, writeTranscriptCache } from '../../src/core/projection-cache.js'
import {
  archiveHeadOf, confirmedAt, noteTailWritten, sourceUnchanged, tailDigest, tailSourcesOf, tailUnchanged, UNCHANGED_TAIL_REWRITE_MS,
  _resetTranscriptExportMemoForTesting, _restartTranscriptExportMemoForTesting, _setTailSourceKeysForTesting,
} from '../../src/core/transcript-export-memo.js'

const CWD = '/Users/test/transcript-export-memo'
const jsonlPath = (sid: string): string => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
let seq = 0
const line = (role: 'user' | 'assistant', text: string): string => JSON.stringify({
  type: role, uuid: `${role}-${++seq}`, timestamp: new Date(Date.UTC(2026, 10, 24, 8, 0, seq)).toISOString(),
  message: role === 'user' ? { role, content: [{ type: 'text', text }] } : { id: `msg-${seq}`, role, content: [{ type: 'text', text }] },
})
const ino = async (sid: string): Promise<number> => (await fs.stat(transcriptCachePath(sid))).ino

async function sweep(): Promise<number> {
  await exportSessionProjection()
  _resetTranscriptSweepForTesting()
  return exportSessionTranscripts()
}

beforeEach(async () => { await _resetTranscriptExportMemoForTesting() })

describe('alive tails', () => {
  it('an unchanged tail is not saved again; a new turn or a copy someone else wrote is', async () => {
    const sid = 'sess-memo-alive'
    await createSessionRecord(sid, '', '', CWD, { title: 'Acme rollout', initialProcessStatus: 'idle' })
    await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
    await fs.writeFile(jsonlPath(sid), [line('user', 'ship the Acme rollout'), line('assistant', 'On it.')].join('\n') + '\n')
    expect(await sweep()).toBeGreaterThanOrEqual(1)
    const first = await ino(sid)
    await sweep()
    expect(await ino(sid)).toBe(first)

    await fs.appendFile(jsonlPath(sid), line('assistant', 'Rolled out to the Acme fleet.') + '\n')
    await sweep()
    // A live tail's file follows within TRANSCRIPT_FILE_GAP_MS, or at the stop (session-transcript-spaced.test.ts).
    await flushProjectionFiles()
    expect(await ino(sid)).not.toBe(first)
    expect((await readSessionTranscript(sid))!.messages.at(-1)!.text).toBe('Rolled out to the Acme fleet.')

    // A copy rewritten elsewhere (an older content) is put right on the next pass.
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-01-01T00:00:00.000Z', truncated: false, messages: [] })
    await sweep()
    expect((await readSessionTranscript(sid))!.messages.at(-1)!.text).toBe('Rolled out to the Acme fleet.')
  })

  it('an unchanged tail is never saved again: a build confirms it, and the copy is served at that age', async () => {
    const sid = 'sess-memo-age'
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-24T08:00:00.000Z', truncated: false, messages: [] })
    const savedAt = Date.parse('2026-11-24T08:00:00.000Z')
    const d = tailDigest({ truncated: false, messages: [] })
    await noteTailWritten(sid, d, savedAt)
    expect(await tailUnchanged(sid, d, savedAt + UNCHANGED_TAIL_REWRITE_MS - 1)).toBe(true)
    // An hour on, the same tail: no write, only its confirmation moves.
    const hourOn = savedAt + 60 * 60_000
    expect(await tailUnchanged(sid, d, hourOn)).toBe(true)
    expect(await tailUnchanged(sid, d, hourOn + 60_000)).toBe(true)
    expect(await confirmedAt(sid)).toBe(hourOn + 60_000)
    expect((await readSessionTranscript(sid))!.exportedAt).toBe(new Date(hourOn + 60_000).toISOString())
    expect(await tailUnchanged(sid, tailDigest({ truncated: true, messages: [] }), hourOn)).toBe(false)

    // A copy someone else rewrote is no longer this save: neither unchanged nor confirmed.
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-24T09:30:00.000Z', truncated: false, messages: [] })
    expect(await tailUnchanged(sid, d, hourOn + 120_000)).toBe(false)
    expect(await confirmedAt(sid)).toBeNull()
    expect((await readSessionTranscript(sid))!.exportedAt).toBe('2026-11-24T09:30:00.000Z')
  })

  it('a sweep past the rewrite interval leaves an unchanged copy untouched on disk', async () => {
    const sid = 'sess-memo-quiet'
    await createSessionRecord(sid, '', '', CWD, { title: 'Acme quiet', initialProcessStatus: 'idle' })
    await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
    await fs.writeFile(jsonlPath(sid), [line('user', 'hold the Acme window'), line('assistant', 'Holding.')].join('\n') + '\n')
    await sweep()
    const st = await fs.stat(transcriptCachePath(sid))
    const start = Date.now()
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    try {
      // A pass a minute for three intervals: none writes the unchanged copy.
      for (let minute = 1; minute <= 3 * UNCHANGED_TAIL_REWRITE_MS / 60_000; minute++) {
        vi.setSystemTime(start + minute * 60_000)
        await sweep()
        const again = await fs.stat(transcriptCachePath(sid))
        expect(again.ino).toBe(st.ino)
        expect(again.mtimeMs).toBe(st.mtimeMs)
      }
      // Served at the last build's confirmation, later than the file's own export time.
      const fileExportedAt = (JSON.parse(await fs.readFile(transcriptCachePath(sid), 'utf8')) as { exportedAt: string }).exportedAt
      const served = (await readSessionTranscript(sid))!.exportedAt
      expect(Date.parse(served)).toBeGreaterThan(Date.parse(fileExportedAt))
      expect(Date.parse(served)).toBeGreaterThan(start + UNCHANGED_TAIL_REWRITE_MS)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('alive tails read only when their source moved', () => {
  const lastText = async (sid: string): Promise<string | undefined> => (await readSessionTranscript(sid))!.messages.at(-1)!.text

  it('an unchanged source is not read again, also after a restart; a moved key is', async () => {
    const sid = 'sess-memo-source'
    let hostKey = 'k1'
    let asked = 0
    _setTailSourceKeysForTesting(async (ids) => { asked++; return new Map(ids.map((id) => [id, hostKey])) })
    await createSessionRecord(sid, '', '', CWD, { title: 'Acme audit', initialProcessStatus: 'idle' })
    await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
    await fs.writeFile(jsonlPath(sid), [line('user', 'audit Acme'), line('assistant', 'Starting.')].join('\n') + '\n')
    await sweep()
    expect(await lastText(sid)).toBe('Starting.')
    // The first build from a source may have joined a read older than the key: a second pass from
    // the same source builds again before any skip (noteBuiltFrom).
    await sweep()
    // New bytes the fake host's key does not show: a pass that read the transcript would save them.
    await fs.appendFile(jsonlPath(sid), line('assistant', 'Audit done.') + '\n')
    await sweep()
    expect(await lastText(sid)).toBe('Starting.')
    // A restart forgets memory, not what the save was built from.
    _restartTranscriptExportMemoForTesting()
    _setTailSourceKeysForTesting(async (ids) => { asked++; return new Map(ids.map((id) => [id, hostKey])) })
    await sweep()
    expect(await lastText(sid)).toBe('Starting.')
    expect(asked).toBe(4)
    hostKey = 'k2'
    await sweep()
    expect(await lastText(sid)).toBe('Audit done.')
  })

  it('a session its host gives no key is read every pass, as before', async () => {
    const sid = 'sess-memo-nokey'
    _setTailSourceKeysForTesting(async () => new Map())
    await createSessionRecord(sid, '', '', CWD, { title: 'Acme sizing', initialProcessStatus: 'idle' })
    await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
    await fs.writeFile(jsonlPath(sid), [line('user', 'size Acme'), line('assistant', 'Sizing.')].join('\n') + '\n')
    await sweep()
    await fs.appendFile(jsonlPath(sid), line('assistant', 'Sized.') + '\n')
    await sweep()
    expect(await lastText(sid)).toBe('Sized.')
  })

  it('the source holds the row: a moved activity, an old save or a copy someone rewrote reads again', async () => {
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.filter((id) => id !== 'b').map((id) => [id, 'k'])))
    const [a1] = (await tailSourcesOf([{ id: 'a', last_active_at: 't1', process_status: 'idle', message_count: 4 }, { id: 'b' }])).values()
    const later = await tailSourcesOf([{ id: 'a', last_active_at: 't2', process_status: 'idle', message_count: 4 }, { id: 'b' }])
    expect(later.has('b')).toBe(false)
    expect(later.get('a')).not.toBe(a1)

    const sid = 'sess-memo-source-age'
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-30T08:00:00.000Z', truncated: false, messages: [] })
    await noteTailWritten(sid, tailDigest({ truncated: false, messages: [] }), 1_000, a1)
    // One build from a source is not trusted yet: it may have joined an older read.
    expect(await sourceUnchanged(sid, a1!, 1_000)).toBe(false)
    expect(await tailUnchanged(sid, tailDigest({ truncated: false, messages: [] }), 1_000, a1)).toBe(true)
    expect(await sourceUnchanged(sid, a1!, 1_000 + UNCHANGED_TAIL_REWRITE_MS - 1)).toBe(true)
    expect(await sourceUnchanged(sid, a1!, 1_000 + UNCHANGED_TAIL_REWRITE_MS)).toBe(false)
    expect(await sourceUnchanged(sid, later.get('a')!, 1_000)).toBe(false)
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-01-01T00:00:00.000Z', truncated: true, messages: [] })
    expect(await sourceUnchanged(sid, a1!, 1_000)).toBe(false)
  })
})

describe('a source is trusted only on its second build', () => {
  it('a build that joined an older read never lets the passes after it skip', async () => {
    const sid = 'sess-memo-race'
    _setTailSourceKeysForTesting(async (ids) => new Map(ids.map((id) => [id, 'k1'])))
    const [src] = (await tailSourcesOf([{ id: sid }])).values()
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-30T08:00:00.000Z', truncated: false, messages: [] })
    // Pass 1 built stale content from the new key: no skip may follow it.
    await noteTailWritten(sid, 'stale', 1_000, src)
    expect(await sourceUnchanged(sid, src!, 1_001)).toBe(false)
    // Pass 2 read again and saved the fresh tail from the same key: now the passes may skip.
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-30T08:01:00.000Z', truncated: false, messages: [] })
    await noteTailWritten(sid, 'fresh', 2_000, src)
    expect(await sourceUnchanged(sid, src!, 2_001)).toBe(true)
  })
})

describe('stopped archives', () => {
  it('a saved copy is parsed once until its file changes, and an absent one reads as absent', async () => {
    const sid = 'sess-memo-stopped'
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-24T08:00:00.000Z', truncated: false, messages: [] })
    let reads = 0
    const read = async () => { reads++; return (await readSessionTranscript(sid)) }
    expect(await archiveHeadOf(sid, read)).toEqual({ exportedAt: '2026-11-24T08:00:00.000Z' })
    expect(await archiveHeadOf(sid, read)).toEqual({ exportedAt: '2026-11-24T08:00:00.000Z' })
    expect(reads).toBe(1)
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2026-11-24T09:00:00.000Z', truncated: false, messages: [] })
    expect(await archiveHeadOf(sid, read)).toEqual({ exportedAt: '2026-11-24T09:00:00.000Z' })
    expect(reads).toBe(2)
    await fs.rm(transcriptCachePath(sid))
    expect(await archiveHeadOf(sid, read)).toBeNull()
    expect(reads).toBe(2)
  })

  it('the sweep reads a stopped session\'s saved copy once across passes', async () => {
    const sid = 'sess-memo-stopped-sweep'
    await createSessionRecord(sid, '', '', CWD, { title: 'Old work', initialProcessStatus: 'idle' })
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2030-01-01T00:00:00.000Z', truncated: false, messages: [] })
    await updateSessionRecord(sid, { process_status: 'stopped' })
    const spy = vi.spyOn(fs, 'readFile')
    await sweep()
    await sweep()
    await sweep()
    expect(spy.mock.calls.filter(([p]) => String(p) === transcriptCachePath(sid))).toHaveLength(1)
    spy.mockRestore()
  })

  // 2026-12-04: the heads lived in memory only, so the first pass after every restart (about 50 a
  // day) parsed all 6,962 saved copies of stopped sessions, 315 MB of JSON, in the server's first
  // minutes: the objects, arrays and strings its memory peaks were made of.
  it('a restart keeps the heads: the first pass after it reads no unchanged saved copy, and a rewritten one again', async () => {
    const sid = 'sess-memo-stopped-restart'
    const other = 'sess-memo-stopped-restart-2'
    for (const id of [sid, other]) {
      await createSessionRecord(id, '', '', CWD, { title: 'Old work', initialProcessStatus: 'idle' })
      await writeTranscriptCache(id, { version: 1, sessionId: id, exportedAt: '2030-01-01T00:00:00.000Z', truncated: false, messages: [] })
      await updateSessionRecord(id, { process_status: 'stopped' })
    }
    await sweep()
    _restartTranscriptExportMemoForTesting()
    // Someone else rewrote one copy while the server was down.
    await writeTranscriptCache(other, { version: 1, sessionId: other, exportedAt: '2030-01-02T00:00:00.000Z', truncated: false, messages: [] })
    const spy = vi.spyOn(fs, 'readFile')
    await sweep()
    const readsOf = (id: string) => spy.mock.calls.filter(([p]) => String(p) === transcriptCachePath(id)).length
    expect(readsOf(sid)).toBe(0)
    expect(readsOf(other)).toBe(1)
    spy.mockRestore()
  })

  it('a heads file with broken entries reads the saved copy once, as before', async () => {
    const sid = 'sess-memo-stopped-oldmemo'
    await createSessionRecord(sid, '', '', CWD, { title: 'Old work', initialProcessStatus: 'idle' })
    await writeTranscriptCache(sid, { version: 1, sessionId: sid, exportedAt: '2030-01-01T00:00:00.000Z', truncated: false, messages: [] })
    await updateSessionRecord(sid, { process_status: 'stopped' })
    const file = path.join(path.dirname(path.dirname(transcriptCachePath(sid))), 'transcript-archive-heads.json')
    await fs.mkdir(path.dirname(file), { recursive: true })
    const stamp = async () => { const st = await fs.stat(transcriptCachePath(sid)); return `${st.ino}:${st.size}:${st.mtimeMs}` }
    // Each broken shape, under the file's real stamp so only the shape check can refuse it.
    for (const heads of [[1, 2], 'x', null, { [sid]: { stamp: 42, exportedAt: 'x' } }, { [sid]: { stamp: await stamp(), exportedAt: 7 } }]) {
      await fs.writeFile(file, JSON.stringify({ version: 1, heads }))
      _restartTranscriptExportMemoForTesting()
      let reads = 0
      expect(await archiveHeadOf(sid, async () => { reads++; return readSessionTranscript(sid) })).toEqual({ exportedAt: '2030-01-01T00:00:00.000Z' })
      expect(reads).toBe(1)
    }
  })
})
