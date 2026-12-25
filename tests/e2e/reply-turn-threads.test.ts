/**
 * A reply linked to the threads its turn wrote, on a real server (experiment reply_turn_threads;
 * src/core/org/turn-wrote.ts, reply-thread-index.ts): a turn the user did not start (a peer's note)
 * writes one of his threads and answers in the chat; the answer's row carries `wrote`, the thread
 * line of each thread that turn wrote, on the web's history rows (the phone's history read serves none).
 * A thread op's mark is placed by the turn's own tool call of that op (turn-wrote.ts turnReplyRows):
 * each turn here writes the Bash row of its call before the op runs, and the call carries its id
 * (`x-walnut-op-id`, which the row shows as a re-run does), so every mark is placed by its own call
 * however close the turns are. reply-turn-threads-real-turn.test.ts covers the op rule without ids.
 *
 *   1. a peer note's turn calls thread_update (summary + answered): its reply is linked;
 *   2. a turn that wrote two threads (thread_update and thread_create): both, once each;
 *   3. a turn that wrote none, and a quiet write (add_tasks, a title): no link;
 *   4. a card line in the turn's last words, its end heard after his next message: the reply of
 *      that turn is linked, not the next one;
 *   5. a card line read at a real turn end (the runner's result on the bus), with the messages the
 *      turn streamed and with none (a stream read again, a settle no stream reached): linked, the
 *      change names the session, and the held rows' read carries the line;
 *      and a turn his message sent on one thread opened, whose card line answers another, ending on
 *      its reply or on a message of card lines alone (no row of its own): its reply keeps its own
 *      line and gains the other;
 *   6. a server restart between the op and the turn's end: still linked;
 *   7. a delta read: a reply whose call came in an earlier read, a write heard after the reply, a
 *      line that moves from a reply of a running turn to its last words, a turn of 1,000 rows;
 *   8. a turn Walnut's Stop check sent back (a note, then his line alone, two rounds, the same thread
 *      again, words with it): every line under the turn's reply once, none under the next turn's;
 *   9. the switch off: nothing linked, no change names a session, no delta carries held lines,
 *      and a write then leaves no mark.
 * Only the Claude CLI is mocked (no CLI runs), and the local daemon's file reader is served from the
 * test's own Claude home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { getTask } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { chat, deltaRows, folded, peerNote, phoneRows, resultSaid, streams, threads, typeIntoChat, webRows, writeChat, type Row } from '../helpers/reply-turn-chat.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { _resetReplyThreadIndexForTesting } from '../../src/core/org/reply-thread-index.js'
import type { Task } from '../../src/core/types.js'
import { cardOf } from '../helpers/reply-card-flow.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const SID = '77777777-6666-4777-8888-999999999999'
chat.sid = SID
let base = ''
let leadId = ''

async function setFlags(turnThreads: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { reply_thread_line: true, reply_turn_threads: turnThreads, threads_reply_tag: true, threads_kept_by_walnut: true } }) })
  expect(put.status).toBe(200)
}

async function boot(): Promise<void> {
  const server = await startServer({ port: 0, dev: true })
  base = chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

let calls = 0
/** One op call's id (lib/op-call-id.ts shape) and the op id its write carries. */
const newCall = () => `oc-garden${String(++calls).padStart(8, '0')}`
const opIdOf = (call: string | undefined, seq = 0): Record<string, string> => (call ? { 'x-walnut-op-id': `${call}-0a1b2c3d-${seq}` } : {})

/** thread_update as the node's session calls it (`call`: the call's id). */
async function update(id: string, body: unknown, call?: string): Promise<void> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID, ...opIdOf(call) }, body: JSON.stringify(body) })
  expect(res.status, await res.clone().text()).toBe(200)
}

/** thread_create as the node's session calls it. */
async function create(title: string, text: string, call: string, seq = 0): Promise<string> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID, ...opIdOf(call, seq) }, body: JSON.stringify({ title, text, from: 'task', state: 'answered', reply: text }) })
  expect(res.status, await res.clone().text()).toBe(201)
  return ((await res.json()) as { thread: { id: string } }).thread.id
}

const rowOf = (rows: Row[], text: string) => rows.find((r) => (r.text ?? '').includes(text))
/** The session's Bash call of a thread op, in its turn, showing the call's id. */
const call = (op: string, id: string) => ({ type: 'assistant' as const, text: '', op, call: id })
const wroteOf = (rows: Row[], text: string) => rowOf(rows, text)?.wrote?.map((t) => t.id)

let tomatoes = ''
let compost = ''
let shed = ''

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  await boot()
  leadId = chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await setFlags(true)
  // Two of his requests, typed in the chat: Walnut files each as a thread.
  await writeChat([{ type: 'user', text: await typeIntoChat('when should the tomatoes go out?') }, { type: 'assistant', text: 'I will ask the weather task.' }])
  await writeChat([{ type: 'user', text: await typeIntoChat('is the compost ready to use?') }, { type: 'assistant', text: 'Checking the compost log.' }])
  await writeChat([{ type: 'user', text: await typeIntoChat('the shed door sticks, can it be fixed?') }, { type: 'assistant', text: 'I will look at the hinges.' }])
  const list = await threads()
  shed = list.find((t) => t.messages.some((m) => m.text.includes('shed door')))!.id
  tomatoes = list.find((t) => t.messages.some((m) => m.text.includes('tomatoes')))!.id
  compost = list.find((t) => t.messages.some((m) => m.text.includes('compost')))!.id
  expect(tomatoes).not.toBe(compost)
})

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply linked to the threads its turn wrote', () => {
  it('a peer note\'s turn that answers a thread with thread_update: its reply carries that thread', async () => {
    const c = newCall()
    await writeChat([{ type: 'user', text: peerNote('Frost is over after next Tuesday.') }, call('thread_update', c)])
    await update(tomatoes, { reply: 'Plant the tomatoes out after next Tuesday.', state: 'answered' }, c)
    await writeChat([{ type: 'assistant', text: 'Working on the weather answer.' }, { type: 'assistant', text: 'The tomatoes can go out after Tuesday.' }])
    const rows = await webRows()
    expect(wroteOf(rows, 'can go out after Tuesday')).toEqual([tomatoes])
    expect(rowOf(rows, 'can go out after Tuesday')?.wrote?.[0]).toMatchObject({ id: tomatoes, title: expect.any(String) })
    // Only the turn's last words, and nothing filed: the peer's row and the earlier rows carry nothing.
    expect(rowOf(rows, 'Working on the weather answer')?.wrote).toBeUndefined()
    expect(rowOf(rows, 'I will ask the weather task')?.wrote).toBeUndefined()
    expect(rowOf(rows, 'can go out after Tuesday')?.thread).toBeUndefined()
    // The phone's history read does none of this work: no row carries `wrote` there.
    expect((await phoneRows()).some((r) => r.wrote)).toBe(false)
    // Linked, not filed: his message there still has no answer from this row, and the thread is still answered.
    const t = (await threads()).find((x) => x.id === tomatoes)!
    expect(t.state).toBe('answered')
    expect(t.turnWrites?.map((w) => w.sid)).toEqual([SID])
  })

  it('a turn that wrote two threads shows both, once each', async () => {
    const [c1, c2, c3] = [newCall(), newCall(), newCall()]
    await writeChat([{ type: 'user', text: peerNote('The compost reads 60 degrees, and the hose leaks.') }, call('thread_update', c1), call('thread_update', c2), call('thread_create', c3)])
    await update(compost, { reply: 'The compost needs two more weeks.', state: 'answered' }, c1)
    await update(compost, { reply: 'The compost needs two more weeks, then sieve it.' }, c2)
    const hose = await create('Leaking hose', 'The garden hose leaks at the tap; a new washer fixes it.', c3)
    await writeChat([{ type: 'assistant', text: 'Compost in two weeks; the hose needs a washer.' }])
    const rows = await webRows()
    expect(wroteOf(rows, 'the hose needs a washer')?.sort()).toEqual([compost, hose].sort())
  })

  it('a turn that wrote nothing, or only a quiet change, shows no line', async () => {
    await writeChat([{ type: 'user', text: peerNote('Just checking in.') }, { type: 'assistant', text: 'Nothing new today.' }])
    await writeChat([{ type: 'user', text: peerNote('Here is the seed task.') }])
    await update(tomatoes, { add_tasks: [leadId] })
    await update(tomatoes, { title: 'Tomatoes out' })
    await writeChat([{ type: 'assistant', text: 'Noted the seed task.' }])
    const rows = await webRows()
    expect(rowOf(rows, 'Nothing new today')?.wrote).toBeUndefined()
    expect(rowOf(rows, 'Noted the seed task')?.wrote).toBeUndefined()
    // The earlier link holds, under the thread's new title.
    expect(rowOf(rows, 'can go out after Tuesday')?.wrote?.[0]).toMatchObject({ id: tomatoes, title: 'Tomatoes out' })
  })

  it('a card line in the turn\'s last words, its end heard after his next message: that turn\'s reply is linked', async () => {
    await writeChat([{ type: 'user', text: peerNote('The hinge task finished.') }])
    const reply = `The shed door is fixed with new hinges.\n<walnut-card thread="${shed}" state="answered" summary="New hinges are on."/>`
    const replyIds = await writeChat([{ type: 'assistant', text: reply }])
    const endedAt = new Date().toISOString()
    await new Promise((r) => setTimeout(r, 5))
    await writeChat([{ type: 'user', text: peerNote('Another note.') }, { type: 'assistant', text: 'Got the other note.' }])
    // The turn's end names the messages it streamed (session-hooks builtins): the mark names its reply row.
    const out = await applyReplyCards({ task: await getTask(leadId) as Task, sessionId: SID, reply, replyIds, endedAt })
    expect(out.applied, JSON.stringify(out.refused)).toContain(shed)
    const rows = await webRows()
    expect(wroteOf(rows, 'fixed with new hinges')).toEqual([shed])
    expect(rowOf(rows, 'Got the other note')?.wrote).toBeUndefined()
  })

  it('a card line read at a real turn end, with or without the messages it streamed: its reply carries the thread, live and after a fresh read', async () => {
    // The turn ends as the runner says it (its result on the bus): the turn-end hook reads the line and writes the thread.
    const endsWith = async (note: string, words: string, latest: string, streamed: boolean): Promise<Array<{ wroteBy?: string }>> => {
      await writeChat([{ type: 'user', text: peerNote(note) }])
      const reply = `${words}\n<walnut-card thread="${shed}" state="answered" latest="${latest}"/>`
      const [msgId] = await writeChat([{ type: 'assistant', text: reply }])
      const heard: Array<{ taskId?: string; wroteBy?: string }> = []
      bus.subscribe('test-card-end', (e) => { if (e.name === EventNames.ORG_THREADS_CHANGED) heard.push(e.data as { taskId?: string; wroteBy?: string }) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
      try {
        // A stream read again after a reconnect, or a settle no stream reached: the end knows no message of the turn.
        if (streamed) streams(reply, msgId)
        resultSaid(reply)
        const deadline = Date.now() + 15_000
        while (Date.now() < deadline && (await threads()).find((t) => t.id === shed)?.latest !== latest) await new Promise((r) => setTimeout(r, 100))
        expect((await threads()).find((t) => t.id === shed)).toMatchObject({ latest, state: 'answered' })
        return heard.filter((d) => d.taskId === leadId)
      } finally {
        bus.unsubscribe('test-card-end')
      }
    }
    for (const streamed of [true, false]) {
      const words = streamed ? 'The shed door swings freely now.' : 'The shed door is oiled and quiet.'
      const heard = await endsWith(streamed ? 'The door was planed.' : 'The hinges were oiled.', words, streamed ? 'Planed, it swings freely.' : 'Oiled, it is quiet now.', streamed)
      // Live: the change names the session, so its open chat reads its rows again.
      expect(heard.some((d) => d.wroteBy === SID), `streamed: ${streamed}`).toBe(true)
      const rows = await webRows()
      expect(wroteOf(rows, words), `streamed: ${streamed}`).toEqual([shed])
      // The held rows' read that change causes gives the reply its line too.
      const before = rows.slice(0, rows.findIndex((r) => (r.text ?? '').includes(words)) + 1)
      const late = await deltaRows(before, { lines: true })
      const replyId = rowOf(rows, words)?.msgId
      expect(late.rowLines?.find((l) => l.msgId === replyId)?.wrote?.map((t) => t.id), `streamed: ${streamed}`).toEqual([shed])
    }
  })

  it('his message sent on one thread, a streamed reply whose card line answers another: the reply keeps its own line and carries the other, live and after a fresh read', async () => {
    // The shape a real session showed: the turn opens on his message sent on a thread (its card), so
    // the reply carries that thread's own line; the reply streams under the message id its transcript
    // row keeps (the API's message.id rides both: providers/claude-code-session.ts message_start,
    // history-parse.ts msgId); and a card line answers ANOTHER thread. `cardAlone`: the turn ends on a
    // message of card lines alone (what a session writes when Walnut sent a missing line back), which
    // the history folds into the reply before it, so the last message streamed has no row of its own.
    const endsOn = async (cardAlone: boolean, words: string, latest: string): Promise<void> => {
      await writeChat([{ type: 'user', text: await typeIntoChat(cardAlone ? 'and the tomato stakes, how tall?' : 'and when do the tomatoes need staking?', tomatoes) }])
      const line = `<walnut-card thread="${shed}" state="answered" latest="${latest}"/>`
      const messages = cardAlone ? [words, `${line}\n<walnut-card thread="${tomatoes}" state="answered"/>`] : [`${words}\n${line}`]
      const ids = await writeChat(messages.map((text) => ({ type: 'assistant' as const, text })))
      const heard: Array<{ taskId?: string; wroteBy?: string }> = []
      bus.subscribe('test-card-other', (e) => { if (e.name === EventNames.ORG_THREADS_CHANGED) heard.push(e.data as { taskId?: string; wroteBy?: string }) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
      try {
        messages.forEach((delta, i) => streams(delta, ids[i]))
        resultSaid(messages.at(-1))
        const deadline = Date.now() + 15_000
        while (Date.now() < deadline && (await threads()).find((t) => t.id === shed)?.latest !== latest) await new Promise((r) => setTimeout(r, 100))
        expect((await threads()).find((t) => t.id === shed)).toMatchObject({ latest, state: 'answered' })
        // Live: the change names the session, so its open chat reads its rows again.
        expect(heard.some((d) => d.taskId === leadId && d.wroteBy === SID), `cardAlone: ${cardAlone}`).toBe(true)
      } finally {
        bus.unsubscribe('test-card-other')
      }
      const marks = (await threads()).find((t) => t.id === shed)!.turnWrites ?? []
      const rows = await webRows()
      const row = rowOf(rows, words)
      // The mark names the reply's own row, the first message: the history keeps no row of a second one.
      expect(row?.msgId).toBe(ids[0])
      if (cardAlone) expect(rows.some((r) => r.msgId === ids[1])).toBe(false)
      // Its own line (the thread his message was sent on), and the other thread its card line wrote.
      expect(row?.thread?.id, `cardAlone: ${cardAlone}`).toBe(tomatoes)
      expect(wroteOf(rows, words), `cardAlone: ${cardAlone} ${JSON.stringify(marks)}`).toEqual([shed])
      expect(marks.at(-1)?.row, `cardAlone: ${cardAlone}`).toBe(ids[0])
      // The held rows' read the change causes gives the reply its lines too.
      const before = rows.slice(0, rows.findIndex((r) => (r.text ?? '').includes(words)) + 1)
      const late = await deltaRows(before, { lines: true })
      const held = late.rowLines?.find((l) => l.msgId === ids[0] && !l.tools)
      expect(held?.thread?.id, `cardAlone: ${cardAlone}`).toBe(tomatoes)
      expect(held?.wrote?.map((t) => t.id), `cardAlone: ${cardAlone}`).toEqual([shed])
    }
    await endsOn(false, 'Stake the tomatoes a week after planting; the shed door is planed too.', 'Planed and oiled, it closes.')
    await endsOn(true, 'Stakes of a metre and a half; the shed door got a new latch.', 'A new latch holds it shut.')
  })

  it('a server restart between the op and the turn\'s end: the reply is still linked', async () => {
    const c = newCall()
    await writeChat([{ type: 'user', text: peerNote('The beans flowered.') }, call('thread_update', c)])
    await update(tomatoes, { reply: 'Tomatoes out after Tuesday; the beans flowered too.' }, c)
    await stopServer()
    _resetReplyThreadIndexForTesting()
    await boot()
    await writeChat([{ type: 'assistant', text: 'Beans are flowering.' }])
    expect(wroteOf(await webRows(), 'Beans are flowering')).toEqual([tomatoes])
  })

  it('a delta read: the reply whose call row came in an earlier read gets its lines, and a write heard after it reaches the held row', async () => {
    const held = (await deltaRows()).messages
    const c = newCall()
    await writeChat([{ type: 'user', text: peerNote('The pond pump hums.') }, call('thread_update', c)])
    // The client reads mid-turn: it now holds the call row, the reply is not written yet.
    const mid = await deltaRows(held)
    expect(mid.delta).toBe(true)
    expect(mid.messages.length).toBeGreaterThan(0)
    const holding = [...held, ...mid.messages]
    const heard: Array<{ taskId?: string; wroteBy?: string }> = []
    bus.subscribe('test-wrote-by', (e) => { if (e.name === EventNames.ORG_THREADS_CHANGED) heard.push(e.data as { wroteBy?: string }) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
    try {
      await update(compost, { reply: 'The compost is ready; the pump needs a clean filter.' }, c)
      // The change names the session whose turn marked it, so its open chat reads again.
      expect(heard.some((d) => d.taskId === leadId && d.wroteBy === SID)).toBe(true)
      await writeChat([{ type: 'assistant', text: 'Pump filter to clean; compost ready.' }])
      const end = await deltaRows(holding)
      expect(end.delta).toBe(true)
      expect(wroteOf(end.messages, 'Pump filter to clean')).toEqual([compost])
      // A write of the same call heard after the reply came: the read it causes carries the held row's lines.
      const pond = await create('Pond pump', 'The pond pump filter is cleaned and it runs quiet.', c, 1)
      // An empty delta that does not ask answers at once, as it always did: no lines.
      const plain = await deltaRows([...holding, ...end.messages])
      expect(plain.messages).toEqual([])
      expect(plain.rowLines).toBeUndefined()
      expect(plain.rowLinesFrom).toBeUndefined()
      const late = await deltaRows([...holding, ...end.messages], { lines: true })
      expect(late.messages).toEqual([])
      const replyId = rowOf(end.messages, 'Pump filter to clean')?.msgId
      expect(replyId).toBeTruthy()
      const line = late.rowLines?.find((l) => l.msgId === replyId)
      expect(line?.wrote?.map((t) => t.id).sort()).toEqual([compost, pond].sort())
      // A full read places the same lines on the same row, once each.
      expect(wroteOf(await webRows(), 'Pump filter to clean')?.sort()).toEqual([compost, pond].sort())
    } finally {
      bus.unsubscribe('test-wrote-by')
    }
  })

  it('a line placed on a reply of a turn still running moves to its last words: the delta at its end clears the held row', async () => {
    const c = newCall()
    await writeChat([{ type: 'user', text: peerNote('The beds need mulch.') }, call('thread_update', c)])
    await update(tomatoes, { reply: 'Tomatoes out after Tuesday, into mulched beds.' }, c)
    await writeChat([{ type: 'assistant', text: 'Mulching the beds now.' }])
    // Read mid-turn (the read the write causes): the turn's words so far carry its line.
    const held = (await deltaRows()).messages
    expect(wroteOf(held, 'Mulching the beds now')).toEqual([tomatoes])
    await writeChat([{ type: 'assistant', text: 'The beds are mulched and the tomatoes can go in.' }])
    const end = await deltaRows(held)
    expect(end.delta).toBe(true)
    const shown = folded(held, end)
    expect(wroteOf(shown, 'beds are mulched')).toEqual([tomatoes])
    // Once: the interim reply no longer draws it.
    expect(wroteOf(shown, 'Mulching the beds now')).toBeUndefined()
    expect(shown.filter((r) => r.wrote?.some((t) => t.id === tomatoes) && (r.text ?? '').includes('beds'))).toHaveLength(1)
  })

  it('a turn of 1,000 rows whose write is in its first rows: its reply gets the line with no reload', async () => {
    const c = newCall()
    await writeChat([{ type: 'user', text: peerNote('Walk every bed and note the weeds.') }, call('thread_update', c)])
    await update(compost, { reply: 'The compost goes on the weeded beds first.' }, c)
    const held = (await deltaRows()).messages
    await writeChat(Array.from({ length: 1_000 }, (_, i) => ({ type: 'assistant' as const, text: `Bed ${i} walked.` })))
    // The client reads mid-turn, then the turn ends.
    const mid = await deltaRows(held)
    expect(mid.messages.length).toBe(1_000)
    const holding = folded(held, mid)
    await writeChat([{ type: 'assistant', text: 'All beds walked; the weeds are noted.' }])
    const end = await deltaRows(holding)
    expect(wroteOf(end.messages, 'All beds walked')).toEqual([compost])
    const shown = folded(holding, end)
    expect(shown.filter((r) => r.wrote?.some((t) => t.id === compost) && /Bed \d+ walked|All beds walked/.test(r.text ?? ''))).toHaveLength(1)
  })

  it('a turn the Stop check sent back: every line of its messages sits under its reply once, none under the next turn\'s', async () => {
    // The shape a real session showed (Claude Code 2.1.322): his message opens a thread, the reply answers
    // another thread's line and gives none for his, Walnut's Stop check sends it back (the CLI writes its
    // note, isMeta), the turn goes on with his thread's line; an ordinary turn follows. `after`: what the
    // turn writes after the note (`+`: another Stop hook's note); `onLast`: its reply row is its last message's.
    const line = (thread: string, latest: string) => `<walnut-card thread="${thread}" state="answered" latest="${latest}"/>`
    const variants: Array<{ name: string; after: (a: string) => string[]; onLast?: true; shedSays?: string }> = [
      { name: 'his line alone', after: (a) => [line(a, 'A diverter fixes it.')] },
      { name: 'two Stop rounds', after: (a) => [line(a, 'A diverter fixes it.'), '+', line(a, 'A diverter fixes it, fitted today.')] },
      { name: 'the same thread again', after: (a) => [`${line(a, 'A diverter fixes it.')}\n${line(shed, 'The latch is oiled and tight.')}`], shedSays: 'The latch is oiled and tight.' },
      { name: 'words with it', after: (a) => [`The diverter is fitted.\n${line(a, 'A diverter fixes it.')}`], onLast: true },
    ]
    for (const [k, v] of variants.entries()) {
      await writeChat([{ type: 'user', text: await typeIntoChat(`rain barrel ${k} overflows, what now?`) }])
      // The CLI took his line and answers it: it leaves the queue before the Stop hook runs.
      await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
      // The session opens a thread for his chat message in that turn, as it does now.
      const barrel = await cardOf({ message: `rain barrel ${k} overflows, what now?` } as never, { base, taskId: leadId, sid: SID })
      const summary = v.shedSays ?? `The door latch is oiled, pass ${k}.`
      const m1 = `Fit diverter ${k} on the downpipe.\n${line(shed, `The door latch is oiled, pass ${k}.`)}`
      const ids = await writeChat([{ type: 'assistant', text: m1 }])
      streams(m1, ids[0])
      const res = await fetch(`${base}/api/v1/me/open?hook=stop&last_lines=${encodeURIComponent(m1)}`, { headers: { 'x-walnut-caller-sid': SID } })
      const stop = ((await res.json()) as { stop: { reason?: string; threads?: string[] } | null }).stop
      expect(stop?.threads, `${v.name}: ${JSON.stringify(stop)}`).toContain(barrel)
      await writeChat([{ type: 'user', text: `Stop hook feedback:\n${stop!.reason}`, meta: true }])
      for (const text of v.after(barrel)) {
        if (text === '+') { await writeChat([{ type: 'user', text: 'Stop hook feedback:\nThe garden check asks for the line again.', meta: true }]); continue }
        const [id] = await writeChat([{ type: 'assistant', text }])
        streams(text, id)
        ids.push(id!)
      }
      resultSaid(v.after(barrel).at(-1))
      await vi.waitFor(async () => {
        const now = await threads()
        expect([now.find((t) => t.id === barrel)?.state, now.find((t) => t.id === shed)?.latest], v.name).toEqual(['answered', summary])
      }, { timeout: 15_000, interval: 100 })
      const next = `The seed trays are watered, pass ${k}.`
      const [id3] = await writeChat([{ type: 'user', text: peerNote(`Water the seed trays, pass ${k}.`) }, { type: 'assistant', text: next }])
      streams(next, id3)
      resultSaid(next)
      await settleStatusQuestion(SID, 10_000)
      const rows = await webRows()
      // The rows the history keeps of the turn (a message of lines alone has none), the reply the last of them.
      expect(rows.filter((r) => ids.includes(r.msgId ?? '')).map((r) => r.msgId), v.name).toEqual(v.onLast ? ids : [ids[0]])
      const reply = rows.find((r) => r.msgId === ids[v.onLast ? ids.length - 1 : 0])!
      const marks = JSON.stringify((await threads()).filter((t) => t.id === shed || t.id === barrel).map((t) => t.turnWrites?.at(-1)))
      expect(reply.wrote?.map((t) => t.id).sort(), `${v.name}: ${marks}`).toEqual([barrel, shed].sort())
      // Once: no other row of the turn, and nothing of it under the next turn's reply.
      expect(rows.filter((r) => r !== reply && r.wrote?.some((t) => t.id === shed || t.id === barrel) && rows.indexOf(r) > rows.indexOf(reply)), v.name).toEqual([])
      expect(wroteOf(rows, next), v.name).toBeUndefined()
    }
  })

  it('the switch off: nothing is linked, and a write then leaves no mark', async () => {
    await setFlags(false)
    for (const r of await webRows()) expect(r.wrote).toBeUndefined()
    const before = (await threads()).find((t) => t.id === compost)!.turnWrites?.length ?? 0
    const c = newCall()
    const heard: Array<{ wroteBy?: string }> = []
    bus.subscribe('test-wrote-by-off', (e) => { if (e.name === EventNames.ORG_THREADS_CHANGED) heard.push(e.data as { wroteBy?: string }) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
    try {
      await writeChat([{ type: 'user', text: peerNote('Rain tomorrow.') }, call('thread_update', c)])
      const held = (await deltaRows()).messages
      await update(compost, { reply: 'Ready in ten days; cover it before the rain.' }, c)
      // No change names a session, and no delta carries held rows' lines, asked for or not.
      expect(heard.length).toBeGreaterThan(0)
      expect(heard.some((d) => 'wroteBy' in d)).toBe(false)
      await writeChat([{ type: 'assistant', text: 'Covering the compost.' }])
      for (const d of [await deltaRows(held), await deltaRows(held, { lines: true })]) {
        expect(d.delta).toBe(true)
        expect(d.rowLines).toBeUndefined()
        expect(d.rowLinesFrom).toBeUndefined()
        for (const r of d.messages) expect(r.wrote).toBeUndefined()
      }
    } finally {
      bus.unsubscribe('test-wrote-by-off')
    }
    expect((await threads()).find((t) => t.id === compost)!.turnWrites?.length ?? 0).toBe(before)
    await setFlags(true)
    expect(rowOf(await webRows(), 'Covering the compost')?.wrote).toBeUndefined()
  })
})
