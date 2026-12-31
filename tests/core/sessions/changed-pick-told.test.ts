/**
 * Every task that was told what he picked on another task's card hears when another pick stands there: a change, one
 * put back, one taken back before it went, once each (src/core/sessions/pick-follow.ts). One case for each
 * way a task is told of a pick: its own pointer to the card, the mark of a place it follows, a fold under a teammate, and the
 * refusal of an ask he answered already. Both thread stores, a temp home, no session runs, invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { followPlaceOf } from '../../helpers/standing-mark.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-changed-pick-told'))
const sent: Array<{ sid: string; text: string }> = []
const failNext = { on: false }
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    if (failNext.on) { failNext.on = false; throw new Error('store busy') }
    sent.push({ sid, text })
    return { queued: true }
  }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { __resetAskRepeat, askedOnPurpose, asksOnceOn, refuseRepeat } from '../../../src/core/ask-repeat.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { moveThreadTo } from '../../../src/core/org/thread-follow.js'
import { holdReplyWakesForTest, replyOnThread } from '../../../src/core/org/thread-reply.js'
import { repickOn, type RepickThread } from '../../../src/core/org/thread-repick.js'
import { markThreadDecision } from '../../../src/core/org/thread-report-ask.js'
import { decisionBack } from '../../../src/core/org/thread-take-back.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { exactWords } from '../../../src/core/same-ask.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { tellFoldAnswered } from '../../../src/core/sessions/ask-answer.js'
import { runCardAnswers, tellCardAnswered, tellCardFollowers } from '../../../src/core/sessions/card-answered.js'
import { followsAnswerOf, leftUntold, oweAnswer } from '../../../src/core/sessions/pick-follow.js'
import { runStandingEnded } from '../../../src/core/sessions/standing-asks.js'
import { addTask, getTask, listTasks, updateTaskRaw } from '../../../src/core/task-manager.js'

const ASK = 'Patch the shed roof this week, or replace the whole sheet?', ASK_ID = 'ask-roof0001'
const CARD = 'th-00000c4a0001', M1 = 'tm-00000c4a01', LABELS = ['Replace the sheet', 'Patch it', 'Leave it']
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let n = 0, clock = 0

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function taskWithSession(title: string, project = 'Garden'): Promise<{ id: string; sid: string }> {
  const id = (await addTask({ title, project } as never)).task.id, sid = `${String(++n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let roof: { id: string; sid: string }, other: { id: string; sid: string }
  beforeEach(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(db)
    holdReplyWakesForTest()
    __resetAskRepeat()
    await updateConfig({ experimental: { asks_once_across_org: true, ask_threads: true, threads_pop_up: true } } as never)
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(true), { timeout: 5000 })
    roof = await taskWithSession('Shed roof')
    other = await taskWithSession('Rain barrels')
    clock = Date.now()
    const asks = { ask: ASK, askId: ASK_ID }
    await store.writeThreadsFor(roof.id, (cur) => ({ out: null, file: { ...cur, threads: [{
      id: CARD, title: 'The shed roof', titled: true, state: 'needs', createdAt: ago(60), updatedAt: ago(30), by: `task:${roof.id}`, ...asks, needsAt: ago(30),
      reply: 'A patch lasts one winter.', replyAt: ago(30), reply_by: `task:${roof.id}`, options: LABELS.map((label, i) => ({ id: `o${i + 1}`, label })),
      messages: [{ id: M1, at: ago(60), text: 'the shed roof leaks again', via: 'chat', req: 1, round: 'A',
        replies: [{ name: 'A1', id: 'rp-00000c4a01', at: ago(30), filedAt: ago(30), kind: 'ask', from: 'ask', text: 'A patch lasts one winter.', options: LABELS, by: `task:${roof.id}`, ...asks }] }],
    } as never] } }))
    sent.length = 0; failNext.on = false
  })
  // The next case reads its own card's answer alone.
  afterEach(() => store.writeThreadsFor(roof.id, (cur) => ({ out: undefined, file: { ...cur, threads: [] } })))
  const card = async () => (await store.readThreads(roof.id)).threads.find((t) => t.id === CARD)!
  /** He presses the option on the first line of `text` on the card, his words under it; later ones change the pick before it. */
  async function press(text: string): Promise<void> {
    const to = repickOn(await card() as unknown as RepickThread, ASK_ID)
    clock += 1000
    await replyOnThread({ viewer: roof.id, node: roof.id, threadId: CARD, text, by: 'human', at: new Date(clock).toISOString(), ...(to ? { re: to.re, reReplies: to.replies } : {}), askId: ASK_ID, pick: text.split('\n')[0]! } as never)
  }
  const told = () => sent.filter((m) => m.sid === other.sid).map((m) => m.text)
  const follow = () => followPlaceOf(other.id, roof.id, CARD)

  /** Each way a task hears of his pick on that card: `before` it, and what tells it after. */
  const ways: Record<string, { before?: () => Promise<void>; tell: () => Promise<unknown> }> = {
    'its own pointer to the card': {
      before: async () => { await updateTaskRaw(other.id, { status_report: { state: 'needs', ask: 'The barrels wait for the roof.', at: ago(20), decision_owner: { taskId: roof.id, thread: CARD, decisionId: ASK_ID, askKey: exactWords(ASK), at: ago(20) } } } as never, { source: 'test' }) },
      tell: async () => expect(await tellCardAnswered(other.id)).toBe(true),
    },
    'the mark of a place it follows': {
      before: async () => { await follow() },
      tell: async () => expect(await runStandingEnded(Date.now() + 5000)).toEqual([other.id]),
    },
    'a fold under a teammate': {
      tell: async () => expect(await tellFoldAnswered(await getTask(other.id), { id: roof.id, team: true, title: 'Shed roof', ask: ASK, key: '', stamp: '', at: ago(20), answered: true })).toBe(true),
    },
    'the refusal of an ask he answered': {
      tell: async () => {
        const err = await refuseRepeat(other.id, 'report', { id: ASK_ID, said: true }, await listTasks()).then(() => null, (e: Error) => e)
        expect(err?.message).toContain('Replace the sheet')
        sent.push({ sid: other.sid, text: err!.message })
      },
    },
  }

  const pass = async () => { await tellCardFollowers(roof.id, CARD); await runCardAnswers(); await runStandingEnded(Date.now() + 9000) }
  /** He deletes his newest message on the card before its agent took it. */
  const takeBack = async () => {
    const last = (await card()).messages.at(-1)!
    await store.writeThreadsFor(roof.id, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === last.id ? { ...m, delivery: { state: 'dropped' as const, at: new Date().toISOString(), withdrawn: true as const } } : m)) })) } }))
  }

  it.each(Object.keys(ways))('told by %s: a change he took back before it went is told as the pick it leaves', async (way) => {
    await ways[way]!.before?.()
    await press('Replace the sheet')
    await ways[way]!.tell()
    await press('Patch it')
    await pass()
    expect(told()).toHaveLength(2)
    await takeBack()
    await pass(); await pass()
    expect(told()).toHaveLength(3)
    expect(told()[2]).toContain('it was "Patch it", it is now "Replace the sheet".')
  })

  type Card = Awaited<ReturnType<typeof card>>
  const edit = (f: (t: Card) => unknown) => store.writeThreadsFor(roof.id, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id === CARD ? f(t) : t)) } as never }))
  /** The card asks `ask` now, as its agent writes it. */
  const asksNow = async (ask: string, askId: string | undefined, labels: string[]) => {
    clock += 1000
    const at = new Date(clock).toISOString(), a = { ask, ...(askId ? { askId } : {}) }
    await edit(({ askId: _i, ...t }) => ({ ...t, ...a, state: 'needs', needsAt: at, updatedAt: at, options: labels.map((label, i) => ({ id: `g${i}`, label })), messages: t.messages.map((m, i) => (i ? m : { ...m,
      replies: [...((m as { replies?: unknown[] }).replies ?? []), { name: 'A2', id: 'rp-00000c4a02', at, filedAt: at, kind: 'ask', from: 'ask', text: 'One more thing.', options: labels, by: `task:${roof.id}`, ...a }] })) }))
    // The write that puts a decision up names its id after (thread-popup-rules.ts keepThreadDecisions).
    if (askId) await markThreadDecision(roof.id, CARD, askId, 'certain')
  }
  const answer = async (text: string, askId?: string, pick?: string) => {
    clock += 1000
    await replyOnThread({ viewer: roof.id, node: roof.id, threadId: CARD, text, by: 'human', at: new Date(clock).toISOString(), ...(askId ? { askId } : {}), ...(pick ? { pick } : {}) } as never)
  }

  it.each([['a mark', true], ['a mark', false], ['its pointer', true]] as const)('told by %s that names no decision id: his pick on another question of the card is no change (that one has an id: %s)', async (by, withId) => {
    if (by === 'a mark') {
      await follow()
      await updateTaskRaw(other.id, (cur) => ({ standing_asks: cur.standing_asks!.map(({ decision: _d, ...m }) => m) }), { source: 'test' })
    } else await updateTaskRaw(other.id, { status_report: { state: 'needs', ask: 'The barrels wait for the roof.', at: ago(20), decision_owner: { taskId: roof.id, thread: CARD, askKey: exactWords(ASK), at: ago(20) } } } as never, { source: 'test' })
    // The first question has no id of its own either.
    if (!withId) await edit(({ askId: _i, ...t }) => ({ ...t, messages: t.messages.map((m) => ({ ...m, replies: (m as { replies?: Array<Record<string, unknown>> }).replies?.map(({ askId: _k, ...r }) => r) })) }))
    await answer('Replace the sheet', withId ? ASK_ID : undefined)
    if (by === 'a mark') await runStandingEnded(Date.now() + 5000); else await tellCardAnswered(other.id)
    const before = told().length
    await asksNow('Tin or plastic gutter?', withId ? 'ask-gutter0002' : undefined, ['Tin', 'Plastic'])
    await pass()
    await answer('Tin', withId ? 'ask-gutter0002' : undefined)
    await pass(); await pass()
    expect(told().slice(before).filter((x) => x.includes('pick of his stands'))).toEqual([])
  })

  it.each(Object.keys(ways))('told by %s: the same decision asked again and answered otherwise is told once', async (way) => {
    await ways[way]!.before?.()
    await press('Replace the sheet')
    await ways[way]!.tell()
    await asksNow(ASK, ASK_ID, LABELS)
    await answer('Patch it', ASK_ID)
    await pass(); await pass()
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain('it is now "Patch it"')
  })

  it.each(Object.keys(ways))('told by %s: what he writes under the new pick is told with it, and more words under the same one too', async (way) => {
    await ways[way]!.before?.()
    await press('Replace the sheet')
    await ways[way]!.tell()
    await press('Patch it\nOnly the west side, and keep the gutter.')
    await pass(); await pass()
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain('it is now "Patch it". He wrote: "Patch it Only the west side, and keep the gutter."')
    await asksNow(ASK, ASK_ID, LABELS)
    await answer('Patch it\nThe east side as well.', ASK_ID, 'Patch it')
    await pass(); await pass()
    expect(told()).toHaveLength(3)
    expect(told()[2]).toContain('it is still "Patch it". He wrote: "Patch it The east side as well."')
  })

  /** He takes back his only pick on the card: put back last, as the store does it (noteWordsTakenBack), so the decision keeps its id. */
  const onlyPickBack = (id: string) => store.writeThreadsFor(roof.id, (cur) => ({ out: undefined, file: cur }), { last: (_read, made) => ({ ...made, threads: made.threads.map((t) => decisionBack({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, delivery: { state: 'dropped' as const, at: new Date().toISOString(), withdrawn: true as const } } : m)) })!) }) })

  it('his only pick taken back before it went: told that none stands, then the one he makes', async () => {
    await follow()
    await press('Replace the sheet')
    await runStandingEnded(Date.now() + 5000)
    const id = (await card()).messages.at(-1)!.id
    await onlyPickBack(id)
    expect((await card()).state).toBe('needs')
    await pass(); await pass()
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain('He took back his pick on the card')
    expect(told()[1]).toContain('it was "Replace the sheet". That card asks him again.')
    await press('Replace the sheet')
    await pass(); await pass()
    expect(told()).toHaveLength(3)
    expect(told()[2]).toContain('it is now "Replace the sheet".')
  })

  it('with its own pointer, the pick he makes after taking back his only one is told once', async () => {
    await ways['its own pointer to the card']!.before!()
    await press('Replace the sheet')
    await tellCardAnswered(other.id)
    const id = (await card()).messages.at(-1)!.id
    await onlyPickBack(id)
    await pass()
    await press('Patch it')
    await pass(); await pass()
    expect(told()).toHaveLength(3)
    expect(told()[2]).toContain('it is now "Patch it"')
  })

  it('refused, and let through with what changed, its decision is another one: a changed pick is not told to it', async () => {
    const ask = async () => refuseRepeat(other.id, 'report', { id: ASK_ID, said: true }, await listTasks()).then(() => 'through', () => 'refused')
    await press('Replace the sheet')
    expect([await ask(), await ask()]).toEqual(['refused', 'refused'])
    await askedOnPurpose(other.id, { id: ASK_ID, said: true }, await listTasks())
    await press('Patch it')
    await pass()
    expect(told()).toEqual([])
  })

  it.each(Object.keys(ways))('told by %s: a changed pick never tells it to drop a decision of its own', async (way) => {
    await ways[way]!.before?.()
    await press('Replace the sheet')
    await ways[way]!.tell()
    await press('Patch it')
    await pass()
    expect(told()[1]).toContain('If your work went by the earlier pick, go by this one now')
    expect(told()[1]).toContain('A decision of your own that is another one stays as it is, and so does your ask for it.')
    expect(told()[1]).not.toMatch(/do not ask/i)
  })

  it('a task refused, then pointing at the card itself, hears a change once', async () => {
    await press('Replace the sheet')
    await ways['the refusal of an ask he answered']!.tell()
    await ways['its own pointer to the card']!.before!()
    await tellCardAnswered(other.id)
    const before = told().length
    await press('Patch it')
    await tellCardAnswered(other.id); await pass(); await pass()
    expect(told()).toHaveLength(before + 1)
  })

  it('a pointer first told after he changed his pick: both words, and which stands', async () => {
    await ways['its own pointer to the card']!.before!()
    await press('Replace the sheet'); await press('Patch it')
    expect(await tellCardAnswered(other.id)).toBe(true)
    await pass()
    expect(told()).toHaveLength(1)
    expect(told()[0]).toContain('His pick there is "Patch it" now.')
  })

  it('the card moved to the very task that was told: his pick reaches it as his reply there, not as a note too', async () => {
    await follow()
    await press('Replace the sheet')
    await runStandingEnded(Date.now() + 5000)
    await moveThreadTo({ from: await getTask(roof.id), threadId: CARD, to: other.id, by: 'agent' as never, why: 'its work moved' })
    const from = roof
    roof = other
    await press('Patch it')
    await runCardAnswers()
    expect(told()).toHaveLength(1)
    await store.writeThreadsFor(other.id, (cur) => ({ out: undefined, file: { ...cur, threads: [] } }))
    roof = from
  })

  it('many looks at once tell a change once', async () => {
    await follow()
    await press('Replace the sheet')
    await runStandingEnded(Date.now() + 5000)
    await press('Patch it')
    await Promise.all([pass(), pass(), runCardAnswers(), tellCardFollowers(roof.id)])
    expect(told()).toHaveLength(2)
  })

  it.each(Object.keys(ways))('told by %s: the change once, and the change put back once', async (way) => {
    await ways[way]!.before?.()
    await press('Replace the sheet')
    await ways[way]!.tell()
    expect(told()).toHaveLength(1)
    await tellCardFollowers(roof.id, CARD)
    expect(told()).toHaveLength(1)

    await press('Patch it')
    expect((await card()).messages.at(-1)).toMatchObject({ text: 'Patch it', repick: { was: 'Replace the sheet' } })
    // The first send fails: the clock's pass sends it.
    failNext.on = true
    await tellCardFollowers(roof.id, CARD)
    expect(told()).toHaveLength(1)
    await runCardAnswers()
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain('it was "Replace the sheet", it is now "Patch it".')
    expect(told()[1]).toContain(CARD)
    await tellCardFollowers(roof.id, CARD); await runCardAnswers(); await runStandingEnded(Date.now() + 9000)
    expect(told()).toHaveLength(2)

    await press('Replace the sheet')
    await tellCardFollowers(roof.id, CARD); await runCardAnswers(); await runStandingEnded(Date.now() + 9000)
    expect(told()).toHaveLength(3)
    expect(told()[2]).toContain('it was "Patch it", it is now "Replace the sheet".')
  })

  it('changed and put back while its session took no message: it hears nothing, for what it was told stands', async () => {
    await follow()
    await press('Replace the sheet')
    await runStandingEnded(Date.now() + 5000)
    await press('Patch it'); await press('Replace the sheet')
    await runCardAnswers()
    expect(told()).toHaveLength(1)
  })

  for (const local of [false, true]) {
    it(`the card lists by then a task ${local ? 'kept local, and the task that was told is of another project: told the words' : 'of another area: told that another pick stands and where to read it, never the words'}`, async () => {
      await follow()
      await press('Replace the sheet')
      await runStandingEnded(Date.now() + 5000)
      const listed = await taskWithSession('Surprise bed')
      await updateTaskRaw(listed.id, (local ? { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(60) } } : { router_area_id: 'area-kitchen' }) as never, { source: 'test' })
      if (local) await updateTaskRaw(other.id, { project: 'Hedges' } as never, { source: 'test' })
      await store.writeThreadsFor(roof.id, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, tasks: [listed.id] })) } }))
      await press('Patch it')
      await runCardAnswers()
      expect(told()).toHaveLength(2)
      if (local) return expect(told()[1]).toContain(`Another pick of his stands now on the card ${CARD} "The shed roof" of "Shed roof" (${roof.id}), which you were told of: it was "Replace the sheet", it is now "Patch it".`)
      expect(told()[1]).toContain(`Another pick of his stands now on the card ${CARD} of the task ${roof.id} than the one you were told of: thread_get {"id":"${CARD}","task":"${roof.id}"} reads it.`)
      expect(told()[1]).not.toMatch(/Patch it|Replace the sheet|shed roof/i)
    })
  }

  it('the card moved to another task since: the change he makes there is told', async () => {
    await follow()
    await press('Replace the sheet')
    await runStandingEnded(Date.now() + 5000)
    const to = await taskWithSession('Tool shed')
    await moveThreadTo({ from: await getTask(roof.id), threadId: CARD, to: to.id, by: 'agent' as never, why: 'its work moved' })
    const from = roof
    roof = to
    await press('Patch it')
    await runCardAnswers()
    await store.writeThreadsFor(to.id, (cur) => ({ out: undefined, file: { ...cur, threads: [] } }))
    roof = from
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain('it is now "Patch it"')
    expect(told()[1]).toContain(to.id)
  })

  it('a pick changed before the task was told of any: it hears the pick of now', async () => {
    await follow()
    await press('Replace the sheet'); await press('Patch it')
    await runStandingEnded(Date.now() + 5000)
    expect(told()).toHaveLength(1)
    expect(told()[0]).toContain('he pressed its button "Patch it"')
    await runCardAnswers()
    expect(told()).toHaveLength(1)
  })

  it('words of his that change no pick go to no task told that way', async () => {
    await follow()
    await press('Replace the sheet')
    await runStandingEnded(Date.now() + 5000)
    await press('Patch it')
    await tellCardFollowers(roof.id, CARD)
    expect((await getTask(other.id)).standing_asks!.at(-1)).toMatchObject({ how: 'answered' })
    clock += 1000
    await replyOnThread({ viewer: roof.id, node: roof.id, threadId: CARD, text: 'Mind the gutter.', by: 'human', at: new Date(clock).toISOString() } as never)
    await tellCardFollowers(roof.id, CARD)
    expect(told()).toHaveLength(2)
  })

  // decision-twins.ts: his answer here ended a question of that task's own, and what it is to be told is kept from before that.
  const owes = async () => oweAnswer(other.id, [{ node: roof.id, threadId: CARD, decision: ASK_ID, pick: '', owed: { at: (await card()).messages.at(-1)!.at, key: exactWords(ASK), ask: ASK, cards: ['th-00000c4a0009'] } }])
  const owed = async () => (await getTask(other.id)).pick_follows?.filter((f) => f.owed) ?? []

  it('an answer that ended a question of its own is owed until its note went: a send that failed is tried again, once', async () => {
    await press('Replace the sheet')
    await owes()
    failNext.on = true
    expect(await runCardAnswers()).toEqual([])
    expect(await owed()).toHaveLength(1)
    expect(await runCardAnswers()).toEqual([other.id])
    expect(told()).toHaveLength(1)
    expect(told()[0]).toContain('what your card th-00000c4a0009 asked him too')
    expect(told()[0]).toContain('He chose: "Replace the sheet".')
    expect(await owed()).toEqual([])
    await press('Patch it')
    await pass(); await pass()
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain('it was "Replace the sheet", it is now "Patch it".')
  })

  it('an answer in his own words is owed the same, and one whose card is gone is told by where it was', async () => {
    await answer('Neither, wait for the spring', ASK_ID)
    await owes()
    expect(await runCardAnswers()).toEqual([other.id])
    expect(told()[0]).toContain('He wrote: "Neither, wait for the spring".')
    await owes()
    await store.writeThreadsFor(roof.id, (cur) => ({ out: undefined, file: { ...cur, threads: [] } }))
    await runCardAnswers(); await runCardAnswers()
    expect(told()).toHaveLength(2)
    expect(told()[1]).toContain(`Read his answer (thread_get {"id":"${CARD}","task":"${roof.id}"})`)
    expect(await owed()).toEqual([])
  })

  it('a task told of many picks keeps every answer it is still owed', async () => {
    await press('Replace the sheet')
    await updateTaskRaw(other.id, { pick_follows: Array.from({ length: 12 }, (_, i) => ({ node: roof.id, threadId: `th-00000c4b00${10 + i}`, pick: 'tm-x' })) } as never, { source: 'test' })
    await owes()
    const now = (await getTask(other.id)).pick_follows!
    expect([now.length, now.filter((f) => f.owed).length]).toEqual([11, 1])
  })
})

// A card's followers hear his new words there, and a task that follows his answer hears a change of it: one message of his goes by
// one of the two. The pick rule takes an answer only to the decision the task follows; the same question asked again holds a new id.
describe('which answers of his on a card the pick rule tells a task', () => {
  const task = (decision?: string, owed = false) => ({ pick_follows: [{ node: 'shed', threadId: 'th-a1', pick: 'tm-1', ...(decision ? { decision } : {}), ...(owed ? { owed: { at: '2026-01-01T00:00:00.000Z', key: 'k', ask: 'a', cards: [] } } : {}) }] })
  const answer = (id?: string) => (id ? { answers: { ask_id: id } } : {})
  it.each([
    ['his answer to the decision it follows', task('ask-oak'), 'shed', 'th-a1', answer('ASK-OAK'), true],
    ['his answer to another decision of that card', task('ask-oak'), 'shed', 'th-a1', answer('ask-elm'), false],
    ['a follow from before decisions had ids', task(), 'shed', 'th-a1', answer('ask-elm'), true],
    ['an answer that names no decision', task('ask-oak'), 'shed', 'th-a1', answer(), true],
    ['a choice pressed on the question it follows, named only as the question he wrote on', task('ask-oak'), 'shed', 'th-a1', { onQuestion: { askId: 'ask-oak', named: true, pick: 'Oak' } }, true],
    ['a choice pressed on the same question asked again, named only as the question he wrote on', task('ask-oak'), 'shed', 'th-a1', { onQuestion: { askId: 'ask-elm', named: true, pick: 'Elm' } }, false],
    ['another card of that task', task('ask-oak'), 'shed', 'th-b2', answer('ask-oak'), false],
    ['an answer it is still owed the first note of', task('ask-oak', true), 'shed', 'th-a1', answer('ask-oak'), false],
    ['no follow at all', {}, 'shed', 'th-a1', answer('ask-oak'), false],
  ])('%s', (_what, t, node, thread, m, is) => {
    expect(followsAnswerOf(t as never, node, thread, m as never)).toBe(is)
  })
  // A button of a question a card only keeps open sends no id: his message keeps the question of its box, and one an older Walnut stored does not.
  it.each([
    ['on another question of the card', 'ask-elm', true, { follows: false, left: false }],
    ['on the question it follows', 'ask-oak', true, { follows: true, left: false }],
    ['on another question, stored with no word of which: left to the call made by hand', 'ask-elm', false, { follows: true, left: true }],
    ['on the question it follows, stored with no word of which', 'ask-oak', false, { follows: true, left: false }],
  ])('a choice pressed in the box of its question, %s', (_what, id, says, is) => {
    const at = '2026-12-31T00:00:00.000Z', m = { id: 'tm-0002', at, text: 'Elm', from: 'human', via: 'follow-up', re: 'opener', ...(says ? { boxAsk: id } : {}) }
    const card = { id: 'th-a1', messages: [m], opener: { replies: [{ id: 'rp-0001', name: 'r1', kind: 'ask', text: 'Which tree?', ask: 'Which tree?', askId: id, by: 'task:barn', at: '2026-12-30T00:00:00.000Z', filedAt: '2026-12-30T00:00:00.000Z', from: 'ask', options: ['Oak', 'Elm'], acted: { at, how: 'choice', pick: { label: 'Elm' } } }] } }
    expect({ follows: followsAnswerOf(task('ask-oak') as never, 'shed', 'th-a1', m as never), left: leftUntold(task('ask-oak') as never, 'shed', 'th-a1', card as never, m as never) }).toEqual(is)
  })
})
