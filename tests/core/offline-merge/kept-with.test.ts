/**
 * What the offline merge makes from a task's words is at least as private as that task and everything above
 * it, from its first write (src/core/offline-merge/kept-with.ts):
 *   - every place in the merge that makes a task, a note, a letter or a card is listed here, with how it keeps
 *     to that; a new one fails until it is;
 *   - the second task of a real clash (apply-session.ts adoptBeside), against the real stores: the hold of its
 *     first task, and one above it, its parent, and local when how private it is cannot be read;
 *   - the letter of a drain (letter.ts): on no machine that lacks one task it is about, however many it names
 *     and also when it names the task by its session alone.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { loadSources } from '../../helpers/source-files.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-with'))
const privacy = vi.hoisted(() => ({ unread: false }))
vi.mock('../../../src/core/replication/host-private.js', async (original) => {
  const real = await original<typeof import('../../../src/core/replication/host-private.js')>()
  return { ...real, hostPrivacyNow: async (...a: Parameters<typeof real.hostPrivacyNow>) => { if (privacy.unread) throw new Error('the store is busy'); return real.hostPrivacyNow(...a) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus } from '../../../src/core/event-bus.js'
import { listLetters } from '../../../src/core/human-inbox/store.js'
import { ConflictLog, type ConflictEntry } from '../../../src/core/offline-merge/conflict-log.js'
import { resendUnsentConflictLetters, sendConflictLetter } from '../../../src/core/offline-merge/letter.js'
import { hostPrivacyOf, ownedRowKept } from '../../../src/core/replication/host-private.js'
import { INBOX_KIND } from '../../../src/core/replication/kinds/inbox.js'
import { runOfflineHandover } from '../../../src/core/offline-handover.js'
import { closeDb } from '../../../src/core/task-db.js'
import { addTask, deleteTask, getTask, linkSession, makeTaskLocal, taskStoreSnapshot, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, listSessions } from '../../../src/core/session-tracker.js'
import type { Task } from '../../../src/core/types.js'

const BOX = '__cloudbox__'
let n = 0
const sid = (): string => `cdcdcdcd-7777-4777-8777-${(++n).toString(16).padStart(12, '0')}`
const PRIVATE = { state: 'private', by: 'user', reason: 'private', at: new Date().toISOString() } as const

afterEach(() => { privacy.unread = false })
afterAll(() => closeDb())

describe('every maker in the merge', () => {
  /** What makes a task, a note, a letter or a card. */
  const MAKES = /\b(?:addTask|addTasksBulk|addTaskIdempotently|addLaunchTask|sendLetter|sendLetterAsCallerOnce|upsertNotification|writeCopy|createNote)\(/
  const MADE_BY: Record<string, { by: RegExp } | string> = {
    'src/core/offline-merge/apply-session.ts': { by: /\bbornOf\(/ },
    'src/core/offline-merge/letter.ts': { by: /\bletterTasks\(/ },
    'src/core/offline-merge/apply-v2.ts': 'the task a record made, in its maker\'s words; its parent and their hold go with it (addTask)',
    'src/core/offline-merge/apply-letter.ts': 'a session\'s own letter, sent as that session: its task is the sender\'s',
    'src/core/offline-merge/journal-fill.ts': 'a card of counts, in no task\'s words',
    'src/core/offline-merge/notes.ts': 'a conflict copy stands beside its note, in the folder that is kept with the task',
  }
  it('keeps to the task its words are from, by the one function or for a reason', async () => {
    const src = await loadSources(path.resolve(import.meta.dirname, '../../..'), ['src/core/offline-merge'])
    const makers = [...src.filesWith(MAKES), ...(MAKES.test(src.code('src/core/offline-handover.ts')) ? ['src/core/offline-handover.ts'] : [])]
    expect(makers.sort()).toEqual(Object.keys(MADE_BY).sort())
    for (const [file, how] of Object.entries(MADE_BY)) if (typeof how !== 'string') expect(how.by.test(src.code(file)), file).toBe(true)
  })
})

/** The task's own session here, and the one the companion's machine started for it: the second one's task. */
async function clash(id: string): Promise<Task> {
  const here = sid(), s = sid()
  await createSessionRecord(here, id, 'Quay', '/srv/quay', { host: '__local__', initialProcessStatus: 'running' })
  await linkSession(id, here)
  await takeOver(id, s)
  return getTask((await getSessionByClaudeId(s))!.taskId!)
}
/** The companion's `session` record of the task is read by this machine. */
async function takeOver(id: string, s: string, more: Record<string, unknown> = {}): Promise<void> {
  const pending = [{
    v: 2, seq: ++n, at: Date.now() - 100_000, kind: 'session', opId: `op-kept-${n}-session`, rev: 1, actor: { kind: 'session', sid: ASKER },
    sid: s, taskId: id, host: BOX, cwd: '/srv/quay', mode: 'default', title: 'Quay work', startedAt: Date.now() - 100_000, firstMessage: 'Quay work', run: 'task', primaryTask: true, ...more,
  }]
  await runOfflineHandover({
    hostKey: BOX, journalV2: true, alive: () => false, rescue: async () => {},
    send: async (cmd: string) => (cmd === 'offline.drain' ? { ok: true, records: pending.splice(0), more: false, now: Date.now() } : { ok: true }),
  } as never)
}
/** What each write of the second task said, as its first event has it. */
const born = new Map<string, Task>()
const ASKER = sid()
beforeAll(async () => {
  bus.subscribe('kept-with-test', (e) => {
    const made = (e.data as { task?: Task } | undefined)?.task
    if (e.name === 'task:created' && made && !born.has(made.id)) born.set(made.id, structuredClone(made))
  }, { global: true })
  const lead = await task('Quay lead')
  await createSessionRecord(ASKER, lead, 'Quay', '/srv/quay', { host: 'devbox', initialProcessStatus: 'running' })
  await linkSession(lead, ASKER)
})
const offDevbox = async () => hostPrivacyOf(await taskStoreSnapshot() as never, await listSessions() as never).forHost!(['devbox']).tasks
const task = async (title: string, over: Record<string, unknown> = {}) => (await addTask({ title, project: 'Quay', description: 'Two coats', ...over } as never)).task.id

it('a start that ran Claude Code in place of the default engine: the task says so once it is taken over', async () => {
  const id = await task('Quay rope'), s = sid()
  await takeOver(id, s, { insteadOf: 'codex' })
  expect((await getTask(id)).engine_fallback).toMatchObject({ from: 'codex', to: 'claude', why: 'mac_away', host: BOX })
  const other = await task('Quay chain')
  await takeOver(other, sid())
  expect((await getTask(other)).engine_fallback).toBeUndefined()
})

describe('the second task of a real clash', () => {
  it('is local from its first write when its task was made private', async () => {
    const id = await task('Quay winch')
    await makeTaskLocal(id, PRIVATE)
    const second = await clash(id)
    expect(born.get(second.id)?.sync_hold).toBeTruthy()
    expect(await offDevbox()).toContain(second.id)
  })

  it('stands under the same parent, and is local with one far above it', async () => {
    const top = await task('Quay dock'), mid = await task('Quay slip', { parent_task_id: top }), id = await task('Quay paint', { parent_task_id: mid })
    expect((await clash(await task('Quay open', { parent_task_id: mid }))).sync_hold).toBeUndefined()
    await makeTaskLocal(top, PRIVATE)
    const second = await clash(id)
    expect(second.parent_task_id).toBe(mid)
    expect(born.get(second.id)).toMatchObject({ parent_task_id: mid, sync_hold: { target: 'local' } })
    expect(await offDevbox()).toContain(second.id)
  })

  it('is as open as its task otherwise', async () => {
    const second = await clash(await task('Quay buoy'))
    expect(second.sync_hold).toBeUndefined()
    expect(second.parent_task_id).toBeUndefined()
  })

  it('is local when its parent is gone, or how private it is cannot be read', async () => {
    const parent = await task('Quay gone'), id = await task('Quay lone', { parent_task_id: parent })
    await deleteTask(parent)
    await updateTaskRaw(id, { parent_task_id: parent }, { source: 'test' })
    expect((await clash(id)).sync_hold).toBeTruthy()
    const other = await task('Quay unread')
    privacy.unread = true
    expect((await clash(other)).sync_hold).toBeTruthy()
  })
})

describe('the letter of a drain', () => {
  const entry = (over: Partial<ConflictEntry>): ConflictEntry => ({ kind: 'refused', seq: ++n, recordKind: 'task-fields', reason: 'not taken', ...over })
  const letterOf = async (entries: ConflictEntry[]) => {
    const conflicts = new ConflictLog(BOX, WALNUT_HOME)
    conflicts.addDurable(entries)
    const sent = await sendConflictLetter(conflicts)
    const letter = (await listLetters()).letters.find((l) => l.id === conflicts.data.letter?.letterId)
    return { sent, letter }
  }
  const keptOffDevbox = async (letter: unknown) => ownedRowKept(INBOX_KIND as never, letter, hostPrivacyOf(await taskStoreSnapshot() as never, await listSessions() as never).forHost!(['devbox']))

  it('goes to no machine that lacks a task it names, past what a store keeps of them', async () => {
    const open: string[] = []
    for (let i = 0; i < 55; i++) open.push(`open-quay-${String(i).padStart(4, '0')}`)
    const kept = await task('Quay last')
    await makeTaskLocal(kept, PRIVATE)
    const { letter } = await letterOf([...open, kept].map((taskId) => entry({ taskId })))
    expect(await keptOffDevbox(letter)).toBe(true)
    expect(await keptOffDevbox((await letterOf([entry({ taskId: open[0] })])).letter)).toBe(false)
  })

  it('nor when it names the task by its session alone', async () => {
    const id = await task('Quay named'), s = sid()
    await createSessionRecord(s, id, 'Quay', '/srv/quay', { host: '__local__', initialProcessStatus: 'stopped' })
    await makeTaskLocal(id, PRIVATE)
    expect(await keptOffDevbox((await letterOf([entry({ recordKind: 'session-meta', record: { sid: s } })])).letter)).toBe(true)
  })

  it('waits for the next drain when how private its tasks are cannot be read', async () => {
    privacy.unread = true
    expect(await letterOf([entry({ taskId: 'open-quay-0001' })])).toMatchObject({ sent: false, letter: undefined })
    privacy.unread = false
    expect(await resendUnsentConflictLetters()).toBeGreaterThan(0)
  })
})
