/**
 * A reply is its thread's reply, on a real server with only the CLI faked (experiment
 * threads_reply_tag; src/core/org/reply-card.ts, src/lib/card-tag.ts; 2026-11-25, the user,
 * translated: "in what it returns, it adds this tag. Then it is both its reply to me and its reply
 * to the thread").
 *
 *   1. he types in a lead's chat: Walnut files the message under a new thread, and its hint gives
 *      the lead the card line with that thread's id;
 *   2. the lead's reply ends with that line (a state, a title, a summary): when its turn ends the
 *      thread's card holds them, by the lead itself, and the reply is kept under his message;
 *   3. he never sees the line: not in the chat the web reads, not in the one the phone reads, not
 *      in the answer kept on the thread;
 *   4. a decision line lands as the thread_update it stands for, and the session's merge call joins two
 *      threads (a merge line with no words of his merges nothing: thread-agent-files-switch.ts mergeLineRefused);
 *   5. the switch off: the hint asks for nothing, a line a session still writes changes no thread,
 *      and it stays hidden everywhere.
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
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { cardTagLine } from '../../src/lib/card-tag.js'
import { beginQuietTurn, endQuietTurn } from '../../src/core/sessions/quiet-turn.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { withAfterPick } from '../helpers/choice-card.js'

const LEAD_SID = '77777777-6666-4777-8888-999999999999'
let base = ''
let leadId = ''

interface Row { role: string; text: string; hidden?: string }

async function setTag(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(on) }, { timeout: 5000 })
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

/** The note Walnut sends the session for a decision line it did not write (reply-card-told.ts decisionNote), taken off the queue as the session's next turn takes it. */
async function takeRefusedNote(thread: string): Promise<void> {
  await vi.waitFor(async () => { expect(await getQueue(LEAD_SID)).toHaveLength(1) }, { timeout: 20_000, interval: 300 })
  const rows = await markNextProcessing(LEAD_SID)
  expect(rows[0].message).toContain('outcome="card-line-late"')
  expect(rows[0].message).toContain(`the decision on ${thread} was not put to him`)
  await removeProcessed(LEAD_SID, rows.map((r) => r.id))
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
const filedUnder = (asRead: string): string => {
  const m = /th-[0-9a-f]{6,32}/.exec(parseHinted(asRead).hints.find((h) => h.kind === 'threads')?.text ?? '')
  if (!m) throw new Error(`no thread named in:\n${asRead}`)
  return m[0]
}

const FENCE_ASK = 'How tall should the orchard fence be?'
const FENCE_REPLY = 'Two metres keeps the deer out. The posts go in on Monday.'
const SEEDS_ASK = 'Now order the seeds for spring.'
const SEEDS_REPLY = 'Two suppliers carry them. One decision is yours.'
const SEEDS_SUMMARY = withAfterPick('Larch Seeds delivers in a week within budget; Oak Seeds has more kinds and costs twice as much.')
const GATE_ASK = 'And the gate, which way should it swing?'
const GATE_REPLY = 'Inward: the path outside is narrow. This is part of the fence.'
const SHED_ASK = 'What colour for the shed?'
const SHED_REPLY = 'Green, like the gate.'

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

  it('his message is filed, and its hint gives the card line with the thread\'s id', async () => {
    await setTag(true)
    const asRead = await typeIntoChat(FENCE_ASK)
    fence = filedUnder(asRead)
    // A new thread has no title of its own: the line it is asked for carries one.
    expect(asRead).toContain(`End your reply with: ${cardTagLine(fence).replace('/>', ' title="..."/>')} (reply state: wip, snoozed, done; title: a short one of your own).`)
    expect(await threadOf(fence)).toMatchObject({ state: 'new' })
    expect((await threadOf(fence)).titled).toBeFalsy()

    await turn(asRead, `${FENCE_REPLY}\n\n<walnut-card thread="${fence}" state="answered" title="Orchard fence" summary="Two metres; posts go in Monday."/>`)
    await vi.waitFor(async () => {
      expect(await threadOf(fence)).toMatchObject({ title: 'Orchard fence', titled: true, state: 'answered', reply: 'Two metres; posts go in Monday.', by: `task:${leadId}` })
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
    seeds = filedUnder(asRead)
    expect(seeds).not.toBe(fence)
    await turn(asRead, `${SEEDS_REPLY}\n\n<walnut-card thread="${seeds}" state="needs" title="Spring seed order" ask="Which seed supplier?" summary="${SEEDS_SUMMARY}" options="Larch Seeds; Oak Seeds" kind="spending" why="Oak Seeds costs twice the budget he set"/>`)
    await vi.waitFor(async () => {
      const t = await threadOf(seeds)
      expect(t).toMatchObject({ state: 'needs', ask: 'Which seed supplier?', title: 'Spring seed order', reply: SEEDS_SUMMARY })
      expect(t.options?.map((o) => [o.label, !!o.recommended])).toEqual([['Larch Seeds', true], ['Oak Seeds', false]])
    }, { timeout: 20_000, interval: 300 })
    expect((await webRows()).map((r) => r.text).join('\n')).not.toContain('walnut-card')
  }, 40_000)

  // 2026-11-29, real use: two cards showed him their question twice and nothing else. A decision
  // line with no summary had written its question over the full summary the thread had.
  it('a decision line with no summary is never put to him over an earlier result or over nothing; with one it is', async () => {
    const first = await typeIntoChat('What about a water butt by the shed?')
    const butt = filedUnder(first)
    const full = 'A 200 litre butt fits by the shed door and fills from its gutter; the oak one lasts longer and costs 40 more than the plastic one.'
    await turn(first, `One fits by the shed door.\n\n<walnut-card thread="${butt}" state="answered" title="Water butt" summary="${full}"/>`)
    await vi.waitFor(async () => { expect(await threadOf(butt)).toMatchObject({ state: 'answered', reply: full }) }, { timeout: 20_000, interval: 300 })

    const second = await typeIntoChat('Fine, get one.')
    const order = filedUnder(second)
    const line = `<walnut-card thread="${butt}" state="needs" ask="Oak or plastic for the water butt?" options="Buy the plastic butt; Buy the oak butt" kind="spending" why="The oak one costs 40 more than the budget he set"/>`
    await turn(second, `One choice is yours.\n\n${line}${order === butt ? '' : `\n<walnut-card thread="${order}" state="working" title="Order the water butt"/>`}`)
    // The turn's end was read (its reply is under his message), so the line had its chance.
    await vi.waitFor(async () => { expect((await threadOf(order)).messages.at(-1)?.answer?.text).toBe('One choice is yours.') }, { timeout: 20_000, interval: 300 })
    await new Promise((r) => setTimeout(r, 1500))
    // Not put to him: what the thread says is its earlier result, not this decision's background. Nothing changed.
    expect(await threadOf(butt)).toMatchObject({ state: 'answered', reply: full })
    await takeRefusedNote(butt)
    // The same decision with what it is about: put to him, its summary under the question.
    const SUMMARY = 'The oak butt lasts longer and costs 40 more than the plastic one; both fit by the shed door.'
    const again = await typeIntoChat('So which one do I pick?')
    const pick = filedUnder(again)
    await turn(again, `Here is the choice.\n\n${line.replace(' options=', ` summary="${SUMMARY}" options=`)}${pick === butt ? '' : `\n<walnut-card thread="${pick}" merge="${butt}"/>`}`)
    await vi.waitFor(async () => { expect(await threadOf(butt)).toMatchObject({ state: 'needs', ask: 'Oak or plastic for the water butt?', reply: SUMMARY }) }, { timeout: 20_000, interval: 300 })

    const third = await typeIntoChat('And a lid for it?')
    const lid = filedUnder(third)
    expect(lid).not.toBe(butt)
    const LID_REPLY = 'Two lids fit it.'
    await turn(third, `${LID_REPLY}\n\n<walnut-card thread="${lid}" state="needs" title="Butt lid" ask="A hinged lid or a loose one?" options="Buy the hinged lid; Buy the loose lid" kind="spending" why="The hinged lid costs 15 more than he set"/>`)
    // The turn's end was read (its reply is under his message), so the line had its chance.
    await vi.waitFor(async () => { expect((await threadOf(lid)).messages[0].answer?.text).toBe(LID_REPLY) }, { timeout: 20_000, interval: 300 })
    await new Promise((r) => setTimeout(r, 1500))
    const after = await threadOf(lid)
    expect(after.state).not.toBe('needs')
    expect(after.reply ?? '').not.toContain('A hinged lid or a loose one?')
    await takeRefusedNote(lid)
  }, 90_000)

  it('the session\'s merge call joins his new message to the thread it belongs to', async () => {
    const asRead = await typeIntoChat(GATE_ASK)
    const gate = filedUnder(asRead)
    expect(gate).not.toBe(fence)
    await turn(asRead, `${GATE_REPLY}\n\n<walnut-card thread="${gate}" state="answered" summary="The gate swings inward."/>`)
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
    await turn(later, `On Tuesday.\n\n<walnut-card thread="${gate}" state="answered" summary="The gate is hung on Tuesday."/>`)
    await vi.waitFor(async () => {
      expect(await threadOf(fence)).toMatchObject({ state: 'answered', reply: 'The gate is hung on Tuesday.' })
    }, { timeout: 20_000, interval: 300 })
    // The merged thread is its closed record now (thread-merged-record.ts), with no message.
    expect((await threads()).find((t) => t.id === gate)).toMatchObject({ messages: [], mergedInto: { id: fence } })
    const got = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${gate}`)).json()) as { thread: OrgThread }
    expect(got.thread.id).toBe(fence)
  }, 60_000)

  // 2026-11-29, real use: a turn closed one thread with a thread_update call and wrote a card line
  // for another, and he asked why two ways. A done line that quotes him closes the thread itself.
  it('a close he asked for is the line itself: done with his words closes it, words he never wrote close nothing', async () => {
    const first = await typeIntoChat('Which hinge for the gate latch?')
    const latch = filedUnder(first)
    await turn(first, `A T-hinge.\n\n<walnut-card thread="${latch}" state="answered" title="Gate latch hinge" summary="A T-hinge carries it."/>`)
    await vi.waitFor(async () => { expect(await threadOf(latch)).toMatchObject({ state: 'answered', title: 'Gate latch hinge' }) }, { timeout: 20_000, interval: 300 })
    const one = async (id: string) => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`)).json()) as { thread: OrgThread }).thread

    // Words he never wrote: the store refuses the close, and the thread stays open.
    const second = await typeIntoChat('And is that hinge rust proof?')
    const rust = filedUnder(second)
    const RUST_REPLY = 'It is galvanised.'
    await turn(second, `${RUST_REPLY}\n\n<walnut-card thread="${latch}" state="done" words="please close the latch thread now"/>${rust === latch ? '' : `\n<walnut-card thread="${rust}" state="answered" title="Rust proof hinge" summary="Galvanised."/>`}`)
    await vi.waitFor(async () => { expect((await one(rust)).messages.at(-1)?.answer?.text).toBe(RUST_REPLY) }, { timeout: 20_000, interval: 300 })
    await new Promise((r) => setTimeout(r, 1500))
    expect((await one(latch)).closed).toBeUndefined()

    // His own words, quoted on the line: closed, with the line's summary on the closed card.
    const HIS = 'Good, the latch is all done, close it.'
    // Typed on the latch's card: a chat message right after his last one no longer joins it by its timing.
    const third = await typeIntoChat(HIS, latch)
    await turn(third, `Closed.\n\n<walnut-card thread="${latch}" state="done" words="${HIS}" summary="A galvanised T-hinge; closed as he asked."/>`)
    await vi.waitFor(async () => {
      const t = await one(latch)
      expect(t.id).toBe(latch)
      expect(t.closed).toBeDefined()
      expect(t.reply).toBe('A galvanised T-hinge; closed as he asked.')
    }, { timeout: 20_000, interval: 300 })
    expect((await webRows()).map((r) => r.text).join('\n')).not.toContain('walnut-card')
  }, 90_000)

  // A quiet turn (Walnut's own upkeep, sessions/quiet-turn.ts) runs no turn-end hook, so its words
  // are no reply to him and their card lines are never written (session-hooks/derive/session.ts).
  it('a quiet turn\'s card line writes nothing; the same turn end once it is not quiet does', async () => {
    const asRead = await typeIntoChat('Where should the compost bin stand?')
    const bin = filedUnder(asRead)
    const line = `<walnut-card thread="${bin}" state="answered" title="Compost bin place" summary="By the hedge."/>`
    beginQuietTurn(LEAD_SID, 'idle-compact', 'idle-compaction')
    try {
      await turn(asRead, `By the hedge.\n\n${line}`)
      await new Promise((r) => setTimeout(r, 1500))
      expect(await threadOf(bin)).toMatchObject({ state: 'new' })
      expect((await threadOf(bin)).titled).toBeFalsy()
    } finally {
      endQuietTurn(LEAD_SID, 'test')
    }
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: `By the hedge.\n\n${line}`, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
    await vi.waitFor(async () => { expect(await threadOf(bin)).toMatchObject({ title: 'Compost bin place', titled: true, state: 'answered' }) }, { timeout: 20_000, interval: 300 })
  }, 40_000)

  it('switch off: the hint asks for no line, a line a session still writes changes no thread, and it stays hidden', async () => {
    await setTag(false)
    const asRead = await typeIntoChat(SHED_ASK)
    const shed = filedUnder(asRead)
    expect(asRead).not.toContain('walnut-card')
    const before = await threadOf(shed)
    await turn(asRead, `${SHED_REPLY}\n\n<walnut-card thread="${shed}" state="done" title="Shed colour" summary="Green."/>`)
    // The turn's end was read (its reply is under his message), so the line had its chance.
    await vi.waitFor(async () => { expect((await threadOf(shed)).messages[0].answer?.text).toBe(SHED_REPLY) }, { timeout: 20_000, interval: 300 })
    await new Promise((r) => setTimeout(r, 1500))
    const after = await threadOf(shed)
    expect(after.title).toBe(before.title)
    expect(after.titled).toBeFalsy()
    expect(after.closed).toBeUndefined()
    expect(after.reply).not.toBe('Green.')
    for (const rows of [await webRows(), await phoneRows()]) {
      expect(rows.find((r) => r.role === 'assistant' && r.text.includes('Green'))?.text).toBe(SHED_REPLY)
      expect(rows.map((r) => r.text).join('\n')).not.toContain('walnut-card')
    }
  }, 40_000)
})
