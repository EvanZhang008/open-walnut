/**
 * A reply is its thread's reply, on a real server with only the CLI faked (experiment
 * threads_reply_tag; src/core/org/reply-card.ts, src/lib/card-tag.ts): a tag line in
 * the reply makes the one message serve as both the answer in the chat and the update on the
 * thread.
 *
 *   1. the user types in a lead's chat: the message is chat until the lead opens a thread for it;
 *   2. the lead's reply ends with that thread's line (a state, a title, one line of what is newest):
 *      when its turn ends the thread's card holds them and the words above the line, by the lead
 *      itself, and the reply is kept under the user's message;
 *   3. the user never sees the line: not in the chat the web reads, not in the one the phone reads, not
 *      in the answer kept on the thread;
 *   4. a decision line lands as the thread_update it stands for, and the session's merge call joins two
 *      threads (a merge line with no words of the user merges nothing: thread-agent-files-switch.ts mergeLineRefused).
 * No CLI runs: the test takes each message out of the queue as a CLI does and writes the chat the
 * way a CLI writes its transcript; the local daemon's file reader is served from the test's own
 * Claude home. The turn ends with the event the runner emits (its destinations too), and the line
 * is written by the turn-complete hook; the turn's status question, its order with the write, and
 * an isolated server are in tests/e2e/reply-card-real-flow.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-line'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself (it takes the queued rows), so the server's runner takes
// no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { getQueue, markNextProcessing, removeProcessed, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { beginQuietTurn, endQuietTurn } from '../../src/core/sessions/quiet-turn.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { cardOf } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const LEAD_SID = '77777777-6666-4777-8888-999999999999'
let base = ''
let leadId = ''

interface Row { role: string; text: string; hidden?: string }

async function setTag(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { }, { timeout: 5000 })
}

/** The web send's own steps (routes/session-chat.ts), then the line leaves the queue as when a CLI takes it (`threadId`: typed on that card). Answers the line the model read. */
async function typeIntoChat(text: string, threadId?: string): Promise<string> {
  const record = await getSessionByClaudeId(LEAD_SID)
  const prepared = await prepareHintedSend(LEAD_SID, record, text, { sentBy: 'person', ...(threadId ? { threadId } : {}) })
  await sendMessageToSession(LEAD_SID, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  const rows = await markNextProcessing(LEAD_SID)
  expect(rows).toHaveLength(1)
  await removeProcessed(LEAD_SID, rows.map((r) => r.id))
  expect(await getQueue(LEAD_SID)).toEqual([])
  return rows[0].message
}

let seq = 0
/** The chat as its CLI writes it: his line as it reached the model (hints and all), then the answer. */
async function writeChat(rows: Array<{ type: 'user' | 'assistant'; text: string }>): Promise<void> {
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${LEAD_SID.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(Date.now() + seq).toISOString(),
      message: r.type === 'user'
        ? { role: 'user', content: [{ type: 'text', text: r.text }] }
        : { id: `msg-${seq}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${LEAD_SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

/** One turn: his message as the model read it, the reply, and the turn's end as the runner says it. */
async function turn(asRead: string, reply: string): Promise<void> {
  await writeChat([{ type: 'user', text: asRead }, { type: 'assistant', text: reply }])
  bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
}

/** The next line its queue gives, taken as a CLI takes it, is the note that `thread` has a message he has not read beside its decision (reply-card-told.ts decisionNote). */
async function takeBesideNote(thread: string): Promise<void> {
  const rows = await vi.waitFor(async () => { const taken = await markNextProcessing(LEAD_SID); expect(taken).toHaveLength(1); return taken }, { timeout: 20_000, interval: 300 })
  await removeProcessed(LEAD_SID, rows.map((r) => r.id))
  expect(rows[0].message).toContain('note="messages he has to read beside your decision"')
  expect(rows[0].message).toContain(thread)
}

async function webRows(): Promise<Row[]> {
  const res = await fetch(`${base}/api/sessions/${LEAD_SID}/history`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { messages: Row[] }).messages
}

async function phoneRows(): Promise<Row[]> {
  const res = await fetch(`${base}/api/v1/sessions/${LEAD_SID}/transcript?fresh=1&rich=1`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { messages: Row[] }).messages
}

async function threads(): Promise<OrgThread[]> {
  return ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads`)).json()) as { threads: OrgThread[] }).threads
}
const threadOf = async (id: string) => (await threads()).find((t) => t.id === id)!
/** The thread his message went to: the one its threads hint names (a note riding in front may name others). */
const filedUnder = (asRead: string): Promise<string> => cardOf({ message: asRead } as never, { base, taskId: leadId, sid: LEAD_SID })

const FENCE_ASK = 'How tall should the orchard fence be?'
const FENCE_REPLY = 'Two metres keeps the deer out. The posts go in on Monday.'
const SEEDS_ASK = 'Now order the seeds for spring.'
const SEEDS_SUMMARY = withAfterPick('Larch Seeds delivers in a week within budget; Oak Seeds has more kinds and costs twice as much.')
const GATE_ASK = 'And the gate, which way should it swing?'
const GATE_REPLY = 'Inward: the path outside is narrow. This is part of the fence.'

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await ensureProjectLead('Orchard')).id
  await createSessionRecord(LEAD_SID, leadId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
}, 30_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply is its thread\'s reply', () => {
  let fence = ''
  let seeds = ''

  it('his message is chat until the session opens its thread; the reply\'s line titles and answers it', async () => {
    await setTag(true)
    const asRead = await typeIntoChat(FENCE_ASK)
    fence = await filedUnder(asRead)
    // The hint names no thread: his message is chat until the session tracks it, here before its reply.
    expect(asRead).toMatch(/his message \(#\d+\) is chat until a thread takes it/)
    expect(asRead).not.toContain('walnut-card thread="th-')
    expect((await threadOf(fence)).state).not.toBe('answered')

    await turn(asRead, `${FENCE_REPLY}\n\n<walnut-card thread="${fence}" state="answered" title="Orchard fence" latest="Two metres; posts go in Monday."/>`)
    await vi.waitFor(async () => {
      expect(await threadOf(fence)).toMatchObject({ title: 'Orchard fence', titled: true, state: 'answered', reply: FENCE_REPLY, latest: 'Two metres; posts go in Monday.', by: `task:${leadId}` })
    }, { timeout: 20_000, interval: 300 })
  }, 40_000)

  it('the reply is kept under his message, and he never sees the line: web chat, phone chat, the thread\'s answer', async () => {
    await vi.waitFor(async () => { expect((await threadOf(fence)).messages[0].answer?.text).toBe(FENCE_REPLY) }, { timeout: 20_000, interval: 300 })
    for (const rows of [await webRows(), await phoneRows()]) {
      const answer = rows.find((r) => r.role === 'assistant' && r.text.includes('Two metres'))
      expect(answer?.text).toBe(FENCE_REPLY)
      expect(rows.map((r) => r.text).join('\n')).not.toContain('walnut-card')
    }
    // His own message shows as he typed it: the hint that named the line is not his words.
    expect((await webRows()).find((r) => r.role === 'user')?.text).toBe(FENCE_ASK)
    expect(JSON.stringify(await threads())).not.toContain('walnut-card')
  }, 40_000)

  it('a decision line lands as the thread_update it stands for', async () => {
    const asRead = await typeIntoChat(SEEDS_ASK)
    seeds = await filedUnder(asRead)
    expect(seeds).not.toBe(fence)
    await turn(asRead, `${SEEDS_SUMMARY}\n\n<walnut-card thread="${seeds}" state="needs" title="Spring seed order" ask="Which seed supplier?" options="Larch Seeds; Oak Seeds" kind="spending" why="Oak Seeds costs twice the budget he set"/>`)
    await vi.waitFor(async () => {
      const t = await threadOf(seeds)
      expect(t).toMatchObject({ state: 'needs', ask: 'Which seed supplier?', title: 'Spring seed order', reply: SEEDS_SUMMARY })
      expect(t.options?.map((o) => [o.label, !!o.recommended])).toEqual([['Larch Seeds', true], ['Oak Seeds', false]])
    }, { timeout: 20_000, interval: 300 })
    expect((await webRows()).map((r) => r.text).join('\n')).not.toContain('walnut-card')
  }, 40_000)

  // A decision line with no words of its own must not write its question over the full words the
  // thread has: the card would show the question twice and nothing else. The decision is still put
  // to the user, since a refused one would never be seen; it stands beside those words, never over them.
  it('a decision line with no words about it is put to the user with its choices, and the earlier result stays readable; with words they stand under it', async () => {
    const first = await typeIntoChat('What about a water butt by the shed?')
    const butt = await filedUnder(first)
    const full = 'A 200 litre butt fits by the shed door and fills from its gutter; the oak one lasts longer and costs 40 more than the plastic one.'
    await turn(first, `${full}\n\n<walnut-card thread="${butt}" state="answered" title="Water butt"/>`)
    await vi.waitFor(async () => { expect(await threadOf(butt)).toMatchObject({ state: 'answered', reply: full }) }, { timeout: 20_000, interval: 300 })

    const second = await typeIntoChat('Fine, get one.')
    const order = await filedUnder(second)
    const line = `<walnut-card thread="${butt}" state="needs" ask="Oak or plastic for the water butt?" options="Buy the plastic butt; Buy the oak butt" kind="spending" why="The oak one costs 40 more than the budget he set"/>`
    // A reply of lines only: no words stand above the decision.
    await turn(second, `<walnut-card thread="${order}" state="working" title="Order the water butt"/>\n${line}`)
    await vi.waitFor(async () => { expect(await threadOf(butt)).toMatchObject({ state: 'needs', ask: 'Oak or plastic for the water butt?', options: [{ label: 'Buy the plastic butt' }, { label: 'Buy the oak butt' }] }) }, { timeout: 20_000, interval: 300 })
    // Two messages on the card, each with its own word: the result he has not read, whole, and the decision.
    const t = await threadOf(butt), of = status5Of(t, Date.now()).messages
    expect(t.messages.flatMap((m) => m.replies ?? []).map((x) => [x.text, of[x.id!]])).toEqual([[full, 'read'], ['Oak or plastic for the water butt?', 'decide']])
    await takeBesideNote(butt)
    expect(await getQueue(LEAD_SID), 'nothing was refused').toHaveLength(0)
    // The same decision with what it is about: put to him, those words under the question.
    const SUMMARY = 'The oak butt lasts longer and costs 40 more than the plastic one; both fit by the shed door.'
    const again = await typeIntoChat('So which one do I pick?')
    const pick = await filedUnder(again)
    await turn(again, `${SUMMARY}\n\n${line}\n<walnut-card thread="${pick}" state="working"/>`)
    await vi.waitFor(async () => { expect(await threadOf(butt)).toMatchObject({ state: 'needs', ask: 'Oak or plastic for the water butt?', reply: expect.stringContaining(SUMMARY) }) }, { timeout: 20_000, interval: 300 })

    const third = await typeIntoChat('And a lid for it?')
    const lid = await filedUnder(third)
    expect(lid).not.toBe(butt)
    await turn(third, `<walnut-card thread="${lid}" state="needs" title="Butt lid" ask="A hinged lid or a loose one?" options="Buy the hinged lid; Buy the loose lid" kind="spending" why="The hinged lid costs 15 more than he set"/>`)
    await vi.waitFor(async () => { expect(await threadOf(lid)).toMatchObject({ state: 'needs', ask: 'A hinged lid or a loose one?', options: [{ label: 'Buy the hinged lid' }, { label: 'Buy the loose lid' }] }) }, { timeout: 20_000, interval: 300 })
    expect(await getQueue(LEAD_SID), 'nothing was refused').toHaveLength(0)
  }, 90_000)

  it('the session\'s merge call joins his new message to the thread it belongs to', async () => {
    const asRead = await typeIntoChat(GATE_ASK)
    const gate = await filedUnder(asRead)
    expect(gate).not.toBe(fence)
    await turn(asRead, `${GATE_REPLY}\n\n<walnut-card thread="${gate}" state="answered"/>`)
    await vi.waitFor(async () => { expect((await threadOf(gate)).messages[0]?.answer?.text).toBe(GATE_REPLY) }, { timeout: 20_000, interval: 300 })
    // Merges are calls: the session's thread_update merge_into (a merge= line with no words of his merges nothing).
    const merged = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${gate}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID }, body: JSON.stringify({ merge_into: fence, left_open: 'none' }) })
    expect(merged.status, await merged.clone().text()).toBe(200)
    await vi.waitFor(async () => {
      const all = await threads()
      expect(all.find((t) => t.id === gate && !t.closed && !t.mergedInto)).toBeUndefined()
      expect(all.find((t) => t.id === fence)!.messages.map((m) => m.text)).toContain(GATE_ASK)
    }, { timeout: 20_000, interval: 300 })
    // 2026-11-27, real use: a session kept writing the id of a thread that had been merged into
    // another, and each line was refused. The id names the thread it is under: the line is written there.
    const later = await typeIntoChat('When is the gate hung?')
    await turn(later, `The gate is hung on Tuesday.\n\n<walnut-card thread="${gate}" state="answered"/>`)
    await vi.waitFor(async () => {
      expect(await threadOf(fence)).toMatchObject({ state: 'answered', reply: 'The gate is hung on Tuesday.' })
    }, { timeout: 20_000, interval: 300 })
    // The merged thread is its closed record now (thread-merged-record.ts), with no message.
    expect((await threads()).find((t) => t.id === gate)).toMatchObject({ messages: [], mergedInto: { id: fence } })
    const got = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${gate}`)).json()) as { thread: OrgThread }
    expect(got.thread.id).toBe(fence)
  }, 60_000)

  // A turn needs only one way to close a thread: a done line that quotes the user's own words closes
  // the thread itself, so no separate thread_update call is needed next to a card line.
  it('a done line closes its thread by itself: with words the user wrote it closes, with words never written it closes nothing', async () => {
    const first = await typeIntoChat('Which hinge for the gate latch?')
    const latch = await filedUnder(first)
    await turn(first, `A T-hinge.\n\n<walnut-card thread="${latch}" state="answered" title="Gate latch hinge"/>`)
    await vi.waitFor(async () => { expect(await threadOf(latch)).toMatchObject({ state: 'answered', title: 'Gate latch hinge' }) }, { timeout: 20_000, interval: 300 })
    const one = async (id: string) => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`)).json()) as { thread: OrgThread }).thread

    // Words the user never wrote: the store refuses the close, and the thread stays open.
    const second = await typeIntoChat('And is that hinge rust proof?')
    const rust = await filedUnder(second)
    const RUST_REPLY = 'It is galvanised.'
    await turn(second, `${RUST_REPLY}\n\n<walnut-card thread="${latch}" state="done" words="please close the latch thread now"/>${rust === latch ? '' : `\n<walnut-card thread="${rust}" state="answered" title="Rust proof hinge" summary="Galvanised."/>`}`)
    await vi.waitFor(async () => { expect((await one(rust)).messages.at(-1)?.answer?.text).toBe(RUST_REPLY) }, { timeout: 20_000, interval: 300 })
    await new Promise((r) => setTimeout(r, 1500))
    expect((await one(latch)).closed).toBeUndefined()

    // His own words, quoted on the line: closed, with the words above the line on the closed card.
    const HIS = 'Good, the latch is all done, close it.'
    // Typed on the latch's card: a chat message right after his last one no longer joins it by its timing.
    const third = await typeIntoChat(HIS, latch)
    await turn(third, `A galvanised T-hinge; closed as he asked.\n\n<walnut-card thread="${latch}" state="done" words="${HIS}"/>`)
    await vi.waitFor(async () => {
      const t = await one(latch)
      expect(t.id).toBe(latch)
      expect(t.closed).toBeDefined()
      expect(t.messages.at(-1)?.answer?.text).toBe('A galvanised T-hinge; closed as he asked.')
    }, { timeout: 20_000, interval: 300 })
    // Walnut's own notes to the session may name the form of a line; they are no words of its reply.
    expect((await webRows()).filter((r) => !r.text.startsWith('<walnut-message')).map((r) => r.text).join('\n')).not.toContain('walnut-card')
  }, 90_000)

  // A quiet turn (Walnut's own upkeep, sessions/quiet-turn.ts) runs no turn-end hook, so its words
  // are no reply to him and their card lines are never written (session-hooks/derive/session.ts).
  it('a quiet turn\'s card line writes nothing; the same turn end once it is not quiet does', async () => {
    const asRead = await typeIntoChat('Where should the compost bin stand?')
    const bin = await filedUnder(asRead)
    const line = `<walnut-card thread="${bin}" state="answered" title="Compost bin place"/>`
    beginQuietTurn(LEAD_SID, 'idle-compact', 'idle-compaction')
    try {
      await turn(asRead, `By the hedge.\n\n${line}`)
      await new Promise((r) => setTimeout(r, 1500))
      expect((await threadOf(bin)).state).not.toBe('answered')
      expect((await threadOf(bin)).title).not.toBe('Compost bin place')
    } finally {
      endQuietTurn(LEAD_SID, 'test')
    }
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: `By the hedge.\n\n${line}`, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
    await vi.waitFor(async () => { expect(await threadOf(bin)).toMatchObject({ title: 'Compost bin place', titled: true, state: 'answered' }) }, { timeout: 20_000, interval: 300 })
  }, 40_000)
})
