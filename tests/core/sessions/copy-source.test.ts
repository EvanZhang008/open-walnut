/**
 * A copy of a session that holds no conversation is made of what that session SHOWS
 * (src/core/sessions/copy-source.ts, src/providers/untouched-fork.ts).
 *
 * Claude Code writes a fork's transcript only with its first line, so a rewind's copy nobody used
 * yet has none. 2026-12-23: a side thread and a chat's copy of one went up to its source and left
 * its rewind point behind, so they held the turns the rewind had taken back; a task's fork of one
 * named the copy itself, and its first start found no conversation.
 *
 * Real stores against a temp home. Nothing is spawned: the 'session-runner' subscriber only
 * records SESSION_START, and the look for a transcript on the host is answered by the test.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { endKeptWork } from '../../helpers/end-kept-work.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

/** What the host answers for a session's transcript: its path, null (proven absent); a session not named cannot be told. */
const transcripts = vi.hoisted(() => new Map<string, string | null>())
/** Whether a session's stream shows that its CLI answered; a session not named cannot be told. */
const streams = vi.hoisted(() => new Map<string, boolean>())
/** What the host reads in a session's transcript about a line ("<session>:<line>"); one not named cannot be told. */
const lines = vi.hoisted(() => new Map<string, { onChain: boolean; lastUuidAtCommit: string | null }>())
/** The rows a session shows. */
const shown = vi.hoisted(() => new Map<string, Array<{ msgId: string; queued?: boolean }>>())
/** Sessions whose transcript could not be read. */
const unread = vi.hoisted(() => new Set<string>())
/** Tasks whose conversations are kept to their area. */
const scoped = vi.hoisted(() => new Set<string>())
const looked = vi.hoisted(() => [] as string[])
/** Sessions whose host answers the look for a transcript and then says nothing more. */
const stalled = vi.hoisted(() => new Set<string>())
/** Sessions whose host never answers the look for a transcript. */
const silent = vi.hoisted(() => new Set<string>())

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-copy-source'))
vi.mock('../../../src/core/fork-title.js', () => ({
  summarizeForkPrompt: async () => 'Going On',
  summarizeGroupLabel: async () => 'Garden Work',
}))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  probeDaemonSessionArgs: async () => null,
}))
vi.mock('../../../src/core/daemon-file-reader.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/daemon-file-reader.js')>()
  return {
    ...real,
    DaemonFileReader: class extends real.DaemonFileReader {
      override async probeSessionPath(sid: string): Promise<string | null | undefined> {
        looked.push(sid)
        if (silent.has(sid)) return new Promise<never>(() => {})
        return transcripts.has(sid) ? transcripts.get(sid) : undefined
      }
      override async streamHeldConversation(paths: string[]): Promise<boolean | undefined> {
        const sid = [...streams.keys()].find((id) => paths.some((p) => p.includes(id)))
        if (sid !== undefined && stalled.has(sid)) return new Promise<never>(() => {})
        return sid === undefined ? undefined : streams.get(sid)
      }
    },
  }
})
vi.mock('../../../src/core/sessions/session-rewind.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  probeRewindViaDaemon: async (target: { sessionId: string }, args: { uuid?: string }) => lines.get(`${target.sessionId}:${args.uuid}`) ?? null,
}))
vi.mock('../../../src/core/sessions/session-lifecycle.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readProviderSessionHistory: async (sid: string) => ({ messages: shown.get(sid) ?? [], sourceAvailable: !unread.has(sid) }),
}))
vi.mock('../../../src/core/router/context-sharing.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  taskContextSharing: async (taskId: string) => ({ sharing: scoped.has(taskId) ? 'scoped' : 'shared' }),
}))

import { bus, EventNames, type BusEvent } from '../../../src/core/event-bus.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, listSessions, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { addTask, listTasks, _resetForTesting } from '../../../src/core/task-manager.js'
import { closeDb as closeTaskDb } from '../../../src/core/task-db.js'
import { createConversation, listConversations, touchLaneConversation } from '../../../src/core/conversations.js'
import { forkSessionToTask } from '../../../src/core/sessions/session-controls.js'
import { forkSideThreadSession } from '../../../src/core/sessions/side-thread-fork.js'
import { forkLaneConversation } from '../../../src/core/sessions/lane-fork.js'
import { COPY_MOVED_ON, copySourceFor, holdsConversation } from '../../../src/core/sessions/copy-source.js'
import { copySourceOf, type ForkLine } from '../../../src/providers/untouched-fork.js'
import type { SessionStartEvent } from '../../../src/core/event-types.js'
import type { SessionRecord } from '../../../src/core/types.js'

const ROOT = '11111111-1111-4111-8111-111111111111'
const COPY = '22222222-2222-4222-8222-222222222222'
const NEW = '33333333-3333-4333-8333-333333333333'
const CUT = { rewoundAtMessageUuid: '0199ee01-0000-4000-8000-00000000000a', rewoundAtRowId: 'msg_the_last_row_kept' }
const FORK_IT = { create_child_task: true, message: 'go on from here' } as const

let started: SessionStartEvent[] = []

beforeEach(async () => {
  bus.clear()
  started = []
  transcripts.clear()
  streams.clear()
  lines.clear()
  shown.clear()
  scoped.clear()
  stalled.clear()
  silent.clear()
  unread.clear()
  looked.length = 0
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  ;(await import('../../../src/core/session-db.js')).closeDb()
  _resetSessionTrackerForTesting()
  closeTaskDb()
  _resetForTesting()
  bus.subscribe('session-runner', (event: BusEvent) => {
    if (event.name === EventNames.SESSION_START) started.push(event.data as SessionStartEvent)
  })
})

afterEach(async () => {
  await endKeptWork()
  bus.clear()
  closeTaskDb()
  ;(await import('../../../src/core/session-db.js')).closeDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/**
 * A session that ran turns, and a rewind's copy of it that nobody used: its CLI started (a
 * stream file) and took no line, so its host holds no transcript of it.
 */
async function seedUnusedCopy(extra: Record<string, unknown> = {}): Promise<{ rootTask: string; copyTask: string }> {
  const { task: rootTask } = await addTask({ title: 'Lay out the beds', project: 'Marina', pinned: true })
  const { task: copyTask } = await addTask({ title: 'Lay out the beds, again', project: 'Marina', pinned: true })
  await createSessionRecord(ROOT, rootTask.id, 'Marina', '/repo/marina', { title: 'Beds', cliModel: 'opus[1m]', outputFile: '/tmp/streams/root.jsonl' })
  await createSessionRecord(COPY, copyTask.id, 'Marina', '/repo/marina', {
    title: 'Beds, again', cliModel: 'opus[1m]', outputFile: '/tmp/streams/copy.jsonl', forkedFromSessionId: ROOT, ...CUT, ...extra,
  })
  transcripts.set(ROOT, '/projects/-repo-marina/root.jsonl')
  transcripts.set(COPY, null)
  streams.set(COPY, false)
  return { rootTask: rootTask.id, copyTask: copyTask.id }
}

/** How many tasks and session rows there are: a refusal leaves both as they were. */
const made = async () => ({ tasks: (await listTasks()).length, sessions: (await listSessions()).length })

/** A chat a message reached: its conversation says it holds one, so its session is looked at like any other. */
async function chatWithALine(): Promise<{ id: string; lane: string }> {
  const conversation = await createConversation('general', 'Beds')
  await touchLaneConversation('general', conversation.id, 'the first line of it')
  return { id: conversation.id, lane: `chat:general:${conversation.id}` }
}

/** The copy a door made: what its row and its start say it is a copy of. */
async function madeFrom(sessionId: string) {
  const row = (await getSessionByClaudeId(sessionId))!
  const start = started.find((s) => s.preassignedSessionId === sessionId)!
  return {
    row: { from: row.forkedFromSessionId, line: row.rewoundAtMessageUuid, lastRow: row.rewoundAtRowId },
    start: { from: start.forkedFromSessionId, line: start.resumeSessionAtMessageUuid, lastRow: start.rewoundAtRowId },
  }
}
const AT_THE_CUT = { from: ROOT, line: CUT.rewoundAtMessageUuid, lastRow: CUT.rewoundAtRowId }

describe('the walk from a session that holds no conversation to what it shows', () => {
  type Row = ForkLine & { claudeSessionId: string; holds?: boolean }
  const rows = new Map<string, Row>()
  const row = (claudeSessionId: string, o: Partial<Row> = {}): Row => { const r = { claudeSessionId, ...o }; rows.set(claudeSessionId, r); return r }
  const walk = async (source: Row) => {
    const copy = await copySourceOf(source, { holds: async (r) => r.holds, rowOf: async (sid) => rows.get(sid) })
    // The row of the session copied goes with it when it has one.
    if (copy) expect(copy.row).toBe(rows.get(copy.from))
    return copy && { from: copy.from, ...(copy.cut ? { cut: copy.cut } : {}) }
  }
  beforeEach(() => rows.clear())

  it('a session that holds a conversation is copied as it is, its own rewind point not carried: its transcript ends there already', async () => {
    expect(await walk(row('a', { holds: true, forkedFromSessionId: 'z', rewoundAtMessageUuid: 'line-a' }))).toEqual({ from: 'a' })
  })

  it('a rewind\'s copy that holds none: its source, at its rewind point', async () => {
    row('root', { holds: true })
    expect(await walk(row('copy', { holds: false, forkedFromSessionId: 'root', rewoundAtMessageUuid: 'line-kept', rewoundAtRowId: 'row-kept' })))
      .toEqual({ from: 'root', cut: { rewoundAtMessageUuid: 'line-kept', rewoundAtRowId: 'row-kept' } })
  })

  it('goes on up through sessions that hold none, to the first rewind point and the session right above it', async () => {
    row('root', { holds: true })
    row('copy', { holds: false, forkedFromSessionId: 'root', rewoundAtMessageUuid: 'line-of-the-copy' })
    // A plain fork of the copy passes on the copy's point, and so does a fork of that fork.
    row('fork', { holds: false, forkedFromSessionId: 'copy' })
    expect(await walk(rows.get('fork')!)).toEqual({ from: 'root', cut: { rewoundAtMessageUuid: 'line-of-the-copy' } })
    expect(await walk(row('fork-of-fork', { holds: false, forkedFromSessionId: 'fork' }))).toEqual({ from: 'root', cut: { rewoundAtMessageUuid: 'line-of-the-copy' } })
  })

  it('a rewind point names a line of the session right above it: where that one holds none, there is nothing to copy', async () => {
    // The line may be one only that session ever held, so a session further up is never resumed at it.
    row('root', { holds: true })
    row('gone', { holds: false, forkedFromSessionId: 'root' })
    expect(await walk(row('copy', { holds: false, forkedFromSessionId: 'gone', rewoundAtMessageUuid: 'line-of-gone' }))).toBeNull()
  })

  it('a session that cannot be told is copied as it is, as before', async () => {
    expect(await walk(row('unknown', { forkedFromSessionId: 'root', rewoundAtMessageUuid: 'line-kept' }))).toEqual({ from: 'unknown' })
  })

  it('a session that holds none and is no fork has nothing to copy', async () => {
    expect(await walk(row('fresh', { holds: false }))).toBeNull()
  })

  it('a source with no row is named as it is, with the point', async () => {
    expect(await walk(row('copy', { holds: false, forkedFromSessionId: 'gone', rewoundAtMessageUuid: 'line-kept' })))
      .toEqual({ from: 'gone', cut: { rewoundAtMessageUuid: 'line-kept' } })
  })

  it('a chain that names itself ends', async () => {
    row('b', { holds: false, forkedFromSessionId: 'a' })
    expect(await walk(row('a', { holds: false, forkedFromSessionId: 'b' }))).toBeNull()
  })
})

describe('whether a session holds a conversation of its own', () => {
  const base = { claudeSessionId: COPY, cwd: '/repo/marina' } as SessionRecord
  const ran = { firstTurnAt: '2026-12-23T10:00:00.000Z' }
  const spawned = { outputFile: '/tmp/streams/s.jsonl' }
  const there = '/projects/-repo-marina/copy.jsonl'

  it('by its row where the row tells, with no look on the host', async () => {
    // A turn ran, fork or not.
    expect(await holdsConversation({ ...base, ...spawned, ...ran })).toBe(true)
    expect(await holdsConversation({ ...base, forkedFromSessionId: ROOT, ...ran })).toBe(true)
    // No fork, and a process of it started: nothing above it could be copied in its place.
    expect(await holdsConversation({ ...base, ...spawned })).toBe(true)
    expect(looked).toEqual([])
  })

  it('a session whose row shows no process is looked for on its host: an imported one holds its conversation', async () => {
    // The row of a session started outside Walnut and imported: no fork, no process, no turn.
    transcripts.set(COPY, there)
    expect(await holdsConversation({ ...base })).toBe(true)
    // A session nothing ever started holds none.
    transcripts.set(COPY, null)
    expect(await holdsConversation({ ...base })).toBe(false)
    // The host cannot say: such a row proves nothing by itself.
    transcripts.delete(COPY)
    expect(await holdsConversation({ ...base })).toBeUndefined()
    expect(looked).toEqual([COPY, COPY, COPY])
  })

  it('a fork that shows no turn is looked for on its host', async () => {
    const fork = { ...base, forkedFromSessionId: ROOT }
    transcripts.set(COPY, null)
    expect(await holdsConversation(fork)).toBe(false)
    // Its first line reached the CLI and no turn answered yet: the transcript is there.
    transcripts.set(COPY, there)
    expect(await holdsConversation(fork)).toBe(true)
    expect(looked).toEqual([COPY, COPY])
  })

  it('a transcript that is gone proves nothing about a session whose stream answered', async () => {
    const fork = { ...base, forkedFromSessionId: ROOT, ...spawned }
    transcripts.set(COPY, null)
    // Its CLI started and took no line: none.
    streams.set(COPY, false)
    expect(await holdsConversation(fork)).toBe(false)
    // It answered once, and its transcript was cleaned up since: not known, so it is copied as it is.
    streams.set(COPY, true)
    expect(await holdsConversation(fork)).toBeUndefined()
    streams.delete(COPY)
    expect(await holdsConversation(fork)).toBeUndefined()
  })

  it('a host that cannot say leaves the row: only a fork\'s row written here with no sign of a process proves there is none', async () => {
    expect(await holdsConversation({ ...base, forkedFromSessionId: ROOT })).toBe(false)
    expect(await holdsConversation({ ...base, forkedFromSessionId: ROOT, ...spawned })).toBeUndefined()
    // A row with no folder cannot be looked for.
    expect(await holdsConversation({ ...base, cwd: '', forkedFromSessionId: ROOT, ...spawned })).toBeUndefined()
    // A row its host writes is a copy here and may be behind it.
    const mirrored = { ...base, host: 'garden-box', judge: 'host' as const, forkedFromSessionId: ROOT }
    expect(await holdsConversation(mirrored)).toBeUndefined()
    // What that host itself says still counts.
    transcripts.set(COPY, null)
    expect(await holdsConversation(mirrored)).toBe(false)
  })

  it('another engine\'s session is not judged by a Claude Code transcript', async () => {
    transcripts.set(COPY, null)
    expect(await holdsConversation({ ...base, engine: 'codex', forkedFromSessionId: ROOT })).toBeUndefined()
    expect(looked).toEqual([])
  })
})

describe('a copy of a rewind\'s copy that nobody used', () => {
  it('is made of the copy\'s source, at the copy\'s rewind point', async () => {
    await seedUnusedCopy()
    expect(await copySourceFor((await getSessionByClaudeId(COPY))!)).toMatchObject({ from: ROOT, cut: CUT, row: { claudeSessionId: ROOT } })
  })

  it('a task\'s fork of it names that source and that point, on its row and at its start', async () => {
    await seedUnusedCopy()
    const out = await forkSessionToTask(COPY, FORK_IT, 'web-api')
    expect(await madeFrom(out.sessionId)).toEqual({ row: AT_THE_CUT, start: AT_THE_CUT })
    expect(out.sourceSessionId).toBe(COPY)
  })

  it('a side thread of it does too', async () => {
    await seedUnusedCopy()
    const out = await forkSideThreadSession(COPY, 'sth-1')
    expect(out.resumeFromSessionId).toBe(ROOT)
    expect(await madeFrom(out.sessionId)).toEqual({ row: AT_THE_CUT, start: AT_THE_CUT })
  })

  it('a chat\'s copy of it does too', async () => {
    const conversation = await createConversation('general', 'Beds')
    await seedUnusedCopy({ lane: `chat:general:${conversation.id}` })
    const out = await forkLaneConversation('general', conversation.id)
    expect(await madeFrom(out.sessionId)).toEqual({ row: AT_THE_CUT, start: AT_THE_CUT })
    // No message reached this chat: the conversation says it holds none, and the host is not asked about the copy.
    expect(looked).not.toContain(COPY)
  })

  it('a chat that went back into a copy nobody used has messages: its host is asked, and its copy is made the same way', async () => {
    const chat = await chatWithALine()
    await seedUnusedCopy({ lane: chat.lane })
    const out = await forkLaneConversation('general', chat.id)
    expect(await madeFrom(out.sessionId)).toEqual({ row: AT_THE_CUT, start: AT_THE_CUT })
    expect(looked).toContain(COPY)
  })

  it('the chat door refuses the same two before it makes anything: a point its source no longer holds, a source kept to its area', async () => {
    const chat = await chatWithALine()
    const { rootTask } = await seedUnusedCopy({ lane: chat.lane })
    const all = async () => ({ ...(await made()), chats: (await listConversations('general')).length })
    const before = await all()
    lines.set(`${ROOT}:${CUT.rewoundAtMessageUuid}`, { onChain: false, lastUuidAtCommit: 'a-later-line' })
    await expect(forkLaneConversation('general', chat.id)).rejects.toMatchObject({ statusCode: 409, message: COPY_MOVED_ON })
    lines.clear()
    scoped.add(rootTask)
    await expect(forkLaneConversation('general', chat.id)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'area_scoped' } })
    expect(await all()).toEqual(before)
    expect(started).toEqual([])
  })

  it('a copy that took its first line is copied as it is', async () => {
    await seedUnusedCopy()
    transcripts.set(COPY, '/projects/-repo-marina/copy.jsonl')
    const out = await forkSessionToTask(COPY, FORK_IT, 'web-api')
    const plain = { from: COPY, line: undefined, lastRow: undefined }
    expect(await madeFrom(out.sessionId)).toEqual({ row: plain, start: plain })
  })

  it('a copy starts in its source\'s mode, a Default that was named included: a task\'s fork', async () => {
    // 2026-12-25 (tests/core/copy-inherits-mode.test.ts has the rule): every 'default' was left
    // unnamed, and a start that names no mode takes the launch mode: the copy no longer asked.
    await seedUnusedCopy()
    await updateSessionRecord(ROOT, { mode: 'default', modeChosen: true })
    const out = await forkSessionToTask(ROOT, FORK_IT, 'web-api')
    expect(started.find((s) => s.preassignedSessionId === out.sessionId)?.mode).toBe('default')
    // The record written before the start says the mode was named: a copy of this copy keeps it.
    expect(await getSessionByClaudeId(out.sessionId)).toMatchObject({ mode: 'default', modeChosen: true })
  })

  it('and a chat\'s copy, which named no mode at all', async () => {
    const chat = await chatWithALine()
    const { task } = await addTask({ title: 'Lay out the beds', project: 'Marina', pinned: true })
    await createSessionRecord(ROOT, task.id, 'Marina', '/repo/marina', { title: 'Beds', cliModel: 'opus[1m]', lane: chat.lane, mode: 'default', modeChosen: true })
    const out = await forkLaneConversation('general', chat.id)
    expect(started.find((s) => s.preassignedSessionId === out.sessionId)?.mode).toBe('default')
    expect(await getSessionByClaudeId(out.sessionId)).toMatchObject({ mode: 'default', modeChosen: true })
  })

  it('a session that ran turns is copied as it is, and its host is not asked', async () => {
    await seedUnusedCopy()
    const out = await forkSessionToTask(ROOT, FORK_IT, 'web-api')
    const plain = { from: ROOT, line: undefined, lastRow: undefined }
    expect(await madeFrom(out.sessionId)).toEqual({ row: plain, start: plain })
    expect(looked).toEqual([])
  })

  it('the session whose conversation is copied passes the copy check too: a source kept to its area is not copied through its unused copy', async () => {
    const { rootTask } = await seedUnusedCopy()
    scoped.add(rootTask)
    const before = await made()
    const refused = { statusCode: 409, extra: { code: 'area_scoped' } }
    await expect(forkSessionToTask(COPY, FORK_IT, 'web-api')).rejects.toMatchObject(refused)
    await expect(forkSideThreadSession(COPY, 'sth-scoped')).rejects.toMatchObject(refused)
    expect(await made()).toEqual(before)
    expect(started).toEqual([])
  })

  it('and so does the copy asked for: an unused copy kept to its area is not copied either', async () => {
    const { copyTask } = await seedUnusedCopy()
    scoped.add(copyTask)
    const before = await made()
    await expect(forkSideThreadSession(COPY, 'sth-scoped')).rejects.toMatchObject({ statusCode: 409, extra: { code: 'area_scoped' } })
    expect(await made()).toEqual(before)
  })

  it('a point its source no longer holds: every door refuses with the reason, before anything is made', async () => {
    // The source compacted, or went back, after the copy was made: its CLI no longer loads that line.
    await seedUnusedCopy()
    lines.set(`${ROOT}:${CUT.rewoundAtMessageUuid}`, { onChain: false, lastUuidAtCommit: 'a-later-line' })
    const before = await made()
    const refused = { statusCode: 409, message: COPY_MOVED_ON }
    await expect(forkSessionToTask(COPY, FORK_IT, 'web-api')).rejects.toMatchObject(refused)
    await expect(forkSideThreadSession(COPY, 'sth-moved')).rejects.toMatchObject(refused)
    expect(await made()).toEqual(before)
    expect(started).toEqual([])
    // The line is still loaded: the copy is made (as it is when the host cannot say, above).
    lines.set(`${ROOT}:${CUT.rewoundAtMessageUuid}`, { onChain: true, lastUuidAtCommit: 'a-later-line' })
    const out = await forkSideThreadSession(COPY, 'sth-there')
    expect(await madeFrom(out.sessionId)).toEqual({ row: AT_THE_CUT, start: AT_THE_CUT })
  })
})

describe('a host that answers the look for a transcript and then says nothing more', () => {
  it('the look ends by its own clock: the session is not known, and is copied as it is', async () => {
    await seedUnusedCopy()
    const row = (await getSessionByClaudeId(COPY))!
    // A first look loads every module the look needs, so the second runs on the test's clock alone.
    expect(await holdsConversation(row)).toBe(false)
    stalled.add(COPY)
    let answer: boolean | undefined | 'pending' = 'pending'
    let waited = 0
    vi.useFakeTimers()
    try {
      void holdsConversation(row).then((a) => { answer = a })
      for (; waited < 20_000 && answer === 'pending'; waited += 500) await vi.advanceTimersByTimeAsync(500)
    } finally {
      vi.useRealTimers()
    }
    expect(answer).toBeUndefined()
    // By the look's clock (5 s), not by an error that also reads as "not known".
    expect(waited).toBeGreaterThanOrEqual(5_000)
    expect(waited).toBeLessThanOrEqual(10_000) // wall-clock-ok: counted from the fake clock the loop moves; no clock is read.
  })

  it('a host that never answers: the door waits for all its looks together no longer than its own clock, and copies the session as it is', async () => {
    await seedUnusedCopy()
    const row = (await getSessionByClaudeId(COPY))!
    // A first walk loads every module the door needs.
    expect(await copySourceFor(row)).toMatchObject({ from: ROOT })
    silent.add(COPY)
    let answer: Awaited<ReturnType<typeof copySourceFor>> | 'pending' = 'pending'
    let waited = 0
    vi.useFakeTimers()
    try {
      void copySourceFor(row).then((a) => { answer = a })
      for (; waited < 60_000 && answer === 'pending'; waited += 1_000) await vi.advanceTimersByTimeAsync(1_000)
    } finally {
      vi.useRealTimers()
    }
    expect(answer).toMatchObject({ from: COPY, row: { claudeSessionId: COPY } })
    expect(waited).toBeGreaterThanOrEqual(25_000)
    expect(waited).toBeLessThanOrEqual(30_000) // wall-clock-ok: counted from the fake clock the loop moves; no clock is read.
  })
})

describe('a session with nothing to copy', () => {
  it('is refused by every door before anything is made', async () => {
    const { task } = await addTask({ title: 'Not started', project: 'Marina', pinned: true })
    await createSessionRecord(NEW, task.id, 'Marina', '/repo/marina', { title: 'Not started', cliModel: 'opus[1m]' })
    transcripts.set(NEW, null)
    const before = await made()
    const refused = { statusCode: 409, message: expect.stringContaining('nothing to fork') }
    await expect(forkSessionToTask(NEW, FORK_IT, 'web-api')).rejects.toMatchObject(refused)
    await expect(forkSideThreadSession(NEW, 'sth-none')).rejects.toMatchObject(refused)
    expect(await made()).toEqual(before)
    expect(started).toEqual([])
  })

  it('a chat with messages whose session shows no process, on a host that cannot say, is copied as it is, as before', async () => {
    const conversation = await createConversation('general', 'Beds')
    await touchLaneConversation('general', conversation.id, 'the first line of it')
    const { task } = await addTask({ title: 'Lay out the beds', project: 'Marina', pinned: true })
    // A row from before spawn facts were kept: nothing on it shows a process, and it is no fork.
    await createSessionRecord(ROOT, task.id, 'Marina', '/repo/marina', { title: 'Beds', cliModel: 'opus[1m]', lane: `chat:general:${conversation.id}` })
    const out = await forkLaneConversation('general', conversation.id)
    const plain = { from: ROOT, line: undefined, lastRow: undefined }
    expect(await madeFrom(out.sessionId)).toEqual({ row: plain, start: plain })
  })
})

describe('a copy of a session that went back in place and has written no line since', () => {
  // Its transcript still ends on the turns it took back; only its own resume names the point.
  const POINT = '0199ee01-0000-4000-8000-0000000000b0'
  const WENT = { uuid: POINT, lastUuidAtCommit: 'the-last-line-at-the-rewind', at: '2026-12-23T10:00:00.000Z' }

  async function seedWentBack(extra: Record<string, unknown> = {}): Promise<void> {
    const { task } = await addTask({ title: 'Lay out the beds', project: 'Marina', pinned: true })
    await createSessionRecord(ROOT, task.id, 'Marina', '/repo/marina', { title: 'Beds', cliModel: 'opus[1m]', outputFile: '/tmp/streams/root.jsonl', ...extra })
    await updateSessionRecord(ROOT, { pendingResumeSessionAt: POINT, inPlaceRewinds: [WENT] })
    shown.set(ROOT, [{ msgId: 'line-of-his' }, { msgId: 'msg_the_answer_kept' }, { msgId: 'queue-1', queued: true }])
  }

  it('is made at that point, and ends at the last row the session shows', async () => {
    await seedWentBack()
    lines.set(`${ROOT}:${POINT}`, { onChain: true, lastUuidAtCommit: WENT.lastUuidAtCommit })
    const at = { from: ROOT, line: POINT, lastRow: 'msg_the_answer_kept' }
    const fork = await forkSessionToTask(ROOT, FORK_IT, 'web-api')
    expect(await madeFrom(fork.sessionId)).toEqual({ row: at, start: at })
    const thread = await forkSideThreadSession(ROOT, 'sth-back')
    expect(await madeFrom(thread.sessionId)).toEqual({ row: at, start: at })
  })

  it('a chat\'s copy is made at that point too', async () => {
    const chat = await chatWithALine()
    await seedWentBack({ lane: chat.lane })
    lines.set(`${ROOT}:${POINT}`, { onChain: true, lastUuidAtCommit: WENT.lastUuidAtCommit })
    const at = { from: ROOT, line: POINT, lastRow: 'msg_the_answer_kept' }
    const out = await forkLaneConversation('general', chat.id)
    expect(await madeFrom(out.sessionId)).toEqual({ row: at, start: at })
  })

  it('a transcript that cannot be read shows no row, which is not "it keeps none": the copy starts at the point and names no last row', async () => {
    await seedWentBack()
    lines.set(`${ROOT}:${POINT}`, { onChain: true, lastUuidAtCommit: WENT.lastUuidAtCommit })
    shown.delete(ROOT)
    unread.add(ROOT)
    const at = { from: ROOT, line: POINT, lastRow: undefined }
    const fork = await forkSessionToTask(ROOT, FORK_IT, 'web-api')
    expect(await madeFrom(fork.sessionId)).toEqual({ row: at, start: at })
  })

  it('once a line follows, a plain copy lands on the new conversation: the point would cut that line off', async () => {
    await seedWentBack()
    lines.set(`${ROOT}:${POINT}`, { onChain: true, lastUuidAtCommit: 'a-line-written-since' })
    const plain = { from: ROOT, line: undefined, lastRow: undefined }
    const fork = await forkSessionToTask(ROOT, FORK_IT, 'web-api')
    expect(await madeFrom(fork.sessionId)).toEqual({ row: plain, start: plain })
  })

  it('a host that cannot say: a plain copy, as before', async () => {
    await seedWentBack()
    const plain = { from: ROOT, line: undefined, lastRow: undefined }
    const fork = await forkSessionToTask(ROOT, FORK_IT, 'web-api')
    expect(await madeFrom(fork.sessionId)).toEqual({ row: plain, start: plain })
  })
})
