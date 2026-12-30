/**
 * A turn that starts with a new chat message of his, on a card another message opened, and asks him a decision there by
 * thread_update: the words its reply says above its needs line stand once, in that decision, under his new message
 * (2026-12-27: they stood twice, as the answer of his new message and joined to the decision under the older Request).
 *
 * What's real: server, routes, stores, the ops, the send path, the turn end. Mocked: constants, the daemon file reader,
 * the CLI. Garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-decision-new-request-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { questionsOn } from '../../src/core/org/asked-answer.js'
import { patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { _resetThreadsBackendForTesting, threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { QueuedMessage } from '../../src/core/session-message-queue.js'
import { cliStarts, cliTakes, cliTakesAndAnswers, flow, of, opensHisChat, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a5c07'
const WHY = 'Chestnut lasts forty years in wet ground. Pine is a third of the price and lasts eight.'
const FIRST = 'The old posts are rotten at the foot.'
const CLOSING = 'The sawmill holds both until Friday.'
/** Each case asks about a thing of its own: a question he answered on another card is never put to him again. */
let thing = ''
const LABELS = ['Chestnut', 'Pine']

const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
/** Every Request of the card, with his words and what the node said under it. */
const requests = async (id: string) => {
  const t = await card(id)
  return requestsOf(t).map((r) => ({
    his: t.messages.filter((m) => r.messageIds.includes(m.id)).map((m) => m.text), said: r.replies.map((x) => [x.kind, x.text, x.acted?.how ?? null, ...(x.for?.length ? [{ for: x.for }] : [])]),
  }))
}
const waits = async (id: string) => status5Of(await card(id) as never, Date.now()).unanswered ?? []
const asks = async (id: string): Promise<string> => {
  const r = await executeOp('thread_update', { id, state: 'needs', ask: `Which wood for the ${thing}?`, reply: WHY, options: [{ label: LABELS[0], recommended: true, detail: 'Dearer, forty years.' }, { label: LABELS[1], detail: 'Cheap, eight years.' }], user_kind: 'spending', user_kind_why: 'it is his money' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return JSON.stringify(r)
}
/** The questions of the card that wait on him, each with its id. */
const waiting = async (id: string) => questionsOn(await card(id))
const opens = (id: string) => `<walnut-card open="${id}"/>`
const needs = (id: string) => `<walnut-card thread="${id}" needs="you" options="${LABELS[0]} (recommended); ${LABELS[1]}" kind="spending" why="it is his money" latest="Which wood for the ${thing}"/>`
const ends = async (rows: QueuedMessage[], reply: string) => {
  await questionAfter(await turnEnds(rows, reply))
  await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
}

/** The thing this case asks about, named in his words too. */
const about = (what: string, onDb: boolean): string => (thing = onDb ? `${what} by the pond` : what)
async function starts(text: string): Promise<QueuedMessage[]> {
  await say(text)
  const rows = await cliTakes()
  cliStarts(rows)
  return rows
}
/** A card his first message opened, answered in a turn of its own. */
async function standing(first: string): Promise<string> {
  const rows = await starts(first)
  const id = await opensHisChat(first.slice(0, 30))
  await ends(rows, `${opens(id)}\n\n${FIRST}\n\n<walnut-card thread="${id}" state="done" latest="Posts are rotten"/>`)
  return id
}
const ONE = [['ask', `${WHY}\n\n${CLOSING}`, null]]

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Fence helper', project: 'Garden' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Fence plan.'
  await setTag(true, { ...LIVE_THREADS_FLAGS })
}, 60_000)
afterAll(stopFlow)

/** Every place the closing words stand on the card: once, with the decision, whatever Request it is under. */
const once = async (id: string) => (await requests(id)).flatMap((r) => r.said).filter((r) => (r[1] as string).includes(CLOSING))
/** The turn as every case ends it: the card's opening line, the sentence, the needs line. */
const closes = (id: string) => `${opens(id)}\n\n${CLOSING}\n\n${needs(id)}`

describe.each([['the JSON files', false], ['the database', true]] as const)('the words above a needs line and the decision of the same turn, on %s', (_store, onDb) => {
  beforeAll(async () => { _resetThreadsBackendForTesting(onDb); await readThreads(flow.taskId); expect(threadsDbOnNow()).toBe(onDb) })

  it('his new chat message the card takes: once, in the decision, which answers that message', async () => {
    const x = about('fence posts', onDb), first = `How are the ${x}?`, next = `What should the new ${x} be made of?`
    const id = await standing(first)
    const rows = await starts(next)
    await asks(id)
    await ends(rows, closes(id))
    expect(await requests(id)).toEqual([{ his: [first], said: [['answer', FIRST, null]] }, { his: [next], said: ONE }])
    expect(await waits(id)).toEqual([])
    // His pick answers that one decision, and his sentence says the choice's name alone.
    await say(LABELS[0]!, id)
    expect((await requests(id)).flatMap((r) => r.said).filter((r) => r[0] === 'ask' && !r[2])).toEqual([])
    await ends(await cliTakesAndAnswers(), `Ordered.\n\n<walnut-card thread="${id}" state="done" latest="Chestnut ordered"/>`)
  }, 120_000)

  it('the same with no thread_update: the decision is the sentence, under his new message', async () => {
    const x = about('gate', onDb), first = `How is the ${x}?`, next = `What should the new ${x} be made of?`
    const id = await standing(first)
    const rows = await starts(next)
    await ends(rows, closes(id))
    expect(await requests(id)).toEqual([{ his: [first], said: [['answer', FIRST, null]] }, { his: [next], said: [['ask', CLOSING, null]] }])
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it('the line in an earlier message of the turn than the thread_update: once', async () => {
    const x = about('trellis', onDb), first = `How is the ${x}?`, next = `What should the new ${x} be made of?`
    const id = await standing(first)
    const rows = await starts(next)
    await streamMessage(closes(id), rows)
    await asks(id)
    await streamMessage('Both are on the card.')
    await questionAfter(await resultEnds(rows, 'Both are on the card.'))
    expect((await requests(id))[1]!.said).toEqual(ONE)
    expect(await once(id)).toEqual(ONE)
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it('the line stored early by a held reply, before the thread_update: both wait, the call names the early one, and its id ends it', async () => {
    const x = about('arbour', onDb), first = `How is the ${x}?`, next = `What should the new ${x} be made of?`
    const id = await standing(first)
    const rows = await starts(next)
    // A line that cannot be read holds the reply, whose decision is stored while the turn goes on.
    const reply = `${closes(id)}\n<walnut-card thread="${id}" needs="you"/>`
    await streamMessage(reply, rows)
    expect((await stopHook(reply)).decision).toBe('block')
    await vi.waitFor(async () => expect((await card(id)).state).toBe('needs'), { timeout: 10_000, interval: 50 })
    // The line gives no question, so nothing says the two are one but the agent.
    const [early] = await waiting(id), told = await asks(id)
    expect(await waiting(id)).toHaveLength(2)
    expect(told).toContain(early!.askId!)
    await patchThread(flow.taskId, id, { supersedes: [early!.askId!] } as never, `task:${flow.taskId}`)
    await streamMessage('Both are on the card.')
    await questionAfter(await resultEnds(rows, 'Both are on the card.'))
    expect((await waiting(id)).map((r) => r.ask)).toEqual([`Which wood for the ${x}?`])
    expect(await once(id), 'the words of the early one stay, once').toHaveLength(1)
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it('a question a held reply stored early, then another one with the same choices and the same sentence: both wait', async () => {
    const x = about('coop', onDb), first = `How is the ${x}?`, next = `What should the new ${x} be made of?`, early = `Which wood for the floor of the ${x}?`
    const id = await standing(first)
    const rows = await starts(next)
    const reply = `${opens(id)}\n\n${CLOSING}\n\n${needs(id).replace(' needs=', ` ask="${early}" needs=`)}\n<walnut-card thread="${id}" needs="you"/>`
    await streamMessage(reply, rows)
    expect((await stopHook(reply)).decision).toBe('block')
    await vi.waitFor(async () => expect((await card(id)).ask).toBe(early), { timeout: 10_000, interval: 50 })
    await asks(id)
    const last = closes(id)
    await streamMessage(last)
    await questionAfter(await resultEnds(rows, last))
    const said = (await card(id)).messages.flatMap((m) => (m as { replies?: Array<{ kind: string; ask?: string; text: string; acted?: { how: string } }> }).replies ?? []).filter((r) => r.kind === 'ask')
    expect(said.map((r) => [r.ask, r.acted?.how ?? null])).toEqual(expect.arrayContaining([[early, null], [`Which wood for the ${x}?`, null]]))
    expect(said).toHaveLength(2)
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it('a card opened by this very message: once', async () => {
    const x = about('bench', onDb), his = `Which wood for the ${x}?`
    const rows = await starts(his)
    const id = await opensHisChat(his.slice(0, 30))
    await asks(id)
    await ends(rows, closes(id))
    expect(await requests(id)).toEqual([{ his: [his], said: ONE }])
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it('a card the turn opened with the decision itself, his chat put on it by the line: once', async () => {
    const x = about('stool', onDb), his = `Which wood for the ${x}, do you think?`
    const rows = await starts(his)
    const r = await executeOp('thread_create', { request: { title: 'Say where this stands' }, from: 'node', title: `Wood for the ${x}`, tldr: 'Chestnut or pine.', description: `The wood the ${x} is made of.`, text: `Which wood for the ${x}?`, reply: WHY, state: 'needs', options: [{ label: LABELS[0], recommended: true, detail: 'Dearer, forty years.' }, { label: LABELS[1], detail: 'Cheap, eight years.' }], user_kind: 'user_own', user_kind_why: 'It is his own garden.' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const { id } = (r as { result: { thread: { id: string } } }).result.thread
    await ends(rows, closes(id))
    expect(await once(id)).toHaveLength(1)
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it.each([['both before the thread_update', 'pergola'], ['the second after it', 'swing'], ['with no thread_update', 'ladder']])('two chat messages of his in the turn, %s: once, with the last, and neither waits for a reply', async (how, what) => {
    const x = about(what, onDb), first = `How is the ${x}?`, a = `What should the new ${x} be made of?`, b = `And how long does that last for the ${x}?`
    const id = await standing(first)
    const rows = await starts(a)
    const second = async () => { await say(b); const more = await cliTakes(); cliStarts(more); rows.push(...more) }
    if (what === 'swing') { await asks(id); await second() } else { await second(); if (what === 'pergola') await asks(id) }
    await ends(rows, closes(id))
    // The last of the two has it, and the reply names the other.
    const other = requestsOf(await card(id)).at(-2)!.no
    expect((await requests(id)).slice(1)).toEqual([{ his: [a], said: [] }, { his: [b], said: [['ask', what === 'ladder' ? CLOSING : ONE[0]![1], null, { for: [other] }]] }])
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it('an older message only told of work, which the thread_update\'s decision answered: the decision goes under his new message and still names it', async () => {
    const x = about('stile', onDb), first = `Tell me when the ${x} can go in`, next = `Which wood is it then for the ${x}?`
    const rows = await starts(first)
    const id = await opensHisChat(first.slice(0, 30))
    await ends(rows, `I look into it.\n\n<walnut-card thread="${id}" state="wip" needs="nothing" latest="Looking into it"/>`)
    const more = await starts(next)
    await asks(id)
    expect(await waits(id)).toEqual([])
    await ends(more, closes(id))
    const no = requestsOf(await card(id))[0]!.no
    expect(await requests(id)).toEqual([{ his: [first], said: [['update', 'I look into it.', 'told']] }, { his: [next], said: [[...ONE[0]!, { for: [no] }]] }])
    expect(await waits(id)).toEqual([])
  }, 90_000)

  it.each([['a thread_update', 'porch'], ['a line', 'jetty']])('asked by %s, then again by a line of a later turn with another draft of the text he approves: that draft alone to decide on, the first his to read under his message', async (by, what) => {
    const x = about(what, onDb), first = `Write to the sawmill about the ${x}.`, ask = `Which wood for the ${x}?`
    const OLD = `This goes out in your name:\n\n> Good morning, the old boards of the ${x} are rotten at the foot and we need new ones before the winter.\n\n> Please hold both woods.`, NEW = `This goes out in your name:\n\n> Good morning, please hold both woods for the ${x}.`
    const asksIt = (id: string) => needs(id).replace(' needs=', ` ask="${ask}" needs=`)
    const rows = await starts(first)
    const id = await opensHisChat(first.slice(0, 30))
    if (by === 'a line') await ends(rows, `${opens(id)}\n\n${OLD}\n\n${asksIt(id)}`)
    else {
      const r = await executeOp('thread_update', { id, state: 'needs', ask, reply: OLD, options: LABELS.map((label) => ({ label })), user_kind: 'spending', user_kind_why: 'it is his money' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      await ends(rows, `${opens(id)}\n${asksIt(id)}`)
    }
    const was = await card(id)
    expect([was.reply, was.state]).toEqual([OLD, 'needs'])
    // The next turn starts with a message of his about something else, and its reply asks the waiting decision again.
    const more = await starts(`Is the ladder by the ${x} back?`)
    await ends(more, `${opens(id)}\n\n${NEW}\n\n${asksIt(id)}`)
    const now = await card(id), said = now.messages.flatMap((m) => (m as { replies?: Array<{ kind: string; text: string; askId?: string; acted?: { how: string } }> }).replies ?? []).filter((r) => r.text === OLD || r.text === NEW)
    expect([now.reply, now.ask, now.askId]).toEqual([NEW, ask, was.askId])
    // The first draft is all he was told under his message, and no code judges whether it answered him: a message of its own till he acts (ask-wordings.ts).
    expect(said.map((r) => [r.kind, r.text, r.acted?.how ?? null, r.askId])).toEqual([['answer', OLD, null, was.askId], ['ask', NEW, null, was.askId]])
    // The page and the phone are served the first draft whole, for the line under the new one; an agent's read is not.
    const served = async (headers: Record<string, string> = {}) => ((await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`, { headers })).json()) as { threads: Array<{ id: string; askEarlier?: Array<{ text: string }> }> }).threads.find((v) => v.id === id)!
    expect((await served()).askEarlier?.map((v) => v.text)).toEqual([OLD])
    expect(await served({ 'x-walnut-caller-sid': SID })).not.toHaveProperty('askEarlier')
  }, 120_000)

  it('a text he approves longer than a card\'s head, given to thread_update: whole in the decision, on the card and where it is read', async () => {
    const x = about('barn', onDb), first = `Write to the roofer about the ${x}.`, ask = `Send this to the roofer about the ${x}?`
    const LONG = `This goes out in your name:\n\n> ${Array.from({ length: 180 }, (_v, i) => `Tile ${i} of the ${x} is loose.`).join(' ')}\n\n> The last line of the letter.`
    const update = (reply: string) => executeOp('thread_update', { id, state: 'needs', ask, reply, options: LABELS.map((label) => ({ label })), user_kind: 'spending', user_kind_why: 'it is his money' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(LONG.length).toBeGreaterThan(4000)
    const rows = await starts(first)
    const id = await opensHisChat(first.slice(0, 30))
    expect((await update('x'.repeat(16_001))).ok).toBe(false)
    const r = await update(LONG)
    expect(r.ok, JSON.stringify(r).slice(0, 400)).toBe(true)
    await ends(rows, `${opens(id)}\n${needs(id)}`)
    const t = await card(id), body = await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json() as { threads: Array<{ id: string; replyWhole?: string }> }
    expect([t.replyWhole, t.reply!.length <= 2000, (await requests(id)).at(-1)!.said]).toEqual([LONG, true, [['ask', LONG, null]]])
    expect(body.threads.find((v) => v.id === id)?.replyWhole).toBe(LONG)
  }, 90_000)

  it('a needs line with no words of its own: the decision is his new message\'s answer', async () => {
    const x = about('shed', onDb), first = `How is the ${x}?`, next = `What should the new ${x} be made of?`
    const id = await standing(first)
    const rows = await starts(next)
    await asks(id)
    await ends(rows, `${opens(id)}\n${needs(id)}`)
    expect((await requests(id)).map((r) => r.said)).toEqual([[['answer', FIRST, null]], [['ask', WHY, null]]])
    expect(await waits(id)).toEqual([])
  }, 90_000)
})
