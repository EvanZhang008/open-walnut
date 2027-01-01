/**
 * The user's Acknowledge of a decision (src/core/org/decision-ack.ts): the question he pressed it on is over everywhere it is
 * asked, with no option chosen, nothing else on the card is read or ended, nothing is owed him for it, the task that asked is
 * told, and it never stands as his yes. Through the real store, on both backends, for each kind of decision a card draws.
 * Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-decision-ack'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { buildChoicePrompt } from '../../../src/core/boards/board-delivery.js'
import { choiceWordsPick } from '../../../src/core/boards/choice-follow-up.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { checkTaskAnswer, wordsAnswer } from '../../../src/core/human-inbox/answer-approval.js'
import { buildLetterDeliveryText } from '../../../src/core/human-inbox/letter-ops.js'
import { signInAskOpen } from '../../../src/core/human-inbox/credential-ask.js'
import { awaitsUserDecision } from '../../../src/core/human-inbox/open-decision.js'
import { letterHisWords, letterOutcome } from '../../../src/core/human-inbox/letter-threads.js'
import { answersFor } from '../../../src/core/ask-repeat.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { DECISION_ACK_NEXT, DECISION_ACK_OUTCOME, DECISION_ACK_TEXT, isDecisionAck } from '../../../src/core/org/decision-ack.js'
import { QUESTION_ANSWERED, questionSaid } from '../../../src/core/org/box-ref.js'
import { sendRefused, acksUnreadThere } from '../../../src/core/org/held-send.js'
import { decisionsAsked } from '../../../src/core/org/ask-alike.js'
import { choiceHisWords, choiceOutcome, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { settleHeldThread } from '../../../src/core/org/held-thread-model.js'
import { answeredAsksOn } from '../../../src/core/org/his-answers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { boxFields, prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { decisionBack } from '../../../src/core/org/thread-take-back.js'
import { userWordsOf } from '../../../src/core/org/thread-row-words.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { emptyThreads, quotesHim } from '../../../src/core/org/threads-model.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { prepareUserAskCapture } from '../../../src/core/sessions/user-asks.js'
import { verifyUsersWords, userWordsIn } from '../../../src/core/sessions/user-spoke.js'
import { askAnswerText } from '../../../src/core/user-status.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { askedNow } from '../../../web/src/components/org/kept-question'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { shareDecision } from '../../helpers/share-decision.js'
import { requestSwitches } from '../../helpers/request-page'

type Raw = Record<string, any>
// Options a loose reading of the words would hit: a word of the press, a bare yes, its first word.
const Q = 'Larch or oak for the raised bed?', OPTIONS = ['Question', 'Yes', 'I'], KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }
let N = ''

afterAll(async () => { requestSwitches(false); setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('the press is one text, read whole', () => {
  it('bare or in the frame a card answer is sent in; never inside other words', () => {
    expect(isDecisionAck(DECISION_ACK_TEXT)).toBe(true)
    expect(isDecisionAck(askAnswerText({ summary: Q, kind: 'single' }, { words: DECISION_ACK_TEXT }))).toBe(true)
    for (const x of ['Acknowledged', `${DECISION_ACK_TEXT} But oak is fine.`, `He said: ${DECISION_ACK_TEXT}`, '', undefined]) expect(isDecisionAck(x), String(x)).toBe(false)
  })

  it('is never his word for a step', () => {
    expect(quotesHim(DECISION_ACK_TEXT, DECISION_ACK_TEXT)).toBe(false)
    expect(wordsAnswer(DECISION_ACK_TEXT, { label: 'Question', recommended: true }, true)).toEqual({ ok: false, picks: false })
    expect(checkTaskAnswer({ userWords: DECISION_ACK_TEXT, text: 'Go on', verified: true }).ok).toBe(false)
  })
})

describe('a letter and a Board choice', () => {
  const letter = { id: 'lt-1', subject: Q, actions: [{ id: 'q', label: 'Question', recommended: true }], thread: [{ from: 'human', text: DECISION_ACK_TEXT, at: 1 }] } as Raw
  it('a letter ends as his, with no option and no message of his, and its task reads that nothing is approved', () => {
    expect(letterOutcome(letter as never, 'w')).toEqual({ kind: 'his', ack: true, words: DECISION_ACK_OUTCOME })
    expect(letterHisWords(letter as never)).toBeUndefined()
    const told = buildLetterDeliveryText(letter as never, { text: DECISION_ACK_TEXT, wordsLine: true })
    expect(told).toContain(DECISION_ACK_NEXT)
    expect(told).not.toMatch(/act on it|act on those|clear yes|Continue the work accordingly/)
    expect(userWordsOf(told, { inChat: false })).toBeNull()
  })

  it('closes a letter that otherwise only a pick settles', () => {
    const waits = { type: 'action_required', thread: [{ from: 'human', text: 'What is it for?' }] }
    for (const only of [{ items: [{}] }, { credentialAsk: {} }, { sender: { pluginId: 'garden' } }]) {
      expect(awaitsUserDecision({ ...waits, ...only })).toBe(true)
      expect(awaitsUserDecision({ ...waits, ...only, thread: [{ from: 'human', text: DECISION_ACK_TEXT }] })).toBe(false)
      expect(awaitsUserDecision({ ...waits, ...only, thread: [{ from: 'human', text: DECISION_ACK_TEXT, by: { task: 't' } }] })).toBe(true)
    }
  })

  it('ends a sign-in letter for that ask alone: the next one opens its own', () => {
    const letter = { credentialAsk: { host: 'shed', kind: 'other' }, thread: [] }
    expect(signInAskOpen(letter as never)).toBe(true)
    expect(signInAskOpen({ ...letter, thread: [{ from: 'human', text: DECISION_ACK_TEXT, at: 1 }] } as never)).toBe(false)
  })

  it('a Board choice the same, whatever its options are called', async () => {
    const choice = { options: [{ value: 'yes', label: 'Yes' }, { value: 'question', label: 'Question' }], recommended: 'yes' }
    expect(choiceWordsPick(DECISION_ACK_TEXT, choice as never, true)).toEqual({ text: DECISION_ACK_TEXT })
    const answer = { option: '', text: DECISION_ACK_TEXT, at: '2026-12-24T18:05:00.000Z' }
    expect(choiceHisWords('b', 'c', answer, String)).toBeUndefined()
    const { file, thread } = openChoiceThread(emptyThreads('b'), { choice: { board: 'b', id: 'c', title: Q, ...choice }, by: 'task:b', at: '2026-12-24T18:00:00.000Z' })
    const out = settleHeldThread(file, thread.id, 'choice', choiceOutcome(answer), '2026-12-24T18:05:00.000Z')!.thread
    expect(out).toMatchObject({ state: 'answered', reply: DECISION_ACK_OUTCOME, closed: { how: 'acked', by: 'human' }, choice: { done: true } })
    const told = await buildChoicePrompt('', 'c', answer as never)
    expect(told).toContain(DECISION_ACK_NEXT)
    expect(told).not.toContain('Act on that answer')
  })
})

describe.each([['files', false], ['the database', true]] as const)('a decision of a card, on %s', (_name, onDb) => {
  const by = () => `task:${N}` as const
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); requestSwitches(true); setAnswerBeforeAsk(true)
    N = (await addTask({ title: 'Garden lead', project: 'Garden' } as never)).task.id
    await updateTaskRaw(N, { threads_on: true, org_role: 'lead', phase: 'IN_PROGRESS' } as never, { source: 'test' })
  })
  const read = async (id: string) => (await readThreads(N)).threads.find((t) => t.id === id)! as Raw
  const patch = (id: string, p: Raw) => patchThread(N, id, p as never, by(), {} as never, { author: true } as never)
  const tick = () => { const from = Date.now(); return vi.waitFor(() => { if (Date.now() <= from + 1) throw new Error('the clock has not moved') }, { interval: 1 }) }
  const ask = async (more: Raw = {}, q = Q) => {
    const id = (await fileThreadMessage(N, { text: 'How is the bed?', at: new Date().toISOString(), via: 'chat', newThread: true, title: 'The bed' } as never)).thread.id
    await tick(); await patch(id, { state: 'needs', ask: q, reply: `${q} Oak lasts longer.`, options: OPTIONS, ...KIND, ...more }); await tick()
    return id
  }
  /** As the page sends it from the question `q` of the card. */
  const asked = async (id: string, q = Q): Promise<Raw> => {
    const raw = await read(id), as = askedNow({ ...raw, status5: status5Of(raw as never, Date.now()) } as never, true).find((x) => x.ask === q) as Raw
    expect(as, 'it is asked').toBeTruthy()
    return as
  }
  /** The same, as the message is filed with it. */
  const names = async (id: string, q = Q): Promise<Raw> => {
    const as = await asked(id, q)
    return as.kept ? await boxFields({ threadId: id, box: as.kept.box }) : as.askId ? { press: { ask: as.askId } } : {}
  }
  const press = async (id: string, q = Q) => { await fileThreadMessage(N, { text: DECISION_ACK_TEXT, at: new Date().toISOString(), via: 'follow-up', threadId: id, ...(await names(id, q)) } as never); await tick(); return read(id) }
  const asks = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((m: Raw) => m?.replies ?? []).filter((r: Raw) => r.kind === 'ask')

  it('of a question its node asks in other words by then closes nothing, and the node is told so', async () => {
    const id = await ask(), t = await read(id), labels = (t.options as Raw[]).map((o) => o.label), saw = questionSaid(t.ask, labels)
    const press = (more: object = {}) => ({ ask: t.askId as string, saw, ...more })
    const unread = (p: object, more: object = {}) => acksUnreadThere({ taskId: N, threadId: id, text: DECISION_ACK_TEXT, press: p as never, ...more })
    expect(await unread(press())).toBe(false)
    await patch(id, { state: 'needs', decision: 'same', ask: 'Which wood for the bed, now that oak is gone?', reply: 'Oak is sold out.', options: [{ label: 'Larch' }, { label: 'Pine' }], ...KIND })
    const now = await read(id)
    expect(now.askId, 'the same question by its id').toBe(t.askId)
    expect(await unread(press())).toBe(true)
    // From a page or a phone of before, which says nothing of what it drew: as it always was.
    expect(await unread({ ask: t.askId })).toBe(false)
    // One that comes by a way that refuses nothing (a relay from another machine) leaves the question with him, whole: nothing of it is filed.
    const relay = await prepareThreadCapture({ task: await getTask(N), message: DECISION_ACK_TEXT, inChat: true, threadId: id, press: press(), key: 'qm-relay-1' } as never)
    expect(threadHintText(relay!.hint)).toContain('it closed nothing')
    await relay!.commit({ told: true }); await tick()
    const after = await read(id)
    expect(after.messages).toEqual(now.messages)
    expect(status5Of(after as never, Date.now())).toEqual(status5Of(now as never, Date.now()))
    expect(decisionsAsked(after as never)).toHaveLength(1)
    // With the new words before him his press closes it.
    await fileThreadMessage(N, { text: DECISION_ACK_TEXT, at: new Date().toISOString(), via: 'follow-up', threadId: id, press: press({ saw: questionSaid(after.ask, ['Larch', 'Pine']) }) } as never); await tick()
    expect(await read(id)).toMatchObject({ state: 'answered' })
  })

  it('is over with no option chosen, asks nothing of the node, and is no Request of his', async () => {
    const id = await ask(), t = await press(id), [r] = asks(t), s = status5Of(t as never, Date.now()) as Raw
    expect(r.acted).toEqual({ at: t.messages.at(-1).at, how: 'close', ended: true })
    expect(decisionsAsked(t as never)).toEqual([])
    expect(t).toMatchObject({ state: 'answered' })
    expect(t.options).toBeUndefined()
    expect(t.messages.at(-1)).toMatchObject({ act: true, reactsTo: { req: t.messages[0].req } })
    expect(t.messages.at(-1).req).toBeUndefined()
    // Neither "Replied" nor "Chose", and nothing of the card needs him or is being worked on.
    expect(s.ended ?? {}).toEqual({})
    expect(s.thread).toBe('done')
  })

  it('leaves the other decision of the card as it was', async () => {
    const older = await ask({}, 'Carry on with the pump?')
    await patch(older, { state: 'answered', done: true, reply: 'The soil came today.' }); await tick()
    const id = await ask(); await mergeThread(N, older, id, 'human'); await tick()
    expect(decisionsAsked((await read(id)) as never).map((d: Raw) => d.ask).sort()).toEqual(['Carry on with the pump?', Q].sort())
    expect(decisionsAsked((await press(id)) as never).map((d: Raw) => d.ask)).toEqual(['Carry on with the pump?'])
    const both = await press(id, 'Carry on with the pump?')
    expect(decisionsAsked(both as never)).toEqual([])
    expect(asks(both).map((r) => r.acted)).toEqual([expect.objectContaining({ how: 'close', ended: true }), expect.objectContaining({ how: 'close', ended: true })])
  })

  it('reads no result that stands beside it in its Request', async () => {
    const id = (await fileThreadMessage(N, { text: 'Did the soil come?', at: new Date().toISOString(), via: 'chat', newThread: true, title: 'The bed' } as never)).thread.id
    await tick(); await patch(id, { state: 'answered', reply: 'The soil came today.' })
    await tick(); await patch(id, { state: 'needs', ask: Q, reply: `${Q} Oak lasts longer.`, options: OPTIONS, ...KIND }); await tick()
    const soilOf = (x: Raw) => x.messages.flatMap((m: Raw) => m.replies ?? []).find((r: Raw) => r.text.includes('soil'))
    expect(soilOf(await read(id))).toBeTruthy()
    expect(soilOf(await read(id)).acted).toBeUndefined()
    const t = await press(id)
    expect(soilOf(t).acted).toBeUndefined()
    expect(asks(t).map((r) => r.acted?.how)).toEqual(['close'])
  })

  it('"Acknowledge all" and his words in the chat still end no decision', async () => {
    const id = await ask()
    await patchThread(N, id, { ack_answers: [{ id: 'description', at: new Date().toISOString() }] } as never, 'human', {} as never).catch(() => {})
    await fileThreadMessage(N, { text: 'I saw it', at: new Date().toISOString(), via: 'chat', threadId: id, replies: [] } as never)
    const r = asks(await read(id))[0]
    expect(r.acted?.ended && r.acted.how === 'close').toBeFalsy()
  })

  it('the same decision on another card ends with it, and says where', async () => {
    const id = await ask(), other = await ask({}, 'Which wood for the frame?')
    await shareDecision([N, id], [N, other]); await tick(); await press(id)
    const r = asks(await read(other))[0]
    expect(r.acted).toMatchObject({ how: 'close', ended: true, there: { thread: id } })
    expect(r.voidWhy).toMatch(/^You acknowledged this on "How is the bed\?".* without choosing\.$/)
  })

  it('the task may ask it again, and no record says it as his answer or his consent', async () => {
    const id = await ask(), t = await press(id), task = (await getTask(N))!
    const [a] = answeredAsksOn(t as never)
    expect(a).toMatchObject({ acked: true, chose: DECISION_ACK_TEXT })
    expect(a!.pick).toBeUndefined()
    expect(answersFor(task, [{ ...a!, node: N, threadId: id, title: t.title, tasks: [N] }] as never, new Map([[N, task]]))).toEqual([])
    expect((await userWordsIn(task)).map((w) => w.text)).not.toContain(DECISION_ACK_TEXT)
    expect((await verifyUsersWords(task as never, N, DECISION_ACK_TEXT, [task] as never, 'ask', null)).ok).toBe(false)
    // Asked again with something new, it waits on him again.
    await patch(id, { state: 'needs', ask: Q, reply: `${Q} The larch is sold out.`, options: OPTIONS, ...KIND })
    expect(decisionsAsked((await read(id)) as never)).toHaveLength(1)
  })

  it('its session reads which question closed and that no reply is due, and nothing that says to answer it', async () => {
    const id = await ask(), task = (await getTask(N))!, { askId } = (await read(id)) as { askId?: string }
    const c = await prepareThreadCapture({ task, message: DECISION_ACK_TEXT, inChat: true, threadId: id, ...(await names(id)) } as never)
    const hint = threadHintText(c!.hint)
    expect(hint).toContain(`It closed "${Q}" (${askId}) without a choice. It needs no reply`)
    expect(hint).not.toMatch(/Answer each thing|pressed|<walnut-card/)
    // Nor is it kept as a message of his that waits for an answer.
    expect(await prepareUserAskCapture({ task, message: DECISION_ACK_TEXT, inChat: true })).toBeNull()
  })

  it('taken back before it went, the question waits again', async () => {
    const id = await ask(), t = structuredClone(await press(id)), m = t.messages.at(-1)
    m.delivery = { state: 'dropped', at: m.at, withdrawn: true }
    const back = decisionBack(t as never) as Raw
    expect(back).toMatchObject({ state: 'needs', ask: Q })
    expect(asks(back)[0].acted).toBeUndefined()
  })

  it('pressed after he chose somewhere else, his choice stands and its session is told so', async () => {
    const id = await ask(), as = await names(id), task = (await getTask(N))!
    await fileThreadMessage(N, { text: 'Yes', at: new Date().toISOString(), via: 'follow-up', threadId: id, press: { ask: as.press.ask, pick: 'Yes' } } as never); await tick()
    expect(asks(await read(id))[0].acted.pick).toMatchObject({ label: 'Yes' })
    const late = await prepareThreadCapture({ task, message: DECISION_ACK_TEXT, inChat: true, threadId: id, ...as } as never)
    expect(threadHintText(late!.hint)).toContain('It closed nothing')
    await fileThreadMessage(N, { text: DECISION_ACK_TEXT, at: new Date().toISOString(), via: 'follow-up', threadId: id, ...as } as never)
    expect(asks(await read(id))[0].acted.pick).toMatchObject({ label: 'Yes' })
  })

  it('the same for a question the card keeps open beside a newer one, and the newer one waits on', async () => {
    const older = await ask({}, 'Carry on with the pump?')
    await patch(older, { state: 'answered', done: true, reply: 'The soil came today.' }); await tick()
    const id = await ask(); await mergeThread(N, older, id, 'human'); await tick()
    const at = await asked(id, 'Carry on with the pump?'), as = await names(id, 'Carry on with the pump?'), task = (await getTask(N))!, pump = async () => asks(await read(id)).find((r) => r.ask === 'Carry on with the pump?')!
    await fileThreadMessage(N, { text: 'Yes', at: new Date().toISOString(), via: 'follow-up', threadId: id, ...as } as never); await tick()
    expect((await pump()).acted.pick).toMatchObject({ label: 'Yes' })
    const late = await prepareThreadCapture({ task, message: DECISION_ACK_TEXT, inChat: true, threadId: id, ...(at.kept ? { box: at.kept.box } : as) } as never)
    expect(threadHintText(late!.hint)).toContain('It closed nothing')
    await fileThreadMessage(N, { text: DECISION_ACK_TEXT, at: new Date().toISOString(), via: 'follow-up', threadId: id, ...as } as never)
    expect((await pump()).acted.pick).toMatchObject({ label: 'Yes' })
    expect(decisionsAsked((await read(id)) as never).map((d: Raw) => d.ask)).toEqual([Q])
  })

  it('of a question he answered is refused at every door, whatever it was answered with, and one asked again since is not', async () => {
    const at = async (id: string, as: Raw, key?: string) => sendRefused({ taskId: N, threadId: id, text: DECISION_ACK_TEXT, press: as.press, ...(as.re ? { box: { re: as.re, replies: as.reReplies } } : {}), ...(key ? { key } : {}) } as never)
    const say = async (id: string, as: Raw, text: string, more: Raw = {}) => { await fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: id, ...as, ...more } as never); await tick() }
    for (const [text, more] of [['Yes', {}], ['Only the left bed, please.', {}], [DECISION_ACK_TEXT, { key: 'qm-first-1' }]] as const) {
      const id = await ask(), as = await names(id)
      expect(await at(id, as), 'it waits on him').toBeUndefined()
      await say(id, as, text, more)
      expect(await at(id, as), text).toBe(QUESTION_ANSWERED)
      if ('key' in more) expect(await at(id, as, more.key), 'the send that is on the card already').toBeUndefined()
      await patch(id, { state: 'answered', reply: 'I measure the bed first.' }); await tick()
      await patch(id, { state: 'needs', decision: 'same', ask: Q, reply: `${Q} The larch is sold out.`, options: OPTIONS, ...KIND }); await tick()
      expect(await at(id, await names(id)), 'asked again').toBeUndefined()
    }
  })

  it('of the older wording of a question he answered on the newer one is refused too, by its id and by its box', async () => {
    const id = await ask(), { askId } = (await read(id)) as { askId: string }
    const other = { state: 'needs', ask: 'Which wood suits the bed?', reply: 'Larch came in today.', options: [{ label: 'Larch' }, { label: 'Oak' }], ...KIND }
    await patch(id, { ...other, decision: 'new' }); await tick(); await patch(id, { ...other, decision: askId }); await tick()
    const t = await read(id), on = [{ ...t.opener, id: 'opener' }, ...t.messages].find((m: Raw) => m.replies?.some((r: Raw) => r.kind === 'ask')), its = on.replies.filter((r: Raw) => r.kind === 'ask')
    expect(its.map((r: Raw) => r.askId), 'two wordings of one question').toEqual([askId, askId])
    const doors = [{ press: { ask: askId } }, ...its.map((r: Raw) => ({ press: undefined, box: { re: on.id, replies: [r.name] } }))]
    const all = () => Promise.all(doors.map((d) => sendRefused({ taskId: N, threadId: id, text: DECISION_ACK_TEXT, ...d } as never)))
    expect(await all()).toEqual([undefined, undefined, undefined])
    await fileThreadMessage(N, { text: 'Larch', at: new Date().toISOString(), via: 'follow-up', threadId: id, press: { ask: askId, pick: 'Larch' } } as never)
    expect(await all()).toEqual([QUESTION_ANSWERED, QUESTION_ANSWERED, QUESTION_ANSWERED])
  })

  it('pressed on a card closed meanwhile, it opens nothing', async () => {
    const id = await ask(), as = await names(id)
    await patchThread(N, id, { close: 'dropped' } as never, 'human', {} as never)
    expect((await read(id)).closed).toBeTruthy()
    await fileThreadMessage(N, { text: DECISION_ACK_TEXT, at: new Date().toISOString(), via: 'follow-up', threadId: id, ...as } as never)
    expect((await read(id)).closed).toBeTruthy()
  })
})
