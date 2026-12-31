/**
 * A press answers the question the page drew, never one asked after it: a page can still draw an earlier question
 * while the task asks another with the same options, so the label alone does not say which one is answered.
 * What the page sends goes through the page's own send (thread-follow-up-send.ts), the wire's fields and the capture, or
 * the reply door of a card above. On both backends, with the user's words ending a question and without. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-press-names'))
vi.mock('@/utils/server-sends', () => ({ serverSaid: () => true, serverSays: async () => true, SERVER_UPDATING: 'x', THREAD_BOX_CAP: 'a', THREAD_BOX_BELOW_CAP: 'b' }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { boxOfWire, boxWire, pressOfWire, pressWire } from '../../../src/core/org/box-ref.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { fileThreadMessage, openNodeThread, patchThread, placeTaskAsk, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { askAnswerText } from '../../../src/core/user-status.js'
import { threadFollowUp } from '../../../web/src/components/org/thread-follow-up-send.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca5e2'
const KIND = { user_kind: 'spending', user_kind_why: 'the oak fence uses twice the boards in the garden plan' }
const OPTIONS = ['Larch', 'Oak'], ASK = 'Which wood goes on the fence?', NEXT = 'Shall the old boat be burned as firewood?'
const FIRST = 'Larch is lighter, oak lasts twice as long.', ROTTEN = 'It has rotted through.'

describe.each([['files', false, true], ['the database', true, true], ['the database, his words end no question', true, false]] as const)('on %s', (_name, onDb, ends) => {
  let id = '', T = '', n = 0
  const task = async (): Promise<Any> => (await getTask(id))!
  const stored = async (): Promise<Any[]> => (await readThreads(id)).threads
  const asking = async (): Promise<Any[]> => (withHeldAsk(await task(), (await stored()) as Any) as Any[]).filter((t) => !t.closed && t.state === 'needs')
  const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }
  const derive = async () => {
    const t = await task(), r = t.status_report, asks = r?.state === 'needs' && r.ask && !r.same_as && !r.decision_owner
    const user_status = asks ? { state: 'needs', source: 'session', at: r.at, ask: r.ask, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, detail: r.ask_more, options: r.ask_options }] } : { state: 'working', at: r?.at, actions: [] }
    await updateTaskRaw(id, () => ({ user_status } as Any), { push: false })
    await keepAskOnThread(await task())
  }
  const report = async (ask = ASK, more = FIRST, say: object = {}) => { await later(); await setTaskReport(id, { state: 'needs', ask, ask_kind: 'single', ask_options: OPTIONS, ask_more: more, ...KIND, ...say }, { taskId: id, title: 'Fence', sessionId: SID }); await derive() }
  const own = async (ask = ASK, reply = FIRST) => { await later(); await patchThread(id, T, { state: 'needs', ask, reply, options: OPTIONS.map((label) => ({ label })), ...KIND } as Any, `task:${id}` as Any); await derive() }
  /** Each way a card comes to ask him, and how the next question takes its place. */
  const WAYS: Record<string, [() => Promise<unknown>, () => Promise<unknown>]> = {
    'the report\'s question on his thread': [() => report(), () => report(NEXT, ROTTEN)],
    'the report\'s question on a card Walnut opened': [async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report() }, () => report(NEXT, ROTTEN)],
    'the agent\'s own card': [() => own(), () => own(NEXT, ROTTEN)],
  }
  /** His page's send into the task's session, `card` as his page drew it: the option's label, or an answer that quotes the question (OrgInlineAnswer.tsx). */
  const onPage = async (card: Any, words: string, o: { pick?: string; quotes?: boolean; older?: boolean } = {}) => {
    await later(); let hint: Any
    const text = o.quotes ? askAnswerText({ summary: card.ask, kind: 'single' }, { words }) : words
    const send = async (_sid: string, message: string, _images: unknown, opts: Any) => {
      const wire = o.older ? {} : { ...boxWire(opts.threadBox), ...pressWire(opts.threadPress) }, box = boxOfWire(wire), press = pressOfWire(wire)
      const sent = await prepareThreadCapture({ task: await task(), message, inChat: true, threadId: opts.threadId, key: `qm-${n += 1}`, sid: SID, ...(box ? { box } : {}), ...(press ? { press } : {}) } as Any)
      await sent!.commit({} as Any); hint = sent!.hint; return true
    }
    await threadFollowUp(send as Any, SID)(card.id, text, undefined, undefined, undefined, undefined, { ask: card.askId, ...(o.pick ? { pick: o.pick } : {}) })
    await derive(); return hint
  }
  /** The same press on this card in the list of a task above. */
  const above = async (card: Any, text: string, pick?: string) => { await later(); await replyOnThread({ viewer: id, node: id, threadId: card.id, text, by: 'human', at: new Date().toISOString(), askId: card.askId, ...(pick ? { pick } : {}) } as Any); await derive() }
  const here = async (cid: string): Promise<Any> => (await stored()).find((t) => t.id === cid)
  const asks = (t: Any) => [t.opener, ...t.messages].flatMap((m: Any) => m?.replies ?? []).filter((r: Any) => r.kind === 'ask').map((r: Any) => [r.ask, r.acted?.how ?? 'waits', ...(r.acted?.pick ? [r.acted.pick.label] : [])])
  const quiet = async () => { const was = JSON.stringify(await stored()); await derive(); await derive(); expect(JSON.stringify(await stored()), 'no pass writes again').toBe(was) }
  const PRESSES: Record<string, (c: Any) => Promise<unknown>> = {
    'its label': (c) => onPage(c, 'Oak', { pick: 'Oak' }),
    'an answer that quotes it': (c) => onPage(c, 'Oak', { pick: 'Oak', quotes: true }),
    'an answer that quotes it, from a page that sends no id': (c) => onPage(c, 'Oak', { quotes: true, older: true }),
    'the label, on a card above': (c) => above(c, 'Oak', 'Oak'),
  }

  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_answer_before_ask: ends } } as Any); await refreshPromptInputs(); setAnswerBeforeAsk(ends)
    id = (await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)).task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    T = (await fileThreadMessage(id, { text: 'Which wood for the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
  })
  afterEach(async () => { setAnswerBeforeAsk(false); setAskThreads(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it.each(Object.keys(WAYS).flatMap((w) => Object.keys(PRESSES).map((p) => [w, p] as const)))('%s: he presses on the question before the next one (%s): it is his answer to the one he saw, and the next one waits', async (way, press) => {
    await WAYS[way]![0](); const [seen] = await asking(); await WAYS[way]![1]()
    const now = (await asking()).find((t) => t.ask === NEXT); expect(now, 'the next one asks him').toBeDefined()
    await PRESSES[press]!(seen)
    const t = await here(seen.id), [waits, ...more] = await asking()
    expect([waits?.id, waits?.ask, waits?.options?.map((o: Any) => o.label), more]).toEqual([now.id, NEXT, OPTIONS, []])
    expect(asks(t).filter((a: Any) => a[0] === ASK)).toEqual([[ASK, 'choice', 'Oak']])
    expect(asks(t).filter((a: Any) => a[0] === NEXT && a[1] !== 'waits')).toEqual([])
    await quiet()
    // And his press on the one that waits is his answer to it.
    await PRESSES[press]!(waits)
    expect([asks(await here(waits.id)).filter((a: Any) => a[0] === NEXT), await asking()]).toEqual([[[NEXT, 'choice', 'Oak']], []])
    await quiet()
  })

  /** Every message of the agent's on the card, with how he acted on it. */
  const said = (t: Any) => [t.opener, ...t.messages].flatMap((m: Any) => m?.replies ?? []).map((r: Any) => [r.kind, r.text, r.acted?.how ?? 'waits'])
  const PRESSED = ['the option he pressed', 'words of his own'] as const
  it.each(Object.keys(WAYS).flatMap((w) => PRESSED.map((p) => [w, p] as const)))('%s: he answers the question before the next one with %s: its explanation is on the card once, with that question', async (way, how) => {
    await WAYS[way]![0](); const [seen] = await asking(); await WAYS[way]![1]()
    if (how === PRESSED[0]) await onPage(seen, 'Oak', { pick: 'Oak', quotes: true }); else await onPage(seen, 'Neither, ask the porter first', { quotes: true })
    const t = await here(seen.id)
    expect(said(t).filter((r: Any) => r[1].includes(FIRST)).map((r: Any) => r.slice(0, 2))).toEqual([['ask', FIRST]])
    if (how === PRESSED[0]) expect(asks(t).filter((a: Any) => a[0] === ASK)).toEqual([[ASK, 'choice', 'Oak']])
    expect((await asking()).map((x: Any) => [x.ask, x.options.map((o: Any) => o.label)])).toEqual([[NEXT, OPTIONS]])
    await quiet()
  })

  // His answer and the task's reply take the question off the report: a pass that read the task before them must not ask it once more, on a new card.
  it.each([['with ask_threads', true], ['without', false]] as const)('%s, a pass that read the task before his answer and writes after the task\'s reply asks him nothing', async (_way, on) => {
    setAskThreads(on); await patchThread(id, T, { close: 'dropped' } as Any, 'human')
    T = (await openNodeThread(id, { title: 'The garden', text: 'The garden came up this morning.', reply: 'Looking at it.', from: 'task', state: 'answered' } as Any, `task:${id}` as Any)).id
    await report(); const [seen] = await asking(), before = structuredClone(await task()); expect(seen.id).toBe(T)
    await onPage(seen, 'Oak', { pick: 'Oak' }); await later(); await patchThread(id, T, { state: 'answered', reply: 'Oak it is.' } as Any, `task:${id}` as Any)
    await placeTaskAsk(id, null); const was = JSON.stringify(await stored())
    await keepAskOnThread(before)
    expect((await stored()).map((t) => [t.id, t.reportAsk?.id])).toEqual((JSON.parse(was) as Any[]).map((t) => [t.id, undefined]))
    expect(await asking()).toEqual([])
  })

  it('the question he answers says what its first report said under it, and no later one', async () => {
    const OLDER = 'Larch is sold out till spring.'
    await report(ASK, OLDER); await report(ASK, FIRST); const [seen] = await asking(); await report(NEXT, ROTTEN)
    await onPage(seen, 'Oak', { pick: 'Oak', quotes: true })
    expect(said(await here(seen.id)).filter((r: Any) => [OLDER, FIRST].includes(r[1])).sort()).toEqual([['ask', OLDER, 'choice']])
  })

  it.each(Object.keys(WAYS))('%s: a send that names no question is tied to none it quotes wrongly', async (way) => {
    await WAYS[way]![0](); const [c] = await asking()
    await onPage({ ...c, ask: 'Who holds the ladder on Monday?' }, 'Oak', { quotes: true, older: true })
    expect(asks(await here(c.id)).filter((a: Any) => a[2])).toEqual([])
  })

  it.each(Object.keys(WAYS).flatMap((w) => Object.keys(PRESSES).map((p) => [w, p] as const)))('%s: a second press on the same question, from a page that still draws it open (%s): the newest stands, told as a change', async (way, press) => {
    await WAYS[way]![0](); const [c] = await asking(); await PRESSES[press]!(c)
    await onPage(c, 'Larch', { pick: 'Larch', quotes: true })
    const t = await here(c.id)
    expect(asks(t)).toEqual([[ASK, 'choice', 'Larch']])
    expect(t.messages.at(-1).repick).toMatchObject({ was: 'Oak', options: OPTIONS })
    await quiet()
  })

  it.each(Object.keys(WAYS))('%s: an option with a line of his is that option, and his line waits for a reply', async (way) => {
    await WAYS[way]![0](); const [c] = await asking()
    const hint = await onPage(c, 'Oak. only for the side by the house', { pick: 'Oak', quotes: true })
    const t = await here(c.id), m = t.messages.at(-1)
    expect([asks(t), m.req > 1, hint.endedAsk, await asking()]).toEqual([[[ASK, 'choice', 'Oak']], true, undefined, []])
    await quiet()
  })

  it.each(Object.keys(WAYS))('%s: words typed in the question\'s own field are his answer in words: it is kept with them', async (way) => {
    await WAYS[way]![0](); const [c] = await asking()
    await onPage(c, 'Neither, ask the porter first', { quotes: way !== 'the agent\'s own card' })
    const t = await here(c.id)
    expect([asks(t), t.messages.at(-1).req > 1, await asking()]).toEqual([[[ASK, 'reply']], true, []])
    await quiet()
  })

  it.each(Object.keys(WAYS))('%s: asked again after his answer, the one he answered stays decided and one question alone waits', async (way) => {
    await WAYS[way]![0](); const [c] = await asking(); await onPage(c, 'Oak', { pick: 'Oak', quotes: true })
    await later(); await patchThread(id, c.id, { state: 'answered', reply: 'Noted, the boards come on Friday.' } as Any, `task:${id}` as Any)
    // Asked once more on the agent's own card it is refused till the task said it saw his answer; the second time it goes. A report is refused till it says what changed.
    if (way === 'the agent\'s own card') { const again = () => own(ASK, ROTTEN); await again().catch(again) } else {
      for (let i = 0; i < 2; i++) await expect(report(ASK, ROTTEN)).rejects.toMatchObject({ code: 'same_ask' })
      await report(ASK, ROTTEN, { same_ask_reason: 'The boards came in rotten.' })
    }
    const [t] = await asking(), items = statusItemsOf(t).filter((x) => x.item.author === 'node')
    expect(items.filter((x) => x.item.decision && (x.reply?.r.acted || x.reply?.r.text === FIRST)), 'the one he answered').toEqual([])
    expect(items.filter((x) => x.item.decision).length).toBe(1)
    await onPage(t, 'Larch', { pick: 'Larch', quotes: true })
    expect(asks(await here(c.id))).toEqual([[ASK, 'choice', 'Oak'], [ASK, 'choice', 'Larch']])
  })

  it.each(['not "the light one": Oak', 'Not oak\nLarch is soft', 'Oak, but later', 'Oak?'])('words around an option are words: %j', async (words) => {
    await report(); const [c] = await asking()
    for (const older of [false, true]) await onPage(c, words, { quotes: true, older })
    expect(asks(await here(c.id)).filter((a: Any) => a[2])).toEqual([])
  })

  // The two sends hold the same words. Only the one that names the press is a choice: typed, the line under the label may say the opposite of it.
  it.each(['Oak\nonly on the front half', 'Oak\n\nonly on the front half'])('an option with a line of his under it is his choice where the page names the press, else his words: %j', async (words) => {
    await report(); const [c] = await asking(); await onPage(c, words, { quotes: true, pick: 'Oak' })
    const t = await here(c.id)
    expect(asks(t)).toEqual([[ASK, 'choice', 'Oak']])
    expect(t.messages.at(-1).text).toContain('only on the front half')
  })

  it.each([false, true])('an option typed over a line of his is his words, and ends the question with none chosen (an older page: %s)', async (older) => {
    await report(); const [c] = await asking(); await onPage(c, 'Oak\nis too dark', { quotes: true, older })
    const t = await here(c.id)
    expect(asks(t)).toEqual([[ASK, 'reply']])
    expect(t.messages.at(-1).text).toContain('is too dark')
  })

  it('a page that says neither the question nor quotes it, as the phone does, is read as it was: no question is filed for it', async () => {
    await report(); const [c] = await asking(); await onPage(c, 'Oak', { older: true })
    const t = await here(c.id)
    expect([t.messages.at(-1).answers, t.messages.at(-1).onQuestion?.named, asks(t)]).toEqual([undefined, undefined, []])
    expect(await asking()).toEqual([])
  })
})
