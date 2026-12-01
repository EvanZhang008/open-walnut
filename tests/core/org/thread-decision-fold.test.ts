/**
 * A new decision on a card's matter shows as one card (experiment threads_decision_one_card,
 * src/core/org/thread-decision-fold.ts): the pure part. Which superseded card folds (answered, the
 * node's own, in his sight, nothing else of his on it) and which keeps today's way (waiting, pending,
 * closed, another writer's, watched, an answer the new card cannot show); what the fold writes; and,
 * on every later write, when the folded card stays out of sight, loses its mark, or comes back,
 * checked against each give-up rule of the remembered join (thread-join-due.ts joinsDue). Invented
 * garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mergeThreads, threadIdNow, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { foldable, foldsKept, foldSuperseded, holdsEarlier, withFoldsKept } from '../../../src/core/org/thread-decision-fold.js'
import { cardRefusal } from '../../../src/core/org/thread-audit-merge.js'
import { repeatCandidates } from '../../../src/core/org/thread-audit-rules.js'
import { joinCandidates } from '../../../src/core/org/thread-for-now.js'
import { joinsDue } from '../../../src/core/org/thread-join-due.js'
import { closeWhy } from '../../../src/core/org/thread-ended.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { decisionOneCardKnown, forgetDecisionOneCard, setDecisionOneCard, setJoinLater } from '../../../src/core/org/thread-one-matter.js'

const NODE = 'node-garden-fold'
const BY = `task:${NODE}` as const
const SINCE = 'Set the pot question aside, as you asked: the spot decides how much sun it gets.'
const SUMMARY = 'Both spots were measured this week: the rail gets six hours of sun, the sill three.'
const SPOT = 'Windowsill or balcony rail for the basil?'
const OLD = 'th-0a0a0a0a0a0a'
const NEW = 'th-0c0c0c0c0c0c'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** The card that asked before: he wrote in it, and the node answered him (answered, its since words the summary). */
function oldCard(over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: OLD, title: 'Basil pots', titled: true, state: 'answered', reply: SINCE, replyAt: ago(2), reply_by: BY,
    messages: [{ id: 'tm-0b0b0b0b0b0b', at: ago(5), text: 'Forget pots. Ask me where it should stand instead.', via: 'follow-up' }],
    createdAt: ago(60), updatedAt: ago(2), by: BY, needsAt: ago(50), ...over,
  } as OrgThread
}
/** The new decision, as the store's open wrote it. */
function newCard(over: Partial<OrgThread> = {}): OrgThread {
  const at = ago(1)
  return {
    id: NEW, title: 'Basil spot', titled: true, state: 'needs', ask: SPOT, reply: SUMMARY, replyAt: at, reply_by: BY,
    options: [{ id: 'o1', label: 'Balcony rail', recommended: true }, { id: 'o2', label: 'Windowsill' }],
    messages: [], createdAt: at, updatedAt: at, by: BY, needsAt: at, opener: { text: SPOT, at, from: 'node', by: BY }, ...over,
  } as OrgThread
}
const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const of = (file: ThreadsFile, id: string) => file.threads.find((t) => t.id === id)!
const now = () => new Date().toISOString()
const change = (file: ThreadsFile, id: string, over: Partial<OrgThread>) => ({ ...file, threads: file.threads.map((t) => (t.id === id ? { ...t, ...over } : t)) })
/** A moment after the fold: his words come in a later write. */
const later = () => new Date(Date.now() + 1000).toISOString()
/** The fold as the store's open makes it. */
const folded = (old = oldCard(), next = newCard()) => foldSuperseded(fileOf(old, next), NEW, [OLD], BY, now())

beforeEach(() => { setDecisionOneCard(true); setJoinLater(true) })
afterEach(() => { forgetDecisionOneCard(); setJoinLater(false) })

describe('which superseded card folds under a new decision', () => {
  it('the answered card he wrote on: its answer under the new question, it leaves his sight, the join remembered', () => {
    expect(shownToHim(oldCard())).toBe(true)
    const card = oldCard()
    const r = folded(card)
    expect(r.folded).toEqual({ from: OLD, into: NEW })
    const kept = of(r.file, NEW)
    expect(kept.reply).toBe(`${SUMMARY}\n\n**Earlier on this card:** ${SINCE}`)
    expect(kept).toMatchObject({ state: 'needs', ask: SPOT })
    expect(kept.options).toHaveLength(2)
    const old = of(r.file, OLD)
    expect(old.state).toBe('pending')
    expect(shownToHim(old)).toBe(false)
    // His messages and their answers stay where they were.
    expect(old.messages).toEqual(card.messages)
    expect(old.reply).toBe(SINCE)
    expect(old.foldedUnder).toMatchObject({ into: NEW })
    expect(old.joinAfter).toMatchObject({ into: NEW, by: BY })
    expect(r.file.threads.filter((t) => shownToHim(t)).map((t) => t.id)).toEqual([NEW])
  })

  it('an answered card he did not write on since (the node\'s own result) folds the same way', () => {
    const r = folded(oldCard({ messages: [], opener: { text: 'Compared three pots for the basil.', at: ago(60), from: 'node', by: BY } as OrgThread['opener'] }))
    expect(r.folded).toEqual({ from: OLD, into: NEW })
    expect(of(r.file, NEW).reply).toContain(SINCE)
  })

  it('threads_join_later off: nothing folds, two cards as today (the old card would stay hidden for good after he decides)', () => {
    setJoinLater(false)
    const r = folded()
    expect(r.folded).toBeNull()
    expect(of(r.file, OLD).state).toBe('answered')
  })

  it('the switch not read from a real config in this process: nothing folds, no fold is undone, and a card whose decision closed still comes back', () => {
    forgetDecisionOneCard()
    expect(decisionOneCardKnown()).toBe(false)
    expect(folded().folded).toBeNull()
    // A file folded earlier (by a run that read the switch): the store's write passes it through as it is.
    setDecisionOneCard(true)
    const file = folded().file
    forgetDecisionOneCard()
    const mutate = (cur: ThreadsFile) => ({ file: cur, out: 1 })
    const unread = { ended: [] as Array<{ how: string; reason?: string }> }
    expect(withFoldsKept(mutate, unread, null)(file).file).toEqual(file)
    expect(unread.ended).toEqual([])
    // His sight is kept whole all the same: the decision card closed, so the folded card is back.
    const closed = change(file, NEW, { closed: { how: 'dropped', at: now(), by: BY } as OrgThread['closed'] })
    expect(of(withFoldsKept(mutate, unread, null)(closed).file, OLD).state).toBe('answered')
    expect(unread.ended.map((e) => e.reason)).toEqual(['target_closed'])
    // Read as off: it comes back.
    setDecisionOneCard(false)
    expect(decisionOneCardKnown()).toBe(true)
    const out = { ended: [] as Array<{ reason?: string }> }
    expect(of(withFoldsKept(mutate, out, false)(file).file, OLD).state).toBe('answered')
    expect(out.ended.map((e) => e.reason)).toEqual(['switch_off'])
  })

  it('a card still waiting on him, pending, or closed keeps today\'s way: nothing folds', () => {
    for (const over of [{ state: 'needs' as const }, { state: 'pending' as const }, { closed: { how: 'acked' as const, at: ago(1), by: 'human' as const } }, { state: 'working' as const }]) {
      const r = folded(oldCard(over))
      expect(r.folded, JSON.stringify(over)).toBeNull()
      expect(of(r.file, NEW).reply).toBe(SUMMARY)
    }
  })

  it('an open that names nothing in supersedes folds nothing', () => {
    const file = fileOf(oldCard(), newCard())
    for (const named of [undefined, [], ['th-0f0f0f0f0f0f'], [NEW]]) expect(foldSuperseded(file, NEW, named, BY, now())).toEqual({ file, folded: null })
  })

  it('switch off: the file as it is', () => {
    setDecisionOneCard(false)
    const file = fileOf(oldCard(), newCard())
    expect(foldSuperseded(file, NEW, [OLD], BY, now())).toEqual({ file, folded: null })
  })

  it('nothing else of his may go out of sight with it: a word unanswered, his watch, another writer, a stray answer', () => {
    const nowMs = Date.now()
    // A word of his after the answer.
    const word = oldCard({ messages: [...oldCard().messages, { id: 'tm-0d0d0d0d0d0d', at: ago(1), text: 'And what about the shade from the tree?', via: 'follow-up' }] })
    expect(foldable(word, NODE, BY, nowMs), 'word').toBeNull()
    expect(foldable(oldCard({ watched: { at: ago(3), by: 'human' } }), NODE, BY, nowMs), 'watch').toBeNull()
    // Another task's card on this node, or a writer that is not this node.
    expect(foldable(oldCard({ opener: { text: 'x', at: ago(60), from: 'task', by: 'task:other-task' } as OrgThread['opener'] }), NODE, BY, nowMs), 'another task\'s card').toBeNull()
    expect(foldable(oldCard(), NODE, 'task:other-task', nowMs), 'another writer').toBeNull()
    expect(foldable(oldCard(), NODE, 'human', nowMs), 'his own write').toBeNull()
    // An answer under it that came long after the summary, which does not cover it: the card shows it apart.
    const stray = oldCard({ replyAt: ago(30), messages: [{ id: 'tm-0e0e0e0e0e0e', at: ago(5), text: 'Is clay heavy?', via: 'follow-up', answer: { text: 'Clay is heavy when wet.', at: ago(1) } }] })
    expect(shownToHim(stray)).toBe(true)
    expect(foldable(stray, NODE, BY, nowMs), 'an answer the summary does not cover').toBeNull()
    // A join of its own already remembered.
    expect(foldable(oldCard({ joinAfter: { into: 'th-0f0f0f0f0f0f', at: ago(3), by: BY } }), NODE, BY, nowMs), 'a join of its own').toBeNull()
  })

  it('a new card that cannot show the answer (its own summary fills the card) folds nothing', () => {
    const r = folded(oldCard(), newCard({ reply: 'w'.repeat(1990) }))
    expect(r.folded).toBeNull()
    expect(of(r.file, OLD).state).toBe('answered')
  })

  it('an answer too long to show whole under the question folds nothing', () => {
    const long = `${SINCE} ${'The rail also gets the morning wind, which dries the soil faster. '.repeat(8)}`
    const r = folded(oldCard({ reply: long }))
    expect(r.folded).toBeNull()
    expect(of(r.file, OLD).state).toBe('answered')
  })

  it('holdsEarlier reads the whole answer on the card, whitespace aside', () => {
    expect(holdsEarlier(`${SUMMARY}\n\n**Earlier on this card:** ${SINCE.replace(/ /g, '  ')}`, SINCE)).toBe(true)
    expect(holdsEarlier(`${SUMMARY}\n\n**Earlier on this card:** ${SINCE.slice(0, 50)}\u2026`, SINCE)).toBe(false)
    expect(holdsEarlier(SUMMARY, SINCE)).toBe(false)
    expect(holdsEarlier(SUMMARY, '')).toBe(false)
  })

  it('the sweep never closes a folded card, the switch on or off (off, the write brings it back first)', () => {
    const old = of(folded().file, OLD)
    const tasks = new Map()
    const file = fileOf(old, newCard())
    // Quiet for a month: the sweep would close a plain pending card of his request.
    const late = Date.now() + 30 * 24 * 3600_000
    expect(closeWhy(old, file, tasks, late)).toBeNull()
    setDecisionOneCard(false)
    expect(closeWhy(old, file, tasks, late)).toBeNull()
    // The same card with no mark: the sweep's own rule, as before.
    const { foldedUnder: _f, joinAfter: _j, ...plain } = old
    expect(closeWhy(plain as OrgThread, file, tasks, late)).toBe('quiet')
  })
})

describe('every later write keeps the fold honest', () => {
  const start = () => folded().file
  const withNew = (file: ThreadsFile, over: Partial<OrgThread> | null) => ({ ...file, threads: file.threads.flatMap((t) => (t.id !== NEW ? [t] : over ? [{ ...t, ...over }] : [])) })

  it('while the decision waits and shows the answer: nothing moves', () => {
    expect(foldsKept(start(), now())).toBeNull()
  })

  it('his answer on the decision card: he read the card, the mark goes, the card stays out of sight', () => {
    const file = withNew(start(), { state: 'working', options: undefined, messages: [{ id: 'tm-1a1a1a1a1a1a', at: later(), text: `Answer to "${SPOT}": Balcony rail`, via: 'follow-up' }] })
    const r = foldsKept(file, now())!
    expect(r.ended).toEqual([{ from: OLD, into: NEW, how: 'seen' }])
    expect(of(r.file, OLD).state).toBe('pending')
    expect(of(r.file, OLD).foldedUnder).toBeUndefined()
  })

  for (const [name, over, reason] of [
    ['closed by the node', { closed: { how: 'dropped' as const, at: now(), by: BY } }, 'target_closed'],
    ['answered by the node with no word of his', { state: 'answered' as const, options: undefined }, 'target_left_needs'],
    ['set aside (pending) by a newer ask', { state: 'pending' as const, options: undefined }, 'target_left_needs'],
    ['rewritten without the answer', { reply: 'The rail gets more sun; the sill stays cooler.' }, 'answer_gone'],
    ['gone', null, 'target_gone'],
  ] as const) {
    it(`the decision card ${name}: the folded card comes back into his sight, answered`, () => {
      const r = foldsKept(withNew(start(), over), now())!
      expect(r.ended).toEqual([{ from: OLD, into: NEW, how: 'back', reason }])
      const old = of(r.file, OLD)
      expect(old).toMatchObject({ state: 'answered', reply: SINCE })
      expect(old.foldedUnder).toBeUndefined()
      expect(shownToHim(old)).toBe(true)
    })
  }

  it('the switch turned off: every folded card still pending comes back answered, without the join the fold wrote', () => {
    const file = start()
    const r = foldsKept(file, now(), false)!
    expect(r.ended).toEqual([{ from: OLD, into: NEW, how: 'back', reason: 'switch_off' }])
    expect(of(r.file, OLD)).toMatchObject({ state: 'answered', reply: SINCE })
    expect(of(r.file, OLD).foldedUnder).toBeUndefined()
    expect(of(r.file, OLD).joinAfter).toBeUndefined()
    // A join remembered for another reason (into another card) stays.
    const other = { into: 'th-0f0f0f0f0f0f', at: ago(1), by: BY }
    const kept = foldsKept({ ...file, threads: file.threads.map((t) => (t.id === OLD ? { ...t, joinAfter: other } : t)) }, now(), false)!
    expect(of(kept.file, OLD).joinAfter).toEqual(other)
    expect(of(r.file, NEW)).toEqual(of(file, NEW))
    expect(shownToHim(of(r.file, OLD))).toBe(true)
    // Nothing marked: one scan, nothing written.
    expect(foldsKept(fileOf(oldCard(), newCard()), now(), false)).toBeNull()
  })

  it('the folded card out of the fold\'s state (his Follow up on it, a close): the mark goes, nothing else', () => {
    const file = start()
    const moved = { ...file, threads: file.threads.map((t) => (t.id === OLD ? { ...t, state: 'new' as const } : t)) }
    const r = foldsKept(moved, now())!
    expect(r.ended).toEqual([{ from: OLD, into: NEW, how: 'ended' }])
    expect(of(r.file, OLD).state).toBe('new')
  })
})

describe('each give-up rule of the remembered join, on a folded card', () => {
  /** joinsDue then foldsKept, as the store's one write runs them. */
  const write = (file: ThreadsFile) => {
    const due = joinsDue(file, now())
    const after = due?.file ?? file
    return { due, file: foldsKept(after, now())?.file ?? after }
  }

  it('his answer: the join is made, one card holds every message, the old id reads as the kept card', () => {
    const file = change(folded().file, NEW, { state: 'working', options: undefined, messages: [{ id: 'tm-1b1b1b1b1b1b', at: later(), text: `Answer to "${SPOT}": Balcony rail`, via: 'follow-up' }] })
    const r = write(file)
    expect(r.due?.made.map((m) => [m.from, m.into])).toEqual([[OLD, NEW]])
    const kept = of(r.file, NEW)
    expect(kept.messages.map((m) => m.text)).toEqual(['Forget pots. Ask me where it should stand instead.', `Answer to "${SPOT}": Balcony rail`])
    expect(kept.was).toEqual([OLD])
  })

  it('target_set_aside and target_closed: given up, and the card comes back into his sight', () => {
    for (const over of [{ state: 'pending' as const, options: undefined }, { closed: { how: 'dropped' as const, at: now(), by: BY } }]) {
      const r = write(change(folded().file, NEW, over))
      expect(r.due?.dropped.map((d) => d.reason)).toEqual([over.state ? 'target_set_aside' : 'target_closed'])
      expect(of(r.file, OLD)).toMatchObject({ state: 'answered' })
      expect(shownToHim(of(r.file, OLD))).toBe(true)
    }
  })

  it('target_gone: given up, and back in his sight', () => {
    const f = folded().file
    const r = write({ ...f, threads: f.threads.filter((t) => t.id !== NEW) })
    expect(r.due?.dropped.map((d) => d.reason)).toEqual(['target_gone'])
    expect(of(r.file, OLD).state).toBe('answered')
  })

  it('stale and apart: given up, and it stays folded while the decision card still shows its answer; his answer then settles it', () => {
    const f = folded().file
    // The fold and its mark three days ago, his message before them.
    const stale = change(f, OLD, { messages: of(f, OLD).messages.map((m) => ({ ...m, at: ago(74 * 60) })), joinAfter: { ...of(f, OLD).joinAfter!, at: ago(73 * 60) } })
    const apart = change(f, OLD, { apart: { reason: 'the spot is its own decision', from: [NEW], by: BY, at: now() } as OrgThread['apart'] })
    for (const [file, reason] of [[stale, 'stale'], [apart, 'apart']] as const) {
      const r = write(file)
      expect(r.due?.dropped.map((d) => d.reason)).toEqual([reason])
      expect(of(r.file, OLD)).toMatchObject({ state: 'pending', foldedUnder: { into: NEW } })
      expect(of(r.file, NEW).reply).toContain(SINCE)
      const answered = write(change(r.file, NEW, { state: 'working', options: undefined, messages: [{ id: 'tm-1c1c1c1c1c1c', at: later(), text: 'Answer: Balcony rail', via: 'follow-up' }] }))
      expect(of(answered.file, OLD).foldedUnder).toBeUndefined()
    }
  })

  it('his_follow_up and moving_closed: given up, and the mark goes with the fold\'s state', () => {
    const f = folded().file
    const follow = change(f, OLD, { state: 'new', messages: [...of(f, OLD).messages, { id: 'tm-1d1d1d1d1d1d', at: later(), text: 'One more thing about the pots.', via: 'follow-up' }] })
    const closed = change(f, OLD, { closed: { how: 'dropped', at: now(), by: BY } })
    for (const [file, reason] of [[follow, 'his_follow_up'], [closed, 'moving_closed']] as const) {
      const r = write(file)
      expect(r.due?.dropped.map((d) => d.reason)).toEqual([reason])
      expect(of(r.file, OLD).foldedUnder).toBeUndefined()
    }
  })

  it('refused by another rule of the merge at his answer: given up; he read the card, so it stays out of sight', () => {
    // The kept card holds his ask and the folded one the node's post: the merge goes the other way only.
    const f = change(change(folded().file, OLD, { opener: { text: 'Compared three pots.', at: ago(60), from: 'node', by: BY } as OrgThread['opener'] }), NEW, { opener: undefined })
    const r = write(change(f, NEW, { state: 'working', options: undefined, messages: [{ id: 'tm-1e1e1e1e1e1e', at: later(), text: 'Answer: Balcony rail', via: 'follow-up' }] }))
    expect(r.due?.dropped.map((d) => d.reason)).toEqual(['refused'])
    expect(of(r.file, OLD)).toMatchObject({ state: 'pending' })
    expect(of(r.file, OLD).foldedUnder).toBeUndefined()
  })
})

describe('a folded card takes part in no merge but its own join', () => {
  const THIRD = 'th-0d1d1d1d1d1d'
  /** Another card of the node's, out of his sight, about the same pots. */
  const third = (over: Partial<OrgThread> = {}): OrgThread => ({
    id: THIRD, title: 'Basil pots balcony rail', titled: true, state: 'working', messages: [{ id: 'tm-2a2a2a2a2a2a', at: ago(30), text: 'Which pots fit the balcony rail?', via: 'chat' }],
    createdAt: ago(30), updatedAt: ago(30), by: BY, ...over,
  } as OrgThread)
  const withThird = () => ({ ...folded().file, threads: [...folded().file.threads, third()] })

  it('the folded card into a third card, and a third card into it, are refused in words naming the decision card', () => {
    const file = withThird()
    for (const by of [BY, 'agent' as const, 'human' as const]) {
      expect(() => mergeThreads(file, OLD, THIRD, by, now())).toThrow(new RegExp(`out of his sight under the decision ${NEW}: it joins only that card`))
      expect(() => mergeThreads(file, THIRD, OLD, by, now())).toThrow(new RegExp(`${OLD} is out of his sight under the decision ${NEW}`))
    }
  })

  it('its own join into its decision card goes, followed through a later merge of that card', () => {
    const file = change(folded().file, NEW, { state: 'working', options: undefined })
    expect(mergeThreads(file, OLD, NEW, BY, now()).thread.was).toEqual([OLD])
    // The decision card merged into another since: the join follows it there.
    const LATER = 'th-0e1e1e1e1e1e'
    const moved = { ...file, threads: [...file.threads.map((t) => (t.id === NEW ? { ...t, closed: { how: 'dropped' as const, at: now(), by: BY }, mergedInto: { id: LATER, title: 'Basil spot', at: now(), by: BY }, messages: [] } : t)), newCard({ id: LATER, state: 'working', options: undefined, was: [NEW] })] }
    expect(threadIdNow(moved, NEW)).toBe(LATER)
    expect(() => mergeThreads(moved, OLD, LATER, BY, now())).not.toThrow()
  })

  it('once it is back in his sight (no mark), it merges as any card', () => {
    const back = foldsKept(withThird(), now(), false)!.file
    expect(() => mergeThreads(back, THIRD, OLD, BY, now())).not.toThrow()
  })

  it('the thread check leaves it out: no pair to tell, no auto-merge, no join candidate', () => {
    const file = withThird()
    expect(cardRefusal(of(file, OLD), Date.now())).toBe('folded')
    const tree = (threads: OrgThread[]) => [{ task: { id: NODE, title: 'Balcony basil' }, threads }]
    const pairs = (threads: OrgThread[]) => repeatCandidates(NODE, tree(threads), Date.now()).filter((c) => [c.a.thread.id, c.b.thread.id].includes(OLD))
    // The control: the same card with no mark pairs with the third card.
    const { foldedUnder: _f, joinAfter: _j, ...plain } = of(file, OLD)
    expect(pairs([{ ...plain, title: 'Basil pots balcony' } as OrgThread, third()]).length).toBeGreaterThan(0)
    expect(pairs([{ ...of(file, OLD), title: 'Basil pots balcony' }, third()])).toEqual([])
    expect(joinCandidates(file.threads, third()).map((t) => t.id)).not.toContain(OLD)
  })
})
