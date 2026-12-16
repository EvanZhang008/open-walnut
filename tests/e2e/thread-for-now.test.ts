/**
 * The threads his chat messages open "for now" are placed, and the server makes sure of it
 * (experiment threads_one_matter, src/core/org/thread-for-now.ts; 2026-11-30: the rule in the prompt
 * alone did not hold). On a real server, the real card-line path (tests/helpers/reply-card-flow.ts):
 * he types, the CLI takes the line, the Stop hook asks, the turn ends.
 *
 *   1. a plain line for his follow-up's thread: the Stop check holds once with the two lines to
 *      choose from; the next reply joins it, one card;
 *   2. apart="...": two cards, the reason kept, and the duplicate check does not pair them;
 *   3. no Stop check that turn, the server's judge says same: never joined by the server (2026-12-16),
 *      his card stays its own and the node hears one line naming the thread and the two lines that
 *      answer it; the judge unsure, or late: left its own;
 *   4. no other open thread: nothing asked;
 *   5. switch off: today's behaviour, no hold, no mark;
 *   guard (the VP's bar): a reply with no merge line, held and not answered: judged same, it is
 *   proposed and the node's merge line in its next turn joins it; judged different, it stays with an
 *   apart record;
 *   the verdict is written only on what the judge read: he follows the thread up by name while it
 *   reads, and nothing moves; a turn cut off clears the mark with no judge; two messages of his in
 *   the thread judged same both stay on its own card, proposed once.
 *
 * What's real: server, routes, task and threads stores, the send path, the Stop check, the turn end,
 * the card lines. Mocked: constants, the daemon file reader, the CLI, and the thread check's model
 * (its `join` seam).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-for-now', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { threadIdNow, type OrgThread } from '../../src/core/org/threads-model.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { repeatCandidates } from '../../src/core/org/thread-audit-rules.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { turnEndedWith } from '../../src/core/org/reply-card.js'
import { getTask } from '../../src/core/task-manager.js'
import { cliTakesAndAnswers, filedUnder, flow, noticeTurnEnds, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0a1'
const JUDGE_MS = 1500

async function switches(one: boolean): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: one })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(one) }, { timeout: 5000 })
}
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
const openIds = async () => (await threads()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)

/** The judge's answer: SAME for the candidate whose card holds `word`, DIFFERENT for every other; or a fixed answer. */
const judged: string[] = []
function judge(answer: { same: string } | { all: 'DIFFERENT' | 'UNSURE' } | 'late', gate?: Promise<void>): void {
  setAuditReadOverride('join', async (input) => {
    judged.push(input)
    if (gate) await gate
    if (answer === 'late') return new Promise<string>((r) => setTimeout(() => r('1 SAME: late'), JUDGE_MS * 3))
    const rows = [...input.matchAll(/^(\d+)\. A: (.*)$/gm)]
    return rows.map(([, n, a]) => `${n} ${'same' in answer ? (a.includes(answer.same) ? 'SAME' : 'DIFFERENT') : answer.all}: ${'same' in answer && a.includes(answer.same) ? 'one subject, the cut' : 'another subject'}`).join('\n')
  })
}
/** His message, taken by the CLI: the rows and the thread it opened. */
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
/** Until the turn end has settled the thread his message opened (its mark gone). */
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })

let pear = ''

beforeAll(async () => {
  process.env.WALNUT_FOR_NOW_JUDGE_MS = String(JUDGE_MS)
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Orchard' })
  await switches(true)
  // His first question: alone on the node, nothing to join, nothing asked (4).
  const { rows, id } = await asks('How far back should I cut the pear tree this winter?')
  pear = id
  expect((await thread(pear)).forNow).toBeTruthy()
  const reply = `About a third of last year's growth, just above an outward bud.\n\n<walnut-card thread="${pear}" state="answered" title="Pear tree winter cut"/>`
  const stop = await stopHook(reply)
  expect(stop.decision, stop.reason).toBeUndefined()
  await turnEnds(rows, reply)
  await settled(pear)
  expect((await thread(pear)).state).toBe('answered')
}, 60_000)
afterEach(() => { setAuditReadOverride('join', null) })
afterAll(async () => { delete process.env.WALNUT_FOR_NOW_JUDGE_MS; await stopFlow() })

describe('the reply that answers his message places the thread it opened', () => {
  it('4. his first message, with no other open thread: nothing was asked, the mark went at the turn end', async () => {
    expect(await openIds()).toEqual([pear])
    expect(judged).toEqual([])
  })

  it('1. a plain line: the Stop check holds once with the two lines; the next reply joins it, one card', async () => {
    const { rows, id } = await asks('Why above the bud and not below it?')
    const plain = `A cut below leaves a stub that dies back.\n\n<walnut-card thread="${id}" state="answered" title="Why above the bud"/>`
    const stop = await stopHook(plain)
    expect(stop.decision).toBe('block')
    expect(stop.reason).toContain(`thread ${id} "`)
    expect(stop.reason).toContain('is the thread Walnut opened for his message, and your reply did not place it yet')
    expect(stop.reason).toContain(`${pear} "Pear tree winter cut"`)
    expect(stop.reason).toContain(`thread="${id}" merge="th-..."/>`)
    expect(stop.reason).toContain(`thread="${id}" state="answered" title="..." apart="<why>"/>`)
    const joined = `A cut below leaves a stub that dies back.\n\n<walnut-card thread="${id}" merge="${pear}"/>`
    const again = await stopHook(joined)
    expect(again.decision, again.reason).toBeUndefined()
    await turnEnds(rows, joined)
    await vi.waitFor(async () => expect((await thread(pear)).messages).toHaveLength(2), { timeout: 20_000, interval: 200 })
    expect(await openIds()).toEqual([pear])
    expect(threadIdNow(await readThreads(flow.taskId), id)).toBe(pear)
    expect(judged).toEqual([])
  }, 90_000)

  it('2. apart="...": two cards, the reason kept, and the duplicate check does not pair them', async () => {
    const { rows, id } = await asks('Who first worked out the pear tree cut?')
    const reply = `Gardeners in old monasteries, as far as anyone wrote it down.\n\n<walnut-card thread="${id}" state="answered" title="Pear tree cut history" apart="the history of the cut, not how to make it"/>`
    const stop = await stopHook(reply)
    expect(stop.decision, stop.reason).toBeUndefined()
    await turnEnds(rows, reply)
    await settled(id)
    const kept = await thread(id)
    expect(kept.apart).toMatchObject({ reason: 'the history of the cut, not how to make it', by: `task:${flow.taskId}`, from: [pear] })
    expect((await openIds()).sort()).toEqual([pear, id].sort())
    const all = await threads()
    const pairs = repeatCandidates(flow.taskId, [{ task: { id: flow.taskId, title: 'Orchard helper' }, threads: all }], Date.now())
    expect(pairs.some((c) => [c.a.thread.id, c.b.thread.id].sort().join() === [pear, id].sort().join())).toBe(false)
    expect(judged).toEqual([])
  }, 90_000)

  it('3. no Stop check that turn, the judge says same: never joined by the server; his card stays its own and the node hears the two lines', async () => {
    judge({ same: 'Pear tree winter cut' })
    const { rows, id } = await asks('Should the cut slope away from the bud?')
    await turnEnds(rows, `Yes, a slight slope sheds the rain.\n\n<walnut-card thread="${id}" state="answered" title="Cut slope"/>`)
    await vi.waitFor(() => expect(ridingLine(SID, `thread-for-now:${id}`)).toBeDefined(), { timeout: 20_000, interval: 200 })
    const t = await thread(id)
    expect(t.mergedInto).toBeUndefined()
    expect(t.forNow).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual(['Should the cut slope away from the bud?'])
    expect(await openIds()).toContain(id)
    expect((await thread(pear)).messages.map((m) => m.text)).not.toContain('Should the cut slope away from the bud?')
    const line = ridingLine(SID, `thread-for-now:${id}`)
    expect(line).toContain(`Walnut filed his message in ${id} "Cut slope"; its check reads it as the subject of the open thread ${pear} "Pear tree winter cut"`)
    expect(line).toContain(`<walnut-card thread="${id}" merge="${pear}"/>`)
    expect(line).toContain(`<walnut-card thread="${id}" state="answered" apart="<why>"/>`)
    expect(line).not.toContain('thread_split')
    expect(judged.length).toBeGreaterThan(0)
  }, 90_000)

  it('3. the judge unsure, or late: the thread stays its own', async () => {
    for (const answer of [{ all: 'UNSURE' as const }, 'late' as const]) {
      judged.length = 0
      judge(answer)
      const { rows, id } = await asks(answer === 'late' ? 'Does frost harm a fresh cut?' : 'Is a curved saw better here?')
      await turnEnds(rows, `It depends on the weather that week.\n\n<walnut-card thread="${id}" state="answered" title="Fresh cut ${answer === 'late' ? 'frost' : 'saw'}"/>`)
      await settled(id)
      await vi.waitFor(() => expect(judged.length).toBeGreaterThan(0), { timeout: 10_000, interval: 100 })
      await new Promise((r) => setTimeout(r, JUDGE_MS + 800))
      const t = await thread(id)
      expect(t.mergedInto, String(answer)).toBeUndefined()
      expect(t.apart).toBeUndefined()
      expect(t.closed).toBeUndefined()
      expect(ridingLine(SID, `thread-for-now:${id}`)).toBeUndefined()
    }
  }, 90_000)
})

describe('guard: a follow-up on the same question does not stay its own card', () => {
  it('held once and not answered, judged same: proposed, and the node\'s merge line on its next turn joins it', async () => {
    judge({ same: 'Pear tree winter cut' })
    const { rows, id } = await asks('And how deep should that cut go?')
    const plain = `Just through the bark and a little wood.\n\n<walnut-card thread="${id}" state="answered" title="Cut depth"/>`
    expect((await stopHook(plain)).decision).toBe('block')
    // The same reply again: one hold per turn, never a loop.
    const again = await stopHook(plain)
    expect(again.decision, again.reason).toBeUndefined()
    await turnEnds(rows, plain)
    await vi.waitFor(() => expect(ridingLine(SID, `thread-for-now:${id}`)).toContain(`merge="${pear}"`), { timeout: 20_000, interval: 200 })
    expect((await thread(id)).mergedInto).toBeUndefined()
    // The node takes the proposal: its merge line, the doors that already exist.
    await noticeTurnEnds('A teammate wrote: the bark is thin there.', `Joined with the cut.\n\n<walnut-card thread="${id}" merge="${pear}"/>`)
    await vi.waitFor(async () => expect((await thread(id)).mergedInto?.id).toBe(pear), { timeout: 20_000, interval: 200 })
    expect((await openIds())).not.toContain(id)
  }, 90_000)

  it('judged different: it stays its own with an apart record', async () => {
    judge({ all: 'DIFFERENT' })
    const { rows, id } = await asks('Is the shed roof leaking again?')
    await turnEnds(rows, `Only by the gutter.\n\n<walnut-card thread="${id}" state="answered" title="Shed roof"/>`)
    await vi.waitFor(async () => expect((await thread(id)).apart).toBeDefined(), { timeout: 20_000, interval: 200 })
    const t = await thread(id) as OrgThread
    expect(t.apart).toMatchObject({ by: 'agent', reason: 'another subject' })
    expect(t.apart!.from).toContain(pear)
    expect(t.mergedInto).toBeUndefined()
    expect(await openIds()).toContain(id)
  }, 90_000)
})

describe('the judge\'s verdict is written only on what it read (review 2026-11-30)', () => {
  it('he follows the thread up by name while the judge reads it: the verdict is dropped, the thread kept with both his messages', async () => {
    let open!: () => void
    judge({ same: 'Pear tree winter cut' }, new Promise<void>((r) => { open = r }))
    const { rows, id } = await asks('Is a pruning saw better than shears for this?')
    await turnEnds(rows, `A saw for anything thicker than a thumb.\n\n<walnut-card thread="${id}" state="answered" title="Saw or shears"/>`)
    await vi.waitFor(() => expect(judged.length).toBeGreaterThan(0), { timeout: 15_000, interval: 100 })
    // The judge is still reading: the thread is still unplaced.
    expect((await thread(id)).forNow).toBeTruthy()
    await say('Which saw would you pick?', id)
    await vi.waitFor(async () => expect((await thread(id)).messages).toHaveLength(2), { timeout: 15_000, interval: 100 })
    await cliTakesAndAnswers()
    open()
    await new Promise((r) => setTimeout(r, 1200))
    const t = await thread(id)
    expect(t.mergedInto).toBeUndefined()
    expect(t.forNow).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual(['Is a pruning saw better than shears for this?', 'Which saw would you pick?'])
    expect((await thread(pear)).messages.map((m) => m.text)).not.toContain('Is a pruning saw better than shears for this?')
    expect(ridingLine(SID, `thread-for-now:${id}`)).toBeUndefined()
  }, 90_000)

  it('a turn cut off (its end announced with no words): the mark goes with no judge', async () => {
    judged.length = 0
    judge({ same: 'Pear tree winter cut' })
    const { rows, id } = await asks('Should the cut be made in the morning?')
    expect((await thread(id)).forNow).toBeTruthy()
    rows.length = 0
    turnEndedWith({ task: await getTask(flow.taskId), sessionId: SID, reply: undefined, settledOnly: true })
    await settled(id)
    await new Promise((r) => setTimeout(r, 800))
    expect(judged).toEqual([])
    expect((await thread(id)).mergedInto).toBeUndefined()
  }, 90_000)

  it('two messages of his in the thread judged same: both stay on its own card, proposed once', async () => {
    judge({ same: 'Pear tree winter cut' })
    const { rows, id } = await asks('How close to the trunk should a branch come off?')
    // A second message of his landed in the same thread this turn, before the turn ended.
    const second = { id: 'tm-0000000000b2', at: new Date().toISOString(), text: 'Just outside the collar, I guess?', via: 'chat' as const, sid: SID }
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, messages: [...t.messages, second] } : t)) }, out: undefined }))
    await turnEnds(rows, `Just outside the branch collar.\n\n<walnut-card thread="${id}" state="answered" title="Branch collar"/>`)
    await vi.waitFor(() => expect(ridingLine(SID, `thread-for-now:${id}`)).toBeDefined(), { timeout: 20_000, interval: 200 })
    const t = await thread(id)
    expect(t.mergedInto).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual(['How close to the trunk should a branch come off?', 'Just outside the collar, I guess?'])
    expect(ridingLine(SID, `thread-for-now:${id}`)!.match(/merge="/g)).toHaveLength(1)
  }, 90_000)
})

describe('5. switch off', () => {
  it('today\'s behaviour: no mark, no hold, the thread stays its own', async () => {
    await switches(false)
    const { rows, id } = await asks('Should the cuts be sealed with paint?')
    expect((await thread(id)).forNow).toBeUndefined()
    const reply = `No: they heal faster open.\n\n<walnut-card thread="${id}" state="answered" title="Sealing cuts"/>`
    const stop = await stopHook(reply)
    expect(stop.decision, stop.reason).toBeUndefined()
    judge({ same: 'Pear tree winter cut' })
    judged.length = 0
    await turnEnds(rows, reply)
    await vi.waitFor(async () => expect((await thread(id)).state).toBe('answered'), { timeout: 20_000, interval: 200 })
    await new Promise((r) => setTimeout(r, 1000))
    expect(judged).toEqual([])
    expect((await thread(id)).mergedInto).toBeUndefined()
  }, 60_000)
})
