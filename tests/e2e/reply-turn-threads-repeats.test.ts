/**
 * Every card line Walnut accepted in a turn is listed on that turn's shown reply row (experiment
 * reply_turn_threads; src/core/org/turn-wrote.ts, reply-card.ts), whether or not the line changed
 * its thread, whichever attempt of the reply wrote it. The shapes a real session showed
 * (2026-12-10), with the reply as the card (threads_reply_is_card, threads_card_stream on):
 *
 *   1. a reply with lines for two threads, sent back for its language by a Stop hook after its lines
 *      were taken, then written again with the same two lines: the rewrite's row lists both, when the
 *      lines change their threads and when they repeat what the threads hold;
 *   2. a later turn whose line for a thread repeats what is stored (same state and latest): its reply
 *      lists that thread;
 *   3. a reply with a line for the thread his message just opened and one for an existing thread
 *      (its line repeating what is stored): both;
 *   4. a line Walnut refused and told the session about (a thread that does not exist) is listed on no row;
 *   5. a line for an existing thread that waits on his decision: written and listed as any other;
 *   6. a write that throws part way (the reply's part answers could not be filed): its written lines are
 *      listed all the same, and a line whose words the store refused is not.
 *
 * A card line's merge= merges nothing since 2026-12-19 (merges are calls), so no case lists one.
 * Each time no other row of the turn lists them, nor the next turn's reply. The rows are read
 * through the history route the page reads. Only the Claude CLI is mocked (no CLI runs), and the
 * local daemon's file reader is served from the test's own Claude home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { choiceOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-repeats'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Case 6: the part answers' filing throws while `fail` is set, and runs as it is otherwise.
const partAnswers = vi.hoisted(() => ({ fail: false }))
vi.mock('../../src/core/org/reply-part-answers.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/reply-part-answers.js')>()
  return { ...real, filePartAnswers: (async (...args: Parameters<typeof real.filePartAnswers>) => {
    if (partAnswers.fail) throw new Error('the part answers could not be filed')
    return real.filePartAnswers(...args)
  }) as typeof real.filePartAnswers }
})
// Case 6: the store refuses the write of the line for `thread` while it is set (as threads-store.ts
// writeOwnThreads refuses a line's write: status-thread-line.ts withStoreRefusals), the other lines written.
const storeRefuses = vi.hoisted(() => ({ thread: '' }))
vi.mock('../../src/core/sessions/status-threads.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/sessions/status-threads.js')>()
  type Args = Parameters<typeof real.applyThreadLines>
  return { ...real, applyThreadLines: (async (taskId: Args[0], report: Args[1], ...rest: [Args[2], Args[3], Args[4], Args[5], Args[6], Args[7], Args[8]]) => {
    const id = storeRefuses.thread
    if (!id || rest[1] !== 'reply card lines' || !report.threads?.some((l) => l.id === id)) return real.applyThreadLines(taskId, report, ...rest)
    const written = await real.applyThreadLines(taskId, { ...report, threads: report.threads.filter((l) => l.id !== id) }, ...rest)
    const out = rest[4]
    if (out) out.outcomes = [...(out.outcomes ?? []), { id, why: 'store_refused', news: true, store: { code: 'thread_refused', text: 'the store refused the write of this line' } }]
    return written
  }) as typeof real.applyThreadLines }
})

import { latestEnd } from '../../src/core/sessions/turn-ends.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { chat, peerNote, resultSaid, streams, threads, typeIntoChat, webRows, writeChat, type Row } from '../helpers/reply-turn-chat.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { patchThread } from '../../src/core/org/threads-store.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'
import { opensHisChat } from '../helpers/reply-card-flow.js'

const SID = '77777777-6666-4777-8888-aaaaaaaaaaaa'
chat.sid = SID

async function setFlags(): Promise<void> {
  const experimental = { reply_thread_line: true, reply_turn_threads: true, threads_reply_tag: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
  const put = await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(put.status).toBe(200)
}

/** A thread's words with its opening line and its own line, as a session writes them with the reply as the card. */
const part = (thread: string, words: string, latest: string) => `<walnut-card open="${thread}"/>\n${words}\n<walnut-card thread="${thread}" state="answered" latest="${latest}"/>`

/**
 * His words typed in the chat (Walnut holds them on a thread of their own while the turn runs), taken by
 * the CLI; the session opens a thread for them (thread_create from chat takes that thread). Answers it.
 */
async function hisMessage(text: string): Promise<string> {
  await writeChat([{ type: 'user', text: await typeIntoChat(text) }])
  // The CLI took his line and answers it: it leaves the queue before the turn's Stop hook runs.
  await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
  const held = (await threads()).find((t) => t.messages.some((m) => m.text.includes(text)))!.id
  const id = await opensHisChat(text.replace(/[,?].*$/, ''), {}, { base: chat.base, taskId: chat.leadId, sid: SID })
  expect(id, 'the open takes the thread his chat was held on').toBe(held)
  return held
}

/**
 * The turn's messages as the CLI writes and the runner streams them, then its end. `sentBack`: the
 * first message is sent back for its language by the Stop hook after Walnut's Stop check took its
 * lines (the CLI writes the note, isMeta), and the turn goes on with the second. Answers the ids.
 */
async function replies(messages: string[], opts: { sentBack?: true } = {}): Promise<string[]> {
  const ids: string[] = []
  for (const [i, text] of messages.entries()) {
    const [id] = await writeChat([{ type: 'assistant', text }])
    streams(text, id)
    ids.push(id!)
    if (opts.sentBack && i === 0) {
      const res = await fetch(`${chat.base}/api/v1/me/open?hook=stop&last_lines=${encodeURIComponent(text)}`, { headers: { 'x-walnut-caller-sid': SID } })
      expect(res.status).toBe(200)
      await writeChat([{ type: 'user', text: `Stop hook feedback:\n${replyLanguageStopReason('Talk to the user in English.')}`, meta: true }])
    }
  }
  resultSaid(messages.at(-1))
  return ids
}

/** The next turn (a peer's note and its reply), so the turn before it is settled and read as a whole turn. */
async function nextTurn(k: string): Promise<string> {
  const next = `The seed trays are watered, pass ${k}.`
  const [id] = await writeChat([{ type: 'user', text: peerNote(`Water the seed trays, pass ${k}.`) }, { type: 'assistant', text: next }])
  streams(next, id)
  resultSaid(next)
  await settleStatusQuestion(SID, 10_000)
  return next
}

/**
 * The turn's shown reply row lists exactly `expected` (beside its own thread), and no other row from
 * the turn's opening message (`opener`, its words) on lists any of them or `refusedToo`, the next turn's reply included.
 */
async function listedOnce(opener: string, ids: string[], expected: string[], next: string, refusedToo: string[] = []): Promise<void> {
  // The turn's lines are written after its end: wait for the reply row's end value.
  let rows: Row[] = []
  let reply: Row | undefined
  await vi.waitFor(async () => {
    rows = await webRows()
    reply = rows.filter((r) => ids.includes(r.msgId ?? '')).at(-1)
    const marks = JSON.stringify((await threads()).filter((t) => expected.includes(t.id)).map((t) => [t.id, t.turnWrites?.slice(-2)]))
    expect(reply?.wrote?.map((t) => t.id).sort(), `${marks} reply ${reply?.msgId}`).toEqual([...expected].sort())
  }, { timeout: 15_000, interval: 200 })
  const named = new Set([...expected, ...refusedToo])
  const opened = rows.findLastIndex((r) => r.role === 'user' && (r.text ?? '').includes(opener))
  expect(opened).toBeGreaterThanOrEqual(0)
  const others = rows.slice(opened).filter((r) => r !== reply && r.wrote?.some((t) => named.has(t.id)))
  expect(others.map((r: Row) => [r.msgId, r.wrote?.map((t) => t.id)])).toEqual([])
  expect(rows.find((r) => (r.text ?? '').includes(next))).toBeTruthy()
}

let shed = ''

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await setFlags()
  await vi.waitFor(() => { expect([threadsOnNow(), cardStreamNow()]).toEqual([true, true]) }, { timeout: 5000 })
  // An existing thread, answered by a turn of its own.
  shed = await hisMessage('the shed door sticks, can it be fixed?')
  await replies([part(shed, 'The hinges are planed and oiled; the door closes.', 'Hinges planed')])
  await vi.waitFor(async () => { expect((await threads()).find((t) => t.id === shed)?.state).toBe('answered') }, { timeout: 15_000, interval: 100 })
  await nextTurn('setup')
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('every card line a turn wrote is listed on its shown reply', () => {
  it('a reply sent back for its language after its lines were taken, written again with the same two lines: the rewrite lists both', async () => {
    const hose = await hisMessage('the hose leaks at the tap, what fixes it?')
    const lines = `${part(hose, 'A new washer in the tap fitting stops it.', 'New washer')}\n${part(shed, 'The shed door still closes after the rain.', 'Door still closes')}`
    // Pass 1: his new thread and a new latest for the old one; pass 2, a peer's turn: both lines repeat what is stored.
    for (const [k, opener] of ['the hose leaks', 'Check the tap and the door'].entries()) {
      if (k === 1) await writeChat([{ type: 'user', text: peerNote(`${opener} again.`) }])
      const ids = await replies([`Some words in another language, pass ${k}.\n${lines}`, `The words again, translated, pass ${k}.\n${lines}`], { sentBack: true })
      await vi.waitFor(async () => { expect((await threads()).find((t) => t.id === hose)?.state).toBe('answered') }, { timeout: 15_000, interval: 100 })
      const next = await nextTurn(`sent back ${k}`)
      const rows = await webRows()
      // The history keeps one row of the two attempts: the rewrite, with the words sent back beside it.
      expect(rows.filter((r) => ids.includes(r.msgId ?? '')).map((r) => r.msgId), `pass ${k}`).toEqual([ids[1]])
      await listedOnce(opener, ids, [hose, shed], next)
    }
  }, 60_000)

  it('a later turn whose line repeats what its thread holds: its reply lists that thread', async () => {
    const same = part(shed, 'The shed door still closes after the rain.', 'Door still closes')
    const before = (await threads()).find((t) => t.id === shed)!
    await writeChat([{ type: 'user', text: peerNote('Check the shed door after the storm.') }])
    const ids = await replies([`Checked it.\n${same}`])
    await settleStatusQuestion(SID, 10_000)
    const after = (await threads()).find((t) => t.id === shed)!
    expect([after.state, after.latest]).toEqual([before.state, before.latest])
    const next = await nextTurn('repeat')
    await listedOnce('after the storm', ids, [shed], next)
  }, 60_000)

  it('a reply with a line for the thread his message opened and one for an existing thread: both', async () => {
    const beds = await hisMessage('which bed gets the garlic this autumn?')
    const ids = await replies([`${part(beds, 'The far bed: it had beans this year.', 'Far bed')}\n${part(shed, 'The shed door still closes after the rain.', 'Door still closes')}`])
    await vi.waitFor(async () => { expect((await threads()).find((t) => t.id === beds)?.state).toBe('answered') }, { timeout: 15_000, interval: 100 })
    const next = await nextTurn('new and old')
    await listedOnce('garlic this autumn', ids, [beds, shed], next)
  }, 60_000)

  it('a line Walnut refused and told the session about is listed on no row', async () => {
    const gone = 'th-000000000000'
    await writeChat([{ type: 'user', text: peerNote('Note the tool shelf.') }])
    const ids = await replies([`${part(gone, 'The shelf holds the trowels.', 'Shelf')}\n${part(shed, 'The shed door still closes after the rain.', 'Door still closes')}`])
    await settleStatusQuestion(SID, 10_000)
    const next = await nextTurn('refused')
    await listedOnce('tool shelf', ids, [shed], next, [gone])
  }, 60_000)

  it('a line for an existing thread that waits on his decision is written and listed as any other', async () => {
    const gate = await hisMessage('which way should the garden gate swing?')
    await replies([part(gate, 'Either way fits the post.', 'Either way fits')])
    await vi.waitFor(async () => { expect((await threads()).find((t) => t.id === gate)?.state).toBe('answered') }, { timeout: 15_000, interval: 100 })
    const ended = latestEnd(SID, null) ?? 0
    await nextTurn('gate asked')
    // The question is put in the turn of the line below, so after the end of the turn before is known. That end is told a moment later, or was told with the one before it.
    await vi.waitFor(() => expect(latestEnd(SID, null) ?? 0).toBeGreaterThan(ended), { timeout: 3_000, interval: 20 }).catch(() => {})
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(latestEnd(SID, null) ?? 0))
    await patchThread(chat.leadId, gate, { state: 'needs', ask: 'Which way should the gate swing?', reply: 'Either way fits the post. Once you pick, I hang the gate that way.', options: choiceOptions('Inward', 'Outward'), user_kind: 'user_own', user_kind_why: 'he asked to pick the way his own gate swings' }, `task:${chat.leadId}`)
    await writeChat([{ type: 'user', text: peerNote('Look at the gate hinges.') }])
    const ids = await replies([`${part(gate, 'The gate swings inward now.', 'Swings inward')}\n${part(shed, 'The shed door still closes after the rain.', 'Door still closes')}`])
    await settleStatusQuestion(SID, 10_000)
    const next = await nextTurn('waits')
    await listedOnce('gate hinges', ids, [gate, shed], next)
    // The turn's lines are written after its end (listedOnce waited for them): the line is the card's
    // latest, and the decision he has not made still waits there, its question and choices whole.
    const card = (await threads()).find((t) => t.id === gate)!
    expect(card).toMatchObject({ state: 'needs', ask: 'Which way should the gate swing?', latest: 'Swings inward' })
    expect(card.options?.map((o) => o.label)).toEqual(['Inward', 'Outward'])
  }, 60_000)

  it('a write that throws part way still lists its written lines, and not one whose words the store refused', async () => {
    const pots = await hisMessage('how many clay pots are left in the shed?')
    await replies([part(pots, 'Twelve pots, stacked by the door.', 'Twelve pots')])
    await vi.waitFor(async () => { expect((await threads()).find((t) => t.id === pots)?.state).toBe('answered') }, { timeout: 15_000, interval: 100 })
    await nextTurn('pots')
    partAnswers.fail = true
    storeRefuses.thread = pots
    try {
      await writeChat([{ type: 'user', text: peerNote('Check the shed once more.') }])
      // The shed's line is written (new words); the pots' line carries new words the store refuses.
      const ids = await replies([`Checked again.\n${part(shed, 'The shed door was oiled once more.', 'Door oiled again')}\n${part(pots, 'Ten pots now, two cracked.', 'Ten pots')}`])
      await settleStatusQuestion(SID, 10_000)
      expect((await threads()).find((t) => t.id === pots)?.latest).not.toBe('Ten pots')
      const next = await nextTurn('thrown')
      await listedOnce('shed once more', ids, [shed], next, [pots])
    } finally {
      partAnswers.fail = false
      storeRefuses.thread = ''
    }
  }, 60_000)
})
