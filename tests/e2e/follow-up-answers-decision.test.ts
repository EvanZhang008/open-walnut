/**
 * A Follow up that did not come through the leader's own send route still answers the decision its
 * thread holds (src/core/org/follow-up-answer.ts; 2026-12-04: through the companion, or delivered
 * while no leader could take it, the words reached the session and were filed under the thread, but
 * the letter stayed open in his inbox and the Board choice unanswered). On a real server:
 *
 *   the companion's relay (DaemonConnection's message-request, as the daemon hands it up)
 *     1. a person's Follow up on a letter's thread: the letter is answered with his words and no
 *        longer waits on him; the session gets the letter's reply frame, as on the leader's route, as
 *        the relay's own row (its qm- id), never his plain words with a "filed under" hint; they are
 *        not filed as a follow-up; the companion's relay of the same id again is the same answer and
 *        the same row;
 *     2. a frame without the person's mark (an older companion or daemon in the middle, an agent's
 *        send): nothing is answered, the words are a follow-up, as before;
 *     2b. a send from before the session's latest stop answers nothing and is refused, as its enqueue is;
 *     2c. a crash after the letter turn was recorded and before its row, or a delivery on record as
 *        failed: the companion's resend of the same id delivers that turn once, as the relay's row;
 *     3. a Board choice's thread: the choice is answered, and the Board's prompt is the relay's row;
 *     3b. with pictures (the paths spliced into the text, as every frame and bank row carries them):
 *        neither the letter nor the choice is answered; the words go on as a follow-up with them;
 *   a host's delivery while no server led, filed when the leader drains it (offline-handover.ts)
 *     4. the letter is answered once with his words and nothing is delivered; the session is told in
 *        one quiet note held for its next message; a redrain is the same answer and the same note;
 *     5. late: words older than the node asking again leave the letter waiting, filed in their place;
 *     5b. the node replied to his words with a working line while the leader was away: the drain still
 *        answers the letter, whether the line came before the drain or after it;
 *     6. an agent's delivery keeps no words, and answers nothing;
 *     7. words that name pictures leave the letter waiting, a follow-up.
 *
 * What's real: server, bus, task store, inbox, Boards, threads store, queue, session runner, the
 * relay handler, the host drain. Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-follow-up-answers-decision'))

import { IMAGES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { updateThread } from '../../src/core/org/threads-model.js'
import { getLetter, humanReplyTurn, recordTurnDelivery } from '../../src/core/human-inbox/store.js'
import { awaitsUserDecision } from '../../src/core/human-inbox/open-decision.js'
import { lettersAsThreadsNow } from '../../src/core/human-inbox/letter-threads.js'
import { oneCardNow } from '../../src/core/org/one-card.js'
import { briefOffNow } from '../../src/core/org/brief-off.js'
import { letterThreadId } from '../../src/core/org/letter-thread-model.js'
import { choiceThreadId } from '../../src/core/org/choice-thread-model.js'
import { getBoard, setBoardHtml } from '../../src/core/boards/board-store.js'
import { runOfflineHandover } from '../../src/core/offline-handover.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { answerFollowUp } from '../../src/core/org/follow-up-answer.js'
import { executeOp } from '../../src/ops/index.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { held } from '../../src/core/sessions/held-notices-store.js'
import { relayFate } from '../../src/core/sessions/mobile-relay-ledger.js'
import { withImagePaths } from '../../src/core/sessions/cloud-images.js'
import { applyVoiceReply, voiceReplyBlock } from '../../src/core/sessions/voice-reply.js'

let server: Server
let daemon: MockDaemon
let port = 0
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let lead = { taskId: '', sid: '' }
/** Every row queued for a session, with its source (a letter's or the Board's delivery has its own). */
const queued: Array<{ sid: string; message: string; source?: string; messageId?: string; row: string }> = []

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** A decision letter from the lead, as its session sends one; its thread waits on him. */
async function decide(subject: string): Promise<string> {
  const out = await executeOp('human_inbox_send', {
    subject, type: 'action_required',
    markdown: `${subject}\n\nThe orchard plan for this season is in /srv/orchard/plan-2026.md. I recommend going ahead now: the planting window closes in two weeks and the nursery holds our order until Friday. "Release it" places the order today; "Not yet" lets the hold lapse and we order again next month.`,
    actions: [{ id: 'release', label: 'Release it', recommended: true }, { id: 'hold', label: 'Not yet' }],
    user_kind: 'user_own', user_kind_why: 'It is his own garden',
  }, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
  if (!out.ok) throw new Error(out.message)
  const id = (out.result as { letterId: string }).letterId
  await vi.waitFor(async () => expect((await readThreads(lead.taskId)).threads.find((t) => t.id === letterThreadId(id))?.state).toBe('needs'), { timeout: 10_000, interval: 200 })
  return id
}

/** The companion's relay of a phone send, as the daemon hands it to this server. */
async function relay(text: string, messageId: string, threadId: string, person: boolean, stopFence?: string): Promise<Record<string, unknown>> {
  const conn = new DaemonConnection('__local__', null)
  const sent: Array<Record<string, unknown>> = []
  ;(conn as unknown as { send: (cmd: string, params: Record<string, unknown>) => Promise<unknown> }).send = async (_cmd, params) => { sent.push(params); return { ok: true } }
  await (conn as unknown as { handleMessageRequest: (e: Record<string, unknown>) => Promise<void> })
    .handleMessageRequest({ ev: 'message-request', relayId: 1, sessionId: lead.sid, message: text, messageId, threadId, ...(person ? { person: true } : {}), ...(stopFence ? { stopFence } : {}) })
  return sent[0] ?? {}
}

/** A host's journal, drained by this server (offline-host-core.ts deliverHuman's records); `times` drains. */
async function hostDrain(records: Array<Record<string, unknown>>, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    let drained = 0
    const send = async (cmd: string) => {
      if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
      return drained++ ? { ok: true, records: [] } : { ok: true, records, more: false }
    }
    await runOfflineHandover({ hostKey: 'devbox', send } as never)
  }
}

const rowsWith = (words: string) => queued.filter((r) => r.sid === lead.sid && r.message.includes(words))
const humanTurns = async (letterId: string) => ((await getLetter(letterId))?.thread ?? []).filter((t) => t.from === 'human')
const threadOf = async (id: string) => (await readThreads(lead.taskId)).threads.find((t) => t.id === id)
/** His words filed in Threads as a message of his own (a follow-up, a chat message), not as a letter's answer. */
const filedAnywhere = async (words: string) => (await readThreads(lead.taskId)).threads.flatMap((t) => t.messages).filter((m) => m.text === words && m.via !== 'letter')
/** The quiet notes held for the lead's session, each part's text with its message id (sessions/quiet-notes.ts). */
const heldNotes = () => [...(held.get(lead.sid)?.values() ?? [])].flatMap((v) => (v.parts ?? []) as Array<{ text: string; mid?: string }>)
/** Until `check` holds: what a path queues is seen on the bus once its own last step is (no fixed wait). */
const until = (check: () => unknown) => vi.waitFor(async () => { await check() }, { timeout: 10_000, interval: 50 })

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await ensureMainTask()
  expect((await api('PUT', '/api/config', { experimental: { letters_as_threads: true, threads_one_card: true, brief_off: true } })).status).toBe(200)
  await vi.waitFor(() => expect(lettersAsThreadsNow() && oneCardNow() && briefOffNow()).toBe(true), { timeout: 5000 })
  const t = await ensureProjectLead('Orchard')
  const sid = (await sessionRunner.startSession({ taskId: t.id, cwd: WALNUT_HOME, message: 'Ready', project: 'Orchard', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  lead = { taskId: t.id, sid }
  bus.subscribe('test-follow-up-answers-decision', (event) => {
    const d = event.data as { sessionId: string; message?: string; source?: string; messageId?: string; rowText?: string; queuedText?: string }
    // `row`: the text as the row holds it (its hint blocks included), when it differs from the words.
    queued.push({ sid: d.sessionId, message: d.message ?? '', ...(d.source ? { source: d.source } : {}), ...(d.messageId ? { messageId: d.messageId } : {}), row: d.rowText ?? d.queuedText ?? d.message ?? '' })
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 120_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  bus.unsubscribe('test-follow-up-answers-decision')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('the companion\'s relay of his Follow up answers the decision its thread holds', () => {
  it('a letter: answered once with his words, out of his inbox, delivered as the letter\'s reply under the relay\'s id, not filed as a follow-up', async () => {
    const letter = await decide('Graft the new pear scions this week?')
    const reply = await relay('Graft them on Saturday', 'qm-mobile-fuans00001', letterThreadId(letter), true)
    expect(reply.result).toMatchObject({ messageId: 'qm-mobile-fuans00001' })
    const turns = await humanTurns(letter)
    expect(turns.map((t) => t.text)).toEqual(['Graft them on Saturday'])
    expect(turns[0].delivery).toMatchObject({ status: 'queued', sessionId: lead.sid })
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(false)
    // The letter no longer asks him, and the words he typed are the session's to work on: its thread is open and working,
    // whichever of the settle and the filing came first (threads-model.ts fileMessage, 2026-12-22).
    await vi.waitFor(async () => {
      const t = await threadOf(letterThreadId(letter))
      expect([t?.state, !!t?.closed]).toEqual(['working', false])
    }, { timeout: 10_000, interval: 200 })
    // The turn's delivery is recorded only once the letter's delivery queued its row: that row, then the queue.
    await until(() => expect(rowsWith('Graft them on Saturday')).toHaveLength(1))
    const rows = rowsWith('Graft them on Saturday')
    expect(rows, 'once, as the letter\'s answer under the relay\'s own id, never also as his plain words').toEqual([expect.objectContaining({ source: 'human-inbox', messageId: 'qm-mobile-fuans00001' })])
    expect(rows[0].message).toContain('[Letter reply]')
    expect(rows[0].message).toContain(letter)
    expect(rows[0].message, 'no hint says his words were filed').not.toMatch(/filed under thread/)
    // Its row took the relay's fate in the same write: the companion never delivers the id another way.
    expect(await relayFate('qm-mobile-fuans00001')).toBe('taken')
    expect(await filedAnywhere('Graft them on Saturday'), 'not filed as a follow-up').toEqual([])
    // The companion relays the same id again (its retry after a lost answer): the same answer, the same row.
    const again = await relay('Graft them on Saturday', 'qm-mobile-fuans00001', letterThreadId(letter), true)
    expect(again.result).toMatchObject({ messageId: 'qm-mobile-fuans00001' })
    // Deduped by the relay ledger before any judgment: nothing of it runs after its answer.
    expect(await humanTurns(letter)).toHaveLength(1)
    expect(rowsWith('Graft them on Saturday')).toHaveLength(1)
  }, 60_000)

  it('a frame without the person\'s mark (an older companion or daemon, an agent\'s send) answers nothing: a follow-up, as before', async () => {
    const letter = await decide('Net the cherry trees before the birds come?')
    await relay('Net them tomorrow', 'qm-mobile-fuans00002', letterThreadId(letter), false)
    expect(await humanTurns(letter)).toEqual([])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(true)
    expect((await threadOf(letterThreadId(letter)))?.messages.map((m) => [m.via, m.text])).toEqual([['follow-up', 'Net them tomorrow']])
    await until(() => expect(rowsWith('Net them tomorrow')).toHaveLength(1))
  }, 60_000)

  it('a send from before the session\'s latest stop answers nothing: refused as its enqueue would be', async () => {
    const letter = await decide('Water the young walnut trees twice a week?')
    const reply = await relay('Twice a week', 'qm-mobile-fuans00007', letterThreadId(letter), true, 'a-stop-the-session-no-longer-has')
    expect(reply).toMatchObject({ errorKind: 'session_stopped' })
    expect(await humanTurns(letter)).toEqual([])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(true)
    expect(queued.filter((r) => r.messageId === 'qm-mobile-fuans00007')).toEqual([])
  }, 60_000)

  // The leader died after recording his turn (pending) and before the row was written: the companion
  // was told nothing, holds the send and asks again with the same id.
  for (const [how, failed] of [['a crash after the turn was recorded, before its row', false], ['a delivery on record as failed', true]] as const) {
    it(`${how}: the resend of the same id delivers that turn once, as the relay's row`, async () => {
      const id = failed ? 'qm-mobile-fuans00014' : 'qm-mobile-fuans00013'
      const words = failed ? 'Graft the plums on Monday' : 'Graft the pears on Sunday'
      const letter = await decide(failed ? 'Graft the plum scions this week?' : 'Graft the late pear scions this week?')
      const { record, turn } = await humanReplyTurn(letter, { text: words, clientId: id, whileWaiting: true })
      expect(record.thread[turn].delivery?.status).toBe('pending')
      if (failed) await recordTurnDelivery(letter, turn, { at: record.thread[turn].at }, { status: 'failed', at: Date.now(), reason: 'timeout' })
      const reply = await relay(words, id, letterThreadId(letter), true)
      expect(reply.result).toMatchObject({ messageId: id })
      await until(() => expect(queued.filter((r) => r.messageId === id)).toEqual([expect.objectContaining({ source: 'human-inbox', message: expect.stringContaining('[Letter reply]') })]))
      const turns = await humanTurns(letter)
      expect(turns.map((t) => [t.text, t.delivery?.status])).toEqual([[words, 'queued']])
      // Asked again: the ledger has the id, nothing more.
      await relay(words, id, letterThreadId(letter), true)
      expect(queued.filter((r) => r.messageId === id)).toHaveLength(1)
      expect(rowsWith(words).filter((r) => r.source === 'mobile'), 'never also his plain words').toEqual([])
    }, 60_000)
  }

  it('a Board choice: answered with his pick, and the Board\'s prompt goes under the relay\'s id (never his plain words)', async () => {
    await setBoardHtml(lead.taskId, '<html><body><h1>Orchard</h1><walnut-choice id="fence-paint" title="Paint the orchard fence green or white?" options="green:Green,white:White"></walnut-choice></body></html>', { by: `task:${lead.taskId}` })
    const id = choiceThreadId(lead.taskId, 'fence-paint')
    await vi.waitFor(async () => expect((await threadOf(id))?.state).toBe('needs'), { timeout: 20_000, interval: 200 })
    await relay('White', 'qm-mobile-fuans00003', id, true)
    expect((await getBoard(lead.taskId))?.choices?.['fence-paint']).toMatchObject({ option: 'white' })
    await vi.waitFor(async () => expect((await threadOf(id))?.choice?.done).toBe(true), { timeout: 10_000, interval: 200 })
    // The relay answered after the Board's delivery returned: its row, once.
    await until(() => expect(queued.filter((r) => r.sid === lead.sid && r.messageId === 'qm-mobile-fuans00003'), 'the Board\'s prompt, once, as the relay\'s row').toHaveLength(1))
    const rows = queued.filter((r) => r.sid === lead.sid && r.messageId === 'qm-mobile-fuans00003')
    expect(rows[0].message).toMatch(/fence-paint|orchard fence/i)
    expect(queued.filter((r) => r.sid === lead.sid && r.source === 'mobile' && r.message.includes('White')), 'his plain words never go').toEqual([])
  }, 60_000)
})

describe('threads_answer_before_ask: on the leader\'s own route any reply of his answers the Board choice, with its picture', () => {
  it.each([
    ['a question with a picture', 'Does green look like this?', 'Does green look like this?'],
    ['a picture alone', '', '(picture)'],
  ])('%s', async (_, text, kept) => {
    setAnswerBeforeAsk(true)
    try {
      const name = `shed-${text ? 'words' : 'picture'}`
      await setBoardHtml(lead.taskId, `<html><body><h1>Orchard</h1><walnut-choice id="${name}" title="Paint the ${name} green or white?" options="green:Green,white:White"></walnut-choice></body></html>`, { by: `task:${lead.taskId}` } as never)
      const id = choiceThreadId(lead.taskId, name)
      await vi.waitFor(async () => expect((await threadOf(id))?.state).toBe('needs'), { timeout: 20_000, interval: 200 })
      // A picture the session is told of is one the images folder holds.
      await fs.mkdir(IMAGES_DIR, { recursive: true })
      await fs.writeFile(path.join(IMAGES_DIR, 'shed-photo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
      const sent = await answerFollowUp({ taskId: lead.taskId, threadId: id, text, person: true, images: [path.join(IMAGES_DIR, 'shed-photo.png')] })
      expect(sent?.kind).toBe('choice')
      expect((await getBoard(lead.taskId))?.choices?.[name]).toMatchObject({ text: kept, images: ['shed-photo.png'] })
      await until(() => expect(rowsWith(name), 'told once, with the picture and to answer first').toHaveLength(1))
      expect(rowsWith(name)[0].message).toContain('shed-photo.png')
      expect(rowsWith(name)[0].message).toContain('Answer each thing they say first')
      expect(rowsWith(name)[0].message).not.toContain('Act on that answer now')
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)
})

describe('threads_answer_before_ask: what his question on a held decision leaves on its card (2026-12-24)', () => {
  const node = (body: Record<string, unknown>) => executeOp('thread_update', body, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__', callerMode: 'session', callerSid: lead.sid })

  it('a letter asked again as the same decision has its choices to press', async () => {
    setAnswerBeforeAsk(true)
    try {
      const letter = await decide('Prune the old quince tree this month?')
      const id = letterThreadId(letter)
      expect((await answerFollowUp({ taskId: lead.taskId, threadId: id, text: 'Does it hurt the tree?', person: true }))?.kind).toBe('letter')
      await until(async () => expect((await threadOf(id))?.letter?.done, 'the letter ended with his words').toBe(true))
      // His words are on the card once: his message, never also the line of how the letter ended.
      await until(async () => expect((await threadOf(id))?.messages.map((m) => m.text)).toContain('Does it hurt the tree?'))
      expect((await threadOf(id))?.reply ?? '').not.toContain('Does it hurt the tree?')
      const answered = await node({ id, state: 'answered', reply: 'No: it sleeps in winter, so the cuts heal before spring.' })
      expect(answered.ok, JSON.stringify(answered)).toBe(true)
      const asked = await node({ id, state: 'needs', decision: 'same', reply: 'Prune the old quince tree this month? It does not hurt the tree in winter. I would prune it now.', user_kind: 'user_own', user_kind_why: 'It is his own garden' })
      expect(asked.ok, JSON.stringify(asked)).toBe(true)
      expect((await threadOf(id))?.options?.map((o) => o.label)).toEqual(['Release it', 'Not yet'])
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)

  it('a Board choice answered with a question: his own words are never his to read', async () => {
    setAnswerBeforeAsk(true)
    try {
      await setBoardHtml(lead.taskId, '<html><body><h1>Orchard</h1><walnut-choice id="path-lay" title="Lay gravel or bark on the path?" options="gravel:Gravel,bark:Bark"></walnut-choice></body></html>', { by: `task:${lead.taskId}` } as never)
      const id = choiceThreadId(lead.taskId, 'path-lay')
      await vi.waitFor(async () => expect((await threadOf(id))?.state).toBe('needs'), { timeout: 20_000, interval: 200 })
      expect((await answerFollowUp({ taskId: lead.taskId, threadId: id, text: 'Which costs less to keep?', person: true }))?.kind).toBe('choice')
      await until(async () => expect((await threadOf(id))?.choice?.done).toBe(true))
      const asked = (await threadOf(id))!
      expect(asked.messages.map((m) => m.text), 'his question is his message, once').toEqual(['Which costs less to keep?'])
      expect([asked.state, asked.closed]).toEqual(['working', undefined])
      // The Board's prompt names the thread his words are on.
      expect(queued.some((r) => r.sid === lead.sid && r.row.includes('Which costs less to keep?') && r.row.includes(`your thread ${id}`))).toBe(true)
      const answered = await node({ id, state: 'answered', reply: 'Gravel, about 20 a year. You asked for the cheaper one, so gravel goes down on Monday.' })
      expect(answered.ok, JSON.stringify(answered)).toBe(true)
      const t = (await threadOf(id))!
      const words = [t.reply, ...[t.opener, ...t.messages].flatMap((m) => (m?.replies ?? []).filter((r) => !r.acted).map((r) => r.text))].join('\n')
      expect(words).toContain('gravel goes down on Monday')
      expect(words, 'nothing unread quotes him back').not.toContain('Which costs less to keep?')
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)
})

describe('threads_answer_before_ask: his words are one message on the decision\'s card, whichever way and whenever they came', () => {
  const line = (id: string, state: 'answered' | 'working', reply: string, atMs: number) => writeThreadsFor(lead.taskId, (cur) => ({
    file: updateThread(cur, id, { state, reply }, `task:${lead.taskId}`, new Date(atMs).toISOString()).file, out: null,
  }))
  const boardChoice = async (name: string, title: string) => {
    await setBoardHtml(lead.taskId, `<html><body><h1>Orchard</h1><walnut-choice id="${name}" title="${title}" options="yes:Yes,no:No"></walnut-choice></body></html>`, { by: `task:${lead.taskId}` } as never)
    const id = choiceThreadId(lead.taskId, name)
    await vi.waitFor(async () => expect((await threadOf(id))?.state).toBe('needs'), { timeout: 20_000, interval: 200 })
    return id
  }
  const drain = (words: string, id: string, messageId: string, sentAt: number) => hostDrain([{ seq: 1, at: sentAt, kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId, words, threadId: id }], 2)
  const kinds = [
    ['a letter', async (n: string) => letterThreadId(await decide(`Net the ${n} against birds?`))],
    ['a Board choice', (n: string) => boardChoice(`net-${n}`, `Net the ${n} against birds?`)],
  ] as const

  it.each(kinds)('%s: drained after the node answered it, his question keeps its time and its card stays answered', async (kind, make) => {
    setAnswerBeforeAsk(true)
    try {
      const id = await make(`${kind.split(' ').pop()}-late`)
      const sentAt = Date.now()
      await line(id, 'answered', 'A net costs 30 and lasts five years.', sentAt + 500)
      await drain('What does a net cost?', id, `qm-late-${kind.length}`, sentAt)
      const t = (await threadOf(id))!
      expect(t.messages.map((m) => [m.text, m.at, m.sid])).toEqual([['What does a net cost?', new Date(sentAt).toISOString(), lead.sid]])
      expect([t.state, (t.letter ?? t.choice)?.done]).toEqual(['answered', true])
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)

  it.each(kinds)('%s: drained while it still waits, his question ends it and waits for its answer', async (kind, make) => {
    setAnswerBeforeAsk(true)
    try {
      const id = await make(`${kind.split(' ').pop()}-open`)
      const sentAt = Date.now()
      await drain('Which birds come here?', id, `qm-open-${kind.length}`, sentAt)
      await until(async () => { const t = await threadOf(id); expect((t?.letter ?? t?.choice)?.done).toBe(true) })
      const t = (await threadOf(id))!
      expect(t.messages.map((m) => [m.text, m.at, m.sid])).toEqual([['Which birds come here?', new Date(sentAt).toISOString(), lead.sid]])
      expect([t.state, t.closed]).toEqual(['working', undefined])
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)

  it.each(kinds)('%s: asked again after his words and before the drain, the newer question stays on its card', async (kind, make) => {
    setAnswerBeforeAsk(true)
    try {
      const id = await make(`${kind.split(' ').pop()}-stale`)
      const sentAt = Date.now()
      await writeThreadsFor(lead.taskId, (cur) => ({ file: updateThread(cur, id, { state: 'needs', reply: 'Green net or white net?', decision: 'same' }, `task:${lead.taskId}`, new Date(sentAt + 1000).toISOString()).file, out: null }))
      await drain('Which birds?', id, `qm-stale-${kind.length}`, sentAt)
      const t = (await threadOf(id))!
      expect([t.state, (t.letter ?? t.choice)?.done]).toEqual(['needs', undefined])
      expect(t.messages.map((m) => m.text)).toEqual(['Which birds?'])
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)

  it('a Board choice he answers again on the Board after it ended: his new words are on its card too', async () => {
    setAnswerBeforeAsk(true)
    try {
      const id = await boardChoice('net-again', 'Net the currants against birds?')
      const { answerBoardChoice } = await import('../../src/core/boards/board-choice-answer.js')
      await answerBoardChoice(lead.taskId, 'net-again', { text: 'What does it cost?' }, { kind: 'human' })
      await line(id, 'answered', 'About 30.', Date.now() + 5)
      await answerBoardChoice(lead.taskId, 'net-again', { text: 'And who puts it up?' }, { kind: 'human' })
      const t = (await threadOf(id))!
      expect(t.messages.map((m) => m.text)).toEqual(['What does it cost?', 'And who puts it up?'])
      expect(t.state).toBe('working')
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)

  it('a letter that ended with his words while their send was being filed: one message, and it names its session', async () => {
    setAnswerBeforeAsk(true)
    try {
      const letter = await decide('Net the gooseberries against birds?')
      const id = letterThreadId(letter)
      const [{ prepareThreadCapture }, { buildLetterDeliveryText }, { listTasksByIds }] = await Promise.all([import('../../src/core/org/thread-capture.js'), import('../../src/core/human-inbox/letter-ops.js'), import('../../src/core/task-manager.js')])
      const task = (await listTasksByIds([lead.taskId]))[0]!
      const words = 'Do birds get caught in it?'
      const planned = await prepareThreadCapture({ task, message: buildLetterDeliveryText((await getLetter(letter))!, { text: words } as never), inChat: true, key: 'qm-race-1', sid: lead.sid })
      expect(planned?.hint.threadId).toBe(id)
      await humanReplyTurn(letter, { text: words })
      await until(async () => expect((await threadOf(id))?.messages.map((m) => m.text)).toEqual([words]))
      await planned!.commit({ told: false })
      expect((await threadOf(id))!.messages.map((m) => [m.text, m.sid])).toEqual([[words, lead.sid]])
    } finally { setAnswerBeforeAsk(false) }
  }, 60_000)
})

describe('a relayed Follow up with pictures is a follow-up, with them', () => {
  // The route's frame, the sweep's frame from a bank row and an older companion's all carry the paths
  // spliced into the text (cloud-session-send.ts withImagePaths): the judgment reads them with its inverse.
  const gate = withImagePaths('Paint it like the photo', ['/home/dev/.walnut/uploads/gate.png'])

  it('a letter: not answered (its pictures are on the session\'s host, which a letter turn cannot name); a follow-up with them', async () => {
    const letter = await decide('Paint the garden gate before the frost?')
    const reply = await relay(gate, 'qm-mobile-fuans00008', letterThreadId(letter), true)
    expect(reply.result).toMatchObject({ messageId: 'qm-mobile-fuans00008' })
    expect(await humanTurns(letter)).toEqual([])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(true)
    expect((await threadOf(letterThreadId(letter)))?.messages.map((m) => [m.via, m.text]), 'his words, clean of the header').toEqual([['follow-up', 'Paint it like the photo']])
    expect(queued.filter((r) => r.messageId === 'qm-mobile-fuans00008'), 'the session gets the words with the pictures').toEqual([expect.objectContaining({ source: 'mobile', message: expect.stringContaining('/home/dev/.walnut/uploads/gate.png') })])
    // And one line saying why the letter is still open (hints/decision-pictures-note.ts).
    const row = queued.find((r) => r.messageId === 'qm-mobile-fuans00008')!.row
    expect(row).toContain(`did not take it as the answer to your letter ${letter}`)
    expect(row.match(/decision-pictures/g), 'one block').toHaveLength(1)
    // A voice send: the voice block stays last, since it overrides the output style for that reply
    // (message-hints.md); the pictures line goes before it.
    await relay(applyVoiceReply(gate), 'qm-mobile-fuans00018', letterThreadId(letter), true)
    expect(await humanTurns(letter)).toEqual([])
    const spoken = queued.find((r) => r.messageId === 'qm-mobile-fuans00018')!.row
    expect(spoken.trimEnd().endsWith(voiceReplyBlock()), 'the voice block last').toBe(true)
    expect(spoken.indexOf('Walnut (decision-pictures)')).toBeGreaterThan(spoken.indexOf('/home/dev/.walnut/uploads/gate.png'))
    expect(spoken.indexOf('Walnut (decision-pictures)')).toBeLessThan(spoken.indexOf('Walnut (voice-reply)'))
    expect(spoken.match(/Walnut \(voice-reply\)/g), 'one voice block').toHaveLength(1)
  }, 60_000)

  it('a Board choice: not answered, never a note made of the header', async () => {
    await setBoardHtml(lead.taskId, '<html><body><h1>Orchard</h1><walnut-choice id="gate-colour" title="Paint the gate blue or red?" options="blue:Blue,red:Red"></walnut-choice></body></html>', { by: `task:${lead.taskId}` })
    const id = choiceThreadId(lead.taskId, 'gate-colour')
    await vi.waitFor(async () => expect((await threadOf(id))?.state).toBe('needs'), { timeout: 20_000, interval: 200 })
    await relay(withImagePaths('Blue, like the photo of the old gate', ['/home/dev/.walnut/uploads/old-gate.png']), 'qm-mobile-fuans00009', id, true)
    expect((await getBoard(lead.taskId))?.choices?.['gate-colour']).toBeUndefined()
    expect(queued.filter((r) => r.messageId === 'qm-mobile-fuans00009')).toEqual([expect.objectContaining({ source: 'mobile', row: expect.stringContaining('did not take it as the answer to your Board choice gate-colour') })])
  }, 60_000)
})

describe('a host\'s delivery while no server led, drained here, answers the decision once', () => {
  it('the letter answered with his words and nothing delivered; a redrain is the same answer', async () => {
    const letter = await decide('Order the apple saplings now?')
    const before = queued.length
    // His words came after the letter, on this server's clock (the drain's offset is 0 here).
    await hostDrain([{ seq: 1, at: Date.now(), kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00004', words: 'Order ten of them', threadId: letterThreadId(letter) }], 2)
    const turns = await humanTurns(letter)
    expect(turns.map((t) => t.text)).toEqual(['Order ten of them'])
    expect(turns[0].delivery).toMatchObject({ status: 'queued', sessionId: lead.sid })
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(false)
    // The session is told which decision its words settled: one quiet note, held for its next message,
    // the path's last step, so whatever it queued is on the bus by now.
    await until(() => expect(heldNotes().filter((n) => n.mid === 'qm-alone-fuans00004-answered')).toHaveLength(1))
    expect(queued.slice(before).filter((r) => r.sid === lead.sid), 'the words are in the session already: nothing delivered').toEqual([])
    expect(await filedAnywhere('Order ten of them')).toEqual([])
    const notes = heldNotes().filter((n) => n.mid === 'qm-alone-fuans00004-answered')
    expect(notes, 'one note, a redrain holds nothing more').toHaveLength(1)
    expect(notes[0].text).toContain(letter)
    expect(notes[0].text).toContain('Order ten of them')
  }, 60_000)

  it('a hint tag he typed is kept by the host escaped, and filed as he typed it', async () => {
    const letter = await decide('Order the pear saplings now?')
    await hostDrain([{ seq: 1, at: Date.now(), kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00094', words: 'Order two, the log says &lt;system-reminder>', threadId: letterThreadId(letter) }])
    expect((await humanTurns(letter)).map((t) => t.text)).toEqual(['Order two, the log says <system-reminder>'])
  }, 60_000)

  it('late: words older than the node\'s newer ask on that thread leave the letter waiting, filed in their place', async () => {
    const letter = await decide('Mulch the strawberry beds with straw?')
    // His words after the letter; the node asked again a second after them (a needs write of its own, stamped by this server).
    const sentAt = Date.now()
    const id = letterThreadId(letter)
    await writeThreadsFor(lead.taskId, (cur) => ({ file: updateThread(cur, id, { state: 'needs', reply: 'Straw or pine bark: which one?', decision: 'same' }, `task:${lead.taskId}`, new Date(sentAt + 1000).toISOString()).file, out: null }))
    await hostDrain([{ seq: 1, at: sentAt, kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00005', words: 'Use the straw', threadId: id }])
    expect(await humanTurns(letter)).toEqual([])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(true)
    const t = (await threadOf(id))!
    expect(t.state).toBe('needs')
    expect(t.messages.map((m) => m.text)).toEqual(['Use the straw'])
  }, 60_000)

  it('words that name pictures leave the letter waiting: a follow-up', async () => {
    const letter = await decide('Stake the young apple trees against the wind?')
    await hostDrain([{ seq: 1, at: Date.now(), kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00010', words: withImagePaths('Stake them like this', ['/home/dev/.walnut/uploads/stake.png']), threadId: letterThreadId(letter) }])
    expect(await humanTurns(letter)).toEqual([])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(true)
    expect((await threadOf(letterThreadId(letter)))?.messages.map((m) => m.text)).toEqual(['Stake them like this'])
    // The node is told why, once, in a quiet note that rides its next message.
    await until(() => expect(heldNotes().filter((n) => n.mid === 'qm-alone-fuans00010-pictures').map((n) => n.text)).toEqual([expect.stringContaining(`answer to your letter ${letter}`)]))
  }, 60_000)

  // The node's reply to his words, as the turn's end writes it on his card: a status line that moves it to working.
  const nodeLine = (id: string, atMs: number) => writeThreadsFor(lead.taskId, (cur) => ({
    file: updateThread(cur, id, { state: 'working', reply: 'Ordering ten saplings from the nursery now' }, `task:${lead.taskId}`, new Date(atMs).toISOString(), undefined, { line: true }).file, out: null,
  }))

  it('the node answered his words with a working line before the drain: the letter is still answered by them', async () => {
    const letter = await decide('Order the cherry saplings now?')
    const id = letterThreadId(letter)
    const sentAt = Date.now()
    await nodeLine(id, sentAt + 1000)
    expect((await threadOf(id))?.state).toBe('working')
    await hostDrain([{ seq: 1, at: sentAt, kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00011', words: 'Order ten of the cherries', threadId: id }])
    expect((await humanTurns(letter)).map((t) => t.text)).toEqual(['Order ten of the cherries'])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(false)
    expect(heldNotes().filter((n) => n.mid === 'qm-alone-fuans00011-answered')).toHaveLength(1)
  }, 60_000)

  it('the drain came first and the node\'s line after it: answered once, and the line does not take it back', async () => {
    const letter = await decide('Order the plum saplings now?')
    const id = letterThreadId(letter)
    const sentAt = Date.now()
    await hostDrain([{ seq: 1, at: sentAt, kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00012', words: 'Order ten of the plums', threadId: id }])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(false)
    await nodeLine(id, Date.now() + 1000).catch(() => undefined)
    expect((await humanTurns(letter)).map((t) => t.text)).toEqual(['Order ten of the plums'])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(false)
  }, 60_000)

  it('an agent\'s delivery keeps no words on its record and answers nothing', async () => {
    const letter = await decide('Prune the plum tree in June?')
    await hostDrain([{ seq: 1, at: Date.now() - 1000, kind: 'delivery', fromSessionId: '', toSessionId: lead.sid, messageId: 'qm-alone-fuans00006' }])
    expect(await humanTurns(letter)).toEqual([])
    expect(awaitsUserDecision((await getLetter(letter))!)).toBe(true)
  }, 60_000)
})
