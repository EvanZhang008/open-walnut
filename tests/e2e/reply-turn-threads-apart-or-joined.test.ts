/**
 * How many thread lines a reply draws follows only the lines the session wrote, whatever
 * threads_followup_joins says (experiment reply_turn_threads; src/core/org/turn-wrote.ts: a merged
 * thread is listed as the thread it went into, a thread once per row). Found 2026-12-12 on two real
 * sessions walking the same eight reply shapes: on a build before the switch existed three replies
 * drew a line for the thread Walnut opened for his first message, and on a later build with the
 * switch on they did not. Each session's lines, read back from its history, explained it: the first
 * kept that thread apart (a title line, then apart= once the Stop check asked to place it), so every
 * later reply also wrote a line for it, where his next messages went; the second merged it into the
 * subject thread in the same reply, so his next messages went to that thread and its line was the
 * only one left to draw. The shapes, as the sessions wrote them (invented garden words):
 *
 *   RL-1  his message opens H: lines for TA and TB (opening, words, answered with latest), then
 *         apart:  H answered with a title, and in the turn's second message H with title and apart
 *         joined: his message put on TA by the session's thread_create {from: "chat", into: TA}
 *                 (merges are calls since 2026-12-18: a card line's merge= merges nothing)
 *   RL-5  his message on H (apart) or TA (joined): TA opening, words, answered with latest, then
 *         apart:  a wordless answered line for H
 *   RL-7  his message on H (apart) or TA (joined): the session merges TA into TK, a thread of a task
 *         below, by its thread_update merge_into (a merge leaves no turn mark: turn-wrote.ts), then
 *         apart:  H's opening, words, H answered
 *         joined: words alone, on his message's thread
 *
 * After RL-7 the three replies list (TK is where TA went):
 *         apart:  RL-1 TK, TB, H   RL-5 TK, H   RL-7 H
 *         joined: RL-1 TK, TB      RL-5 TK      RL-7 TK
 * the same with the switch off and on. The ends run through the turn-end hook on a real server, the
 * rows are read through the history route the page reads. Only the Claude CLI is mocked and the
 * local daemon's file reader is served from the test's own Claude home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-apart-or-joined'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { fileThreadMessage } from '../../src/core/org/threads-store.js'
import { chat, mergeThread, peerNote, resultSaid, streams, threads, typeIntoChat, webRows, writeChat } from '../helpers/reply-turn-chat.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { followUpJoinsNow } from '../../src/core/org/thread-layers-switch.js'

const SID = '77777777-6666-4777-8888-dddddddddddd'
chat.sid = SID

async function setFlags(joins: boolean): Promise<void> {
  const experimental = {
    reply_thread_line: true, reply_turn_threads: true, threads_reply_tag: true, threads_kept_by_walnut: true, threads_one_matter: true,
    threads_reply_is_card: true, threads_card_stream: true, threads_layers: true, threads_followup_joins: joins,
  }
  const put = await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect([replyIsCardNow(), cardStreamNow(), followUpJoinsNow()]).toEqual([true, true, joins]) }, { timeout: 5000 })
}

/** A thread's words with its opening line and its own line, as a session writes them with the reply as the card. */
const part = (thread: string, words: string, latest: string) => `<walnut-card open="${thread}"/>\n${words}\n<walnut-card thread="${thread}" state="answered" latest="${latest}"/>`

/** His words typed in the chat (on `on`'s card when given, else Walnut files them), taken by the CLI; answers the thread they are on. */
async function hisMessage(text: string, on?: string): Promise<string> {
  await writeChat([{ type: 'user', text: await typeIntoChat(text, on) }])
  await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
  return (await threads()).find((t) => !t.closed && t.messages.some((m) => m.text.includes(text)))!.id
}

/** The session puts his chat of this turn on open thread `into`: thread_create {from: "chat", into} (core/org/thread-explicit-open.ts attachChat). */
async function putsHisChatOn(into: string): Promise<void> {
  const res = await fetch(`${chat.base}/api/v1/tasks/${chat.leadId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
    body: JSON.stringify({ from: 'chat', title: 'Seed order', tldr: 'The seed order.', description: 'His seed order.', into }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
}

/** The turn's messages as the CLI writes and the runner streams them, then its end: their row ids. */
async function replies(messages: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const text of messages) {
    const [id] = await writeChat([{ type: 'assistant', text }])
    streams(text, id)
    ids.push(id!)
  }
  resultSaid(messages.at(-1))
  return ids
}

/** The next turn (a peer's note and its reply), so the turn before it is settled and read as a whole turn. */
async function nextTurn(k: string): Promise<void> {
  const next = `The seed trays are watered, pass ${k}.`
  const [id] = await writeChat([{ type: 'user', text: peerNote(`Water the seed trays, pass ${k}.`) }, { type: 'assistant', text: next }])
  streams(next, id)
  resultSaid(next)
  await settleStatusQuestion(SID, 10_000)
}

/**
 * The thread lines the turn's shown reply row draws (of the rows `turn` wrote, the one the history
 * shows): its own thread (the one his message is on) and every thread its turn wrote, once each, sorted.
 */
async function listed(turn: string[]): Promise<string[] | undefined> {
  const row = (await webRows()).filter((r) => turn.includes(r.msgId ?? '')).at(-1)
  const ids = [...(row?.thread ? [row.thread.id] : []), ...(row?.wrote ?? []).map((t) => t.id)]
  return ids.length ? [...new Set(ids)].sort() : undefined
}

/** The turn's reply row comes to draw exactly `ids` once its turn's end wrote its lines. */
const lists = (turn: string[], ids: string[], k: string) => vi.waitFor(async () => {
  expect(await listed(turn), `${k} ${JSON.stringify((await webRows()).slice(-4).map((r) => [r.msgId, r.thread?.id, r.wrote?.map((t) => t.id)]))}`).toEqual([...new Set(ids)].sort())
}, { timeout: 15_000, interval: 200 })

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
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  delete process.env.WALNUT_THREAD_REOPEN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply draws a line for each thread its lines name, the merged one as where it went, switch on or off', () => {
  it.each([
    { shape: 'apart', joins: false },
    { shape: 'apart', joins: true },
    { shape: 'joined', joins: false },
    { shape: 'joined', joins: true },
  ] as const)('$shape, threads_followup_joins $joins', async ({ shape, joins }) => {
    await setFlags(joins)
    const k = `${shape}-${joins ? 'on' : 'off'}`
    // The subject threads, each answered by a turn of its own, and a thread on a task below.
    const ta = await hisMessage(`which seeds go in the order this spring, ${k}?`)
    await lists(await replies([part(ta, 'Beans, peas and two kinds of lettuce.', 'Beans, peas, lettuce')]), [ta], k)
    await nextTurn(`${k} a`)
    const tb = await hisMessage(`how deep do the new fence posts go, ${k}?`)
    await lists(await replies([part(tb, 'A third of the post goes below ground.', 'A third below ground')]), [tb], k)
    await nextTurn(`${k} b`)
    const below = (await addTask({ title: `Seed trays ${k}`, project: 'Garden', parent_task_id: chat.leadId } as never)).task.id
    await updateTaskRaw(below, { threads_on: true } as never, { source: 'test' })
    const tk = (await fileThreadMessage(below, { text: `the seed tray list for ${k}`, via: 'chat', at: new Date().toISOString() })).thread.id

    // RL-1: his message about both opens H; the reply answers TA and TB, and keeps H apart or merges it into TA.
    const h = await hisMessage(`note the seed order and the fence posts for me, ${k}`)
    expect([ta, tb]).not.toContain(h)
    const both = `${part(ta, 'The seed order is noted.', 'Order noted')}\n${part(tb, 'The fence posts are noted.', 'Posts noted')}`
    if (shape === 'joined') await putsHisChatOn(ta)
    const rl1 = await replies(shape === 'apart'
      ? [`${both}\n<walnut-card open="${h}"/>\nBoth are on your garden list now.\n<walnut-card thread="${h}" state="answered" title="Garden notes"/>`, `<walnut-card thread="${h}" state="answered" title="Garden notes" apart="a note of his own, not a question of either"/>`]
      : [both])
    await lists(rl1, shape === 'apart' ? [ta, tb, h] : [ta, tb], k)
    await nextTurn(`${k} 1`)
    const his = shape === 'apart' ? h : ta

    // RL-5: his next message goes where his messages now go; the reply answers TA again.
    await hisMessage(`and the seed order once more, ${k}`, his)
    const rl5 = await replies([`${part(ta, 'The seed order holds the beans too.', 'Beans added')}${shape === 'apart' ? `\n${part(h, 'Your note lists the beans as well.', 'Beans on your note')}` : ''}`])
    await lists(rl5, shape === 'apart' ? [ta, h] : [ta], k)
    await nextTurn(`${k} 5`)

    // RL-7: the session merges TA into the thread below by its call, then answers on the thread his message is on.
    await hisMessage(`put the seed order with the seed trays, ${k}`, his)
    await mergeThread(ta, tk, SID)
    const rl7 = await replies(shape === 'apart'
      ? [`<walnut-card open="${h}"/>\nThe seed order now sits with the seed trays.\n<walnut-card thread="${h}" state="answered"/>`]
      : ['The seed order now sits with the seed trays.'])
    await lists(rl7, shape === 'apart' ? [h] : [tk], k)
    await nextTurn(`${k} 7`)

    // Every reply lists TK where it listed TA: the count stays what each reply's lines named.
    const sorted = (o: Record<string, string[]>) => Object.fromEntries(Object.entries(o).map(([n, v]) => [n, [...new Set(v)].sort()]))
    expect({ rl1: await listed(rl1), rl5: await listed(rl5), rl7: await listed(rl7) }, k).toEqual(sorted(shape === 'apart'
      ? { rl1: [tk, tb, h], rl5: [tk, h], rl7: [h] }
      : { rl1: [tk, tb], rl5: [tk], rl7: [tk] }))
  }, 120_000)
})
