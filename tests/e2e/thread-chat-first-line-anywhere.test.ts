/**
 * His chat-only follow-up joins the one card the turn's lines wrote, wherever its line stands in the
 * reply (chat-first with threads_reply_is_card: src/core/org/thread-chat-first.ts, placed from
 * thread-for-now.ts settleForNow). 2026-12-17 QA with a real session: the reply wrote its one line on
 * the open card with more words after it, the store wrote it ("reply card lines applied"), and the
 * placement read the reply by the old tail rule, saw no line, and left his follow-up as chat ("On no
 * thread, kept as chat: #2"). The mock walk (thread-agent-files-chat.test.ts) always ended its reply on
 * its line, so it never showed.
 *
 *   (a) his compost question; the session opens a thread for it (thread_create from chat: his held chat
 *       names no id a line could write), and the reply's line for it stands mid-reply: one card "Compost".
 *   (b) his follow-up; the Stop check reads the reply's shape (text, the line, text), then the turn
 *       ends on words after its one Compost line: the follow-up joins Compost, never kept as chat.
 *   (c) his follow-up again; only the Stop check read the line (the end's own words hold none: the
 *       held line the end writes): it joins Compost too.
 *   (d) his next question, answered twice in one turn on the Compost card, both lines state="update": the
 *       answer stands under that question, never under the one before it, and holds both pieces
 *       (2026-12-23, production: the line was written 41 ms before his question joined, so the answer was
 *       filed under his older one, his question read WIP, and the second piece had replaced the first).
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end. Mocked: constants,
 * the daemon file reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-first-anywhere', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { bus, EventNames } from '../../src/core/event-bus.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { threadIdNow } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { chatFirstInForce } from '../../src/core/org/thread-one-matter.js'
import { cliTakesAndAnswers, filedUnderNow, flow, noticeTurnEnds, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000cf31'
const PROJECT = 'Garden'
/** The thread his message's provisional id names now: the card it joined (its id is in that card's `was`), else itself. */
const joinedTo = async (id: string) => threadIdNow(await readThreads(flow.taskId), id)
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: await filedUnderNow(rows[0]!) } }
/** One message of the turn as the runner streams it, before the turn's end. */
const streams = (delta: string, msgId: string) => bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, taskId: flow.taskId, delta, msgId }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
const line = (id: string, latest: string) => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`

beforeAll(async () => {
  await startFlow({
    sid: SID, title: 'Garden lead', project: PROJECT,
    task: async (base) => {
      const api = async (method: string, path: string, body: unknown) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<{ task: { id: string } }>
      await api('POST', '/api/tasks', { title: 'Turn the compost', project: PROJECT, source: 'local' })
      return (await api('POST', '/api/v1/org/contact', { to: PROJECT })).task.id
    },
  })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(chatFirstInForce()).toBe(true); expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
}, 180_000)
afterAll(stopFlow)

describe('his follow-up joins the card the turn wrote, wherever its line stands', () => {
  let compost = ''

  it('(a) the session opens his question, its line mid-reply: one card', async () => {
    const q = await asks('How often should I turn the compost heap?')
    compost = await opensHisChat('Compost', { tldr: 'Turn it every week or two.' })
    await stopHook(`<walnut-card open="${compost}"/>\nx\n${line(compost, 'Turn it every week or two.')}\n\nx`)
    await questionAfter(await turnEnds(q.rows, `<walnut-card open="${compost}"/>\nEvery week or two.\n<walnut-card thread="${compost}" title="Compost" state="answered" latest="Turn it every week or two."/>\n\nTurning adds air.`))
    await vi.waitFor(async () => expect((await thread(compost))?.chatOnly).toBeUndefined(), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.title).toBe('Compost')
  }, 60_000)

  it('(b) a follow-up whose reply has words after its one line: it joins the card, never kept as chat', async () => {
    const q = await asks('the heap is one metre wide')
    expect(q.id).not.toBe(compost)
    await stopHook(`x\n\n${line(compost, 'One metre is a good size.')}\n\nx`)
    await questionAfter(await turnEnds(q.rows, `A one metre heap is a good size.\n\n${line(compost, 'One metre is a good size.')}\n\nYou can still reach the middle with a fork.`))
    await vi.waitFor(async () => expect((await joinedTo(q.id)), 'joined, never removed as chat').toBe(compost), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.messages.map((m) => m.text)).toContain('the heap is one metre wide')
    const next = await asks('it is mostly leaves')
    expect(next.rows[0]!.message).not.toContain('kept as chat')
    expect(next.rows[0]!.message).toContain(`Put on ${compost}: #2 "the heap is one metre wide"`)
    // (c) only the Stop check read its line: the end's own words hold none, the held line is written.
    await stopHook(`x\n\n${line(compost, 'Mostly leaves: add greens.')}\n\nx`)
    await questionAfter(await turnEnds(next.rows, 'Add some greens and keep it damp.'))
    await vi.waitFor(async () => expect((await joinedTo(next.id)), 'joined by the held line, never removed as chat').toBe(compost), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.latest).toContain('Mostly leaves')
  }, 90_000)

  it('(d) a question answered in two pieces of one turn: both stand under that question, none under the one before', async () => {
    // state="update" and a reply kept per message: what production runs.
    await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true, threads_card_stream: true, reply_thread_line: true, reply_turn_threads: true })
    await vi.waitFor(() => { expect(replySaidNow()).toBe(true); expect(threadsRequestsNow()).toBe(true) }, { timeout: 5000 })
    const q = await asks('Is it too wet when it smells?')
    expect(q.id).not.toBe(compost)
    const piece = (words: string, latest: string) => `<walnut-card open="${compost}"/>\n${words}\n<walnut-card thread="${compost}" state="update" latest="${latest}"/>`
    const one = piece('Yes, a bad smell means it is too wet.', 'Too wet when it smells'), two = piece('Mix in dry leaves to fix it.', 'Mix in dry leaves')
    await stopHook(two)
    streams(one, 'msg-wet-1')
    streams(two, 'msg-wet-2')
    await questionAfter(await turnEnds(q.rows, two))
    await vi.waitFor(async () => expect(await joinedTo(q.id)).toBe(compost), { timeout: 20_000, interval: 100 })
    const t = (await thread(compost))!
    const asked = t.messages.find((m) => m.text === 'Is it too wet when it smells?')!
    expect(asked.replies?.map((r) => r.text), 'one answer, both pieces, a blank line between').toEqual(['Yes, a bad smell means it is too wet.\n\nMix in dry leaves to fix it.'])
    // The switches turned on here also give his older messages the replies their stored answers make: none of this turn's words is among them.
    const words = (m: (typeof t.messages)[number]) => [m.answer?.text, ...(m.replies ?? []).map((r) => r.text)].join('\n')
    for (const m of t.messages) if (m !== asked) expect(words(m), `this turn's words under "${m.text}"`).not.toMatch(/bad smell|dry leaves to fix/)
  }, 90_000)

  it('(e) the next question answered whole, then more words in a turn of the session\'s own: each reply stands once, the older question gains none', async () => {
    const all = async () => (await thread(compost))!.messages.flatMap((m) => (m.replies ?? []).map((r) => ({ under: m.text, text: r.text })))
    const q = await asks('Can I add coffee grounds?')
    const yes = 'Yes, coffee grounds are fine in thin layers. They break down quickly and feed the worms.'
    await stopHook(line(compost, 'Coffee grounds are fine'))
    await questionAfter(await turnEnds(q.rows, `<walnut-card open="${compost}"/>\n${yes}\n${line(compost, 'Coffee grounds are fine')}`))
    await vi.waitFor(async () => expect(await joinedTo(q.id)).toBe(compost), { timeout: 20_000, interval: 100 })
    expect((await all()).filter((r) => r.text === yes)).toEqual([{ under: 'Can I add coffee grounds?', text: yes }])
    // A turn no message of his started.
    const more = 'One more thing on the grounds: mix them with dry leaves, or they mat together and go sour.'
    await questionAfter(await noticeTurnEnds('<walnut-message kind="notice" from="Walnut">The bin was emptied.</walnut-message>', `<walnut-card open="${compost}"/>\n${more}\n${line(compost, 'Mix grounds with dry leaves')}`))
    await vi.waitFor(async () => expect((await all()).filter((r) => r.text === more)).toEqual([{ under: 'Can I add coffee grounds?', text: more }]), { timeout: 20_000, interval: 100 })
    expect((await all()).filter((r) => r.under === 'Is it too wet when it smells?')).toHaveLength(1)
  }, 90_000)

  it('(g) a decision line a later message of the turn replaces with an answer: the answer stands under his question', async () => {
    const q = await asks('How often do I turn it?')
    expect(q.id).not.toBe(compost)
    const yes = 'Turn it every two weeks while it is warm, and once a month in winter.'
    const one = `<walnut-card open="${compost}"/>\nThat depends on how much work you want.\n<walnut-card thread="${compost}" state="needs" ask="Turn it weekly?" options="Weekly; Monthly" kind="user_own" why="how much of his own time it takes is his call" latest="How often to turn it is his call"/>`
    const two = `<walnut-card open="${compost}"/>\n${yes}\n${line(compost, 'Turn it every two weeks')}`
    await stopHook(two)
    streams(one, 'msg-turn-1')
    streams(two, 'msg-turn-2')
    await questionAfter(await turnEnds(q.rows, two))
    await vi.waitFor(async () => expect(await joinedTo(q.id)).toBe(compost), { timeout: 20_000, interval: 100 })
    const t = (await thread(compost))!
    const under = t.messages.filter((m) => (m.replies ?? []).some((r) => r.text?.includes(yes))).map((m) => m.text)
    expect(under, 'under the question it answers, once').toEqual(['How often do I turn it?'])
  }, 90_000)

  it('(f) a question answered above a decision line: the answer stands under it, and the decision still asks him', async () => {
    const q = await asks('Does the bin need a lid?')
    expect(q.id).not.toBe(compost)
    const yes = 'Yes, a lid keeps the rain out, and the heap stays warm enough to rot down.'
    const text = `<walnut-card open="${compost}"/>\n${yes}\n<walnut-card thread="${compost}" state="needs" ask="Buy a lid for the bin?" options="Buy the lid; Leave it open" kind="spending" why="the lid costs money, which only he can spend" latest="A lid keeps the rain out; buying one is his call"/>`
    await stopHook(text)
    await questionAfter(await turnEnds(q.rows, text))
    await vi.waitFor(async () => expect(await joinedTo(q.id)).toBe(compost), { timeout: 20_000, interval: 100 })
    const t = (await thread(compost))!
    expect({ state: t.state, options: t.options?.map((o) => o.label) }).toEqual({ state: 'needs', options: ['Buy the lid', 'Leave it open'] })
    const under = t.messages.filter((m) => (m.replies ?? []).some((r) => r.text?.includes(yes))).map((m) => m.text)
    expect(under, 'under the question it answers, once').toEqual(['Does the bin need a lid?'])
  }, 90_000)
})
