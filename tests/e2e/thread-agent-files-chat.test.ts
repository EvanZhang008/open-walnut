/**
 * His chat message is chat until the agent tracks it (experiment threads_chat_first, part 2 of
 * threads_agent_files: src/core/org/thread-chat-first.ts). The walk, on a project's lead:
 *
 *   (a) his compost question; the reply opens it with a line on the id the note offered: one thread "Compost".
 *   (b) "also fix the tomato label" and "and the acme order" in one turn; the reply writes one Compost
 *       line: both go on Compost in that reply's turn (the card keeps the state its line gave it), still
 *       one card in GET /api/v1/tasks/:id/threads, and the next message names them once.
 *   (b2) his follow-up question in a turn of its own, the reply's one line on the open, answered Compost
 *       card: it joins Compost, never left as chat (2026-12-17 QA: with threads_each_question the join
 *       with no reply turn was refused as his own question, so it fell to chat).
 *   (c) "thanks, how is the weather"; the reply writes no line: no new thread in the list, the session's
 *       next message carries the reminder once, and the lead's unanswered-message record holds it.
 *
 * What's real: server, routes, stores, the send path, the turn end. Mocked: constants, the daemon file
 * reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-first', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { threadIdNow } from '../../src/core/org/threads-model.js'
import { chatFirstNow } from '../../src/core/org/thread-agent-files.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { readUserAsks } from '../../src/core/sessions/user-asks.js'
import { cliTakesAndAnswers, filedUnder, flow, hintOf, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000cf21'
const PROJECT = 'Garden'
const threads = async () => (await readThreads(flow.taskId)).threads
/** The thread his message's provisional id names now: the card it joined (its id is in that card's `was`), else itself. */
const joinedTo = async (id: string) => threadIdNow(await readThreads(flow.taskId), id)
const thread = async (id: string) => (await threads()).find((t) => t.id === id)
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
/** His open cards as the phone reads them (the frozen /api/v1): a merged record comes back closed, pointing at its card, as after any merge. */
const listed = async () => ((await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json()) as { threads: Array<{ id: string; title: string; state: string; closed?: unknown; mergedInto?: { id: string } }> }).threads.filter((t) => !t.closed && !t.mergedInto)
let judged = 0

beforeAll(async () => {
  await startFlow({
    sid: SID, title: 'Garden lead', project: PROJECT,
    task: async (base) => {
      const api = async (method: string, path: string, body: unknown) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<{ task: { id: string } }>
      await api('POST', '/api/tasks', { title: 'Turn the compost', project: PROJECT, source: 'local' })
      return (await api('POST', '/api/v1/org/contact', { to: PROJECT })).task.id
    },
  })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_agent_files: true, threads_chat_first: true, threads_each_question: true })
  await vi.waitFor(() => expect(chatFirstNow()).toBe(true), { timeout: 5000 })
  // No judge runs with the switch on: a call is counted.
  setAuditReadOverride('join', async () => { judged += 1; return '' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
}, 60_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  await stopFlow()
})

describe('his chat message is chat until the agent tracks it', () => {
  let compost = ''

  it('(a) the reply opens his question with a line on the offered id: one thread', async () => {
    const q = await asks('How often should I turn the compost heap?')
    compost = q.id
    const hint = hintOf(q.rows[0])
    expect(hint).toContain(`is chat until a thread takes it; ${compost} if you open one for it.`)
    expect(hint).not.toContain('End with')
    await questionAfter(await turnEnds(q.rows, `Every week or two.\n\n<walnut-card thread="${compost}" state="answered" title="Compost"/>`))
    await vi.waitFor(async () => expect((await thread(compost))?.chatOnly).toBeUndefined(), { timeout: 20_000, interval: 100 })
    const t = (await thread(compost))!
    expect(t.title).toBe('Compost')
    expect(t.forNow).toBeUndefined()
    expect((await listed()).map((c) => c.id)).toEqual([compost])
  }, 60_000)

  it('(b) two messages in one turn and one Compost line: both on Compost, the line\'s state kept, still one card', async () => {
    await say('also fix the tomato label')
    await say('and the acme order')
    const rows = await cliTakesAndAnswers()
    expect(rows.length).toBe(2)
    const fresh = rows.map((r) => filedUnder(r))
    for (const id of fresh) expect(id).not.toBe(compost)
    await questionAfter(await turnEnds(rows, `Both done.\n\n<walnut-card thread="${compost}" state="answered" summary="Tomato label fixed; acme order placed."/>`))
    await vi.waitFor(async () => expect((await joinedTo(fresh[1]!))).toBe(compost), { timeout: 20_000, interval: 100 })
    const c = (await thread(compost))!
    expect(c.messages.map((m) => m.text)).toEqual(['How often should I turn the compost heap?', 'also fix the tomato label', 'and the acme order'])
    // Joined in the reply's turn, which answered them (review N1): the card keeps the state the node's line gave it.
    expect(c.state).toBe('answered')
    expect((await listed()).map((x) => x.id)).toEqual([compost])
  }, 60_000)

  it('(b2) his follow-up question in a later turn, one line on the answered Compost card: it joins Compost', async () => {
    const q = await asks('What if my heap is only one metre wide?')
    expect(q.id).not.toBe(compost)
    // (b)'s end named where his two messages went, once, on this next message.
    expect(q.rows[0]!.message).toContain(`Put on ${compost}: "also fix the tomato label"; "and the acme order".`)
    await questionAfter(await turnEnds(q.rows, `Still every week or two.\n\n<walnut-card thread="${compost}" state="answered" summary="A one metre heap: turn every week or two."/>`))
    await vi.waitFor(async () => expect((await joinedTo(q.id)), 'joined, never removed as chat').toBe(compost), { timeout: 20_000, interval: 100 })
    const c = (await thread(compost))!
    expect(c.messages.map((m) => m.text)).toContain('What if my heap is only one metre wide?')
    expect(c.state).toBe('answered')
    expect((await listed()).map((x) => x.id)).toEqual([compost])
  }, 60_000)

  it('(c) a remark and a reply with no line: no new thread, the reminder once, his words kept owed', async () => {
    const r = await asks('thanks, how is the weather')
    const p = r.id
    expect(p).not.toBe(compost)
    // (b2)'s end named where his question went, once, on this next message.
    expect(r.rows[0]!.message).toContain(`Put on ${compost}: "What if my heap is only one metre wide?"`)
    await questionAfter(await turnEnds(r.rows, 'Sunny all week.'))
    await vi.waitFor(async () => expect(await thread(p)).toBeUndefined(), { timeout: 20_000, interval: 100 })
    expect((await listed()).map((x) => x.id)).toEqual([compost])
    // The lead keeps his unanswered messages (sessions/user-asks.ts filesUserAsks): this one is there.
    expect((await readUserAsks(flow.taskId)).asks.map((a) => a.text)).toContain('thanks, how is the weather')
    // The next message carries the reminder once; the one after it, not again.
    const next = await asks('what about the acme invoice?')
    expect(next.rows[0]!.message).toContain('On no thread, kept as chat: "thanks, how is the weather"')
    await questionAfter(await turnEnds(next.rows, 'It came Monday.'))
    const after = await asks('ok')
    expect(after.rows[0]!.message).not.toContain('On no thread, kept as chat: "thanks, how is the weather"')
    await questionAfter(await turnEnds(after.rows, 'Good.'))
    expect(judged).toBe(0)
  }, 90_000)

  // src/core/org/reply-card-stop.ts: its loop of owed lines skips a thread for which thread-agent-files.ts
  // owesNoLine is true; without it the Stop check asked "your reply holds no card line" for his chat message.
  it('the Stop check holds no turn for a chat-only message the reply left as chat', async () => {
    const r = await asks('is it too cold for the tomato seedlings?')
    const s = await stopHook('Not yet, keep them inside at night.')
    await questionAfter(await turnEnds(r.rows, 'Not yet, keep them inside at night.'))
    expect(s.decision).not.toBe('block')
  }, 60_000)
})
