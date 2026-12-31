/**
 * What he chose is told to his agent and kept on the question as one thing. Several options ticked on a question that takes
 * several are a choice of each of them, never an answer that chose nothing; a typed text that is an option's label is that choice,
 * and the agent is told he typed it, never that he pressed. On both stores, by every way a card asks. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-several-picks'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { pressedButtonLine } from '../../../src/core/pressed-button.js'
import { hintWithPress, pressedOnAsk, pressOf } from '../../../src/core/org/thread-pressed.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { pickLabelOf } from '../../../src/core/org/thread-repick.js'
import { storedPick } from '../../../src/core/org/thread-ask-choices.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { reportAsksLineEnds } from '../../../src/core/sessions/report-asks-now.js'
import { choiceWord } from '../../../web/src/components/org/ack-stay.js'
import { decidedOn } from '../../../web/src/components/org/request-decided.js'
import { endedWord } from '../../../web/src/components/org/decision-ended.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { askAnswerText, askFormFrom } from '../../../src/core/user-status.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca5f1'
const KIND = { user_kind: 'spending', user_kind_why: 'each tree takes a place in the garden plan' }
const OPTIONS = ['The oak', 'The pine', 'The larch'], ASK = 'Which trees stay by the pond?'

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let id = '', T = '', n = 0
  const task = async (): Promise<Any> => (await getTask(id))!
  const stored = async (): Promise<Any[]> => (await readThreads(id)).threads
  const asking = async (): Promise<Any[]> => (withHeldAsk(await task(), (await stored()) as Any) as Any[]).filter((t) => !t.closed && t.state === 'needs')
  const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }
  const derive = async () => {
    const r = (await task()).status_report, asks = r?.state === 'needs' && r.ask
    const askForm = asks ? askFormFrom(r.ask, r.ask_kind, r.ask_options) : undefined
    const user_status = asks ? { state: 'needs', source: 'session', at: r.at, ask: r.ask, askForm, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, detail: r.ask_more, options: r.ask_options, form: askForm }] } : { state: 'working', at: r?.at, actions: [] }
    await updateTaskRaw(id, () => ({ user_status } as Any), { push: false })
    await keepAskOnThread(await task())
  }
  const report = async (kind: 'multi' | 'single') => { await later(); await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: kind, ask_options: OPTIONS, ask_more: 'Two of them have room.', ...KIND } as Any, { taskId: id, title: 'Pond', sessionId: SID }); await derive() }
  const own = async () => { await later(); await patchThread(id, T, { state: 'needs', ask: ASK, reply: 'Two of them have room.', options: OPTIONS.map((label) => ({ label })), ...KIND } as Any, `task:${id}` as Any); await derive() }
  const drop = () => patchThread(id, T, { close: 'dropped' } as Any, 'human')
  const WAYS: Record<string, () => Promise<unknown>> = {
    'multi on his thread': () => report('multi'), 'multi on a card of Walnut': async () => { await drop(); await report('multi') },
    'single on his thread': () => report('single'), 'single on a card of Walnut': async () => { await drop(); await report('single') },
    'own': () => own(),
  }
  const send = async (words: string, o: { quotes?: boolean; pick?: string; says?: false } = {}) => {
    const [card] = await asking(), press = o.says === false ? undefined : { ask: card.askId, ...(o.pick ? { pick: o.pick } : {}) }; await later()
    const message = o.quotes ? askAnswerText({ summary: card.ask, kind: 'single' } as Any, { words }) : words
    const cap = await prepareThreadCapture({ task: await task(), message, inChat: true, key: `qm-${n += 1}`, sid: SID, reportAsks: await reportAsksLineEnds(await task()), threadId: card.id, ...(press ? { press } : {}) } as Any)
    const hint = hintWithPress(cap, pressedOnAsk((await task()).user_status, message, press))
    await cap!.commit({ told: true })
    const after = await kept(card.id), served = { ...after.t, status5: status5Of(after.t, Date.now()) }, decided = decidedOn(served, ASK, { from: 0 })
    // What the card says from his send on, and once it is drawn anew from what is stored.
    const says = [choiceWord(card, card.heldAsk ? 'answer' : 'reply', words, o.pick !== undefined), decided && endedWord(decided.ended)], marked = decided?.chose?.pick
    return { told: hint ? threadHintText(hint) : '', says, marked, ...after }
  }
  const kept = async (cid: string) => {
    const t = (await stored()).find((x) => x.id === cid), r = [t.opener, ...t.messages].flatMap((m: Any) => m?.replies ?? []).filter((x: Any) => x.kind === 'ask').at(-1), { at: _at, ...act } = r.acted
    return { act, label: pickLabelOf(r, t), t, m: t.messages.at(-1) }
  }
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, ask_threads: true } } as Any); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    id = (await addTask({ title: 'Pond', category: 'Garden', project: 'Pond' } as Any)).task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    T = (await fileThreadMessage(id, { text: 'Which trees stay?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
  })
  afterEach(async () => { setAnswerBeforeAsk(false); setAskThreads(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  const NONE = 'no option chosen', BOTH = 'The oak, The pine', EACH = { how: 'choice', pick: { label: BOTH, each: [{ label: 'The oak' }, { label: 'The pine' }] } }
  const REPORTS = ['multi on his thread', 'multi on a card of Walnut'], ALL = Object.keys(WAYS)

  describe.each(REPORTS)('%s', (way) => {
    beforeEach(async () => { await WAYS[way]!() })
    it('two ticked and sent are his choice of both, told once', async () => {
      const { told, act, label, says, marked } = await send(BOTH, { quotes: true, pick: BOTH })
      expect([says, marked]).toEqual([[`Chose ${BOTH}`, `Replied (Chose ${BOTH})`], BOTH])
      expect(told).toContain('The user pressed these buttons on the question you wrote; they did not type them.')
      expect(told).not.toContain(NONE)
      expect([act, label]).toEqual([EACH, BOTH])
    })
    it('two labels in a send that names no press are his words, never a choice of both', async () => {
      const { told, act, m } = await send(BOTH, { quotes: true })
      expect(told).toContain(NONE)
      expect(told).not.toMatch(/button|chose this/)
      expect([act, m.text]).toEqual([{ how: 'reply', ended: true }, expect.stringContaining(BOTH)])
    })
    it('with words of his under them, both are his choice and the words are his', async () => {
      const { told, act } = await send(`${BOTH}. But in spring`, { quotes: true, pick: BOTH })
      expect(told).toContain('opens with the buttons "The oak", "The pine"')
      expect(told).not.toContain(NONE)
      expect(act).toEqual(EACH)
    })
    it('two labels and more words after a comma are a sentence of his', async () => {
      const { told, act } = await send(`${BOTH}, but in spring`, { quotes: true })
      expect(told).toContain(NONE)
      expect(told).not.toContain('button')
      expect(act).toEqual({ how: 'reply', ended: true })
    })
  })

  describe.each(ALL)('%s', (way) => {
    beforeEach(async () => { await WAYS[way]!() })
    it.each(['The oak', 'the oak'])('typed, a label (%s) is that choice, and the agent is told he typed it', async (words) => {
      const { told, act, label, says, marked } = await send(words, { quotes: true })
      expect([says, marked]).toEqual([['Chose The oak', 'Replied (Chose The oak)'], 'The oak'])
      expect(told).toContain(`The user typed "${words}"; Walnut read it as the button "The oak".`)
      expect(told).not.toMatch(/did not type|no option chosen/)
      expect([act.how, act.pick.label, label]).toEqual(['choice', 'The oak', 'The oak'])
    })
    it('pressed, it is told as a press', async () => {
      expect((await send('The oak', { quotes: true, pick: 'The oak' })).told).toMatch(/The user pressed this button on [^;]*; they did not type it\./)
    })
    it('where the send does not say which, it is told as his choice and no more', async () => {
      const { told, act } = await send('The oak', { quotes: true, says: false })
      expect(told).toMatch(/The user chose this option on [^.;]*\./)
      expect(act.how).toBe('choice')
    })
    it.each(['The oak, but in spring', 'The oak. But in spring'])('a label with more words (%s) is a sentence of his, and no button is told beside it', async (words) => {
      const { told, act } = await send(words, { quotes: true })
      expect(told).toContain(NONE)
      expect(told).not.toContain('button')
      expect(act).toEqual({ how: 'reply', ended: true })
    })
  })

  it.each(['single on his thread', 'single on a card of Walnut', 'own'])('%s, which takes one: two labels typed are his sentence, and stay his words', async (way) => {
    await WAYS[way]!()
    const { told, act, m, says } = await send('The oak, The pine', { quotes: true })
    expect(says).toEqual(['Replied', 'Replied'])
    expect(told).toContain(NONE)
    expect(told).not.toMatch(/button|option on/)
    expect([act, m.text]).toEqual([{ how: 'reply', ended: true }, expect.stringContaining('The oak, The pine')])
  })

  it.each([...REPORTS, 'own'])('%s: a label typed over words of his is his sentence, on a retry of the send too: nothing chosen, no button told', async (way) => {
    await WAYS[way]!()
    const [card] = await asking(), { told, act, m, t } = await send('The oak\nis too dark')
    expect(told).toContain(NONE)
    expect(told).not.toMatch(/button|option on/)
    expect(act).toEqual({ how: 'reply', ended: true })
    expect(m.onQuestion).toMatchObject({ askId: card.askId, named: true })
    expect([m.onQuestion.pick, m.onQuestion.by, pressOf(t, m)]).toEqual([undefined, undefined, undefined])
  })

  it('a release from before several were kept reads the choice, with both in its one label', async () => {
    await WAYS['multi on his thread']!()
    const { act } = await send(BOTH, { quotes: true, pick: BOTH })
    // What such a release takes a stored pick for: a label, and an id or none.
    expect([typeof act.pick.label, act.pick.id, act.pick.label]).toEqual(['string', undefined, BOTH])
    expect(storedPick(act.pick)).toBe(true)
    expect(storedPick({ label: BOTH, each: [{ label: '' }, { label: 'The pine' }] })).toBe(false)
  })
})
