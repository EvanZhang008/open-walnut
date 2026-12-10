/**
 * A mark may only ever add a thread line under a reply (experiment reply_turn_threads;
 * src/core/org/turn-wrote.ts withMark): a turn's end mark takes the place only of a mark of its own
 * reply row, never of the turn before's end mark, an op's mark or the Stop check's (review round 2,
 * 2026-12-10: a time window from the turn's start dropped them, and their replies lost the line).
 *
 *   a. turn N's end is dated when the session went idle, its mark is stored a few seconds later; turn
 *      N+1 ends with a line for the same thread: reply N still lists it;
 *   b. two turns whose ends are under SAME_END_MS apart (read as one end, so the next turn's start is
 *      the end before both): both replies list the thread;
 *   c. an op's mark placed by its call id stays when the end's mark names a row the history does not
 *      serve: the reply lists the thread by the op.
 *
 * The ends run through the real applyReplyCards with their times passed in (no clock waited on), on a
 * real server; the rows are read through the history route the page reads. Only the Claude CLI is
 * mocked, the local daemon's file reader is served from the test's own Claude home, and for case c
 * the end's row lookup answers a row the history does not hold.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-marks'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Case c: while `row` is set, the end's reply row is that id (a late end's transcript fallback, a host's end).
const endRow = vi.hoisted(() => ({ row: undefined as string | undefined }))
vi.mock('../../src/core/org/turn-lines-durable.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/turn-lines-durable.js')>()
  return { ...real, endReplyRow: (async (...args: Parameters<typeof real.endReplyRow>) => endRow.row ?? real.endReplyRow(...args)) as typeof real.endReplyRow }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getTask } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { chat, peerNote, threads, typeIntoChat, webRows, writeChat, type Row } from '../helpers/reply-turn-chat.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { noteTurnEnd, SAME_END_MS } from '../../src/core/sessions/turn-ends.js'
import type { Task } from '../../src/core/types.js'

const SID = '77777777-6666-4777-8888-bbbbbbbbbbbb'
chat.sid = SID

const iso = (ms: number) => new Date(ms).toISOString()
const line = (thread: string, summary: string) => `<walnut-card thread="${thread}" state="answered" summary="${summary}"/>`
const wroteOn = (rows: Row[], msgId: string) => rows.find((r) => r.msgId === msgId)?.wrote?.map((t) => t.id)

let beds = ''
let calls = 0

/** A peer's note and the turn's reply with a line for `thread`: answers the reply's message id. */
async function turn(note: string, words: string, thread: string, summary: string): Promise<{ reply: string; id: string }> {
  const reply = `${words}\n${line(thread, summary)}`
  const ids = await writeChat([{ type: 'user', text: peerNote(note) }, { type: 'assistant', text: reply }])
  return { reply, id: ids.at(-1)! }
}

/** The turn's end as the turn-end hook runs it, its times given: its line for the thread is not refused. */
async function ends(t: { reply: string; id: string }, endedAt: number, prevEndedAt?: number): Promise<void> {
  const out = await applyReplyCards({ task: (await getTask(chat.leadId)) as Task, sessionId: SID, reply: t.reply, replyIds: [t.id], endedAt: iso(endedAt), ...(prevEndedAt !== undefined ? { prevEndedAt: iso(prevEndedAt) } : {}) })
  expect(out.refused.filter((r) => r.thread === beds), JSON.stringify(out)).toEqual([])
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  process.env.WALNUT_THREAD_REOPEN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  const put = await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { reply_thread_line: true, reply_turn_threads: true, threads_reply_tag: true, threads_kept_by_walnut: true } }) })
  expect(put.status).toBe(200)
  await writeChat([{ type: 'user', text: await typeIntoChat('which bed gets the garlic this autumn?') }])
  // The CLI took his line: it leaves the queue, so the turns below answer after it.
  await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
  await writeChat([{ type: 'assistant', text: 'I will look at the bed plan.' }])
  beds = (await threads()).find((t) => t.messages.some((m) => m.text.includes('garlic')))!.id
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  delete process.env.WALNUT_THREAD_REOPEN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a later mark never takes a line away from an earlier reply', () => {
  it('a. turn N settled at idle, its mark stored seconds later; turn N+1 ends with a line for the same thread: reply N keeps it', async () => {
    const n = await turn('The bed plan is in.', 'The far bed gets the garlic.', beds, 'The far bed.')
    // Turn N went idle at `idle`; the settle is dated there, its end's mark is stored 3 s later.
    const idle = Date.now()
    await ends(n, idle + 3_000)
    const next = await turn('The far bed is dug.', 'The far bed is dug and ready.', beds, 'The far bed, dug.')
    // Turn N+1 began at the end recorded for turn N: the idle time, before turn N's mark.
    await ends(next, idle + 60_000, idle)
    const rows = await webRows()
    expect(wroteOn(rows, n.id)).toEqual([beds])
    expect(wroteOn(rows, next.id)).toEqual([beds])
  })

  it('b. two turns whose ends are under SAME_END_MS apart: both replies list the thread', async () => {
    // The ends as the turn-end hook notes them (a key of its own: this session's ends stay untouched).
    const key = `${SID}-ends`
    const before = Date.now() - 60_000
    expect(noteTurnEnd(key, before)).toBeUndefined()
    const n = await turn('Mulch the far bed.', 'The far bed is mulched.', beds, 'Mulched.')
    const endN = Date.now()
    expect(noteTurnEnd(key, endN)).toBe(before)
    await ends(n, endN, before)
    const next = await turn('His follow-up, delivered right after.', 'The mulch is straw.', beds, 'Mulched with straw.')
    const endNext = endN + SAME_END_MS - 500
    // Read as turn N's end heard again: the next turn's start is the end before both.
    const prev = noteTurnEnd(key, endNext)
    expect(prev).toBe(before)
    await ends(next, endNext, prev)
    const rows = await webRows()
    expect(wroteOn(rows, n.id)).toEqual([beds])
    expect(wroteOn(rows, next.id)).toEqual([beds])
  })

  it('c. an op mark placed by its call id stays when the end\'s mark names a row the history does not serve', async () => {
    const opened = Date.now() - 1_000
    const c = `oc-garden${String(++calls).padStart(8, '0')}`
    await writeChat([{ type: 'user', text: peerNote('The garlic bulbs arrived.') }, { type: 'assistant', text: '', op: 'thread_update', call: c }])
    const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/${beds}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID, 'x-walnut-op-id': `${c}-0a1b2c3d-0` }, body: JSON.stringify({ reply: 'The bulbs go in the far bed next week.', state: 'answered' }) })
    expect(res.status, await res.clone().text()).toBe(200)
    // The line says what the op wrote, so it stands beside the op (reply-card-op.ts) and the end marks the thread too.
    const reply = `Planting next week.\n${line(beds, 'The bulbs go in the far bed next week.')}`
    const [id] = await writeChat([{ type: 'assistant', text: reply }])
    endRow.row = 'msg-not-in-history'
    try {
      await ends({ reply, id: id! }, Date.now(), opened)
    } finally {
      endRow.row = undefined
    }
    const marks = (await threads()).find((t) => t.id === beds)!.turnWrites ?? []
    expect(marks.some((w) => w.call === c)).toBe(true)
    expect(wroteOn(await webRows(), id!)).toEqual([beds])
  })
})
