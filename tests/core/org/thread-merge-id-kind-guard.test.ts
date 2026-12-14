/**
 * A decision id on one card is the same decision as one on another only between ids of one kind and
 * one scope (src/core/org/thread-merge-way.ts DECISION_ID_KINDS, ID_MATCHES, decisionKey). Until
 * 2026-12-14 the merge compared every id as a plain string: two Board choices of two Boards that both
 * use the key `mulch` met on one node after a move, read as one decision for certain, merged with no
 * statement, and the second choice was gone from Threads.
 *
 *  - The kinds decisionKey gives are read from its source: each is a kind of DECISION_ID_KINDS with
 *    its row in ID_MATCHES and a card here, and every id waitingOn reads goes through decisionKey (a
 *    kind or an id added later with no rule fails this guard).
 *  - For every ordered pair of kinds, two cards holding the same text as an id of each: one decision
 *    for certain only when ID_MATCHES says the two kinds may match (and, for a Board choice, the Board
 *    is the same one).
 *
 * Invented garden data.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mergeThreads, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { DECISION_ID_KINDS, ID_MATCHES, shareDecisionId, type DecisionIdKind } from '../../../src/core/org/thread-merge-way.js'

const NODE = 'garden-lead'
const BY = `task:${NODE}` as const
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const at = (hAgo: number) => new Date(NOW - hAgo * 3_600_000).toISOString()
const card = (id: string, hAgo: number, extra: Partial<OrgThread>): OrgThread => ({
  id, title: `Garden card ${id}`, titled: true, state: 'answered', messages: [], createdAt: at(hAgo), updatedAt: at(hAgo - 1), by: BY, ...extra,
} as OrgThread)
const MULCH = [{ value: 'a', label: 'Bark' }, { value: 'b', label: 'Straw' }]
const choiceCard = (id: string, h: number, board: string, key: string): OrgThread =>
  card(id, h, { state: 'needs', title: 'Which mulch for the beds?', ask: 'Which mulch for the beds?', choice: { board, id: key, options: MULCH } as OrgThread['choice'] })
const letterCard = (id: string, h: number, letter: string): OrgThread =>
  card(id, h, { state: 'needs', title: 'Order the seed potatoes?', letter: { id: letter, task: NODE, options: [{ id: 'yes', label: 'Order' }, { id: 'no', label: 'Wait' }] } as OrgThread['letter'] })
const needsCard = (id: string, h: number, extra: Partial<OrgThread>): OrgThread =>
  card(id, h, { state: 'needs', title: 'Water the beans at dawn or at dusk?', ask: 'Water the beans at dawn or at dusk?', options: [{ id: 'o1', label: 'Dawn' }, { id: 'o2', label: 'Dusk' }] as OrgThread['options'], ...extra })
const askCard = (id: string, h: number, reportId: string): OrgThread =>
  card(id, h, { state: 'pending', title: 'Sow the carrots this week?', askThread: { id: reportId, at: at(h) }, reportAsk: { id: reportId, at: at(h), ask: 'Sow the carrots this week?' } })

/** One card per kind of decision id, holding `value` as an id of that kind (a kind with no card here fails the guard). */
const KIND_CARDS: Record<DecisionIdKind, (id: string, h: number, value: string) => OrgThread> = {
  card: (id, h, value) => needsCard(id, h, { askId: value }),
  decision: (id, h, value) => askCard(id, h, value),
  letter: (id, h, value) => letterCard(id, h, value),
  choice: (id, h, value) => choiceCard(id, h, NODE, value),
}

const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads } as ThreadsFile)
type Tried = { ok: true; kept: OrgThread; file: ThreadsFile } | { ok: false; why: string | undefined; message: string }
function tryMerge(file: ThreadsFile, from: string, into: string, stated = false): Tried {
  try {
    const r = mergeThreads(file, from, into, BY, at(0), stated ? { sameDecision: true } : {})
    return { ok: true, kept: r.thread, file: r.file }
  } catch (err) {
    if (!(err instanceof ThreadError)) throw err
    return { ok: false, why: err.mergeRefusal, message: err.message }
  }
}

describe('the kinds of decision id, read from the source', () => {
  const way = readFileSync(new URL('../../../src/core/org/thread-merge-way.ts', import.meta.url), 'utf8')
  const bodyOf = (head: string) => {
    const start = way.indexOf(head)
    expect(start, `${head} is in thread-merge-way.ts`).toBeGreaterThan(0)
    return way.slice(start, way.indexOf('\n}\n', start))
  }

  it('every kind decisionKey gives is registered, has its rule of which kinds it may match, and a card here', () => {
    const given = new Set([...bodyOf('export function decisionKey(').matchAll(/kind: '([a-z_]+)'/g)].map((m) => m[1]!))
    expect(given.size).toBeGreaterThan(1)
    for (const k of given) expect(DECISION_ID_KINDS as readonly string[], `decisionKey gives the kind ${k} with no entry in DECISION_ID_KINDS`).toContain(k)
    expect([...given].sort(), 'a registered kind decisionKey never gives').toEqual([...DECISION_ID_KINDS].sort())
    for (const k of DECISION_ID_KINDS) {
      expect(ID_MATCHES[k], `no rule for which kinds the kind ${k} may match`).toBeDefined()
      expect(ID_MATCHES[k], `the kind ${k} must match its own kind`).toContain(k)
      // One decision is one decision both ways.
      for (const m of ID_MATCHES[k]) expect(ID_MATCHES[m], `${k} matches ${m} but not the other way`).toContain(k)
      expect(KIND_CARDS[k], `no card for the kind ${k}`).toBeDefined()
    }
  })

  it('every id waitingOn reads goes through decisionKey (no id compared as plain text)', () => {
    const pushes = bodyOf('export function waitingOn(').split('\n').filter((l) => /out\.push\(/.test(l))
    expect(pushes.length).toBeGreaterThan(3)
    for (const l of pushes) {
      // The words a refusal's sentence compares carry an id too: only picked words, never a match.
      expect(l.replace(/words: \{[^}]*\}/, ''), `a decision id read with no kind: ${l.trim()}`).not.toMatch(/[{,]\s*id:/)
      if (/key:/.test(l)) expect(l, `a decision id read with no kind: ${l.trim()}`).toMatch(/key: decisionKey\('/)
    }
  })
})

describe('ids of different kinds or scopes are two decisions, whatever their text', () => {
  // The same text in every kind's field: only the kind and scope decide.
  const VALUE = 'ak-0a1b2c3d4e'
  for (const x of DECISION_ID_KINDS) for (const y of DECISION_ID_KINDS) {
    it(`${x} and ${y} holding the same text`, () => {
      const a = KIND_CARDS[x]('th-a0a0a0a0', 10, VALUE)
      const b = KIND_CARDS[y]('th-b0b0b0b0', 5, VALUE)
      expect(shareDecisionId(a, b), `${x} and ${y}`).toBe(ID_MATCHES[x].includes(y))
    })
  }

  it('two Board choices of two Boards with one key are two decisions: refused both ways, said one or not, and both stay', () => {
    const a = choiceCard('th-a1a1a1a1', 10, 'orchard-lead', 'mulch')
    const b = choiceCard('th-b1b1b1b1', 5, 'kitchen-garden', 'mulch')
    const file = fileOf(a, b)
    for (const stated of [false, true]) for (const [f, i] of [[a.id, b.id], [b.id, a.id]] as const) {
      const r = tryMerge(file, f, i, stated)
      expect(r.ok, r.ok ? `${f} into ${i}${stated ? ' (said one)' : ''} fused two choices: ${JSON.stringify(r.kept.choice)}` : '').toBe(false)
      if (!r.ok) expect(r.why).toBe('two_decisions')
    }
  })

  it('one Board\'s choice on two cards is one decision for certain: they merge and the older stays', () => {
    const a = choiceCard('th-a2a2a2a2', 10, 'orchard-lead', 'mulch')
    const b = choiceCard('th-b2b2b2b2', 5, 'orchard-lead', 'mulch')
    const r = tryMerge(fileOf(a, b), b.id, a.id)
    expect(r.ok, r.ok ? '' : r.message).toBe(true)
    if (r.ok) expect(r.kept.choice).toEqual(a.choice)
  })

  it('a Board choice whose key is a letter\'s id is not that letter: both stay', () => {
    const a = letterCard('th-a3a3a3a3', 10, 'lt-mfx2k9-0a1b2c')
    const b = choiceCard('th-b3b3b3b3', 5, NODE, 'lt-mfx2k9-0a1b2c')
    const file = fileOf(a, b)
    for (const [f, i] of [[a.id, b.id], [b.id, a.id]] as const) {
      const r = tryMerge(file, f, i)
      expect(r.ok, r.ok ? `${f} into ${i} lost the letter or the choice` : '').toBe(false)
      if (!r.ok) expect(r.why).toBe('two_decisions')
    }
  })

  it('a Board choice whose key is a task\'s decision id is not that decision: merged only when the caller says so', () => {
    const choice = choiceCard('th-a4a4a4a4', 10, NODE, 'ask-pears')
    for (const other of [needsCard('th-b4b4b4b4', 5, { askId: 'ask-pears' }), askCard('th-b4b4b4b4', 5, 'ask-pears')]) {
      const file = fileOf(choice, other)
      for (const [f, i] of [[choice.id, other.id], [other.id, choice.id]] as const) {
        const r = tryMerge(file, f, i)
        expect(r.ok ? null : r.why, `${f} into ${i}`).toBe('two_decisions')
      }
      const said = tryMerge(file, other.id, choice.id, true)
      expect(said.ok, said.ok ? '' : said.message).toBe(true)
    }
  })

  it('a needs card naming a Board choice as its task\'s decision is that choice for certain: it goes under the choice\'s card', () => {
    const choice = choiceCard('th-a5a5a5a5', 5, 'orchard-lead', 'mulch')
    const pointer = needsCard('th-b5b5b5b5', 10, { askId: 'ak-5a5a5a5a5a', askOwner: { task: 'orchard-lead', decision: 'choice:orchard-lead/mulch', at: at(9), by: BY } })
    const elsewhere = needsCard('th-b6b6b6b6', 10, { askId: 'ak-6b6b6b6b6b', askOwner: { task: 'kitchen-garden', decision: 'choice:kitchen-garden/mulch', at: at(9), by: BY } })
    expect(shareDecisionId(pointer, choice)).toBe(true)
    expect(shareDecisionId(elsewhere, choice)).toBe(false)
    const r = tryMerge(fileOf(choice, pointer), pointer.id, choice.id)
    expect(r.ok, r.ok ? '' : r.message).toBe(true)
    if (r.ok) expect(r.kept).toMatchObject({ id: choice.id, choice: choice.choice, state: 'needs' })
  })

  it('a needs card under the task\'s decision id and the task\'s own question stay one decision for certain', () => {
    const q = askCard('th-a7a7a7a7', 5, 'ask-pears')
    const n = needsCard('th-b7b7b7b7', 10, { askId: 'ask-pears' })
    expect(shareDecisionId(q, n)).toBe(true)
    expect(tryMerge(fileOf(q, n), q.id, n.id).ok).toBe(true)
  })
})
