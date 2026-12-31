/**
 * Guard, "the decision is a box of its own, drawn from none of the card's entries" is ONE rule
 * (src/core/org/choice-reads.ts decisionApart), asked by the server's read of his choice
 * (decisionBoxSeen) and by the page's card (thread-card-boxes-model.ts boxesOfCard), so his choice
 * reads no entry exactly where the page draws the decision apart (experiment threads_choice_reads_box).
 *
 * The page's decision kinds are read from its source (thread-card-decision.tsx DECISION_KINDS, the
 * kinds OrgThreads.tsx draws a boxed decision by); each has a thread shaped as that kind is drawn, and
 * every kind the page draws apart ('after') is apart by the rule. A new kind fails here until it is
 * listed. With the switch off the page draws as before (m5 of the 2026-12-09 review): the caller's
 * kind and askedAfterSummary, and every reply saying the decision's words drawn as the decision.
 * Invented garden data.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, setChoiceReadsRead, setReadsNothingRead, type CardEntry, type ThreadExchange, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { decisionApart, decisionBoxSeen, decisionEntryOf, type DecisionShape } from '../../src/core/org/choice-reads'
import { boxesOfCard, cardBoxesOf } from '../../web/src/components/org/thread-card-boxes-model'

const ROOT = path.resolve(__dirname, '../..')
const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & DecisionShape & { closed?: unknown }

/** A card waiting on his decision, asked before the node's update was written (so a plain one draws its decision from that update). */
const base = (): T => ({
  state: 'needs', needsAt: at(30), reply: 'Canes are cheaper; spirals last longer.', replyAt: at(20),
  messages: [{ id: 'tm-dap0001', at: at(50), text: 'How tall do they get?', readsNothing: true, answer: { text: 'About six feet by August.', at: at(45), part: true } }],
})

/**
 * Each decision kind of the page (OrgThreads.tsx `decisionKind`), the thread shape it is drawn for,
 * and whether the page draws it apart ('after').
 */
const KINDS: Record<string, { thread: T; apart: boolean }> = {
  // The task's ask held on the thread (its item on the owner): drawn above the boxes the thread had; stored state is the one it had.
  held: { thread: { ...base(), state: 'answered', heldAsk: { id: 'ask-dap1', ask: 'Canes or spirals?', was: 'answered' }, reportAsk: { id: 'ask-dap1', at: at(30) } }, apart: true },
  // The same, its item a step behind.
  behind: { thread: { ...base(), heldAsk: { id: 'ask-dap1', ask: 'Canes or spirals?', was: 'needs' }, reportAsk: { id: 'ask-dap1', at: at(30) } }, apart: true },
  letter: { thread: { ...base(), letter: { id: 'lt-dap1', task: 'task-dap', options: [] } as unknown as { done?: true } }, apart: true },
  choice: { thread: { ...base(), choice: { board: 'task-dap', id: 'ch-dap1', options: [] } as unknown as { done?: true } }, apart: true },
  // The thread's own decision: apart only when asked after its summary was written.
  needs: { thread: base(), apart: false },
}

/** The page's decision kinds, read from their declaration. */
function pageKinds(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'web/src/components/org/thread-card-decision.tsx'), 'utf8')
  const decl = /export const DECISION_KINDS = \[([^\]]+)\]/.exec(src)?.[1] ?? ''
  return [...decl.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!).sort()
}

const view = (t: T) => cardView(t, new Set(), { reply: true })
const drawn = (t: T, decision: boolean | 'after' = true) => boxesOfCard(t, view(t), new Set(), decision, NOW)

beforeAll(() => setReadsNothingRead(() => true))
afterEach(() => setChoiceReadsRead(() => false))
afterAll(() => setReadsNothingRead(() => false))

describe('the page\'s decision kinds and the one rule', () => {
  it('every kind the page draws is listed here', () => {
    expect(pageKinds()).toEqual(Object.keys(KINDS).sort())
  })
  for (const [kind, { thread, apart }] of Object.entries(KINDS)) {
    it(`${kind}: the rule says what the page draws, and his choice reads an entry only where the decision is drawn from one`, () => {
      expect(decisionApart(thread)).toBe(apart)
      const seen = decisionBoxSeen(thread, new Set())
      if (apart) expect(seen).toBeNull()
      else expect(seen).toEqual({ id: 'description', at: at(20) })
    })
  }
  it('the thread\'s own decision asked after its summary is apart, and his choice reads nothing', () => {
    const t = { ...base(), needsAt: at(10) }
    expect(decisionApart(t)).toBe(true)
    expect(decisionBoxSeen(t, new Set())).toBeNull()
  })
  it('a letter or Board choice that ended, or was set aside, is not apart', () => {
    for (const t of [
      { ...base(), letter: { done: true as const } }, { ...base(), letter: { off: true as const } },
      { ...base(), choice: { done: true as const } }, { ...base(), choice: { off: true as const } },
    ]) expect(decisionApart(t)).toBe(false)
  })
  it('both readers ask the rule (source)', () => {
    const model = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-card-boxes.ts'), 'utf8')
    const core = fs.readFileSync(path.join(ROOT, 'src/core/org/choice-reads.ts'), 'utf8')
    expect(/export function boxesOfCard[\s\S]*?decisionApart\(t\)/.test(model)).toBe(true)
    // The server's read asks it in the one pick, after the message that holds the decision and its words.
    const body = (name: string) => core.split(/^(?=export )/m).find((f) => f.startsWith(`export function ${name}`)) ?? ''
    expect(body('decisionPick')).toMatch(/if \(decisionApart\(t\)\) return null;/)
    expect(body('decisionBoxSeen')).toMatch(/const e = decisionPick\(t, /)
  })
})

describe('the page draws by the rule with the switch on, as before with it off', () => {
  it('on: a Board choice the popped card passes as `true` draws its decision apart, the update keeping its own Acknowledge', () => {
    setChoiceReadsRead(() => true)
    const b = drawn(KINDS.choice!.thread)
    expect(b.decision?.ackId).toBe('decision')
    expect(b.open.find((x) => x.key === 'description')?.ack).toEqual({ id: 'description', at: at(20) })
  })
  it('off: the same card draws its decision from the update, as on main', () => {
    const b = drawn(KINDS.choice!.thread)
    expect(b.decision?.ackId).toBe('description')
    expect(b.open.some((x) => x.key === 'description')).toBe(false)
  })

  /** Two replies that both say the decision's words (a card waiting on his decision); the first is the card's own (`described`), told by its record. */
  const ex = (id: string, minAgo: number): ThreadExchange<M> => ({ n: 1, messages: [{ id, at: at(minAgo + 2), text: 'Which stakes?', readsNothing: true, answer: { text: 'Canes or spirals?', at: at(minAgo), part: true } }], answer: { text: 'Canes or spirals?', at: at(minAgo), part: true }, known: false })
  const entry = (x: ThreadExchange<M>): CardEntry<M> => ({ key: x.messages[0]!.id, kind: 'exchange', exchange: x, text: 'Canes or spirals?', at: x.answer!.at, ackId: x.messages[0]!.id })
  const two = (host = true) => {
    const a = ex('tm-dap0011', 40), b = ex('tm-dap0012', 20)
    const entries = [{ ...entry(a), ...(host ? { described: true as const } : {}) }, entry(b)]
    return cardBoxesOf<M>({ exchanges: [a, b], entries, pick: decisionEntryOf(entries), waiting: [], shared: new Set(), decision: true, decisionText: { text: 'Canes or spirals?' }, closed: false })
  }
  it('off: the same, by the card\'s own record: the second keeps its own Acknowledge', () => {
    const b = two()
    expect(b.decision?.key).toBe('tm-dap0011')
    expect(b.open.map((x) => [x.key, x.kind, x.ack])).toEqual([['tm-dap0012', 'answer', { id: 'tm-dap0012', at: at(20) }]])
  })
  it('on: only the one his choice reads is the decision; the second keeps its own Acknowledge', () => {
    setChoiceReadsRead(() => true)
    const b = two()
    expect(b.decision?.key).toBe('tm-dap0011')
    expect(b.decision, 'its own time is when it was put to him, apart from when he wrote').toMatchObject({ at: at(40), asked: at(42) })
    expect(b.open.map((x) => [x.key, x.kind, x.ack])).toEqual([['tm-dap0012', 'answer', { id: 'tm-dap0012', at: at(20) }]])
  })
  it('on: a reply is not the decision for saying its words: with none the card\'s own, both keep their Acknowledge', () => {
    setChoiceReadsRead(() => true)
    const b = two(false)
    expect(b.decision?.key).toBe('decision')
    expect(b.open.map((x) => [x.key, x.kind])).toEqual([['tm-dap0011', 'answer'], ['tm-dap0012', 'answer']])
  })
})
