/**
 * Guard, the class "the sweep counts a card he cannot acknowledge, or names words the server does
 * not read" (experiment threads_sweep). The sweep's count, the page's Acknowledge and the server's
 * read must be ONE rule, so over the generated threads of tests/web/thread-shapes.ts (the ones the
 * results guard walks), on the real model functions:
 *
 *  - every card sweepCount counts offers an Acknowledge by the page's own rule (thread-card-ack.ts
 *    ackOffer), as its node's own card and as the card of a task below (PoppedThreadCard.tsx);
 *  - what is unseen on a card (thread-sweep.ts sweepUnseen) is exactly what its open boxes carry an
 *    Acknowledge for (thread-card-boxes-model.ts `ack`), each with the id and the time the box sends;
 *  - every id olderAcks returns is accepted by the server's ackAnswersOn (thread-answer-ack.ts), and
 *    the batch's read (thread-sweep-batch.ts readOlder) leaves nothing unseen on the card, its state
 *    and its close as they were;
 *  - a card with any unseen words from the moment on is named by olderAcks not at all, and a card
 *    whose unseen words are all from before it is named whole (results written before the moment:
 *    thread-shapes.ts OLD_RESULTS, so the older side is walked, not only the recent one);
 *  - a card waiting on his decision keeps its decision box whatever was read beside it.
 *  - the rows the page draws (thread-message-rows.ts messageRowsOf, which takes a row or its key away):
 *    over first posts of every writer and wording (his own, the node's, words that only repeat the
 *    title or the Description), every word the sweep counts unseen has a key on the card that reads it,
 *    one press of the card's keys leaves nothing unseen that has no key, and every card the sweep
 *    counts has a key (2026-12-21: the page took the key off his own first post and off a first post
 *    that repeats the title, the sweep still counted both, and one Enter left a box no key could read);
 *  - with each thread's status served, the count is exactly the cards whose head says "Needs you", drawn anew
 *    and right after each press of his (2026-12-25: after his pick the head asked, the count did not).
 * Walked four times: with his choice reading its decision's box or not (threads_choice_reads_box, the
 * two branches of thread-sweep.ts decisionOwn) and with holding words acknowledged or not
 * (threads_holding_ack), each a configuration people run. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, listedForHim, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view'
import { setDoneKindRead, threadGroupWhy, type ThreadGroup } from '../../src/core/org/thread-groups'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { ackAnswersOn, owesHim } from '../../src/core/org/thread-answer-ack'
import { olderAcks, sweepCount, sweepUnseen, type SweepThread } from '../../src/core/org/thread-sweep'
import { readOlder } from '../../src/core/org/thread-sweep-batch'
import type { OrgThread } from '../../src/core/org/threads-model'
import { boxesOfCard, boxesWithDecision, readByCard, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { statusAfter } from '../../web/src/components/org/stay-head-part'
import { cardHeadStatus, heldHeadStatus } from '../../web/src/components/org/conversation-status'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import { needsHim5, status5Of, type Status5Thread, type ThreadStatus5 } from '../../src/core/org/thread-status5'
import { drawnGroups, groupThreads, setStatusReads } from '../../src/core/org/thread-groups'
import { pageSweep, type SweepHeld } from '../../web/src/components/org/thread-sweep-page-model'
import { ackOffer, cardAckDrawn, cardAckPatch, poppedCardAck } from '../../web/src/components/org/thread-card-ack'
import { messageRowsOf, saysToHim } from '../../web/src/components/org/thread-message-rows'
import { EARLIER_LABEL } from '../../src/core/org/thread-reply-view'
import { decisionRepeats } from '../../src/core/org/thread-card-boxes'
import { hisOpener } from '../../src/core/org/thread-view'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { serverShows } from '../../web/src/components/org/thread-group-folds'
import { ANSWERS, MOMENT, NOW, OLD_RESULTS, shapes, type T } from './thread-shapes'
import type { ViewMessage } from '../../src/core/org/thread-view'

const GATES = { replyCard: true, asked: false, held: false, known: false, needs: false, choice: false, letter: false }
/** A moment after every word of the generated threads: each unseen word is older than it. */
const LATER = '2026-12-10T00:00:00.000Z'
/** A moment between the old words (2026-11-30) and the rest (2026-12-09). */
const BETWEEN = '2026-12-05T00:00:00.000Z'
const AT = '2026-12-10T08:00:00.000Z'
const NO_SHARED: ReadonlySet<string> = new Set()

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined); setDoneKindRead(() => ({ counts: false, group: false })) })

const sweepT = (t: T): SweepThread => t as unknown as SweepThread
/** The card as its node's own list draws it: its group, whether the server shows it, its boxes. */
function own(t: T): { group: ThreadGroup; shown: boolean; boxes: CardBoxes; offer: ReturnType<typeof ackOffer> } {
  const listed = listedForHim([t], NOW).length > 0
  const group = threadGroupWhy(t, listed, NOW).group
  const card = cardView(t, NO_SHARED, { reply: true })
  const decides = group === 'needs'
  const boxes = boxesOfCard(t as never, card, NO_SHARED, decides, NOW)
  return { group, shown: serverShows(t as never, listed), boxes, offer: ackOffer(t, card, boxes, { ...GATES, needs: decides }) }
}
const acksOf = (b: CardBoxes): string[] => [...(b.decision?.ack ? [b.decision.ack] : []), ...b.open.flatMap((x) => (x.ack ? [x.ack] : []))].map((a) => `${a.id}@${a.at}`).sort()
const unseenOf = (t: T): string[] => sweepUnseen(sweepT(t), NOW).map((u) => `${u.id}@${u.at}`).sort()

const SWITCHES = [
  { choice: true, holding: true },
  { choice: true, holding: false },
  { choice: false, holding: true },
  { choice: false, holding: false },
]

describe.each(SWITCHES)('the sweep, the card and the server read one rule (generated threads; his choice reads its box: $choice, holding words acknowledged: $holding)', ({ choice, holding }) => {
  beforeAll(() => { setChoiceReadsRead(() => choice); setHoldingAckRead(() => (holding ? MOMENT : undefined)) })
  // The shapes of the results guard, and results written before the moment (the older side).
  const all = shapes({ ...ANSWERS, ...OLD_RESULTS })

  it('every card the sweep counts offers an Acknowledge', () => {
    const loose: string[] = []
    let counted = 0
    const groups = new Set<string>()
    for (const { name, t } of all) {
      const c = own(t)
      const n = sweepCount([{ t: sweepT(t), group: c.group, shown: c.shown }], undefined, NOW)
      if (!n.recent.length) continue
      counted++
      groups.add(c.group)
      if (!c.offer) loose.push(`${name}: counted in ${c.group} with no Acknowledge`)
    }
    expect(counted).toBeGreaterThan(100)
    // Counted in the results group, and beside a decision in Needs you.
    expect([...groups]).toEqual(expect.arrayContaining(['needs', 'read']))
    expect(loose).toEqual([])
  })

  it('what is unseen on a card is exactly what its open boxes carry an Acknowledge for', () => {
    const loose: string[] = []
    let withUnseen = 0
    for (const { name, t } of all) {
      const c = own(t)
      const unseen = unseenOf(t)
      if (unseen.length) withUnseen++
      if (JSON.stringify(unseen) !== JSON.stringify(acksOf(c.boxes))) loose.push(`${name}: unseen ${unseen.join(',') || 'none'}; boxes ${acksOf(c.boxes).join(',') || 'none'}`)
    }
    expect(withUnseen).toBeGreaterThan(100)
    expect(loose).toEqual([])
  })

  it('a card of a task below that the sweep counts offers an Acknowledge, its own result or a box\'s', () => {
    const loose: string[] = []
    let counted = 0
    for (const { name, t } of all) {
      for (const carries of [undefined, 'th-000000a11009']) {
        const shape = { ...t, owner: { task_id: 'task-below', title: 'Pond' }, ...(carries ? { carries } : {}) } as T
        const listed = listedForHim([shape], NOW).length > 0
        const b = threadBadge(shape as never, listed, NOW)
        // The server shows a thread of a task below whenever it lists it (serverShows).
        const n = sweepCount([{ t: sweepT(shape), group: b.group, shown: listed }], undefined, NOW)
        if (!n.recent.length) continue
        counted++
        const card = cardView(shape, NO_SHARED, { reply: true })
        const decides = b.group === 'needs'
        const boxes = boxesOfCard(shape as never, card, NO_SHARED, decides, NOW)
        const popped = { group: b.group, ...(b.stands ? { stands: b.stands } : {}) }
        if (!ackOffer(shape, card, poppedCardAck(shape, b.group, b.stands) ? readByCard(boxes) : boxes, { ...GATES, needs: decides }, { popped })) loose.push(`${name}${carries ? ' carries' : ''}: counted in ${b.group} with no Acknowledge`)
      }
    }
    expect(counted).toBeGreaterThan(50)
    expect(loose).toEqual([])
  })

  it('every id olderAcks names is one the server reads, and the batch leaves nothing unseen, no state moved, nothing closed', () => {
    const loose: string[] = []
    let named = 0
    for (const { name, t } of all) {
      const acks = olderAcks(sweepT(t), LATER, NOW)
      if (!acks.length) {
        if (unseenOf(t).length) loose.push(`${name}: unseen words older than the moment, none named`)
        continue
      }
      named++
      const read = ackAnswersOn(t, acks, AT, NO_SHARED)
      if (!read.ok) { loose.push(`${name}: refused ${read.code}`); continue }
      if (read.skipped.length) loose.push(`${name}: skipped ${read.skipped.map((s) => `${s.id} ${s.code}`).join(', ')}`)
      const after = readOlder(t as unknown as OrgThread, acks, AT, NO_SHARED) as unknown as T
      if (unseenOf(after).length) loose.push(`${name}: still unseen after the batch: ${unseenOf(after).join(',')}`)
      if (after.state !== t.state || after.closed !== t.closed) loose.push(`${name}: state or close moved`)
      if (olderAcks(sweepT(after), LATER, NOW).length) loose.push(`${name}: named again after the batch`)
    }
    expect(named).toBeGreaterThan(100)
    expect(loose).toEqual([])
  })

  it('a card with any unseen words from the moment on is not named at all', () => {
    let older = 0
    let recent = 0
    for (const { name, t } of all) {
      const unseen = sweepUnseen(sweepT(t), NOW)
      if (!unseen.length) continue
      const allOlder = unseen.every((u) => u.seen < BETWEEN)
      const acks = olderAcks(sweepT(t), BETWEEN, NOW)
      if (allOlder) { older++; expect(acks.map((a) => a.id).sort(), name).toEqual(unseen.map((u) => u.id).sort()) }
      else { recent++; expect(acks, name).toEqual([]) }
      // The count splits the same way.
      const c = own(t)
      const n = sweepCount([{ t: sweepT(t), group: c.group, shown: true }], BETWEEN, NOW)
      expect(n.older.length === 1, name).toBe(allOlder)
    }
    expect(recent).toBeGreaterThan(100)
    // The older side is reached: results written before the moment, unread, with nothing newer unseen
    // beside them. (Holding words from before the recorded moment of threads_holding_ack read as read,
    // heldBeforeSwitch, so they are never the older side.)
    expect(older).toBeGreaterThanOrEqual(10)
  })

  it('the older side: a batch at the moment between reads every card named whole and leaves the recent ones as they were', () => {
    let read = 0
    for (const { name, t } of all) {
      const acks = olderAcks(sweepT(t), BETWEEN, NOW)
      const after = acks.length ? readOlder(t as unknown as OrgThread, acks, AT, NO_SHARED) as unknown as T : t
      if (!acks.length) { expect(after, name).toBe(t); continue }
      read++
      expect(unseenOf(after), name).toEqual([])
      expect({ state: after.state, closed: after.closed }, name).toEqual({ state: t.state, closed: t.closed })
      // Counted as older before, counted nowhere as older after.
      const c = own(t)
      expect(sweepCount([{ t: sweepT(t), group: c.group, shown: true }], BETWEEN, NOW).older, name).toEqual([t.id])
      const now = own(after)
      expect(sweepCount([{ t: sweepT(after), group: now.group, shown: true }], BETWEEN, NOW).older, name).toEqual([])
    }
    expect(read).toBeGreaterThanOrEqual(10)
  })

  it('a card waiting on his decision keeps its decision box, whatever the batch read beside it', () => {
    let seen = 0
    for (const { name, t } of all) {
      if (t.state !== 'needs') continue
      const before = own(t)
      if (!before.boxes.decision) continue
      const acks = olderAcks(sweepT(t), LATER, NOW)
      if (!acks.length) continue
      seen++
      const after = readOlder(t as unknown as OrgThread, acks, AT, NO_SHARED) as unknown as T
      const now = own(after)
      expect(after.state, name).toBe('needs')
      expect(now.boxes.decision, name).not.toBeNull()
      expect(now.boxes.decision!.text, name).toBe(before.boxes.decision.text)
    }
    expect(seen).toBeGreaterThan(5)
  })

  /**
   * First posts: who wrote it (he, or the node), what it says (words of its own, only the title, only
   * the Description, only the question the thread asks), with or without a Description, a follow-up of his beside it (none, answered,
   * still asking), in every state.
   */
  const openers = (): Array<{ name: string; t: T }> => {
    const out: Array<{ name: string; t: T }> = []
    const reply = 'The beds are planned for spring.'
    for (const state of ['answered', 'working', 'pending', 'new', 'needs']) for (const by of ['human', 'task:garden']) for (const words of ['own', 'title', 'description', 'question']) for (const desc of [false, true]) for (const more of ['none', 'answered', 'asking']) {
      const text = words === 'own' ? 'The north bed is dug and ready for planting.' : words === 'title' ? 'The north bed' : words === 'question' ? 'Peas or beans in the north bed?' : reply
      const messages: ViewMessage[] = more === 'none' ? [] : [{ id: 'tm-q1', at: '2026-12-09T10:00:00.000Z', text: 'and the hedge?', via: 'follow-up', readsNothing: true, ...(more === 'answered' ? { answer: { text: 'Prune the hedge in March.', at: '2026-12-09T11:00:00.000Z', part: true } } : {}) }]
      const t = { id: 'th-000000a11001', title: 'The north bed', state, createdAt: '2026-12-09T09:00:00.000Z', updatedAt: '2026-12-09T11:00:00.000Z', by,
        opener: { text, at: '2026-12-09T09:00:00.000Z', from: 'node', by }, messages,
        ...(words === 'question' && state === 'needs' ? { ask: text } : {}),
        ...(desc ? { reply, replyAt: '2026-12-09T09:30:00.000Z', replyIs: 'reply' } : {}) } as T
      out.push({ name: `opener/${state}/${by === 'human' ? 'his' : 'node'}/${words}/${desc ? 'desc' : '-'}/${more}`, t })
    }
    return out
  }

  /**
   * The card as the page draws its rows: `formal`, its Description is drawn in its head, so a row never
   * says it again. A card that waits on his decision is drawn through the decision's own step after
   * its rows (thread-card-decision.tsx draw: boxesWithDecision). A row that only says the decision again
   * is no box of it, and the sweep counts none (thread-card-boxes.ts repeatsDecision); `asked`: the decision has a question of its own, else it may take the summary's box.
   */
  function drawnRows(t: T, formal: boolean, asked = true): { counted: boolean; unseen: string[]; keyed: string[]; cardKey: boolean; cardReads: readonly { id: string; at?: string }[] | 'close' | null } {
    const c = own(t)
    const card = cardView(t, NO_SHARED, { reply: true })
    const gates = { ...GATES, needs: c.group === 'needs' }
    const words = { title: t.title, description: formal ? (t as { reply?: string }).reply ?? null : null, hisOpener: hisOpener(t.opener) }
    const patch = cardAckPatch(card, gates)
    // The card's own Acknowledge, were no row to keep a key (OrgThreads.tsx ownKey).
    const ownKey = cardAckDrawn(t, gates, patch) && saysToHim(c.boxes, words)
    const page = messageRowsOf(c.boxes, words, ownKey)
    const rows = c.group === 'needs' ? boxesWithDecision(page, asked ? { question: 'Which one?' } : {}, { title: t.title, question: (t as { ask?: string }).ask }) : page
    const keyed = acksOf(rows)
    return {
      counted: sweepCount([{ t: sweepT(t), group: c.group, shown: c.shown }], undefined, NOW).recent.length > 0,
      unseen: unseenOf(t), keyed, cardKey: ownKey && !keyed.length,
      cardReads: !patch ? null : patch.close ? 'close' : patch.ack_answers ?? null,
    }
  }

  it.each([{ formal: false }, { formal: true }])('the rows the page draws leave no unseen word without a key, and no counted card without one (first posts of every writer and wording; Description in the head: $formal)', ({ formal }) => {
    const loose: string[] = []
    let withUnseen = 0
    let counted = 0
    const walked = [...all, ...openers()]
    for (const { name: shape, t } of walked) for (const asked of [true, false]) {
      // The decision's step only draws a card that waits on his decision: every other card is walked once.
      if (!asked && t.state !== 'needs') continue
      const name = asked ? shape : `${shape} (the decision has no question of its own)`
      const d = drawnRows(t, formal, asked)
      if (d.unseen.length) withUnseen++
      if (d.counted) counted++
      const said = `unseen ${d.unseen.join(',') || 'none'}; keys ${d.keyed.join(',') || 'none'}; the card's own key: ${d.cardKey}`
      // A key of a row reads its own words: every unseen word has one, or the card's own key reads them all.
      const bare = d.unseen.filter((u) => !d.keyed.includes(u))
      const byCard = d.cardKey && (d.cardReads === 'close' || (Array.isArray(d.cardReads) && bare.every((u) => d.cardReads !== 'close' && (d.cardReads as Array<{ id: string; at?: string }>).some((r) => `${r.id}@${r.at ?? ''}` === u))))
      if (bare.length && !byCard) loose.push(`${name}: unseen words with no key (${said})`)
      // No key over words the core says he read.
      const extra = d.keyed.filter((k) => !d.unseen.includes(k))
      if (extra.length) loose.push(`${name}: a key over words he read: ${extra.join(',')} (${said})`)
      if (d.counted && !d.keyed.length && !d.cardKey) loose.push(`${name}: counted with no key (${said})`)
    }
    expect(withUnseen).toBeGreaterThan(150)
    expect(counted).toBeGreaterThan(150)
    expect(loose).toEqual([])
  })

  describe('with each thread\'s status served (threads_conversation_status), the count is the cards whose head says "Needs you"', () => {
    beforeAll(() => setStatusReads(() => true))
    afterAll(() => setStatusReads(() => false))
    const served = (t: T) => ({ ...t, status5: status5Of(t as unknown as Status5Thread, NOW) })
    /** The list drawn with this one card, his presses on it `held`: whether the count holds it, and whether the next key stops there. */
    const counts = (t: ReturnType<typeof served>, held: SweepHeld | null = null): boolean => {
      const listed = listedForHim([t], NOW).length > 0
      const s = pageSweep({ groups: drawnGroups(groupThreads([t as never], NOW)) as never, rows: [t as never], held: () => held, shown: (x) => serverShows(x, listed), shared: NO_SHARED }, undefined, NOW)
      expect(s.count.needs.length, 'each counted card is in one of the parts').toBe(s.count.recent.length + s.count.older.length + s.count.decisions.length)
      return s.count.needs.length === 1
    }

    it('drawn anew, for every thread', () => {
      const loose: string[] = []
      const said = new Set<string>()
      const bare: string[] = []
      for (const { name, t } of [...all, ...openers()]) {
        const x = served(t)
        said.add(x.status5.thread)
        const needs = needsHim5(cardHeadStatus({ status: x.status5.thread }, { closed: false }))
        if (counts(x) !== needs) loose.push(`${name}: head ${x.status5.thread}, counted ${!needs}`)
        if (x.status5.thread === 'read' && !own(t).offer) bare.push(name)
      }
      expect([...said]).toEqual(expect.arrayContaining(['decide', 'read', 'wip', 'done']))
      expect(loose).toEqual([])
      // Known: with holding words not acknowledged (threads_holding_ack off) a long "on it" says "Needs you" and no box has a key
      // for it. The count follows the head, so it is his by both; no other card is without something to press.
      expect(bare.filter((n) => holding || !/^[a-z]+\/(?:long|longNoPart|handedLong|handOffLong|oldLong)\/unread\//.test(n))).toEqual([])
    })

    it('from his press on, before the server answers: each box he can acknowledge, and his answer to the decision', () => {
      const loose: string[] = []
      const after = new Set<string>()
      let walked = 0
      for (const { name, t } of [...all, ...openers()]) {
        const x = served(t), was = x.status5.thread
        const { boxes } = own(t)
        const acks = [boxes.decision?.ack, ...boxes.open.map((b) => b.ack)].filter((a) => !!a)
        for (const press of [...acks.map((a) => ({ id: a!.id, at: a!.at })), ...(was === 'decide' ? [{ id: 'decision' }] : [])]) {
          walked++
          const left = leftOnPress(x as never, [press], NOW).status
          const head = heldHeadStatus(was, cardHeadStatus({ status: was }, { closed: false, left }), left) as ThreadStatus5
          after.add(`${was} ${head}`)
          expect(statusAfter(x as never, [press], NOW), name).toBeDefined()
          if (counts(x, [press]) !== needsHim5(head)) loose.push(`${name} press ${press.id}: head ${was} then ${head}, counted ${!needsHim5(head)}`)
        }
      }
      expect(walked).toBeGreaterThan(150)
      expect([...after]).toEqual(expect.arrayContaining(['decide read', 'decide wip', 'read read']))
      expect(loose).toEqual([])
    })
  })

  it('a first post that only says the decision again is no unseen word and no box of the card (a Board choice opens with its title)', () => {
    let walked = 0
    for (const { name, t } of openers()) {
      if (t.state !== 'needs' || !/\/node\/(?:title|question)\//.test(name)) continue
      walked++
      const { boxes } = own(t)
      expect(unseenOf(t).filter((u) => u.startsWith('opener@')), name).toEqual([])
      expect([...boxes.open, ...boxes.earlier].map((b) => b.kind), name).not.toContain('opener')
    }
    expect(walked).toBe(12)
  })

  it('words that say the title again are the decision\'s own only when nothing new hangs on them: an earlier note keeps its row and is counted, and so is an answer to a title that asks', () => {
    const update = (title: string, reply: string) => ({ id: 'th-000000a11002', title, state: 'needs', by: 'task:garden', createdAt: '2026-12-09T09:00:00.000Z', updatedAt: '2026-12-09T11:00:00.000Z', messages: [],
      reply, replyAt: '2026-12-09T10:00:00.000Z', ask: 'Lift the cover?', needsAt: '2026-12-09T11:00:00.000Z' }) as unknown as T
    const seen = (t: T) => ({ unseen: unseenOf(t).filter((u) => u.startsWith('description@')).length, rows: [...own(t).boxes.open, ...own(t).boxes.earlier].filter((b) => b.kind === 'update' && !!b.ack).length })
    expect(seen(update('Rain stopped?', 'Rain stopped?'))).toEqual({ unseen: 0, rows: 0 })
    expect(seen(update('Rain stopped', 'Rain stopped.'))).toEqual({ unseen: 0, rows: 0 })
    expect(seen(update('Rain stopped?', 'Rain stopped.'))).toEqual({ unseen: 1, rows: 1 })
    expect(seen(update('Rain stopped?', `Rain stopped?\n\n${EARLIER_LABEL.en} The gauge read two inches at noon.`))).toEqual({ unseen: 1, rows: 1 })
  })

  it('an update that repeats the decision is the decision\'s own when a newer answer carries it too (an entry\'s `previous`)', () => {
    const at = '2026-12-09T10:00:00.000Z'
    const bed = { title: 'The north bed', messages: [] } as unknown as Parameters<typeof decisionRepeats>[0]
    const under = (text: string) => ({ summary: { text: 'Prune it in March.', whole: false }, entries: [{ key: 'tm-q9', kind: 'exchange', text: 'Prune it in March.', at: '2026-12-09T11:00:00.000Z', previous: { text, at } }] }) as unknown as Parameters<typeof decisionRepeats>[1]
    expect(decisionRepeats(bed, under('The north bed.'))).toEqual([{ id: 'description', at }])
    expect(decisionRepeats(bed, under('The north bed is dug.'))).toEqual([])
  })

  it('a card he followed up on, drawn where he pressed in the results group with nothing unseen, is not counted: its own Acknowledge sends nothing while it owes him an answer', () => {
    let owed = 0
    for (const { name, t } of [...all, ...openers()]) {
      const card = cardView(t, NO_SHARED, { reply: true })
      // A card that waits on his decision is drawn in Needs you: its decision's words are answered, never unseen.
      if (t.state === 'needs' || !owesHim(card) || unseenOf(t).length) continue
      owed++
      // The page's own rule: no patch, so no Acknowledge of the card's own (thread-card-ack.ts cardAckPatch).
      expect(cardAckPatch(card, GATES), name).toBeNull()
      expect(sweepCount([{ t: sweepT(t), group: 'read', shown: true }], undefined, NOW).recent, name).toEqual([])
    }
    expect(owed).toBeGreaterThan(20)
  })

  it('his own first post is never unseen: not counted, no key, and the node\'s reply beside it is the one thing to read', () => {
    for (const { name, t } of openers()) {
      if (!hisOpener(t.opener)) continue
      expect(unseenOf(t).filter((u) => u.startsWith('opener@')), name).toEqual([])
      expect(acksOf(own(t).boxes).filter((u) => u.startsWith('opener@')), name).toEqual([])
    }
    // The card of the red sweep spec: his first post, the node's reply. One read takes all, and the server closes the card.
    const t = openers().find((x) => x.name === 'opener/answered/his/own/desc/none')!.t
    const unseen = sweepUnseen(sweepT(t), NOW)
    expect(unseen.map((u) => u.id)).toEqual(['description'])
    const read = ackAnswersOn(t, unseen.map(({ id, at }) => ({ id, at })), AT, NO_SHARED)
    expect(read).toMatchObject({ ok: true, last: true, skipped: [] })
  })
})

