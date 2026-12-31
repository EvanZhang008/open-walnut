/**
 * A decision card can be answered in the chat, not only by its button, and must then stop asking and leave the waiting
 * list. The session that read the user's words says that they answer it, on its card line (words="...") or by an op, and
 * the question ends with the user's message as the answer (src/core/org/asked-answer.ts). With no such word the message is
 * kept on the card and the question stays, whatever the message or the line says: Walnut reads nothing into the words,
 * because a guess can end a question that is not answered. For every kind of decision a card holds.
 *
 * What's real: server, routes, stores, the ops, the send path, the turn end. Mocked: constants, the
 * daemon file reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-in-chat', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

/** `hangs`: the chat cannot be read, as on a host that does not answer. */
const CHAT = vi.hoisted(() => ({ hangs: false }))
vi.mock('../../src/core/sessions/turn-end-transcript.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/sessions/turn-end-transcript.js')>()
  return { ...real, answerPage: (...x: Parameters<typeof real.answerPage>) => (CHAT.hangs ? new Promise<never>(() => {}) : real.answerPage(...x)) }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { validReplies, type ThreadReply } from '../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting, threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, readThreads } from '../../src/core/org/threads-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import type { Task } from '../../src/core/types.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { cliTakesAndAnswers, flow, questionAfter, say, setTag, SHORT_SETTLE_MS, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000c4a7'
const OTHER_SID = '5e55104a-0000-4000-8000-00000000c4a8'
let otherId = ''

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
/** A turn's card lines, written as the session of another task writes them (`own`: this task's). */
const applyLine = async (reply: string, own = false) => applyReplyCards({ task: await getTask(own ? flow.taskId : otherId) as Task, sessionId: own ? SID : OTHER_SID, reply })
/** The rows under "Waiting on him" in the task's thread list, as its session is told it. */
const waitingOnHim = async (): Promise<string> => {
  const text = threadsHeldText((await threadsHeldFor(await getTask(flow.taskId)))!) ?? ''
  return /^Needs you[^\n]*\n((?:- [^\n]*\n?)*)/m.exec(text)?.[1] ?? ''
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Hang the garden gate', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  await setTag(true, LIVE_THREADS_FLAGS)
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Hanging the gate.'
  otherId = (await addTask({ title: 'Pond care', project: 'Pond' })).task.id
  await updateTaskRaw(otherId, { phase: 'IN_PROGRESS', session_id: OTHER_SID, threads_on: true } as never, { source: 'test' })
  await createSessionRecord(OTHER_SID, otherId, 'Pond', WALNUT_HOME)
  await updateSessionRecord(OTHER_SID, { process_status: 'idle' })
}, 180_000)
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  await stopFlow()
})

/** The card as every page reads it. */
const shown = async (id: string) => ((await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`)).json()) as { thread: { state: string; options?: unknown; status5: { thread: string } } }).thread
const questions = async (id: string): Promise<ThreadReply[]> => { const t = await thread(id); return [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => r.kind === 'ask') }
const asksOn = async (id: string) => { expect((await shown(id)).status5.thread, 'the card says it needs him to decide').toBe('decide'); expect(await waitingOnHim()).toContain(id) }
/** Nothing on the card waits on his decision; an answer there may still be his to read. */
const over = async (id: string) => { expect((await shown(id)).status5.thread).not.toBe('decide'); const t = await thread(id); expect([waitingOnCard(t), t.state === 'needs', t.options], 'its question and its buttons are gone').toEqual([[], false, undefined]) }
const once = async (id: string, text: string) => vi.waitFor(async () => expect((await thread(id)).messages.filter((m) => m.text === text), `"${text}" is on the card, once`).toHaveLength(1), { timeout: 20_000, interval: 100 })
/** What the session is told with its next message. */
const refusedOf = (out: { refused: ReadonlyArray<{ reason?: string }>; notes: ReadonlyArray<{ reason?: string }> }) => [...out.refused, ...out.notes].map((r) => r.reason ?? '').join('\n')

/** The agent asks him on a card of its own, in a turn that ends before he answers. */
const asked = async (title: string, ask: string, picks: [string, string]): Promise<string> => {
  await say(`Look at the ${title.toLowerCase()}.`)
  const rows = await cliTakesAndAnswers()
  const made = await op('thread_create', { request: { title: 'Say where this stands' },
    title, from: 'task', text: `${ask} I recommend ${picks[0]}: it costs less.`, reply: `${ask} I recommend ${picks[0]}, as it costs less. Once you pick, I start on it today.`,
    options: [{ label: picks[0], recommended: true }, { label: picks[1] }], user_kind: 'user_own', user_kind_why: 'He asked to pick this himself for his own garden.',
  })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  await questionAfter(await turnEnds(rows, 'The card holds the choice.'))
  const id = (made as { result: { thread: { id: string } } }).result.thread.id
  await asksOn(id)
  return id
}
/** He writes each of `texts` in the chat, in one turn; the reply writes this one card with `attrs`. */
const chats = async (id: string, texts: string[], attrs: string, words = 'The one is brighter, the other wears longer, and both cost the same.') => {
  for (const text of texts) await say(text)
  const rows = await cliTakesAndAnswers()
  await questionAfter(await turnEnds(rows, `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs}/>`))
  for (const text of texts) await once(id, text)
}

describe('the question of the task\'s own report', () => {
  it('stays on its card through his chat words and a plain line, and ends by the words the agent quotes', async () => {
    await say('Look at the hen house.')
    const rows = await cliTakesAndAnswers()
    const rep = await op('task_report_set', { id: flow.taskId, report: { state: 'needs', ask: 'Is the hen house red or brown?', options: [{ label: 'Red paint' }, { label: 'Brown paint' }], next: 'I build it.', did: 'Measured it.', user_kind: 'user_own', user_kind_why: 'He asked to choose it himself for his garden' } })
    expect(rep.ok, JSON.stringify(rep)).toBe(true)
    await questionAfter(await turnEnds(rows, 'It is on the card.'))
    const card = await vi.waitFor(async () => { const t = (await readThreads(flow.taskId)).threads.find((x) => x.reportAsk); expect(t).toBeTruthy(); return t! }, { timeout: 20_000, interval: 100 })
    // Any message of his in this task's own chat ends its report's question by itself (user-status.ts askStands), so he writes these elsewhere.
    expect((await op('thread_file', { text: 'what is the difference?', thread: card.id })).ok).toBe(true)
    await fileThreadMessage(otherId, { text: 'the warmer one please', images: [], via: 'chat', sid: OTHER_SID, at: new Date().toISOString() } as never)
    expect(waitingOnCard(await thread(card.id)).map((w) => w.kind)).toEqual(['report'])
    expect(refusedOf(await applyLine(`<walnut-card open="${card.id}"/>\nRed it is.\n<walnut-card thread="${card.id}" state="wip" words="the warmer one please" latest="Red"/>`))).toBe('')
    expect(waitingOnCard(await thread(card.id))).toEqual([])
    expect((await op('task_report_set', { id: flow.taskId, report: { state: 'working', now: 'Painting the hen house red.' } })).ok).toBe(true)
  }, 120_000)
})

describe.each([['the JSON files', false], ['the database', true]] as const)('a decision he answers in the chat, on %s', (_store, onDb) => {
  beforeAll(async () => { _resetThreadsBackendForTesting(onDb); await readThreads(flow.taskId); expect(threadsDbOnNow()).toBe(onDb) })
  // A decision of its own each: one asked again before the one he ended has its answer is refused (threads_answer_before_ask).
  const N = onDb ? ' at the pond' : ''

  it.each([
    ['wip', 'state="wip"', 'Garden gate', 'Should the gate swing inward or outward', ['Inward', 'Outward'], 'Inward please, for the garden gate.'],
    ['snoozed', 'state="snoozed" until="2h"', 'Pump', 'Which pump goes in, solar or mains', ['Solar', 'Mains'], 'Solar please, for the pump.'],
    ['done', 'state="done"', 'Bean seeds', 'Are the beans sown in April or in May', ['April', 'May'], 'April please, for the bean seeds.'],
  ] as const)('its own %s line with his words ends the asking, his message on it once', async (_state, attrs, title, q, picks, answer) => {
    const id = await asked(`${title}${N}`, `${q}${N}?`, [...picks])
    await chats(id, [answer], `${attrs} words="${answer}" latest="${picks[0]} it is"`, `${picks[0]} it is: I ordered it today, and it comes on Friday.`)
    await over(id)
    const t = await thread(id), m = t.messages.find((x) => x.text === answer)!
    expect([t.closed, t.state === 'needs', m.beside]).toEqual([undefined, false, undefined])
    expect((await questions(id))[0]!.acted).toMatchObject({ at: m.at, how: 'reply', ended: true })
  }, 120_000)

  it('another task\'s line with his words ends it too, and one whose words are not his ends nothing and is told why', async () => {
    const answer = `Felt please, for the shed roof${N}.`
    const id = await asked(`Shed roof${N}`, `Felt or shingles on the shed roof${N}?`, ['Felt', 'Shingles'])
    await say(answer)
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'The pond task does it.'))
    const line = (words: string) => applyLine(`<walnut-card open="${id}"/>\nStarting on it.\n<walnut-card thread="${id}" state="wip" words="${words}" latest="Felt it is"/>`)
    const wrong = await line('He wants the felt one')
    expect(refusedOf(wrong)).toContain('no message of his says "He wants the felt one"')
    await asksOn(id)
    // His chat of that turn is on no card: it is found in the chat he wrote it in.
    expect((await readThreads(flow.taskId)).threads.flatMap((t) => t.messages).filter((m) => m.text === answer)).toEqual([])
    expect(refusedOf(await line(answer))).toBe('')
    await over(id); await once(id, answer)
  }, 120_000)

  it('with no words on the line it asks on, whatever he wrote: the agent answers him beside the question, and may say so in a later turn', async () => {
    const id = await asked(`Bench wood${N}`, `Is the bench cedar or beech${N}?`, ['Cedar', 'Beech'])
    for (const [text, attrs] of [['what is the difference?', 'state="wip"'], ['no, wait', 'state="done"'], ['wait, beech', 'state="snoozed" until="2h"'], ['the lighter one please', 'state="wip"']] as const) {
      await chats(id, [text], `${attrs} latest="Explained"`)
      await asksOn(id)
      expect((await questions(id)).map((r) => [r.acted, r.options?.length]), text).toEqual([[undefined, 2]])
    }
    // The turn after, with nothing new of his on it.
    await say('And how is the path?')
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), `<walnut-card open="${id}"/>\nBeech it is, I start today.\n<walnut-card thread="${id}" state="wip" words="the lighter one please" latest="Beech it is"/>`))
    await over(id); await once(id, 'the lighter one please')
  }, 240_000)

  it('a choice\'s label alone ends nothing: his Yes was to another question of the chat, on the one card the turn wrote', async () => {
    const id = await asked(`Old shed${N}`, `Shall I burn down the old shed${N}?`, ['Yes', 'No'])
    await say('And the beds, are they dry?')
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'They are dry. Shall I water them now?'))
    await chats(id, ['Yes'], 'state="wip" latest="Beds watered"', 'The beds are watered.')
    await asksOn(id)
    expect((await questions(id))[0]!.acted).toBeUndefined()
  }, 120_000)

  it('his words of a turn that wrote no card are found in the chat by the next turn, and by an op', async () => {
    for (const how of ['line', 'op'] as const) {
      const id = await asked(`Arch ${how}${N}`, `Is the ${how} arch willow or maple${N}?`, ['Willow', 'Maple']), words = `the lighter one please, for the ${how} arch${N}`
      await say(words)
      await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'All right, I look at the prices first.'))
      expect((await readThreads(flow.taskId)).threads.flatMap((t) => t.messages).filter((m) => m.text === words), 'on no card').toEqual([])
      await asksOn(id)
      if (how === 'line') expect(refusedOf(await applyLine(`<walnut-card open="${id}"/>\nMaple it is.\n<walnut-card thread="${id}" state="wip" words="${words}" latest="Maple"/>`, true))).toBe('')
      else { const r = await op('thread_update', { id, user_words: words, reply: 'Maple it is, ordered.', state: 'done' }); expect(r.ok, JSON.stringify(r)).toBe(true) }
      await over(id); await once(id, words)
    }
  }, 240_000)

  it('marked a turn later, under a newer message of his: his answer waits for no reply, the newer one has its own, and the next question may follow', async () => {
    const id = await asked(`Porch${N}`, `Is the porch willow or maple${N}?`, ['Willow', 'Maple']), words = `the lighter one please, for the porch${N}`, news = `Any news on the porch${N}?`
    await say(words)
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'All right, I look at the prices first.'))
    await chats(id, [news], `state="done" words="${words}" latest="Maple"`, 'Maple it is, I ordered it today and it comes on Friday.')
    await over(id); await once(id, words)
    const { status5, messages } = await shown(id) as unknown as { status5: { thread: string; unanswered?: string[] }; messages: Array<{ text: string; replies?: Array<{ text: string }> }> }
    expect([status5.thread, status5.unanswered], 'the reply is his to read, and nothing says No reply yet').toEqual(['read', undefined])
    expect(messages.find((m) => m.text === news)?.replies?.map((r) => r.text)).toEqual([expect.stringContaining('Maple it is')])
    const next = await op('thread_update', { id, state: 'needs', ask: `Oil or paint for the porch${N}?`, reply: `Oil or paint for the porch${N}?`, options: [{ label: 'Oil' }, { label: 'Paint' }], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    expect(next.ok, JSON.stringify(next)).toBe(true)
    await asksOn(id)
  }, 120_000)

  it('a chat that cannot be read: the call answers inside its own limit, and nothing is written, then or later', async () => {
    const id = await asked(`Well${N}`, `Is the well cover willow or maple${N}?`, ['Willow', 'Maple']), words = `the lighter one please, for the well${N}`
    await say(words)
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'All right, I look at the prices first.'))
    const before = await thread(id)
    CHAT.hangs = true
    try {
      const no = await op('thread_update', { id, user_words: words, reply: 'Maple it is.', state: 'done' })
      expect([no.ok, JSON.stringify(no)]).toEqual([false, expect.stringContaining('could not be read just now')])
    } finally { CHAT.hangs = false }
    expect(await thread(id)).toEqual(before)
    await asksOn(id)
  }, 120_000)

  it('what he wrote while the question was still being asked answers another one, though the chat holds it later', async () => {
    const words = `the tall one, thanks${N}`
    await say(`Look at the ladder${N}.`)
    const rows = await cliTakesAndAnswers()
    await say(words)
    const made = await op('thread_create', { request: { title: 'Say where this stands' }, title: `Ladder${N}`, from: 'task', text: `Tall or short${N}?`, reply: `Tall or short${N}? I recommend tall. Once you pick, I buy it.`, options: [{ label: 'Tall' }, { label: 'Short' }], user_kind: 'user_own', user_kind_why: 'It is his own garden.' })
    const id = (made as { result: { thread: { id: string } } }).result.thread.id
    await questionAfter(await turnEnds(rows, 'The card holds the choice.'))
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'Noted.'))
    const no = await op('thread_update', { id, user_words: words })
    expect([no.ok, JSON.stringify(no)]).toEqual([false, expect.stringContaining('before it was asked')])
    await asksOn(id)
  }, 120_000)

  it('a done line with his answer keeps the card open and says so; the way it names closes it', async () => {
    const id = await asked(`Swing${N}`, `Is the swing rope or chain${N}?`, ['Rope', 'Chain']), words = `forget the swing${N}, close that card`
    await chats(id, [words], `state="done" words="${words}" latest="Closed"`, 'I order nothing.')
    await over(id)
    const line = `<walnut-card open="${id}"/>\nI ordered nothing, as you said.\n<walnut-card thread="${id}" state="done" words="${words}" latest="Nothing ordered"/>`, kept = `is kept as his answer; ${id} stays open`
    const before = (await questions(id))[0]!.acted
    // The same line again, and two turns at once: nothing changes, nothing closes.
    expect(refusedOf(await applyLine(line, true))).toContain(kept)
    for (const out of await Promise.all([applyLine(line, true), applyLine(line)])) expect(refusedOf(out)).toContain(kept)
    const t = await thread(id)
    expect([t.closed, (await questions(id))[0]!.acted]).toEqual([undefined, before]); await once(id, words)
    const closed = await op('thread_update', { id, close: 'acked', user_words: words })
    expect(closed.ok, JSON.stringify(closed)).toBe(true)
    expect((await thread(id)).closed?.how).toBe('acked')
  }, 180_000)

  it('two turns at once with the same done line, his question waiting: it ends once and the card stays open', async () => {
    const id = await asked(`Bridge${N}`, `Is the bridge willow or maple${N}?`, ['Willow', 'Maple']), words = `the lighter one please, for the bridge${N}`
    await chats(id, [words], 'state="wip" latest="Looking"')
    const line = `<walnut-card open="${id}"/>\nMaple, ordered today.\n<walnut-card thread="${id}" state="done" words="${words}" latest="Maple"/>`
    await Promise.all([applyLine(line, true), applyLine(line)])
    await over(id); await once(id, words)
    expect((await thread(id)).closed).toBeUndefined()
  }, 120_000)

  it('he changed his mind in a later turn: the newest answer stands, on an open card', async () => {
    const id = await asked(`Gate wood${N}`, `Is the gate willow or maple${N}?`, ['Willow', 'Maple']), newer = `actually, maple please${N}`
    await chats(id, ['Willow'], 'state="wip" words="Willow" latest="On it"')
    expect((await questions(id))[0]!.acted).toMatchObject({ how: 'choice', pick: { label: 'Willow' } })
    await chats(id, [newer], `state="wip" words="${newer}" latest="Maple"`, 'I changed the order to maple.')
    const t = await thread(id), m = t.messages.find((x) => x.text === newer)!, q = (await questions(id))[0]!
    expect([t.closed, q.acted, m.answers?.ask_id]).toEqual([undefined, { at: m.at, how: 'reply', ended: true }, q.askId])
    // The page reads the agent's quote on the message: no older choice is marked as his pick (request-decided.ts).
    expect((await shown(id) as unknown as { messages: Array<{ text: string; quoted?: true; onQuestion?: object }> }).messages.find((x) => x.text === newer)).toMatchObject({ quoted: true, onQuestion: { askId: q.askId, named: true } })
    expect(m.onQuestion?.pick).toBeUndefined()
    await over(id)
  }, 180_000)

  it('he asks to close it after his answer in the chat: it closes, and his answer stays his pick', async () => {
    const id = await asked(`Shed door${N}`, `Is the shed door willow or maple${N}?`, ['Willow', 'Maple']), ends = `that is all, close the shed door card${N}`
    await chats(id, ['Willow'], 'state="wip" words="Willow" latest="On it"')
    await chats(id, [ends], `state="done" words="${ends}" latest="Closed"`, 'Closed.')
    expect((await thread(id)).closed?.how).toBe('acked')
    expect((await questions(id))[0]!.acted).toMatchObject({ how: 'choice', pick: { label: 'Willow' } })
  }, 180_000)

  it('he pressed on the card, or it asks nothing: a done line with his words closes it, as ever', async () => {
    const id = await asked(`Hedge${N}`, `Is the hedge box or yew${N}?`, ['Box', 'Yew']), words = `Box please, for the hedge${N}`
    await say(words); const rows = await cliTakesAndAnswers()
    await fileThreadMessage(flow.taskId, { text: 'Box', images: [], via: 'follow-up', threadId: id, at: new Date().toISOString(), key: `press-${id}` } as never)
    await questionAfter(await turnEnds(rows, `<walnut-card open="${id}"/>\nBox it is, it costs 40.\n<walnut-card thread="${id}" state="done" words="${words}" latest="Ordered"/>`))
    await vi.waitFor(async () => expect((await thread(id)).closed?.how).toBe('acked'), { timeout: 10_000, interval: 100 })
    expect((await questions(id))[0]!.acted).toMatchObject({ how: 'choice', pick: { label: 'Box' } })
  }, 120_000)

  it('user_words on a card that asks nothing lose no reply: it is written, and the receipt says no question waited', async () => {
    await say(`Look at the rake${N}.`); const rows = await cliTakesAndAnswers()
    const made = await op('thread_create', { request: { title: 'Say where this stands' }, title: `Rake${N}`, from: 'task', text: 'The rake is blunt.', reply: 'The rake is blunt.', state: 'wip' })
    const id = (made as { result: { thread: { id: string } } }).result.thread.id
    await questionAfter(await turnEnds(rows, 'Done.'))
    const words = `sharpen the rake please${N}`
    await chats(id, [words], 'state="wip" latest="On it"', 'I start on it.')
    const done = await op('thread_update', { id, state: 'done', reply: 'The rake is sharp.', user_words: words })
    expect([done.ok, JSON.stringify(done)]).toEqual([true, expect.stringContaining('no decision waits on him')])
    const t = await thread(id)
    expect([t.state, t.reply, t.closed]).toEqual(['answered', 'The rake is sharp.', undefined])
  }, 120_000)

  it('a choice quoted out of a longer message is no pick: his answer is the whole message; the choice alone is one', async () => {
    const PICKS = ['Option blue', 'Option green']
    for (const [i, [words, quote, pick]] of ([['Not option blue, the paper boat has a blue flag.', 'option blue', undefined], ['Option green only if the paper boat has two sails, else a plain sail.', 'Option green', undefined], ['option blue.', 'option blue', 'Option blue']] as const).entries()) {
      const id = await asked(`Paper boat ${i}${N}`, `Which sail is on paper boat ${i}${N}?`, PICKS)
      await chats(id, [words], `state="wip" words="${quote}" latest="On it"`)
      const [q] = await questions(id)
      expect([q.acted?.how, q.acted?.pick?.label], words).toEqual([pick ? 'choice' : 'reply', pick])
      expect((await thread(id)).messages.map((m: { text?: string }) => m.text)).toContain(words)
      await over(id)
    }
  }, 240_000)

  it('two decisions on one card: the line names one by its id, else it is told both ids and none ends', async () => {
    const id = await asked(`Fence colour${N}`, `Is the fence grey or white${N}?`, ['Grey', 'White']), two = await asked(`Fence wood${N}`, `Is the fence larch or oak${N}?`, ['Larch', 'Oak'])
    await mergeThread(flow.taskId, two, id, 'human', { sameDecision: true } as never)
    const words = `the darker one please${N}`
    await chats(id, [words], `state="wip" words="${words}" latest="On it"`)
    await asksOn(id)
    expect((await questions(id)).filter((r) => !r.acted)).toHaveLength(2)
    const grey = (await questions(id)).find((r) => r.options?.includes('Grey'))!
    const out = await applyLine(`<walnut-card open="${id}"/>\nGrey it is.\n<walnut-card thread="${id}" state="wip" words="${words}" latest="Grey"/>`, true)
    expect(refusedOf(out)).toContain(`decision="${grey.askId}"`)
    expect(refusedOf(await applyLine(`<walnut-card open="${id}"/>\nGrey it is, ordered.\n<walnut-card thread="${id}" state="wip" words="${words}" decision="${grey.askId}" latest="Grey"/>`, true))).toBe('')
    expect((await questions(id)).filter((r) => !r.acted).map((r) => r.options)).toEqual([['Larch', 'Oak']])
    await asksOn(id)
  }, 180_000)

  it('the ops say it too: thread_update user_words, and thread_file answers; words not his answer nothing', async () => {
    const id = await asked(`Trellis${N}`, `Is the trellis steel or cane${N}?`, ['Steel', 'Cane']), words = `the natural one please${N}`
    await chats(id, [words], 'state="wip" latest="Looking"')
    const no = await op('thread_update', { id, user_words: 'He said cane, I think', reply: 'Cane it is.', state: 'done' })
    expect([no.ok, JSON.stringify(no)]).toEqual([false, expect.stringContaining('no message of his says')])
    await asksOn(id)
    const yes = await op('thread_update', { id, user_words: words, reply: 'Cane it is, tied up today.', state: 'done' })
    expect(yes.ok, JSON.stringify(yes)).toBe(true)
    await over(id); await once(id, words)
    expect((await shown(id)).status5.thread, 'the answer is his to read').toBe('read')

    const other = await asked(`Compost${N}`, `Is the compost bin wood or wire${N}?`, ['Wood', 'Wire']), told = `whatever breathes best${N}`
    // The agent's own text never answers him: not his, or from before he was asked, it stands beside the question as the
    // agent's, which still asks him, and the answer says why.
    for (const [text, why] of [['Wood', 'no message of his says'], [words, 'before it was asked']] as const) {
      const no = await op('thread_file', { text, thread: other, answers: true })
      expect([no.ok, JSON.stringify(no)], text).toEqual([true, expect.stringContaining(why)])
      await asksOn(other)
    }
    expect((await thread(other)).messages.map((m) => [m.text, m.beside])).toEqual([['Wood', true], [words, true]])
    // Filed with no word that it answers, his message stands beside the question; said to answer, it is that message.
    await say(told); await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'I see.'))
    expect((await op('thread_file', { text: told, thread: other })).ok).toBe(true)
    await asksOn(other)
    const filed = await op('thread_file', { text: told, thread: other, answers: true })
    expect(filed.ok, JSON.stringify(filed)).toBe(true)
    await over(other); await once(other, told)
  }, 240_000)

  describe('he says until when a card may wait (thread_update snooze with user_words, src/core/org/snooze-said.ts)', () => {
    const later = (ms: number) => new Date(Date.now() + ms).toISOString()
    const DAY = 86_400_000
    const told = (r: unknown) => JSON.stringify(r)
    const isAside = async (id: string) => { expect((await shown(id)).status5.thread, 'Snoozed on his page').toBe('wait'); expect(await waitingOnHim()).not.toContain(id) }
    const saysInChat = async (words: string, ...texts: string[]) => {
      for (const text of [...texts, words]) await say(text)
      await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'All right.'))
    }
    /** What is stored, without the two times that differ from press to press. */
    const kept = async (id: string) => { const { at: _a, wordsAt: _w, over: _o, ...s } = (await thread(id)).snoozed! as unknown as Record<string, unknown>; return s }

    it('the card leaves Needs you as by his own press, its question and choices kept, and comes back at the time; the same words put it away once', async () => {
      const id = await asked(`Trellis${N}`, `Is the trellis willow or maple${N}?`, ['Willow', 'Maple']), twin = await asked(`Awning${N}`, `Is the awning red or blue${N}?`, ['Red', 'Blue'])
      const words = `wait for monday to look at the trellis${N}`, until = later(3 * DAY)
      await saysInChat(words)
      // Without his words it is the agent's own wait: written, the card stays with him, and the answer says how it would go.
      const own = await op('thread_update', { id, snooze: until })
      expect(own.ok, told(own)).toBe(true)
      expect(told(own)).toContain('stays under Needs you'); expect(told(own)).toContain('user_words')
      await asksOn(id)

      const his = await op('thread_update', { id, snooze: until, user_words: words })
      expect(his.ok, told(his)).toBe(true)
      expect(told(his)).toContain('Put aside as his own Snooze'); expect(told(his)).not.toContain('answered nothing')
      await isAside(id)
      expect((await questions(id)).map((r) => [r.acted, r.options?.length]), 'the decision is not answered').toEqual([[undefined, 2]])
      const press = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${twin}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snooze: until }) })
      expect(press.status).toBe(200)
      expect(await kept(id), 'stored as his press stores it').toEqual(await kept(twin))

      // The same words again set another time (the agent read the day wrong), and it comes back by itself then.
      expect((await op('thread_update', { id, snooze: later(2_500), user_words: words })).ok).toBe(true)
      await isAside(id)
      await vi.waitFor(() => asksOn(id), { timeout: 20_000, interval: 250 })
      expect((await shown(id)).options ?? (await questions(id))[0]!.options, 'with its choices').toHaveLength(2)
      const again = await op('thread_update', { id, snooze: later(DAY), user_words: words })
      expect([again.ok, told(again)]).toEqual([false, expect.stringContaining('put this card aside once already')])
      await asksOn(id)
    }, 240_000)

    it('an unread answer beside the decision is kept unread; his Unsnooze brings both back; new words of the agent end the wait as they end his own', async () => {
      const id = await asked(`Rain barrel${N}`, `Is the barrel oak or plastic${N}?`, ['Oak', 'Plastic']), words = `leave the barrel until tomorrow${N}`
      await chats(id, [`How big is the barrel${N}?`], 'state="done" latest="Size told"', 'It holds two hundred litres, enough for a dry week.')
      const unread = async () => { const t = await thread(id); return [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => !r.acted).map((r) => r.kind).sort() }
      const before = await unread()
      expect(before).toEqual(expect.arrayContaining(['ask', 'answer']))
      await saysInChat(words)
      const his = await op('thread_update', { id, snooze: '1d', user_words: words, state: 'snoozed' })
      expect(his.ok, told(his)).toBe(true)
      await isAside(id)
      expect(await unread()).toEqual(before)
      const back = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snooze: '' }) })
      expect(back.status).toBe(200)
      await asksOn(id)
      expect(await unread()).toEqual(before)

      // He took it back himself: the words from before that put it away no more, new ones do.
      const no = await op('thread_update', { id, snooze: '1d', user_words: words })
      expect([no.ok, told(no)]).toEqual([false, expect.stringContaining('he set its snooze himself')])
      await asksOn(id)
      const again = `all right, the barrel tomorrow then${N}`
      await saysInChat(again)
      expect((await op('thread_update', { id, snooze: '1d', user_words: again })).ok).toBe(true)
      await isAside(id)
      expect((await op('thread_update', { id, reply: `The plastic barrel is sold out${N}, so only the oak one is left to buy.` })).ok).toBe(true)
      await asksOn(id)
      // News he has not seen: neither the same words nor a call that brings its own question put it away.
      expect((await op('thread_update', { id, snooze: '1d', user_words: again })).ok).toBe(false)
      const both = await op('thread_update', { id, reply: 'Pay 400 for the oak one?', state: 'needs', options: [{ label: 'Pay' }, { label: 'Wait' }], user_kind: 'user_own', user_kind_why: 'He asked to decide this himself.', snooze: '1d', user_words: again })
      expect([both.ok, told(both)]).toEqual([false, expect.stringContaining('only what he had seen')])
      await asksOn(id)
    }, 240_000)

    it('a card with only an unread answer, and a card of another task by words he wrote in the caller\'s chat', async () => {
      const id = await asked(`Hose${N}`, `Is the hose green or black${N}?`, ['Green', 'Black']), words = `the hose can wait till friday${N}`
      await fileThreadMessage(otherId, { text: words, images: [], via: 'chat', sid: OTHER_SID, at: new Date().toISOString() } as never)
      const far = await executeOp('thread_update', { id, snooze: '2d', user_words: words }, { apiBase: `${flow.base}/api/v1`, callerSid: OTHER_SID, origin: LOCAL_ORIGIN })
      expect(far.ok, told(far)).toBe(true)
      await isAside(id)
      expect((await kept(id)).by).toBe('human')

      const only = await asked(`Rake${N}`, `Is the rake wide or narrow${N}?`, ['Wide', 'Narrow']), wait = `the rake later this week${N}`
      await chats(only, ['Wide'], 'state="done" words="Wide" latest="Wide"', 'The wide rake is ordered and comes on Friday.')
      expect((await shown(only)).status5.thread).toBe('read')
      await saysInChat(wait)
      expect(told(await op('thread_update', { id: only, snooze: '2d' }))).toContain('stays under Needs you')
      expect((await shown(only)).status5.thread).toBe('read')
      expect((await op('thread_update', { id: only, snooze: '2d', user_words: wait })).ok).toBe(true)
      await isAside(only)
    }, 240_000)

    it('words that are not his, too old, or given with a decision\'s id: nothing is written', async () => {
      const id = await asked(`Shears${N}`, `Are the shears long or short${N}?`, ['Long', 'Short']), old = `the shears next week${N}`
      await fileThreadMessage(otherId, { text: old, images: [], via: 'chat', sid: OTHER_SID, at: later(-DAY - 60_000) } as never)
      await fileThreadMessage(flow.taskId, { text: old, images: [], via: 'chat', sid: SID, at: later(-DAY - 60_000) } as never)
      const before = await thread(id)
      for (const [args, why] of [
        [{ user_words: 'he will look on monday' }, 'no message of his says'], [{ user_words: old }, 'more than 24 hours ago'],
        [{ user_words: old, decision: (await questions(id))[0]!.askId }, 'answer no decision'],
      ] as const) {
        const no = await op('thread_update', { id, snooze: '3d', ...args })
        expect([no.ok, told(no)], why).toEqual([false, expect.stringContaining(why)])
      }
      expect(await thread(id)).toEqual(before)
      await asksOn(id)
    }, 120_000)
  })

  it('a decision letter\'s card asks on, and the agent is told the letter\'s own door', async () => {
    const subject = `Cedar or beech for the seat${N}?`
    await say(`Look at the seat${N}.`)
    const rows = await cliTakesAndAnswers()
    const sent = await op('human_inbox_send', { subject, type: 'action_required', markdown: `# ${subject}\n\nBoth fit the plan. I recommend Cedar, it costs less.\n\nAfter you pick: I order the wood today and start on it.`, actions: ['Cedar', 'Beech'].map((label) => ({ id: label.toLowerCase(), label })), user_kind: 'user_own', user_kind_why: 'He asked to choose it himself' })
    expect(sent.ok, JSON.stringify(sent)).toBe(true)
    await questionAfter(await turnEnds(rows, 'It is in your inbox.'))
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.letter && !x.letter.done && x.ask === subject)!
    for (const text of ['no, wait', 'what is the difference?']) { await chats(t.id, [text], 'state="wip" latest="Explained"'); await asksOn(t.id) }
    const out = await applyLine(`<walnut-card open="${t.id}"/>\nOn it.\n<walnut-card thread="${t.id}" state="wip" words="what is the difference?" latest="On it"/>`, true)
    expect(refusedOf(out)).toContain('human_inbox_answer')
    await asksOn(t.id)
    expect((await thread(t.id)).letter?.done).toBeUndefined()
  }, 180_000)
})
