/**
 * Guard, the class: a status line that carries new words for a card and writes nothing, with no
 * word to the session (experiment threads_line_words_current; src/core/sessions/status-thread-line.ts,
 * src/core/org/reply-card.ts, src/core/org/reply-card-told.ts).
 *
 * 2026-12-01, two days of real use: of 621 card lines, 145 named a thread and were neither written
 * nor refused; 91 of them were one rule (words over a result he has not read). So:
 *  (a) every reason a line can come to is classified once: WRITTEN, TOLD (the session hears it),
 *      WRITTEN_TOLD (written, and the session hears what it cost) or QUIET (with why it may stay
 *      so), and a new reason fails here until it is;
 *  (b) every thread state x the facts that matter x every line state, each with NEW words, through
 *      the real cardLines and then the real store write, as writeCards makes it (applyThreadLines:
 *      planThreadWrites, threads-store.ts writeOwnThreads, withStoreRefusals), with the switch on:
 *      the words end on the card read back from disk, or a refusal of the turn end tells the session
 *      (cardLines' own, or the TOLD outcome as writeCards hands it on), or the reason is QUIET. A
 *      working or waiting line written on a card that held a result he had not read leaves all of
 *      that result on the card (review r1: the words alone were checked, and a lost result passed);
 *      an answered or done line is itself the newer result, written over it as before;
 *  (c) no path of the planner returns without an outcome: by the type, and every line given comes back.
 * A new thread state is caught by the type check (STATES is a Record of the model's union), not by
 * this test run; a new fact that matters must be added to FACTS by hand. writeCards' wiring (its
 * lines through applyThreadLines with `said`, then unwrittenRefusals) is read from its source, and
 * driven end to end by tests/e2e/thread-line-words.test.ts.
 */
import { describe, it, expect, expectTypeOf, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-words-guard'))

import path from 'node:path'
import { WALNUT_HOME } from '../../../src/constants.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, type OrgThread, type ThreadState, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { hasThreadNews } from '../../../src/core/org/thread-view.js'
import { heldResult } from '../../../src/core/org/thread-words-over.js'
import { earlierInline } from '../../../src/core/org/thread-one-matter.js'
import { applyThreadLines } from '../../../src/core/sessions/status-threads.js'
import { ackKnown } from '../../../src/core/org/thread-ack.js'
import { cardLines } from '../../../src/core/org/reply-card.js'
import { refusal, refusalText, resetToldRefusals, tellRefusals, unwrittenRefusals, unwrittenText } from '../../../src/core/org/reply-card-told.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'
import { LINE_REASONS, LINE_TOLD, lineOutcome, planThreadWrites, setLineWordsCurrent, type LineOutcome, type LinePlan, type LineReason } from '../../../src/core/sessions/status-thread-line.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

afterEach(() => setLineWordsCurrent(false))

const WRITTEN: readonly LineReason[] = ['written']
const TOLD: readonly LineReason[] = ['kept_result', 'acked', 'words_dropped', 'waits_on_him', 'store_refused', 'nothing_to_read']
/** Written, and told too: a line that moved its card's state with words that do not fit above the node's own picture (toldReason). */
const WRITTEN_TOLD: readonly LineReason[] = ['picture_lost']
/** Told by a refusal of their own (refusal.yielded, refusal.unwritten answer_in_reply), not as unwritten words: status-threads.ts applyThreadLines, whatever the switch says. */
const YIELDED: readonly LineReason[] = ['yielded', 'answer_in_reply']
const QUIET: Readonly<Partial<Record<LineReason, string>>> = {
  same: 'nothing new: the same state and words again',
  asks_him: 'told by the status question that follows, which names the line (status-thread-asked.ts noteLineAsks)',
  he_wrote_since: 'his newer message is answered in the next turn, whose line then speaks for the thread',
  closed: 'a reply\'s line for a closed thread is refused as gone by cardLines before the plan (told); the status question lists open threads only',
  own_question: 'the task\'s own question while it asks: its report\'s ask settles the thread, and its place closes by itself',
  no_thread: 'a reply\'s line for an id that names no thread is refused by cardLines before the plan (told); the question\'s refs are its own list',
  restated: 'the status answer said its list of cards again: its brake keeps his cards as they were, and only a reply\'s own lines are told',
}

describe('(a) every reason is classified once', () => {
  it('each reason of the union is WRITTEN, TOLD or QUIET, exactly once, and QUIET says why', () => {
    const all = [...WRITTEN, ...WRITTEN_TOLD, ...TOLD, ...YIELDED, ...Object.keys(QUIET)]
    expect([...all].sort()).toEqual([...LINE_REASONS].sort())
    expect(new Set(all).size).toBe(all.length)
    for (const [why, because] of Object.entries(QUIET)) expect(because!.length, why).toBeGreaterThan(20)
  })

  it('the code tells exactly the TOLD reasons', () => {
    expect([...LINE_TOLD].sort()).toEqual([...TOLD, ...WRITTEN_TOLD].sort())
  })

  it('a yielded line is told as refusal.yielded by the status answer\'s write', () => {
    const src = fs.readFileSync('src/core/sessions/status-threads.ts', 'utf8')
    expect(src).toMatch(/o\.why === 'yielded'[\s\S]{0,900}refusal\.yielded\(\{ thread: id \}, !op\?\.since\)/)
  })
})

const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 9, min)).toISOString()
const NODE = 'task:garden-1' as const
const OLD = 'The balcony gets six hours of sun: basil and thyme go on the rail.'
const NEW = 'Potting the basil now; the rail planter comes on Friday.'
const HEAD = '**Earlier on this card:**'
const R1 = 'Mint goes in the shaded corner pot.'
const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

/** His question answered and summed up on the card, unread, in his sight. */
function base(): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('garden-1'), { text: 'what grows on the balcony?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Herbs that like sun.', at: at(1) }]])).file
  f = updateThread(f, id, { title: 'Balcony garden', state: 'answered', reply: OLD }, NODE, at(2)).file
  return { f, id }
}
const put = (f: ThreadsFile, id: string, fn: (t: OrgThread) => OrgThread): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? fn(t) : t)) })

/** Every state of the model's union: a new state fails to compile here until it is given one. */
const STATES: Record<ThreadState, (f: ThreadsFile, id: string) => ThreadsFile> = {
  new: (f, id) => put(f, id, (t) => ({ ...t, state: 'new' })),
  working: (f, id) => put(f, id, (t) => ({ ...t, state: 'working', lineState: at(3) })),
  needs: (f, id) => put(f, id, (t) => ({ ...t, state: 'needs', needsAt: at(3) })),
  answered: (f) => f,
  pending: (f, id) => put(f, id, (t) => ({ ...t, state: 'pending', lineState: at(3) })),
}

/** The facts that matter; `endedAt`: the turn's end, before his newer message where there is one. */
const FACTS: Record<string, (f: ThreadsFile, id: string) => ThreadsFile> = {
  'unread result': (f) => f,
  // Left by a node's thread_update, a merge or a fold: a newer result over an older unread one (review r1, item 1).
  'unread result with an earlier note': (f, id) => put(f, id, (t) => ({ ...t, reply: `${OLD}\n\n${HEAD} ${R1}` })),
  'unread result under a line\'s words (marked)': (f, id) => put(f, id, (t) => ({ ...t, reply: `Watering now.\n\n${HEAD} ${OLD}\n\n${R1}`, wordsOver: { result: `${OLD}\n\n${R1}`, at: t.replyAt!, resultAt: at(1) } })),
  'read result': (f, id) => updateThread(f, id, { known: 'all' }, 'human', at(4)).file,
  acknowledged: (f, id) => ackKnown(put(f, id, (t) => ({ ...t, state: 'answered' })), id, at(4)).file,
  'own pending': (f, id) => put(f, id, (t) => { const { lineState: _l, ...rest } = t; return { ...rest, state: 'pending' } }),
  'waits on him': (f, id) => put(f, id, (t) => ({ ...t, state: 'needs', needsAt: at(4) })),
  closed: (f, id) => put(f, id, (t) => ({ ...t, closed: { how: 'dropped', at: at(4), by: NODE } })),
  // Read as open by a line with news, which plans a reopen; the store makes it with the switch on (writeOwnThreads reopensSettled).
  'closed by Walnut as settled': (f, id) => put(f, id, (t) => ({ ...t, closed: { how: 'acked', at: at(4), by: 'agent', settled: 'chat' } })),
  'he wrote since': (f, id) => fileMessage(f, { text: 'and the mint?', via: 'follow-up', at: at(6), threadId: id }).file,
}
const ENDED = at(5)

/** The node's threads as a file on disk, one node per case (no reader cache shared between cases). */
async function seed(task: string, f: ThreadsFile): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.promises.mkdir(dir, { recursive: true })
  await fs.promises.writeFile(path.join(dir, `${task}.json`), JSON.stringify({ ...f, taskId: task }))
}
const LINE_STATES = ['working', 'waiting', 'answered', 'done'] as const


describe('(b) a line with new words is written, told, or quiet for a stated reason', () => {
  // What the matrix came to, so it is known to reach every kind of end (asserted after it).
  const seen = new Set<string>()
  const cases = Object.entries(STATES).flatMap(([state, toState]) => Object.entries(FACTS).flatMap(([fact, toFact]) => LINE_STATES.map((line) => ({ state, fact, line, toState, toFact })))).map((c, n) => ({ ...c, task: `garden-guard-${n}` }))

  it.each(cases)('$state, $fact, a $line line', async ({ state, fact, toState, toFact, line, task }) => {
    setLineWordsCurrent(true)
    const b = base()
    const f = toFact(toState(b.f, b.id), b.id)
    await seed(task, f)
    const before = f.threads.find((x) => x.id === b.id)!
    // All he had not read on it: the result a line's words went above, or the whole summary.
    const unread = !before.closed && before.state === 'answered' && hasThreadNews(before) ? heldResult(before) ?? earlierInline(before.reply ?? '') : undefined
    const tag: CardTag = { thread: b.id, state: line, summary: NEW }
    const read = cardLines(f, [tag], { queued: new Map(), endedAt: ENDED })
    const refused = read.refused.find((r) => r.thread === b.id)
    if (refused) { seen.add(`refused:${refused.kind}`); return }
    const lines = read.fields.threads ?? []
    if (!lines.length) {
      // A line cardLines left out without a refusal changes nothing for him and carries nothing new.
      expect(read.unwritten.filter((u) => u.thread === b.id)).toEqual([])
      return
    }
    // The real write of a reply's card lines, as writeCards makes it (reply-card.ts).
    const said: { outcomes?: LineOutcome[] } = {}
    await applyThreadLines(task, read.fields, undefined, 'reply card lines', undefined, undefined, said)
    const outcomes = said.outcomes ?? []
    // (c) every line given comes back with its outcome.
    expect(outcomes.map((o) => o.id)).toEqual(lines.map((l) => l.id))
    const o = outcomes[0]
    seen.add(o.why)
    const t = (await readThreads(task)).threads.find((x) => x.id === b.id)!
    // A card Walnut closed itself opens again for a line with news: its words end on it.
    if (fact === 'closed by Walnut as settled' && line !== 'done' && state !== 'needs') expect(o.why).toBe('written')
    if (o.why === 'written') {
      expect(flat(t.reply), 'the words end on the card').toContain(flat(NEW))
      // Words alone over the node's own picture: the session hears that picture is gone.
      if (o.lost) expect(unwrittenRefusals(outcomes).map((r) => [r.thread, r.why])).toEqual([[b.id, 'picture_lost']])
      // A progress line never takes off what he has not read.
      if (unread && (line === 'working' || line === 'waiting')) expect(flat(t.reply), 'the unread result stays on the card').toContain(flat(unread))
      return
    }
    // Nothing written: the card is as it was.
    expect(t.reply).toBe(before.reply)
    if (TOLD.includes(o.why)) {
      expect(o.news).toBe(true)
      expect(unwrittenRefusals(outcomes).map((r) => [r.thread, r.why])).toEqual([[b.id, o.why]])
      return
    }
    expect(QUIET[o.why], `${o.why} is neither written, told nor quiet`).toBeTruthy()
  })

  // kept_result (a result too long to keep whole) is the unit test's: tests/core/sessions/status-thread-line.test.ts.
  it('the matrix reaches every kind of end: written, told by the plan, told by cardLines, quiet', () => {
    expect(seen.size, 'the matrix ran').toBeGreaterThan(0)
    expect([...seen].sort()).toEqual(expect.arrayContaining(['acked', 'he_wrote_since', 'refused:gone', 'refused:unwritten', 'refused:waits', 'written']))
  })

  it('with the switch off, the new tellings are not made (the reasons are still counted)', () => {
    const b = base()
    const read = cardLines(b.f, [{ thread: b.id, state: 'working', summary: NEW }], { queued: new Map(), endedAt: ENDED })
    const plan = planThreadWrites(b.f, read.fields.threads!, [])
    expect(plan.outcomes[0]).toMatchObject({ why: 'kept_result', news: true })
    expect(unwrittenRefusals(plan.outcomes)).toEqual([])
    const needs = STATES.needs(b.f, b.id)
    const waits = cardLines(needs, [{ thread: b.id, state: 'working', summary: NEW }], { queued: new Map(), endedAt: ENDED })
    expect(waits.refused).toEqual([])
    expect(waits.unwritten).toEqual([{ thread: b.id, why: 'waits_on_him' }])
  })
})

describe('(c) the planner always says what became of a line', () => {
  it('by the type: a plan is a write or a reason, never null', () => {
    expectTypeOf(lineOutcome).returns.toEqualTypeOf<LinePlan>()
    expectTypeOf<LinePlan['why']>().toEqualTypeOf<LineReason>()
  })

  it('no function of the rule returns a bare null, and the turn end hands every TOLD outcome to its refusals', () => {
    const rule = fs.readFileSync('src/core/sessions/status-thread-line.ts', 'utf8')
    expect(rule).not.toMatch(/\breturn null\b/)
    const card = fs.readFileSync('src/core/org/reply-card.ts', 'utf8')
    const write = card.slice(card.indexOf('async function writeCards('))
    expect(write).toMatch(/applyThreadLines\([^\n]*'reply card lines', undefined, undefined, said[,)]/)
    expect(write).toMatch(/refuse\(\.\.\.unwrittenRefusals\(said\.outcomes/)
    // cardLines' own silent case (a working or waiting line on a card that waits on him) is counted and told.
    const lines = card.slice(card.indexOf('export function cardLines('), card.indexOf('\n}\n', card.indexOf('export function cardLines(')))
    expect(lines).toMatch(/refused\.push\(refusal\.unwritten\(t\.id, 'waits_on_him'\)\)/)
    expect(card).toMatch(/'reply card lines applied'[^\n]*\bunwritten\b/)
  })
})

describe('a line\'s unwritten words are told once while the reason stands', () => {
  const SID = 'garden-session'
  const TASK = 'garden-task'
  const T = 'th-00000000a1'
  const ends = ['2026-12-01T09:00:00.000Z', '2026-12-01T09:05:00.000Z', '2026-12-01T09:10:00.000Z', '2026-12-01T09:15:00.000Z']
  afterEach(() => { clearRiding(); resetLineAsks(); resetToldRefusals() })

  it('each told reason says what to do instead', async () => {
    // kept_result says how many characters the words may take, and that the result stays whole (review r1, item 4).
    const kept = await refusalText(refusal.unwritten(T, 'kept_result', undefined, 312))
    expect(kept).toContain('at most 312 characters')
    expect(kept).toMatch(/whole and unshortened/)
    expect(kept).not.toMatch(/thread_update/)
    const full = await refusalText(refusal.unwritten(T, 'kept_result', undefined, 0))
    // No room at all: the session writes the whole card itself, never waits for him (review 2026-12-02).
    expect(full).toContain('no room for words above it (0 characters)')
    expect(full).toContain(`thread_update {"id":"${T}","state":"answered"`)
    expect(full).not.toMatch(/once he has read/)
    expect(await refusalText(refusal.unwritten(T, 'acked'))).toContain('A done line closes it')
    expect(await refusalText(refusal.unwritten(T, 'words_dropped'))).toContain('summary itself')
    expect(await refusalText(refusal.unwritten(T, 'waits_on_him'))).toContain('only with a needs line')
    for (const why of TOLD) expect(unwrittenText(T, why as never)).toMatch(new RegExp(`^${T}: the words of this card line were not written: `))
    expect(await refusalText(refusal.unwritten(T, 'picture_lost'))).toMatch(new RegExp(`^${T}: its line's state and words were written, .*no longer on the card.*thread_update \\{"id":"${T}","reply":`))
  })

  it('told at the first turn end, not at the next ones while it stands, and again once a line wrote the thread', async () => {
    clearRiding(); resetLineAsks(); resetToldRefusals()
    const r = refusal.unwritten(T, 'acked')
    const told = async (turnEnd: string) => (await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd, refusals: [r] })).map((x) => x.told)
    expect(await told(ends[0])).toEqual([true])
    pendingRiding(SID)!.markTold()
    expect(await told(ends[1])).toEqual([undefined])
    expect(pendingRiding(SID)).toBeNull()
    // A line wrote the thread at that turn end: the reason no longer stands, so the next one is news.
    await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: ends[2], refusals: [], written: [T] })
    expect(await told(ends[3])).toEqual([true])
  })
})
