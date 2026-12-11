/**
 * Only a change of a thread's identity makes an open chat ask the wide read (experiment
 * reply_turn_threads; src/lib/threads-change.ts turnWroteAsk, the page's own rule, judged here on the
 * events a real write emits). Review 2026-12-11: `updated`, `filed` and `swept` asked it, so a
 * session's summary, his message on a held thread, an acknowledge and a status line each cost a wide
 * read in every open column of the node.
 *
 *   a. a session's thread_update with a summary, his message filed on a held thread, an acknowledge
 *      and a status-line write: no event they emit asks the wide read, though a held line names the
 *      thread each writes;
 *   b. a merge, a move and a split: an event of each asks it;
 *   c. a merge a write makes under another kind (a status line's) is told as a merge too, once.
 *
 * Real server; the writes go through the thread routes, the chat's typing path and the status
 * line's store write. Only the Claude CLI is mocked and the daemon's file reader is local.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-wide-ask'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { writeOwnThreads } from '../../src/core/org/threads-store.js'
import { mergeThreads } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { turnWroteAsk } from '../../src/lib/threads-change.js'
import { answeredLine, chat, hisThread, mergeThread, peerNote, setChatFlags, threads, typeIntoChat, webRows, writeChat, type Row } from '../helpers/reply-turn-chat.js'
import type { Task } from '../../src/core/types.js'

const SID = '77777777-6666-4777-8888-eeeeeeeeeeee'
chat.sid = SID

const events: Array<Record<string, unknown>> = []

/** The events `write` emitted (`told`: one it emits later, waited for), each with the page's answer for a chat holding `held`. */
async function asks(held: Row[], write: () => Promise<unknown>, told?: (e: Record<string, unknown>) => boolean): Promise<Array<{ kind: unknown; threadId: unknown; ask: string }>> {
  events.length = 0
  await write()
  if (told) await vi.waitFor(() => expect(events.some(told), JSON.stringify(events)).toBe(true))
  return events.map((e) => ({ kind: e.kind, threadId: e.threadId, ask: turnWroteAsk(e, SID, chat.leadId, held) }))
}

/** A peer's note and a reply with an answered line for `thread`, ended as the turn-end hook ends it. */
async function turn(note: string, words: string, thread: string): Promise<void> {
  const reply = `${words}\n${answeredLine(thread, 'Noted.')}`
  const id = (await writeChat([{ type: 'user', text: peerNote(note) }, { type: 'assistant', text: reply }])).at(-1)!
  const out = await applyReplyCards({ task: (await getTask(chat.leadId)) as Task, sessionId: SID, reply, replyIds: [id], endedAt: new Date().toISOString() })
  expect(out.refused, JSON.stringify(out)).toEqual([])
}

const names = (rows: Row[], id: string) => rows.some((r) => r.thread?.id === id || !!r.wrote?.some((t) => t.id === id))
const patch = async (id: string, body: Record<string, unknown>, sid?: string) => {
  const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  expect(res.status, await res.clone().text()).toBe(200)
}
const post = async (id: string, what: 'split' | 'move', body: Record<string, unknown>) => {
  const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/${id}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect([200, 201], await res.clone().text()).toContain(res.status)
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
  await setChatFlags()
  bus.subscribe('test-wide-ask', (e) => { events.push(e.data as Record<string, unknown>) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
}, 60_000)

afterAll(async () => {
  bus.unsubscribe('test-wide-ask')
  delete process.env.WALNUT_THREAD_JOIN_SECS
  delete process.env.WALNUT_THREAD_REOPEN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('only a merge, a move or a split asks the wide read', () => {
  it('a. a summary, his message on a held thread, a status line and an acknowledge: no event asks it', async () => {
    const bed = await hisThread('the raised bed needs topping up, which compost?', 'raised bed')
    await turn('The compost came.', 'The raised bed takes the leaf mould.', bed)
    const held = await webRows()
    expect(names(held, bed), 'a held line names the thread').toBe(true)

    const summary = await asks(held, () => patch(bed, { reply: 'Leaf mould on the raised bed.' }, SID))
    expect(summary.length, 'the summary is told').toBeGreaterThan(0)
    expect(summary.filter((e) => e.ask === 'wide'), JSON.stringify(summary)).toEqual([])
    expect(summary.some((e) => e.ask === 'narrow'), JSON.stringify(summary)).toBe(true)

    // His message sent on the thread's card, taken by the CLI: Walnut files it there.
    const filed = await asks(held, async () => {
      await writeChat([{ type: 'user', text: await typeIntoChat('the raised bed: top it before the frost?', bed) }])
      await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
    }, (e) => e.kind === 'filed' && e.threadId === bed)
    expect(filed.some((e) => e.kind === 'filed' && e.threadId === bed), JSON.stringify(filed)).toBe(true)
    expect(filed.filter((e) => e.ask === 'wide'), JSON.stringify(filed)).toEqual([])

    const line = await asks(held, () => writeOwnThreads(chat.leadId, () => ({ writes: [{ id: bed, patch: { reply: 'Topped before the frost.' } }], opens: [] }), `task:${chat.leadId}`))
    expect(line.some((e) => e.kind === 'updated' && e.threadId === bed), JSON.stringify(line)).toBe(true)
    expect(line.filter((e) => e.ask === 'wide'), JSON.stringify(line)).toEqual([])

    const ack = await asks(held, () => patch(bed, { close: 'acked' }))
    expect(ack.length, 'the acknowledge is told').toBeGreaterThan(0)
    expect(ack.filter((e) => e.ask === 'wide'), JSON.stringify(ack)).toEqual([])
  })

  it('b. a merge, a move and a split: an event of each asks it', async () => {
    const pea = await hisThread('the pea sticks lean, push them in?', 'pea sticks')
    const bean = await hisThread('the bean poles lean too, tie them?', 'bean poles')
    const squash = await hisThread('the squash bed needs straw, how thick?', 'squash bed')
    await turn('The twine is here.', 'The pea sticks go in deeper.', pea)
    await turn('The straw is here.', 'The squash bed gets a hand of straw.', squash)
    const held = await webRows()

    const merged = await asks(held, () => mergeThread(pea, bean, SID))
    expect(merged.some((e) => e.kind === 'merged' && e.ask === 'wide'), JSON.stringify(merged)).toBe(true)

    // A second message on the squash thread, split out on its own.
    await writeChat([{ type: 'user', text: await typeIntoChat('the squash bed: and slug pellets?', squash) }])
    await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
    await vi.waitFor(async () => expect((await threads()).find((t) => t.id === squash)?.messages.length).toBe(2))
    const second = (await threads()).find((t) => t.id === squash)!.messages.at(-1)!.id
    const split = await asks(held, () => post(squash, 'split', { message: second, keep_open: true }))
    expect(split.some((e) => e.kind === 'split' && e.ask === 'wide'), JSON.stringify(split)).toBe(true)

    const below = (await addTask({ title: 'Shed jobs', project: 'Garden', parent_task_id: chat.leadId } as never)).task.id
    await updateTaskRaw(below, { threads_on: true } as never, { source: 'test' })
    const moved = await asks(held, () => post(squash, 'move', { to: below }))
    expect(moved.some((e) => e.kind === 'moved' && e.ask === 'wide'), JSON.stringify(moved)).toBe(true)
  })

  it('c. a merge a write makes under another kind (a status line\'s merge, in its write as status-thread-pre.ts runs it) is told as a merge too', async () => {
    const onion = await hisThread('the onion sets went in, water them?', 'onion sets')
    const garlic = await hisThread('the garlic cloves are in the same row, water them too?', 'garlic cloves')
    await turn('The row is planted.', 'The onion sets get a light watering.', onion)
    const held = await webRows()
    const by = `task:${chat.leadId}` as const
    const line = await asks(held, () => writeOwnThreads(chat.leadId, () => ({ writes: [{ id: garlic, patch: { reply: 'Watered with the onions.' } }], opens: [] }), by, undefined,
      (cur) => ({ file: mergeThreads(cur, onion, garlic, by, new Date().toISOString()).file, out: [garlic] })))
    expect((await threads()).find((t) => t.id === onion)?.mergedInto?.id).toBe(garlic)
    expect(line.some((e) => e.kind === 'merged' && e.threadId === garlic && e.ask === 'wide'), JSON.stringify(line)).toBe(true)
    // Told once: the status line's own event stays an update.
    expect(line.filter((e) => e.kind === 'merged').length, JSON.stringify(line)).toBe(1)
  })
})
