/**
 * Several decisions a card took, none lost (2026-12-16 review: `ask_taken` had one slot, so a newer
 * report asking another decision B dropped A, a take of B overwrote it, and his answer to B counted
 * as his word for A). src/core/org/ask-taken-report.ts keeps a chain (the newest in `ask_taken`, the
 * one before inside its ask), ask-taken.ts judges each one by its own cards and its own window of his
 * input to the session, and asks back one at a time, the oldest first.
 *
 * Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-taken-many'))

import { askAgainIfCardLeft, inputAnswers, takenAskHeld } from '../../../src/core/org/ask-taken.js'
import { takeRefusedTold } from '../../../src/core/org/thread-report-ask.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import {
  TAKEN_MAX, askTakenOf, takenAskedBack, takenAsksOf, takenFull, takenOff, takenOnCard, withTakenAskBack, withTakenCarried, withoutOwnAsk, type AskTaken,
} from '../../../src/core/org/ask-taken-report.js'
import { besideAsks } from '../../../src/core/ask-decision.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { takenWords } from '../../../src/core/org/ask-taken.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const TASK = 'task-garden-many'
const T = (m: number) => new Date(Date.UTC(2026, 11, 15, 10, m)).toISOString()
const LEEKS = 'Which bed do the leeks go in: the south bed or the east bed?'
const COMPOST = 'Shall I order two bags of compost now, or none until spring?'
const askA = { state: 'needs', at: T(0), ask: LEEKS, ask_id: 'ask-1eek5', ask_options: [{ label: 'South bed' }, { label: 'East bed' }] } as StatusReport
/** A taken by its card at :05. */
const oneTaken = takenOff(withoutOwnAsk(askA), askA, 'th-1eek5001', T(5))
/** Then the report asks B at :20 (A carried), and B's card takes it at :25. */
const asksB = withTakenCarried({ state: 'needs', at: T(20), ask: COMPOST, ask_id: 'ask-c0mp0st', ask_options: [{ label: 'Two bags now' }, { label: 'None until spring' }] } as StatusReport, oneTaken)
const two = takenOff(withoutOwnAsk(asksB), asksB, 'th-c0mp0001', T(25))
const [A, B] = takenAsksOf(two) as [AskTaken, AskTaken]
const taskOf = (r: StatusReport) => ({ id: TASK, phase: 'IN_PROGRESS', status: 'todo', status_report: r }) as never

const card = (id: string, ask: string, askId: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: id, titled: true, state: 'needs', askId, reply: `${ask} I recommend the first.`, reply_by: `task:${TASK}`, by: `task:${TASK}`,
  createdAt: T(5), updatedAt: T(5), needsAt: T(5), messages: [], ...over,
} as OrgThread)
const leekCard = (over: Partial<OrgThread> = {}) => card('th-1eek5001', LEEKS, 'ask-1eek5', over)
const compostCard = (over: Partial<OrgThread> = {}) => card('th-c0mp0001', COMPOST, 'ask-c0mp0st', over)
const request = (over: Partial<OrgThread> = {}): OrgThread => ({ id: 'th-reqe5t01', title: 'Plant out the garden', titled: true, state: 'working', createdAt: T(0), updatedAt: T(0), by: 'human', messages: [], ...over } as OrgThread)
const his = (id: string, at: string, text: string, answers?: string) => ({ id, at, text, via: 'follow-up', ...(answers ? { answers: { ask_id: answers } } : {}) }) as never


describe('the stored shape', () => {
  it('the newest is ask_taken; the one before rides inside its ask; each knows when the next was asked', () => {
    expect(askTakenOf(two)).toMatchObject({ thread: 'th-c0mp0001', ask: { ask: COMPOST, ask_taken: { thread: 'th-1eek5001', ask: { ask: LEEKS } } } })
    expect(A).toMatchObject({ thread: 'th-1eek5001', asked_at: T(0), next_at: T(20) })
    expect(B).toMatchObject({ thread: 'th-c0mp0001', asked_at: T(20) })
    expect(B.next_at).toBeUndefined()
    // Each entry read on its own: no chain inside it.
    expect((A.ask as { ask_taken?: unknown }).ask_taken).toBeUndefined()
  })

  it('a report asking B kept A: A waits while B is asked (one ask at a time)', () => {
    expect(takenAsksOf(asksB).map((e) => e.thread)).toEqual(['th-1eek5001'])
    expect(takenAskHeld(taskOf(asksB), [leekCard({ state: 'pending' })])).toBe('asks')
  })

  it('older data: a report with only ask_taken, and one without asked_at, reads as before', () => {
    expect(takenAsksOf(oneTaken)).toEqual([{ ...askTakenOf(oneTaken), asked_at: T(0) }])
    const { asked_at: _gone, ...first } = askTakenOf(oneTaken)!
    const old = { ...withoutOwnAsk(askA), at: T(7), ask_taken: first } as StatusReport
    expect(takenAsksOf(old)).toEqual([{ ...first, asked_at: T(7) }])
    // Alone, any line of his in the chat since it was asked holds it, whatever card it is filed on; one he typed on another card is that card's.
    const said = his('tm-a1', T(8), 'Plant them out.') as unknown as object
    expect(takenAskHeld(taskOf(old), [leekCard({ state: 'pending' }), request({ messages: [{ ...said, via: 'chat' } as never] })])).toBe('his_word')
    expect(takenAskHeld(taskOf(old), [leekCard({ state: 'pending' }), request({ messages: [said as never] })])).toBeNull()
    expect(takenAskHeld(taskOf(old), [leekCard({ state: 'pending' })])).toBeNull()
  })

  it('a broken chain ends where it breaks, and nothing that is no chain is read as one', () => {
    const broken = { ...two, ask_taken: { ...askTakenOf(two)!, ask: { ...askTakenOf(two)!.ask, ask_taken: { thread: 'th-x', ask: {} } } } } as StatusReport
    expect(takenAsksOf(broken).map((e) => e.thread)).toEqual(['th-c0mp0001'])
    expect(takenAsksOf({ state: 'working', at: T(1), ask_taken: 'leeks' } as never)).toEqual([])
    expect(takenAsksOf(null)).toEqual([])
  })

  it('an older build: its ask-back of the newest leaves the one before as its single slot; its carry keeps the chain', () => {
    // The older build's own code, as it was: withTakenAskBack and withTakenCarried's carry.
    const { ask_taken: newest, last_ask: _l, ...rest } = two as StatusReport & { ask_taken: AskTaken }
    const backOld = { ...rest, ...newest.ask, state: 'needs' } as StatusReport
    expect(backOld.ask).toBe(COMPOST)
    expect(askTakenOf(backOld)).toMatchObject({ thread: 'th-1eek5001', ask: { ask: LEEKS } })
    // Read again by this build: the report asks B, A is kept and waits.
    expect(takenAsksOf(backOld).map((e) => e.thread)).toEqual(['th-1eek5001'])
    expect(takenAskHeld(taskOf(backOld), [leekCard({ state: 'pending' })])).toBe('asks')
    const carriedOld = { state: 'working', at: T(40), ask_taken: { ...newest, asked_at: newest.asked_at } } as StatusReport
    expect(takenAsksOf(carriedOld).map((e) => e.thread)).toEqual(['th-1eek5001', 'th-c0mp0001'])
  })
})

describe('his word is judged per decision', () => {
  const leftNeeds = () => [leekCard({ state: 'pending' }), compostCard({ state: 'pending' })]

  const BEDS = [{ id: 'o1', label: 'South bed' }, { id: 'o2', label: 'East bed' }]
  /** A later card of the task that asks in A's words under an id of its own, which he answered at :40. */
  const again = (over: Partial<OrgThread>) => card('th-1eek5b01', LEEKS, 'ask-0wn1d1', { state: 'working', title: 'Leeks again', ask: LEEKS, options: BEDS, needsAt: T(30), messages: [his('tm-l1', T(40), 'South bed')], ...over } as Partial<OrgThread>)

  /** The same card, its id only given by its words: that says nothing for certain, so the words decide. */
  const noId = (over: Partial<OrgThread>) => { const t = again(over); return { ...t, askIdByWords: `apart:${t.askId}` } }

  it('his answer on B\'s card never settles A; on A\'s card it does', () => {
    const onB = [leekCard({ state: 'pending' }), compostCard({ state: 'working', messages: [his('tm-b1', T(30), 'Two bags now', 'ask-c0mp0st')] })]
    expect(takenAskHeld(taskOf(two), onB, A)).toBeNull()
    expect(takenAskHeld(taskOf(two), onB, B)).toBe('his_word')
    // Typed words on B's card, no button: still not about A.
    const typedOnB = [leekCard({ state: 'pending' }), compostCard({ state: 'working', messages: [his('tm-b2', T(30), 'Order them.')] })]
    expect(takenAskHeld(taskOf(two), typedOnB, A)).toBeNull()
    const onA = [leekCard({ state: 'working', messages: [his('tm-a2', T(30), 'South bed')] }), compostCard({ state: 'pending' })]
    expect(takenAskHeld(taskOf(two), onA, A)).toBe('his_word')
    expect(takenAskHeld(taskOf(two), onA, B)).toBeNull()
  })

  it('an answer naming its id counts anywhere; one naming the other decision never counts, even on its card', () => {
    const named = [...leftNeeds(), request({ messages: [his('tm-r1', T(30), 'South bed', 'ask-1eek5')] })]
    expect(takenAskHeld(taskOf(two), named, A)).toBe('his_word')
    const crossed = [leekCard({ state: 'pending', messages: [his('tm-a3', T(30), 'Two bags now', 'ask-c0mp0st')] }), compostCard({ state: 'pending' })]
    expect(takenAskHeld(taskOf(two), crossed, A)).toBeNull()
  })

  it('a word of his before the decision was asked is no answer to it', () => {
    // On B's card at :15, before the task asked B at :20.
    const early = [leekCard({ state: 'pending' }), compostCard({ state: 'pending', messages: [his('tm-b4', T(15), 'Two bags now')] })]
    expect(takenAskHeld(taskOf(two), early, B)).toBeNull()
  })

  it('his input to the session answers the decision the task asked last before it', () => {
    expect(inputAnswers(A, T(10), two.at)).toBe(true)
    expect(inputAnswers(A, T(30), two.at)).toBe(false)
    expect(inputAnswers(B, T(30), two.at)).toBe(true)
    expect(inputAnswers(B, T(10), two.at)).toBe(false)
    expect(inputAnswers(A, undefined, two.at)).toBe(false)
    // Alone (no next_at), any input since it was asked, as before.
    expect(inputAnswers(takenAsksOf(oneTaken)[0]!, T(50), oneTaken.at)).toBe(true)
  })

  it('a card that asks in words like A\'s is another decision: his word there leaves A; one holding A\'s id settles it', () => {
    // By the id a card holds for certain, or the very same words (ask-taken.ts cardsOf, 2026-12-28): an id by likeness, and likeness, join nothing.
    const REWORDED = 'In which bed should the leeks go, the south bed or the east bed?'
    const alike = (over: Partial<OrgThread>) => [...leftNeeds(), again({ ask: REWORDED, ...over })]
    expect(takenAskHeld(taskOf(two), alike({}), A)).toBeNull()
    expect(takenAskHeld(taskOf(two), alike({ askId: 'ask-1eek5', askIdByWords: 'apart:ask-1eek5' }), A)).toBeNull()
    expect(takenAskHeld(taskOf(two), alike({ askId: 'ask-1eek5' }), A)).toBe('his_word')
  })

  it('a new card asks in A\'s very words under an id of its own: another decision, so A is asked again and his answer there leaves it', () => {
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), again({ state: 'needs', messages: [] })], A)).toBeNull()
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), again({})], A)).toBeNull()
  })

  it('two cards ask A\'s words, the first as another decision, the second under no certain id: the second carries A', () => {
    const asks = { state: 'needs', messages: [] } as Partial<OrgThread>
    const twins = [...leftNeeds(), again(asks), { ...noId(asks), id: 'th-1eek5010' }]
    expect(takenAskHeld(taskOf(two), twins, A)).toBe('carried')
    expect(takenAskHeld(taskOf(two), twins.slice(0, -1), A)).toBeNull()
  })
  it('A\'s card stopped asking unanswered and one new card that holds no certain id asks A in the same words: it carries A while it asks, and his answer there settles A', () => {
    const again = noId, asks = again({ state: 'needs', messages: [] })
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), asks], A)).toBe('carried')
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), again({})], A), 'its choices still on it').toBe('his_word')
    // As the store files his press: the choices leave the card, and his message keeps them.
    const pressed = { ...(his('tm-l2', T(40), 'South bed') as object), took: { ask: LEEKS, options: BEDS, askId: 'ask-0wn1d1', needsAt: T(30) } } as never
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), again({ options: undefined, messages: [pressed] })], A), 'its choices taken by his press').toBe('his_word')
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), again({ options: BEDS.slice(0, 1) })], A), 'other choices').toBeNull()
  })

  it('two cards ask A\'s words, or one that asked them before A\'s card took it: nothing says his answer there is to A, and A is asked again', () => {
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), noId({}), noId({ id: 'th-1eek5b02', askId: 'ask-0wn1d2', messages: [] })], A)).toBeNull()
    expect(takenAskHeld(taskOf(two), [...leftNeeds(), noId({ needsAt: T(4) })], A)).toBeNull()
  })

  it('a card still asking carries its own decision only', () => {
    const bWaits = [leekCard({ state: 'pending' }), compostCard()]
    expect(takenAskHeld(taskOf(two), bWaits, B)).toBe('carried')
    expect(takenAskHeld(taskOf(two), bWaits, A)).toBeNull()
  })
})

describe('asked back one at a time, the oldest first, none lost', () => {
  it('both cards left needs: A comes back, B waits on it, then B comes back once A is no longer asked', () => {
    const back = withTakenAskBack(two, undefined, T(45))
    expect(back).toMatchObject({ state: 'needs', ask: LEEKS, ask_id: 'ask-1eek5' })
    expect(takenAsksOf(back).map((e) => e.thread)).toEqual(['th-c0mp0001'])
    // B was asked before A came back: what he types from :45 answers A, not B.
    expect(takenAsksOf(back)[0]).toMatchObject({ asked_at: T(20), next_at: T(45) })
    expect(inputAnswers(takenAsksOf(back)[0]!, T(46), back.at)).toBe(false)
    expect(takenAskHeld(taskOf(back), [leekCard({ state: 'pending' }), compostCard({ state: 'pending' })])).toBe('asks')
    // His answer to A, then the session's next report asks nothing: B comes back.
    const after = withTakenCarried({ state: 'working', at: T(50), now: 'Planting the leeks.' } as StatusReport, back)
    expect(takenAsksOf(after).map((e) => e.thread)).toEqual(['th-c0mp0001'])
    expect(takenAskHeld(taskOf(after), [compostCard({ state: 'pending' })])).toBeNull()
    expect(withTakenAskBack(after)).toMatchObject({ state: 'needs', ask: COMPOST, ask_id: 'ask-c0mp0st' })
  })

  it('the derive\'s write asks one back and takes off the ones his word settled', () => {
    expect(takenAskedBack(two, B, [A], T(45))).toMatchObject({ state: 'needs', ask: COMPOST })
    expect(askTakenOf(takenAskedBack(two, B, [A], T(45)))).toBeNull()
    expect(takenAsksOf(takenAskedBack(two, null, [B], T(45))).map((e) => e.thread)).toEqual(['th-1eek5001'])
    expect(takenAskedBack(two, null, [], T(45))).toBe(two)
  })

  it('the same decision taken again on another card replaces its older take', () => {
    const again = { ...withoutOwnAsk(two), state: 'needs', at: T(40), ask: LEEKS, ask_id: 'ask-1eek5' } as StatusReport
    const retaken = takenOff(withoutOwnAsk(again), again, 'th-1eek5002', T(41))
    expect(takenAsksOf(retaken).map((e) => e.thread)).toEqual(['th-c0mp0001', 'th-1eek5002'])
    // A take of its own (askOnNeedsThread, on a fresh report) merged with the stored chain: once each.
    const fresh = takenOff(withoutOwnAsk({ ...askA, at: T(40) }), { ...askA, at: T(40) }, 'th-1eek5002', T(41))
    expect(takenAsksOf(withTakenCarried(fresh, two)).map((e) => e.thread)).toEqual(['th-c0mp0001', 'th-1eek5002'])
  })

  it('a decision asked back and taken again never ends the window of the decision asked before its retake (review 2026-12-16)', () => {
    // A asked back at :45 (the report keeps its time, :20); a new card of the task takes A again at :50.
    const back = withTakenAskBack(two, undefined, T(45))
    const retaken = takenOff(withoutOwnAsk(back), back, 'th-1eek5002', T(50))
    const [b, a] = takenAsksOf(retaken) as [AskTaken, AskTaken]
    expect([b.thread, a.thread]).toEqual(['th-c0mp0001', 'th-1eek5002'])
    // B was the one asked from :20 until A came back at :45: what he typed then answers B, as before the retake.
    expect(b).toMatchObject({ asked_at: T(20), next_at: T(45) })
    expect(inputAnswers(b, T(30), retaken.at)).toBe(true)
    expect(inputAnswers(b, T(46), retaken.at)).toBe(false)
  })

  it('every question that waits beside the report\'s own is read, however many, and none counts as one a card took', () => {
    let r = { state: 'needs', ask: 'Which seed for bed 0?', ask_id: 'ask-bed00', at: T(0) } as StatusReport
    for (let i = 1; i <= 40; i++) r = takenOff({ state: 'needs', ask: `Which seed for bed ${i}?`, ask_id: `ask-bed${String(i).padStart(2, '0')}`, at: T(i) } as StatusReport, r, '', T(i))
    expect(takenAsksOf(r).map((e) => e.ask.ask_id)).toEqual(Array.from({ length: 40 }, (_, i) => `ask-bed${String(i).padStart(2, '0')}`))
    // The one reader: the questions beside are the same ones, the newest first.
    expect(besideAsks(r).map((q) => q.ask_id)).toEqual(takenAsksOf(r).map((e) => e.ask.ask_id).reverse())
    // One that got a card of its own is beside still; a card takes the report's own question all the same.
    const carded = takenOnCard(r, 'ask-bed00', 'th-c0mp0009')
    expect(takenAsksOf(carded)[0]).toMatchObject({ thread: 'th-c0mp0009', ask: { ask_id: 'ask-bed00' } })
    expect(takenFull(carded, { id: carded.ask_id, ask: carded.ask })).toBe(false)
  })

  it('a line he sets on the task himself ends each one that waits on no card; one on a card stays his to answer there', () => {
    const one = takenOff({ state: 'needs', ask: 'Where shall the shed stand?', ask_id: 'ask-shed01', at: T(1) } as StatusReport, { state: 'needs', ask: 'Which paint?', ask_id: 'ask-pain01', at: T(0) } as StatusReport, '', T(1))
    const two = takenOff({ state: 'needs', ask: 'Which pot?', ask_id: 'ask-pots01', at: T(2) } as StatusReport, takenOnCard(one, 'ask-pain01', 'th-c0mp0009'), '', T(2))
    const ids = (r: StatusReport) => takenAsksOf(r).map((e) => e.ask.ask_id)
    expect(ids(two)).toEqual(['ask-pain01', 'ask-shed01'])
    expect(ids(withTakenCarried({ state: 'working', by: 'human', at: T(9) } as StatusReport, two))).toEqual(['ask-pain01'])
    expect(ids(withTakenCarried({ state: 'working', by: 'task:lead-1', at: T(9) } as StatusReport, two))).toEqual(['ask-pain01', 'ask-shed01'])
    // Written again as it stands (a card's own change of it), his line ends nothing more.
    const his = { ...two, by: 'human' } as StatusReport
    expect(ids(withTakenCarried({ ...his, needs_since: T(3) } as StatusReport, his))).toEqual(['ask-pain01', 'ask-shed01'])
  })

  it(`at most ${TAKEN_MAX} taken: the next take is refused, the same decision again is not`, () => {
    let r: StatusReport = { state: 'working', at: T(0) } as StatusReport
    for (let i = 0; i < TAKEN_MAX; i++) {
      const asking = { ...r, state: 'needs', at: T(i * 2 + 1), ask: `Shall row ${i + 1} get the netting this week, yes or no?`, ask_id: `ask-r0w${i + 1}0` } as StatusReport
      expect(takenFull(asking, { id: asking.ask_id, ask: asking.ask })).toBe(false)
      r = takenOff(withoutOwnAsk(asking), asking, `th-r0w${i + 1}0000`, T(i * 2 + 2))
    }
    expect(takenAsksOf(r)).toHaveLength(TAKEN_MAX)
    expect(takenFull(r, { ask: 'Shall the pond be drained before the frost, yes or no?' })).toBe(true)
    expect(takenFull(r, { id: 'ask-r0w10', ask: 'Shall row 1 get the netting this week, yes or no?' })).toBe(false)
    // A carry never drops one, whatever the count.
    expect(takenAsksOf(withTakenCarried({ state: 'working', at: T(59) } as StatusReport, r))).toHaveLength(TAKEN_MAX)
  })
})

describe('the cap refusal is told once per state', () => {
  it('the same refusal at every derive logs once; a take that went through, or another ask, logs again', () => {
    expect(takeRefusedTold('task-garden-full', 'th-r0w60000', 'Shall row 6 get the netting?')).toBe(true)
    expect(takeRefusedTold('task-garden-full', 'th-r0w60000', 'Shall row 6 get the netting?')).toBe(false)
    expect(takeRefusedTold('task-garden-full', 'th-r0w70000', 'Shall row 7 get the netting?')).toBe(true)
    expect(takeRefusedTold('task-garden-full', null)).toBe(false)
    expect(takeRefusedTold('task-garden-full', 'th-r0w70000', 'Shall row 7 get the netting?')).toBe(true)
  })
})

describe('a card moved to another node, with two decisions taken', () => {
  it('the moved card asks there: A stays taken, B whose card left needs is asked back; once B is no longer asked and the moved card left needs there, A comes back', async () => {
    const lead = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
    await updateTaskRaw(lead, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
    const id = (await addTask({ title: 'Leek beds', project: 'Garden', parent_task_id: lead })).task.id
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', status_report: two } as never, { source: 'test' })
    const move = { task: lead, title: 'Garden lead', at: T(30), by: `task:${TASK}` } as never
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [...cur.threads, leekCard({ opener: { text: 'The leeks are ready to go out.', at: T(5), from: 'node', by: `task:${TASK}` } } as never)] }, out: null }))
    const here = [leekCard({ state: 'pending', movedTo: move }), compostCard({ state: 'pending' })]
    expect(takenAskHeld(await getTask(id), here, A)).toBe('moved')

    expect(await askAgainIfCardLeft(await getTask(id), here)).toBe(true)
    let r = (await getTask(id)).status_report!
    expect(r).toMatchObject({ state: 'needs', ask: COMPOST, ask_id: 'ask-c0mp0st' })
    expect(takenAsksOf(r).map((e) => e.thread)).toEqual(['th-1eek5001'])
    // A second derive moves nothing: B is asked, A waits on it.
    expect(await askAgainIfCardLeft(await getTask(id), here)).toBe(false)

    // The session stops asking B; the moved card still asks A on the lead: A stays taken.
    await updateTaskRaw(id, (cur) => ({ status_report: withTakenCarried({ state: 'working', at: T(60), now: 'Spreading the compost.' } as StatusReport, cur.status_report) }), { source: 'test' })
    expect(await askAgainIfCardLeft(await getTask(id), here)).toBe(false)
    // The lead sets the moved card pending without his answer: A is asked again on the task.
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === 'th-1eek5001' ? { ...t, state: 'pending' as const } : t)) }, out: null }))
    expect(await askAgainIfCardLeft(await getTask(id), here)).toBe(true)
    r = (await getTask(id)).status_report!
    expect(r).toMatchObject({ state: 'needs', ask: LEEKS, ask_id: 'ask-1eek5' })
    expect(takenAsksOf(r)).toEqual([])
  })
})
