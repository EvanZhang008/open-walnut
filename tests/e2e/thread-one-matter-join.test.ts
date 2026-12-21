/**
 * One matter, one card, his own messages (experiment threads_one_matter, src/core/org/thread-one-matter.ts;
 * 2026-11-30, the user, the third time that day: his follow-ups on one subject each opened a card).
 * The session he talks to judges, in the reply that answers his message, whether he is still on an
 * open thread's subject: his chat message is chat until a thread takes it, and a reply whose lines
 * write one thread takes it there (src/core/org/thread-chat-first.ts). On a real server, the real
 * card-line path (tests/helpers/reply-card-flow.ts): he types, the CLI takes the line, the turn ends.
 *
 *   - his first question is opened by the session (thread_create from chat); his follow-up question is
 *     chat, the reply that answers it writes the open thread's line: one
 *     card, his two messages and both answers under it, answered, the provisional id still naming it;
 *   - an objection to the answer just given (no question mark) joins the same way, and the kept
 *     card stays answered, never working with nothing owed;
 *   - the op's join mid-turn carries the turn as the line's does;
 *   - a join onto a thread waiting on his decision, or a node's filing of his free words onto it,
 *     is refused in words that say to leave it apart, and the decision stays as he sees it;
 *   - switch off: today's note (his question its own thread, the join offered as a call).
 *
 * What's real: server, routes, task and threads stores, the send path, the turn end, the card lines,
 * the answers read from the transcript. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-one-matter-join', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { threadIdNow, type OrgThread } from '../../src/core/org/threads-model.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { cliTakesAndAnswers, filedUnder, filedUnderNow, flow, hintOf, opensHisChat, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000e2a1'
const Q1 = 'How far back should I cut the pear tree this winter?'
const A1 = 'About a third of last year\'s growth, just above an outward bud.'
const Q2 = 'Why above the bud and not below it?'
const A2 = 'A cut below leaves a stub that dies back; above the bud the wound closes.'
const OBJ = 'No, I meant the old branches, not the new shoots'
const A3 = 'The old branches: take out one in four at the base, the crossing ones first.'

async function switches(one: boolean): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: one })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(one) }, { timeout: 5000 })
}
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
/** His Threads read as the view reads them: on an isolated server that is when answers are read under his messages. */
async function viewed(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  return ((await res.json()) as { threads: OrgThread[] }).threads
}
/** The session's op, as its CLI calls it mid-turn. */
const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID })
const openIds = async () => (await threads()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Orchard' })
}, 40_000)
afterAll(stopFlow)

describe('the reply that answers his message joins it to the thread of its subject', () => {
  let pear = ''

  it('a follow-up question: chat until a thread takes it, the answering reply\'s one line joins it, one card answered', async () => {
    await switches(true)
    await say(Q1)
    let rows = await cliTakesAndAnswers()
    // The session opens a thread for it with thread_create from chat (a status answer's line naming his held chat writes nothing; a reply's own line still writes it).
    pear = await opensHisChat('Pear tree winter cut', { tldr: 'Cut a third, not yet done.' })
    expect(pear).toBe(await filedUnderNow(rows[0]!))
    await turnEnds(rows, `${A1}\n\n<walnut-card thread="${pear}" state="answered"/>`)
    await vi.waitFor(async () => expect((await thread(pear)).state).toBe('answered'), { timeout: 20_000, interval: 200 })

    await say(Q2)
    rows = await cliTakesAndAnswers()
    const why = await filedUnderNow(rows[0]!)
    expect(why).not.toBe(pear)
    const note = hintOf(rows[0])
    expect(note).toContain('is chat until a thread takes it.')
    expect(note).not.toContain('End your reply with')

    const reply = `${A2}\n\n<walnut-card thread="${pear}" state="answered"/>`
    const stop = await stopHook(reply)
    expect(stop.decision, stop.reason).toBeUndefined()
    await turnEnds(rows, reply)
    await vi.waitFor(async () => expect((await thread(pear)).messages.map((m) => m.text)).toEqual([Q1, Q2]), { timeout: 20_000, interval: 200 })
    expect(await openIds()).toEqual([pear])
    // The kept card reads answered and holds the newest answer; the provisional id names it.
    await vi.waitFor(async () => {
      const kept = (await viewed()).find((t) => t.id === pear)!
      expect(kept.messages.map((m) => m.answer?.text)).toEqual([A1, A2])
    }, { timeout: 20_000, interval: 500 })
    expect((await thread(pear)).state).toBe('answered')
    expect(threadIdNow(await readThreads(flow.taskId), why)).toBe(pear)
  }, 90_000)

  it('an objection to the answer just given joins the same way, and the kept card stays answered with nothing owed', async () => {
    await say(OBJ)
    const rows = await cliTakesAndAnswers()
    const objection = await filedUnderNow(rows[0]!)
    expect(objection).not.toBe(pear)
    await turnEnds(rows, `${A3}\n\n<walnut-card thread="${pear}" state="answered"/>`)
    await vi.waitFor(async () => expect((await thread(pear)).messages.map((m) => m.text)).toEqual([Q1, Q2, OBJ]), { timeout: 20_000, interval: 200 })
    // Before this change his words of the merging turn turned it working, and it stayed so once answered.
    expect((await thread(pear)).state).toBe('answered')
    await vi.waitFor(async () => {
      const kept = (await viewed()).find((t) => t.id === pear)!
      expect(kept.messages.every((m) => !!m.answer)).toBe(true)
      expect(kept.state).toBe('answered')
    }, { timeout: 20_000, interval: 500 })
    expect(await openIds()).toEqual([pear])
  }, 90_000)

  it('the op\'s join mid-turn carries the turn too: his question of this turn joins, and the kept card stays answered', async () => {
    const Q4 = 'Does the same cut work for the apple tree next to it?'
    await say(Q4)
    const rows = await cliTakesAndAnswers()
    const apple = await filedUnderNow(rows[0]!)
    // The session joins by op while the turn is under way (the rule's op variant), before its reply ends.
    const joined = await asSession('thread_update', { id: apple, merge_into: pear })
    expect(joined.ok, JSON.stringify(joined)).toBe(true)
    expect((await thread(pear)).state).toBe('answered')
    await turnEnds(rows, 'Yes: the apple takes the same cut, a third above an outward bud.')
    await vi.waitFor(async () => {
      const kept = (await viewed()).find((t) => t.id === pear)!
      expect(kept.messages.at(-1)?.answer?.text).toMatch(/the apple takes the same cut/)
      expect(kept.state).toBe('answered')
    }, { timeout: 20_000, interval: 500 })
    expect(await openIds()).toEqual([pear])
  }, 90_000)

  it('a join onto a thread waiting on his decision is refused in words that say to leave it apart', async () => {
    const at = new Date().toISOString()
    const decision: OrgThread = {
      id: 'th-d0c15100a1b2', title: 'Ladder: buy or borrow?', titled: true, state: 'needs', ask: 'Buy a ladder or borrow one?',
      reply: 'Borrow the neighbour\'s ladder this winter? I recommend it: we need it twice a year.', options: [{ id: 'o1', label: 'Borrow', recommended: true }, { id: 'o2', label: 'Buy' }],
      messages: [], createdAt: at, updatedAt: at, by: `task:${flow.taskId}`, needsAt: at,
      opener: { text: 'Buy a ladder or borrow one for the pruning?', at, from: 'task', by: `task:${flow.taskId}` },
    } as OrgThread
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, decision] }, out: undefined }))
    const TALL = 'Is a three metre ladder tall enough for the pear?'
    await say(TALL)
    const rows = await cliTakesAndAnswers()
    const tall = await filedUnderNow(rows[0]!)
    // A join is a call (a card line's merge= merges nothing): the session's thread_update is refused.
    const join = await asSession('thread_update', { id: tall, merge_into: decision.id })
    expect(join.ok).toBe(false)
    expect((join as { message: string }).message).toContain(`Thread ${decision.id} waits on his decision, so his words in ${tall} do not join it: leave them apart`)
    await turnEnds(rows, `Yes, three metres reaches the top branches.\n\n<walnut-card thread="${tall}" state="answered" title="Ladder height"/>`)
    await new Promise((r) => setTimeout(r, 1500))
    expect((await thread(tall)).closed).toBeUndefined()
    expect(await thread(decision.id)).toMatchObject({ state: 'needs', messages: [] })
    expect((await thread(decision.id)).options).toHaveLength(2)
    // The node filing his free chat words onto the decision is refused the same way.
    const filed = await asSession('thread_file', { text: 'We can borrow it, I think', thread: decision.id })
    expect(filed.ok).toBe(false)
    expect((filed as { message: string }).message).toContain(`Thread ${decision.id} waits on his decision, so his chat words are not filed onto it`)
    expect(await thread(decision.id)).toMatchObject({ state: 'needs', messages: [] })
  }, 90_000)

  it('switch off: today\'s note, his question its own thread and no join offered', async () => {
    await switches(false)
    await say('Should the cuts be sealed with paint?')
    const rows = await cliTakesAndAnswers()
    const id = filedUnder(rows[0])
    const note = hintOf(rows[0])
    expect(note).toContain(`filed as new thread ${id}.`)
    expect(note).not.toContain('for now')
    expect(note).not.toContain('merge="th-..."')
    await turnEnds(rows, `No: they heal faster open.\n\n<walnut-card thread="${id}" state="answered" title="Sealing cuts"/>`)
  }, 60_000)
})
