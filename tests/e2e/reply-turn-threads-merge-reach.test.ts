/**
 * A merge reaches every line that pointed at the merged thread, in the read that follows it
 * (experiment reply_turn_threads; src/core/org/reply-thread-index.ts, src/web/routes/reply-threads-json.ts).
 * Rule: what a chat shows is the same before and after a reload, and a line under a reply never
 * points at a thread that is gone. Found 2026-12-10 on a real session:
 *
 *   a. one turn: his message is filed in X, the reply ends with a line for X, and after the Stop
 *      check's sent-back note the session merges X into Y by its call (a card line's merge= merges
 *      nothing since 2026-12-19) and writes a second message:
 *      his row and the reply name Y, open, in a full read and in a delta read;
 *   b. replies of earlier turns listed A and B; A is merged into B, then B into C, with the client
 *      holding every row: the wide delta read (`lines=wide`, the read such a change asks) gives the
 *      earlier replies C, as a reload does; the narrow read still reaches only the turn the client is in;
 *   c. a reply listed a thread; it is merged into a thread of a task below: the wide read names that
 *      thread there; merged again there, the event is heard as the chat's own (a held line points at
 *      that node) and the wide read names the kept one;
 *   d. a reply listed a thread; he closes it: the wide read gives the line closed (a close asks no
 *      wide read of its own: the line follows it at the next one or a reload).
 *
 * The ends run through the real applyReplyCards, the merges through the thread route, on a real
 * server; the rows are read through the history route the page reads. Only the Claude CLI is mocked
 * and the local daemon's file reader is served from the test's own Claude home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-merge-reach'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { fileThreadMessage } from '../../src/core/org/threads-store.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { answeredLine, chat, deltaRows, folded, hisThread, mergeThread, peerNote, setChatFlags, threads, typeIntoChat, webRows, writeChat, type Row } from '../helpers/reply-turn-chat.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { turnWroteAsk } from '../../src/lib/threads-change.js'
import type { Task } from '../../src/core/types.js'

const SID = '77777777-6666-4777-8888-dddddddddddd'
chat.sid = SID

/** Every thread a row's line names: its own and those its turn wrote. */
const named = (r: Row | undefined) => [...(r?.thread ? [r.thread] : []), ...(r?.wrote ?? [])]

let compost = ''

/** What the turn refused, without the label note on a written line (its thread has no description yet: reply-card-told.ts `described`). */
const refusedNotWritten = <R extends { reason?: string }>(refused: readonly R[]): R[] => refused.filter((r) => !/: your line was written; /.test(r.reason ?? ''))

/** A peer's note and the turn's reply with a line for `thread`, ended as the turn-end hook ends it: the reply's message id. */
async function turn(note: string, words: string, thread: string, summary: string): Promise<string> {
  const reply = `${words}\n${answeredLine(thread, summary)}`
  const id = (await writeChat([{ type: 'user', text: peerNote(note) }, { type: 'assistant', text: reply }])).at(-1)!
  const out = await applyReplyCards({ task: (await getTask(chat.leadId)) as Task, sessionId: SID, reply, replyIds: [id], endedAt: new Date().toISOString() })
  expect(refusedNotWritten(out.refused).filter((r) => r.thread === thread), JSON.stringify(out)).toEqual([])
  return id
}
const wroteOn = (rows: Row[], msgId: string) => rows.find((r) => r.msgId === msgId)?.wrote

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await setChatFlags()
  compost = await hisThread('the compost bin lid is loose, tie it down?', 'compost')
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a merge reaches every line that pointed at the merged thread', () => {
  it.each([
    { name: 'the last message read', isCard: false, ask: 'the rhubarb crown has gone soft, lift it?', word: 'rhubarb', bin: 'the leaf bin is full, start another?', binWord: 'leaf bin' },
    { name: 'every message read (threads_reply_is_card)', isCard: true, ask: 'the leeks are bolting, pull them now?', word: 'leeks', bin: 'the worm bin smells sour, add cardboard?', binWord: 'worm bin' },
  ])('a. one turn answers his message on X with a line for X, then the session merges X into Y before a second message ($name): his row and the reply name Y', async ({ isCard, ask, word, bin, binWord }) => {
    await setChatFlags({ threads_reply_is_card: isCard })
    const into = await hisThread(bin, binWord)
    const x = await hisThread(ask, word)
    expect(x).not.toBe(into)
    const held = await webRows()
    // He writes again on X's card: his message is sent on X.
    await writeChat([{ type: 'user', text: await typeIntoChat(`about the ${word}: today or after the rain?`, x) }])
    await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
    const first = `After the rain: the soil lifts cleanly then (${word}).\n${answeredLine(x, 'After the rain.')}`
    const [firstId] = await writeChat([{ type: 'assistant', text: first }])
    // The Stop check's sent-back note (a line the CLI injected), the session's merge call (a card line's merge= merges
    // nothing: merges are calls), then the turn's second message, words with no line.
    await writeChat([{ type: 'user', text: `${x} is the same matter as ${into}: merge it.`, meta: true }])
    await mergeThread(x, into, SID)
    const second = `Merged it into the ${binWord} thread.`
    const [secondId] = await writeChat([{ type: 'assistant', text: second }])
    const out = await applyReplyCards({ task: (await getTask(chat.leadId)) as Task, sessionId: SID, reply: second, replies: [first, second], replyIds: [firstId!, secondId!], endedAt: new Date().toISOString() })
    expect(out.refused, JSON.stringify(out)).toEqual([])
    // The store: X is a record that points at Y.
    expect((await threads()).find((t) => t.id === x)?.mergedInto?.id).toBe(into)

    const check = (rows: Row[], how: string) => {
      const his = rows.filter((r) => r.role === 'user' && r.text.includes(word))
      expect(his.map((r) => r.thread?.id ?? null), `${how}: his rows`).not.toContain(x)
      expect(his.at(-1)?.thread?.id, `${how}: his row on X`).toBe(into)
      expect(his.at(-1)?.thread?.closed, `${how}: his row on X`).toBeUndefined()
      for (const id of [firstId!, secondId!]) {
        const lines = named(rows.find((r) => r.msgId === id))
        expect(lines.map((t) => t.id), `${how}: ${id}`).not.toContain(x)
        expect(lines.filter((t) => t.closed), `${how}: ${id}`).toEqual([])
      }
      // The turn's reply names Y.
      expect(rows.filter((r) => r.msgId === firstId || r.msgId === secondId).flatMap(named).map((t) => t.id), how).toContain(into)
    }
    check(await webRows(), 'full read')
    check(folded(held, await deltaRows(held, { lines: true })), 'delta read')
  })

  it('b. replies of earlier turns listed A and B; A into B, then B into C, while the client holds them: the wide read gives both C', async () => {
    const a = await hisThread('the gooseberry bush needs netting, which mesh?', 'gooseberry')
    const b = await hisThread('the currant bush has the same birds, net it too?', 'currant')
    const c = await hisThread('the fruit cage frame is ready, cover it?', 'fruit cage')
    const aReply = await turn('The netting came.', 'The fine mesh goes over the gooseberry.', a, 'Fine mesh.')
    const bReply = await turn('The birds are back.', 'The currant gets the same mesh.', b, 'Same mesh.')
    // A later turn the client is in: a plain reply.
    await writeChat([{ type: 'user', text: peerNote('The frame is up.') }, { type: 'assistant', text: 'The frame stands by the shed.' }])
    let held = await webRows()
    expect(wroteOn(held, aReply)?.map((t) => t.id)).toEqual([a])
    expect(wroteOn(held, bReply)?.map((t) => t.id)).toEqual([b])
    await mergeThread(a, b, SID)
    held = folded(held, await deltaRows(held, { lines: 'wide' }))
    expect(wroteOn(held, aReply)?.map((t) => t.id)).toEqual([b])
    await mergeThread(b, c, SID)
    // The narrow read places only the turn the client is in: the earlier replies keep what they have.
    const narrow = folded(held, await deltaRows(held, { lines: true }))
    expect(wroteOn(narrow, aReply)?.map((t) => t.id)).toEqual([b])
    const wide = folded(held, await deltaRows(held, { lines: 'wide' }))
    const full = await webRows()
    for (const id of [aReply, bReply]) {
      expect(wroteOn(wide, id)?.map((t) => ({ id: t.id, closed: t.closed })), id).toEqual([{ id: c, closed: undefined }])
      // The same as a reload shows it.
      expect(wroteOn(wide, id), id).toEqual(wroteOn(full, id))
    }
    // His rows of A and B are under C now, in the wide read and the full one alike.
    expect(full.filter((r) => r.role === 'user').map((r) => r.thread ?? null)).toEqual(wide.filter((r) => r.role === 'user').map((r) => r.thread ?? null))
  })

  it('c. a listed thread is merged into a thread of a task below: the wide read names that thread there', async () => {
    const below = (await addTask({ title: 'Shed jobs', project: 'Garden', parent_task_id: chat.leadId } as never)).task.id
    await updateTaskRaw(below, { threads_on: true } as never, { source: 'test' })
    const there = (await fileThreadMessage(below, { text: 'the shed list holds the hinge job', via: 'chat', at: new Date().toISOString() })).thread.id
    const here = await hisThread('the shed door hinge squeaks, oil it?', 'hinge')
    const reply = await turn('The oil can is found.', 'The hinge is on the shed list.', here, 'On the shed list.')
    await writeChat([{ type: 'user', text: peerNote('The shed is swept.') }, { type: 'assistant', text: 'The shed floor is clear.' }])
    const held = await webRows()
    expect(wroteOn(held, reply)?.map((t) => t.id)).toEqual([here])
    expect((await mergeThread(here, there, SID)).merged_on?.task).toBe(below)
    const wide = folded(held, await deltaRows(held, { lines: 'wide' }))
    expect(wroteOn(wide, reply)?.map((t) => ({ id: t.id, node: t.node, closed: t.closed }))).toEqual([{ id: there, node: below, closed: undefined }])
    expect(wroteOn(wide, reply)).toEqual(wroteOn(await webRows(), reply))

    // On the task below, that thread is merged again there: the event is heard as the chat's own
    // (a held line points at that node: turnWroteAsk, the page's rule), and the wide read gives the kept one.
    const kept = (await fileThreadMessage(below, { text: 'the shed roof felt is torn', via: 'chat', at: new Date().toISOString() })).thread.id
    expect(kept).not.toBe(there)
    const heard: unknown[] = []
    bus.subscribe('test-merge-below', (e) => { heard.push(e.data) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
    try {
      const res = await fetch(`${chat.base}/api/v1/tasks/${below}/threads/${there}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ merge_into: kept }) })
      expect(res.status, await res.clone().text()).toBe(200)
    } finally { bus.unsubscribe('test-merge-below') }
    expect(heard.map((e) => turnWroteAsk(e, SID, chat.leadId, wide)), JSON.stringify(heard)).toContain('wide')
    const again = folded(wide, await deltaRows(wide, { lines: 'wide' }))
    expect(wroteOn(again, reply)?.map((t) => ({ id: t.id, node: t.node, closed: t.closed }))).toEqual([{ id: kept, node: below, closed: undefined }])
    expect(wroteOn(again, reply)).toEqual(wroteOn(await webRows(), reply))
  })

  it('d. a listed thread is closed by him: the wide read gives the line closed', async () => {
    const pond = await hisThread('the pond pump hums, clean the filter?', 'pond')
    const reply = await turn('The filter is out.', 'The pond filter is rinsed.', pond, 'Rinsed.')
    await writeChat([{ type: 'user', text: peerNote('The pond is clear.') }, { type: 'assistant', text: 'The water is clear again.' }])
    const held = await webRows()
    expect(wroteOn(held, reply)?.map((t) => ({ id: t.id, closed: t.closed }))).toEqual([{ id: pond, closed: undefined }])
    const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/${pond}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'dropped' }) })
    expect(res.status, await res.clone().text()).toBe(200)
    const wide = folded(held, await deltaRows(held, { lines: 'wide' }))
    expect(wroteOn(wide, reply)?.map((t) => ({ id: t.id, closed: t.closed }))).toEqual([{ id: pond, closed: true }])
    expect(wroteOn(wide, reply)).toEqual(wroteOn(await webRows(), reply))
  })
})
