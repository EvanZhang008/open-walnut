/**
 * The transcript sweep re-freezes a stopped session's archive when that archive
 * was exported before the session ended.
 *
 * The sweep exports alive sessions at most once a minute and, once a session is
 * stopped, keeps whatever tail it has as the archive. A session that ended
 * inside that minute kept a tail without its final turn for good. The sweep now
 * rebuilds such an archive once per end, and never replaces it with an empty
 * read (the JSONL may be gone by then).
 *
 * Real: session records in SQLite, the projection export, the sweep, the read
 * pipeline against JSONL on disk. Mocked: constants (temp dirs) and the
 * '__local__' daemon file reader.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-transcript-refreeze'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME } from '../../src/constants.js'
import { createSessionRecord, updateSessionRecord, updateSessionRecordConditionally } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import {
  exportSessionProjection, exportSessionTranscripts, readSessionTranscript,
  archivePredatesEnd, _resetTranscriptSweepForTesting,
} from '../../src/core/session-projection.js'
import { writeTranscriptCache } from '../../src/core/projection-cache.js'
import { DaemonFileReader } from '../../src/core/daemon-file-reader.js'
import { readTranscriptCache } from '../../src/core/projection-cache.js'
import { clearHandOverMark, writeHandOverMark } from '../../src/core/session-channel/handover-marks.js'

const CWD = '/Users/test/transcript-refreeze'
const jsonlPath = (sid: string): string => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)

let seq = 0
const line = (role: 'user' | 'assistant', text: string): string => JSON.stringify({
  type: role, uuid: `${role}-${++seq}`, timestamp: new Date(Date.UTC(2026, 9, 26, 1, 0, seq)).toISOString(),
  message: role === 'user'
    ? { role, content: [{ type: 'text', text }] }
    : { id: `msg-${seq}`, role, content: [{ type: 'text', text }] },
})

/** `endAt`: the session's end, when a test orders by it (two seeds can land in the same ms). */
async function seed(sid: string, endAt?: string): Promise<void> {
  await createSessionRecord(sid, '', '', CWD, { title: 'Subtask', initialProcessStatus: 'idle' })
  await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
  await fs.writeFile(jsonlPath(sid), [line('user', 'do it'), line('assistant', 'Final answer.')].join('\n') + '\n')
  // The archive the sweep wrote while the session was alive: before the end.
  await writeTranscriptCache(sid, {
    version: 1, sessionId: sid, exportedAt: '2026-01-01T00:00:00.000Z', truncated: false,
    messages: [{ role: 'user', text: 'do it', timestamp: '2026-01-01T00:00:00.000Z' }],
  })
  if (endAt) await updateSessionRecordConditionally(sid, { process_status: 'stopped' }, () => true, { setLastActiveAt: endAt })
  else await updateSessionRecord(sid, { process_status: 'stopped' })
}

async function sweep(): Promise<number> {
  await exportSessionProjection()
  _resetTranscriptSweepForTesting()
  return exportSessionTranscripts()
}

beforeEach(() => { vi.restoreAllMocks() })

describe('transcript sweep re-freeze', () => {
  it('archivePredatesEnd compares the export time with the last activity, inside a day of it', () => {
    const now = Date.parse('2026-01-01T12:00:00.000Z')
    expect(archivePredatesEnd({ exportedAt: '2026-01-01T00:00:00.000Z' }, '2026-01-01T00:00:01.000Z', now)).toBe(true)
    expect(archivePredatesEnd({ exportedAt: '2026-01-01T00:00:01.000Z' }, '2026-01-01T00:00:01.000Z', now)).toBe(false)
    expect(archivePredatesEnd({ exportedAt: '2026-01-01T00:00:00.000Z' }, undefined, now)).toBe(false)
    expect(archivePredatesEnd({ exportedAt: 'garbage' }, '2026-01-01T00:00:01.000Z', now)).toBe(false)
    // An end more than a day ago: the archive is served as it is (no upgrade backlog).
    expect(archivePredatesEnd({ exportedAt: '2025-12-30T00:00:00.000Z' }, '2025-12-31T00:00:00.000Z', now)).toBe(false)
  })

  it('re-freezes at most ten archives per sweep, newest end first', async () => {
    const sids = Array.from({ length: 12 }, (_, i) => `sess-refreeze-burst-${String(i).padStart(2, '0')}`)
    // A second apart: on a fast machine two seeds made in a row share a millisecond (2026-10-28 CI).
    const start = Date.now() - 60_000
    for (const [i, sid] of sids.entries()) await seed(sid, new Date(start + i * 1000).toISOString())
    await sweep()
    const fixed = async (): Promise<string[]> => {
      const out: string[] = []
      for (const sid of sids) if ((await readSessionTranscript(sid))!.messages.at(-1)!.text === 'Final answer.') out.push(sid)
      return out
    }
    // Seeded in order, so the two OLDEST ends wait for the next sweep.
    expect(await fixed()).toEqual(sids.slice(2))
    await sweep()
    expect(await fixed()).toEqual(sids)
  })

  it('rebuilds an archive exported before the end, once', async () => {
    const sid = 'sess-refreeze-stale'
    await seed(sid)
    await sweep()
    const after = await readSessionTranscript(sid)
    expect(after!.messages.at(-1)!.text).toBe('Final answer.')
    // Now newer than the end: the next sweep leaves it alone (no read at all).
    const reads = vi.spyOn(DaemonFileReader.prototype, 'stat')
    await sweep()
    expect(reads.mock.calls.filter(([p]) => String(p).includes(sid))).toHaveLength(0)
  })

  it('never replaces an archive with an empty read, and does not retry it every sweep', async () => {
    const sid = 'sess-refreeze-purged'
    await seed(sid)
    await fs.rm(jsonlPath(sid))
    const reads = vi.spyOn(DaemonFileReader.prototype, 'stat')
    await sweep()
    expect((await readSessionTranscript(sid))!.messages.map((m) => m.text)).toEqual(['do it'])
    const first = reads.mock.calls.filter(([p]) => String(p).includes(sid)).length
    expect(first).toBeGreaterThan(0)
    await sweep()
    expect(reads.mock.calls.filter(([p]) => String(p).includes(sid)).length).toBe(first)
  })
})

// 2026-11-12: the Mac's first sweep after a reboot built a clouddev session it could not read yet
// as empty and wrote that over its saved copy; task_history serves that copy when the live read
// is slow, so the task then read as having no conversation at all.
describe('transcript sweep of a live session', () => {
  async function seedLive(sid: string, withJsonl: boolean): Promise<void> {
    await createSessionRecord(sid, '', '', CWD, { title: 'Live', initialProcessStatus: 'idle' })
    await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
    if (withJsonl) await fs.writeFile(jsonlPath(sid), [line('user', 'go on'), line('assistant', 'Working on it.')].join('\n') + '\n')
  }

  it('never replaces a saved copy that has rows with an empty read, and updates it once the read works', async () => {
    const sid = 'sess-live-empty-read'
    await seedLive(sid, false)
    await writeTranscriptCache(sid, {
      version: 1, sessionId: sid, exportedAt: '2026-01-01T00:00:00.000Z', truncated: false,
      messages: [{ role: 'user', text: 'the saved copy', timestamp: '2026-01-01T00:00:00.000Z' }],
    })
    await sweep()
    expect((await readSessionTranscript(sid))!.messages.map((m) => m.text)).toEqual(['the saved copy'])
    await fs.writeFile(jsonlPath(sid), [line('user', 'go on'), line('assistant', 'Working on it.')].join('\n') + '\n')
    await sweep()
    expect((await readSessionTranscript(sid))!.messages.map((m) => m.text)).toEqual(['go on', 'Working on it.'])
  })

  it('still exports an empty live session that has no saved copy', async () => {
    const sid = 'sess-live-empty-new'
    await seedLive(sid, false)
    await sweep()
    expect((await readSessionTranscript(sid))!.messages).toEqual([])
  })
})

// 2026-12-15 (host-judge-handover-restart-e2e W2): a leader restarted inside a hand-over's window
// swept a stopped session whose resume its host held; the host answered "read it where you are",
// and the leader parsed the session's whole transcript itself.
describe('transcript sweep of a session whose hand-over waits for its host', () => {
  it('reads nothing of it while the hand-over is unanswered, and saves its tail once the hand-over ended', async () => {
    const sid = 'sess-handover-waits'
    await createSessionRecord(sid, '', '', CWD, { title: 'Handed', initialProcessStatus: 'idle' })
    await fs.mkdir(path.dirname(jsonlPath(sid)), { recursive: true })
    await fs.writeFile(jsonlPath(sid), [line('user', 'do it'), line('assistant', 'Final answer.')].join('\n') + '\n')
    await updateSessionRecord(sid, { process_status: 'stopped' })
    expect(writeHandOverMark({ sid, host: 'devbox', kind: 'resume', since: Date.now() })).toBe(true)
    const reads = vi.spyOn(DaemonFileReader.prototype, 'stat')
    await sweep()
    expect(reads.mock.calls.filter(([p]) => String(p).includes(sid))).toHaveLength(0)
    expect(await readTranscriptCache(sid)).toBeNull()
    // The host's row ended the window: the next sweep saves the tail.
    clearHandOverMark(sid)
    await sweep()
    expect((await readSessionTranscript(sid))!.messages.at(-1)!.text).toBe('Final answer.')
  })
})
