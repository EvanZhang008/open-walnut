/**
 * A reply keeps its thread line when that thread is merged later (experiment reply_turn_threads;
 * src/core/org/thread-merged-record.ts mergedRecord, reply-thread-index.ts withTurnThreads). A mark
 * may only ever add a line under a reply: a merge is no reason to take one away. Found 2026-12-10 on
 * a real session: a reply listed a thread, a later turn merged that thread into another, and the
 * earlier reply's line was gone instead of naming the thread it went into (the merge rebuilt the
 * merged thread as a record without its marks).
 *
 *   a. a turn ends with a line for thread B; the session merges B into A: the reply lists A, open;
 *   b. A is then merged into C by him: the reply of (a) and a reply that listed A both list C
 *      (two merges followed, the record of a record).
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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-merged'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getTask } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { chat, peerNote, threads, typeIntoChat, webRows, writeChat, type Row } from '../helpers/reply-turn-chat.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import type { Task } from '../../src/core/types.js'

const SID = '77777777-6666-4777-8888-cccccccccccc'
chat.sid = SID

const line = (thread: string, summary: string) => `<walnut-card thread="${thread}" state="answered" summary="${summary}"/>`
const wroteOn = (rows: Row[], msgId: string) => rows.find((r) => r.msgId === msgId)?.wrote

let beds = ''
let herbs = ''
let tools = ''
let herbsReply = ''

/** His words typed into the chat, taken by the CLI and acknowledged: the thread Walnut filed them in. */
async function hisThread(text: string, word: string): Promise<string> {
  await writeChat([{ type: 'user', text: await typeIntoChat(text) }])
  // The CLI took his line: it leaves the queue, so the turns below answer after it.
  await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
  await writeChat([{ type: 'assistant', text: 'I will look at it.' }])
  return (await threads()).find((t) => t.messages.some((m) => m.text.includes(word)))!.id
}

/** A peer's note and the turn's reply with a line for `thread`, ended as the turn-end hook ends it: the reply's message id. */
async function turn(note: string, words: string, thread: string, summary: string): Promise<string> {
  const reply = `${words}\n${line(thread, summary)}`
  const id = (await writeChat([{ type: 'user', text: peerNote(note) }, { type: 'assistant', text: reply }])).at(-1)!
  const out = await applyReplyCards({ task: (await getTask(chat.leadId)) as Task, sessionId: SID, reply, replyIds: [id], endedAt: new Date().toISOString() })
  expect(out.refused.filter((r) => r.thread === thread), JSON.stringify(out)).toEqual([])
  return id
}

/** `from` merged into `into` through the thread route: by the session when `sid` is given, else by him. */
async function merge(from: string, into: string, sid?: string): Promise<void> {
  const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/${from}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify({ merge_into: into }) })
  expect(res.status, await res.clone().text()).toBe(200)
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
  beds = await hisThread('which bed gets the garlic this autumn?', 'garlic')
  herbs = await hisThread('where does the thyme go, it wants dry soil?', 'thyme')
  tools = await hisThread('the spade handle is cracked, order a new one?', 'spade')
  expect(new Set([beds, herbs, tools]).size).toBe(3)
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  delete process.env.WALNUT_THREAD_REOPEN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a merge never takes a thread line away from an earlier reply', () => {
  it('a. a reply listed a thread; the session merges it into another: the reply lists the thread it went into', async () => {
    herbsReply = await turn('The soil test is back.', 'The thyme goes by the south wall.', herbs, 'By the south wall.')
    expect(wroteOn(await webRows(), herbsReply)?.map((t) => t.id)).toEqual([herbs])
    await merge(herbs, beds, SID)
    // The line names the kept thread, open: where his words and the answer are now.
    const wrote = wroteOn(await webRows(), herbsReply)
    expect(wrote?.map((t) => t.id)).toEqual([beds])
    expect(wrote?.[0]?.closed).toBeUndefined()
  })

  it('b. the kept thread is merged on by him: every reply that listed either one lists where both went', async () => {
    const bedsReply = await turn('The far bed is dug.', 'The garlic goes in the far bed.', beds, 'The far bed.')
    expect(wroteOn(await webRows(), bedsReply)?.map((t) => t.id)).toEqual([beds])
    await merge(beds, tools)
    const rows = await webRows()
    for (const id of [herbsReply, bedsReply]) {
      const wrote = wroteOn(rows, id)
      expect(wrote?.map((t) => t.id), id).toEqual([tools])
      expect(wrote?.[0]?.closed, id).toBeUndefined()
    }
  })
})
