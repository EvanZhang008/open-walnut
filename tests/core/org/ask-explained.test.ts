/**
 * Every text a task writes to the user reaches his card, once, with its time (src/core/org/ask-explained.ts). When a
 * task reports the same question again with new words, the card must show the new words and not the old ones: otherwise
 * something short-lived, such as a one-time code, would never be seen.
 *
 * WAYS below is every way a task's words reach a card. Each is run with new words under the same question, then with the
 * very same ones. Through the real doors and the store, on both backends. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-explained'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { explainOnCard } from '../../../src/core/org/ask-explained.js'
import { openAskThreadAsReport } from '../../../src/core/org/ask-thread-open.js'
import { questionAt } from '../../../src/core/org/choice-reads.js'
import { servedAsking } from '../../../src/core/org/kept-served.js'
import { saidNewest, withReport } from '../../../src/core/org/report-said.js'
import { boxesOfCard } from '../../../src/core/org/thread-card-boxes.js'
import { descriptionOf, reportSaidOn } from '../../../src/core/org/thread-reply-view.js'
import { standsIn } from '../../../src/core/org/thread-text-stands.js'
import { cardView, changedForHimAt } from '../../../src/core/org/thread-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { applyNeedsCard, upAlready } from '../../../src/core/org/reply-card-decision.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { keptDecisions } from '../../../src/core/org/undecided.js'
import { readStatusReport } from '../../../src/core/session-hooks/builtins.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { applyStatusAnswer } from '../../../src/core/sessions/status-question.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { askAnswerText } from '../../../src/core/user-status.js'
import { storedOfHeld } from '../../../web/src/components/org/thread-card-boxes-model.js'
import { heldDecisionOf } from '../../../web/src/components/org/thread-decision-words.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca5e1'
const KIND = { user_kind: 'spending', user_kind_why: 'the oak posts cost twice as much as the larch ones' }
const OPTIONS = ['Larch', 'Oak'], ASK = 'Larch or oak for the fence posts?', OTHER_WORDS = 'Which wood should the posts of the fence be?'
const FIRST = 'Larch is cheaper, oak lasts: https://yard.example/prices', NEW = 'Checked again at 09:00: the yard is still shut.', CODE = 'The gate code is 123456, good until noon.'

/** What the page draws of the card `t`: its decision's words and their time, and the words of every other box (OrgThreads.tsx, PoppedThreadCard.tsx, ThreadDecisionOnly.tsx call these). */
function drawn(t: Any): { says: string; at: string; open: string[]; earlier: string[] } {
  const held = t.heldAsk ? heldDecisionOf(t, t.heldAsk.ask) : null, on = held ? storedOfHeld(t, held.boxReply ?? null) : t
  const boxes = boxesOfCard(on, cardView(on, new Set(), { reply: true }), new Set(), held ? 'after' : true, Date.now()), d = boxes.decision as Any
  return { says: held ? held.detail ?? '' : d.text ?? '', at: d.saidAt ?? d.at, open: boxes.open.map((b: Any) => b.text ?? ''), earlier: boxes.earlier.map((b: Any) => b.text ?? '') }
}

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let id = '', T = ''
  const task = async (): Promise<Any> => (await getTask(id))!
  const stored = async (): Promise<Any[]> => (await readThreads(id)).threads
  /** The cards that ask him, as he reads them. */
  const asking = async (): Promise<Any[]> => (withHeldAsk(await task(), (await stored()) as Any) as Any[]).filter((t) => !t.closed && t.state === 'needs')
  const replies = (t: Any): Any[] => [t.opener, ...t.messages].flatMap((m) => m?.replies ?? [])
  /** What the card's questions said before, as it is kept (ask-wordings.ts): with their messages, and the words that stand as a message, for no message asks theirs. */
  const wordings = (t: Any): Any[] => [...replies(t).flatMap((r) => [...(r.wordings ?? []), ...(r.stoodUnder ? [r] : [])])]
  const behind = (t: Any): string[] => wordings(t).map((w) => w.text)
  const last = async (): Promise<Any> => (await stored()).find((x) => x.id === T)
  const unreadOf = (t: Any): number => replies(t).filter((r) => !r.acted).length
  const N = (n: number) => `Checked again at ${9 + n}:00: the yard is still shut.`
  const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }
  /** The status as the sync reads it, then the place Walnut gives the question. */
  const derive = async () => {
    const t = await task(), r = t.status_report, asks = r?.state === 'needs' && r.ask && !r.same_as && !r.decision_owner
    const user_status = asks ? { state: 'needs', source: 'session', at: r.at, ask: r.ask, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, detail: r.ask_more, options: r.ask_options }] } : { state: 'working', at: r?.at, actions: [] }
    await updateTaskRaw(id, () => ({ user_status } as Any), { push: false })
    await keepAskOnThread(await task())
  }
  const update = (patch: Any) => patchThread(id, T, patch, `task:${id}` as Any)
  const card = (reply = FIRST) => update({ state: 'needs', ask: ASK, reply, options: OPTIONS.map((label) => ({ label })), ...KIND })
  const report = async (more: string, over: Any = {}) => { await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: OPTIONS, ask_more: more, ...KIND, ...over }, { taskId: id, title: 'Fence', sessionId: SID }); await derive() }
  const answer = (ask: string, more: string, same = '') => `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ask}\nFOR_USER_ASK_OWN: spending: the oak posts cost twice as much as the larch ones\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Larch | Oak\nFOR_USER_ASK_MORE: ${more}${same}`
  const turnEnds = async (text: string) => { expect(await applyStatusAnswer(id, SID, readStatusReport(text)!, Date.now())).toBe(true); await derive() }
  const line = async (part: Any) => { const c = { state: 'needs', thread: T, ask: ASK, options: OPTIONS, kind: KIND.user_kind, why: KIND.user_kind_why, ...part }; if (!upAlready(await stored(), c as Any)) await applyNeedsCard(id, SID, c as Any); await derive() }

  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
    id = (await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)).task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    T = (await fileThreadMessage(id, { text: 'Which wood for the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
  })
  afterEach(async () => { setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  /** `more`, a report's words, under the card's own, as a version of 2026-12-26 to 29 put them there. */
  const under = async (more: string) => { const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js'), { sayUnderQuestion } = await import('../../../src/core/org/report-said.js'), at = new Date().toISOString(); await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => (t.id === T ? sayUnderQuestion(t, more, at, at) : t)) }, out: undefined }) as Any) }

  /** The report is stored, and the write of its words on the card never ran. */
  const storedOnly = async (more: string) => {
    const lost = vi.spyOn(await import('../../../src/core/org/threads-store.js'), 'writeThreadsFor').mockRejectedValue(new Error('cut off'))
    await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: OPTIONS, ask_more: CODE, ...KIND, same_as: T } as Any, { taskId: id, title: 'Fence', sessionId: SID })
    lost.mockRestore()
  }
  const onCard = async () => { await card() }
  /** How the question is first put, and how the task says something under it again. */
  const WAYS: Record<string, [() => Promise<unknown>, (more: string) => Promise<unknown>]> = {
    'a status answer in the card\'s words': [onCard, (m) => turnEnds(answer(ASK, m))],
    'a status answer that names the card': [onCard, (m) => turnEnds(answer(OTHER_WORDS, m, `\nFOR_USER_ASK_SAME: ${T}`))],
    'task_report_set in the card\'s words': [onCard, (m) => report(m)],
    'task_report_set that names the card': [onCard, (m) => report(m, { ask: OTHER_WORDS, same_as: T })],
    'thread_update': [onCard, (m) => update({ state: 'needs', ask: ASK, reply: m })],
    'a card line': [onCard, (m) => line({ summary: m })],
    'the report\'s own question, on his thread': [() => report(FIRST), (m) => report(m)],
    'the report\'s own question, on the thread Walnut opened for it': [async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST) }, (m) => report(m)],
    'the report\'s own question, on a thread the agent wrote on in between': [async () => { await report(FIRST); await later(); await update({ state: 'answered', reply: 'The mill has two woods.' }); await derive() }, (m) => report(m)],
    'the report\'s own question, on the card opened for it, the agent wrote there in between': [async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST); await later(); await patchThread(id, (await asking())[0].id, { state: 'answered', reply: 'The mill has two woods.' } as Any, `task:${id}` as Any); await derive() }, (m) => report(m)],
    'the report\'s own question, asked again after a report that asked nothing': [async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST) }, async (m) => {
      if ((await task()).status_report.ask_more !== m) { await setTaskReport(id, { state: 'working', next: 'measure the posts' } as Any, { taskId: id, title: 'Fence', sessionId: SID }); await derive(); await later() }
      await report(m)
    }],
    'thread_create of a task with Threads off': [async () => { await updateTaskRaw(id, () => ({ threads_on: false } as Any), { push: false }); await WAYS_CREATE(FIRST) }, (m) => WAYS_CREATE(m)],
  }
  const WAYS_CREATE = async (text: string) => { await openAskThreadAsReport(await task(), { title: ASK, text, options: OPTIONS.map((label) => ({ label })), ...KIND }, { by: `task:${id}`, source: { sid: SID } } as Any); await derive() }

  /** The agent's own write to the card puts the question to him otherwise: news. A report only says more under one that waits already. */
  const ITS_OWN = /^thread_update|^a card line/
  const REPORTS_OWN = /^the report's own question|^thread_create/
  const TELLS = /^thread_create|on the (?:thread|card) (?:Walnut )?opened for it|after a report that asked nothing$/
  it.each(Object.keys(WAYS).filter((way) => ITS_OWN.test(way)))('%s: new words stand on the one card at their own time, and the same ones again write nothing', async (way) => {
    const [ask, again] = WAYS[way]!
    await ask()
    const [was] = await asking()
    expect(was.reply).toContain(FIRST)
    expect(drawn(was).says).toContain(FIRST)
    await later(); await again(NEW)
    const now = await asking()
    expect(now.map((t) => t.id)).toEqual([was.id])
    expect(now[0].reply).toContain(NEW)
    const [old, page] = [drawn(was), drawn(now[0])]
    expect(page.at > old.at, 'drawn with its own time').toBe(true)
    expect(page.says, 'the decision says the new words').toContain(NEW)
    expect(page.open.filter((x) => x.includes(NEW) || x.includes(FIRST)), 'no other box says either').toEqual([])
    expect(page.open.length, 'no box more over the decision').toBeLessThanOrEqual(old.open.length)
    // His message had no other answer than the first words, so those stay his to read (ask-wordings.ts answersWithAsk).
    expect(replies(now[0]).filter((r) => !r.acted && r.kind !== 'ask').map((r) => r.text), 'nothing more to read than the words he was told first').toEqual([expect.stringContaining(FIRST)])
    expect([questionAt(now[0]) > questionAt(was), now[0].askId], 'the first words stay a message of their own, so the new asking is one with its own time; the question is the same').toEqual([true, was.askId])
    expect([behind(now[0]), replies(now[0]).filter((r) => r.kind === 'ask').length], 'one message asks').toEqual([[], 1])
    // One question: the same words and buttons, asked by one message.
    expect([now[0].ask, now[0].options.map((o: Any) => o.label)]).toEqual([ASK, OPTIONS])
    expect(replies(now[0]).filter((r) => r.kind === 'ask' && !r.acted).length).toBeLessThanOrEqual(1)
    // A thread_update moves its thread's own change time each time, as ever: what he reads is what stays.
    const seen = async () => JSON.stringify(way === 'thread_update' ? (await stored()).map((t) => [t.state, t.reply, t.replyAt, questionAt(t), replies(t).map((r) => [r.name, r.text, r.at, r.acted])]) : await stored())
    const before = await seen()
    await later(); await again(NEW)
    expect(await seen(), 'nothing moves').toBe(before)
  })

  /** All the card holds of the node, and what he reads of it. */
  const holds = (t: Any) => [t.state, t.reply, t.opener?.text, t.reportSaid, unreadOf(t), replies(t).map((r) => [r.id, r.kind, r.text, r.at, r.acted, r.stoodUnder])]
  // 2026-12-29: a card with words for its question got fourteen updates of one matter in half an hour, one for each report that still asked it.
  it.each(Object.keys(WAYS).filter((way) => !ITS_OWN.test(way)).flatMap((way) => [[way, false], [way, true]] as Array<[string, boolean]>))('%s: the card has words for that question, so three reports in other words write none, a message of his since: %s', async (way, his) => {
    const [ask, again] = WAYS[way]!
    await ask(); const [was] = await asking(), page = drawn(was)
    if (his) { await later(); await fileThreadMessage(id, { threadId: was.id, text: 'Is the yard open on Sunday?', via: 'chat', at: new Date().toISOString() } as Any); await derive() }
    const before = (await stored()).find((t) => t.id === was.id)
    // The doors that find what he wrote tell it once, a question of his as well.
    if (his && TELLS.test(way)) await expect(again(NEW)).rejects.toThrow('Is the yard open on Sunday?')
    for (const words of [NEW, CODE, 'The mill called: both woods are in.']) { await later(); await again(words); await derive() }
    const [now, ...more] = await asking(), kept = (await stored()).find((t) => t.id === was.id)
    expect([now.id, more, drawn(now).says]).toEqual([was.id, [], page.says])
    expect(holds(kept)).toEqual(holds(before))
  })
  it('reports that ask nothing in between: the question keeps its first words, and none is put behind it', async () => {
    await report(FIRST)
    for (const w of [NEW, CODE, FIRST, NEW]) { await later(); await setTaskReport(id, { state: 'working', next: 'measure the posts' } as Any, { taskId: id, title: 'Fence', sessionId: SID }); await derive(); await later(); await report(w) }
    expect([drawn((await asking())[0]).says, behind(await last())]).toEqual([FIRST, []])
  })
  it('he may choose from something else now: the words for those choices come in, once', async () => {
    await report(FIRST); const over = { ask_options: ['Larch', 'Oak', 'Pine'] }
    for (const words of [NEW, CODE, NEW]) { await later(); await report(words, over) }
    const [t] = await asking()
    expect([drawn(t).says, t.options.map((o: Any) => o.label), behind(t)]).toEqual([NEW, over.ask_options, [FIRST]])
  })
  it.each(['report', 'a status answer'] as const)('the question of this turn\'s card is reported as a new one and counted as that one: it says what each place said, once, and later reports add none: by %s', async (door) => {
    const say = (m: string, more = '') => (door === 'report' ? report(m, more ? { ask_id: 'new' } : {}) : turnEnds(answer(ASK, m, more)))
    await card(); const before = await last()
    await later(); await say(N(0), '\nFOR_USER_ASK_ID: new')
    const both = `${before.reply}\n\n${N(0)}`, all = async () => { const t = await last(); return [t.reply, replies(t).filter((r) => r.kind === 'ask').map((r) => r.text), (await asking()).length] }
    expect(await all()).toEqual([both, [both], 1])
    for (const w of [N(1), N(2)]) { await later(); await say(w) }
    expect(await all()).toEqual([both, [both], 1]); expect(await last()).toMatchObject({ askId: before.askId, needsAt: before.needsAt })
  })
  it.each(['report', 'a status answer'] as const)('a question that has no words yet takes the first explanation, and no later one: by %s', async (door) => {
    const say = (m: string) => (door === 'report' ? report(m) : turnEnds(answer(ASK, m)))
    await card(ASK); for (const w of [N(0), N(1), N(2)]) { await later(); await say(w) }
    const t = await last()
    expect([t.reply, replies(t).filter((r) => r.text.includes('Checked')).map((r) => [r.kind, r.text])]).toEqual([N(0), [['ask', N(0)]]])
  })
  it.each([['the card\'s words', false], ['the card\'s words', true], ['the card\'s name', false], ['the card\'s name', true]] as const)('the agent asks with no words of its own on a card that said something else: the first explanation comes in, once, told by %s (he had read what it said: %s)', async (by, seen) => {
    const GREEN = 'The gate is painted green.', say = (m: string) => report(m, by === 'the card\'s name' ? { ask: OTHER_WORDS, same_as: T } : {})
    await update({ state: 'answered', reply: GREEN }); await later()
    if (seen) { await patchThread(id, T, { seen: true } as Any, 'human'); await patchThread(id, T, { ack_answers: replies(await last()).map((r) => ({ id: r.id, at: r.at })) } as Any, 'human'); await later() }
    await update({ state: 'needs', ask: ASK, options: OPTIONS.map((label) => ({ label })), ...KIND })
    for (const w of [NEW, CODE, FIRST]) { await later(); await say(w) }
    const [t] = await asking()
    expect([t.id, drawn(t).says]).toEqual([T, `${GREEN}\n\n${NEW}`])
    expect(replies(t).filter((r) => r.text.includes(CODE) || r.text.includes(FIRST) || r.stoodUnder)).toEqual([])
  })
  it.each([['the agent', 'words'], ['the agent', 'name'], ['its report', 'words'], ['its report', 'name']].flatMap((x) => [[...x, false], [...x, true]]) as Array<[string, string, boolean]>)('another question put after it with no words of its own: what %s said for the first one is not said for it, so its report\'s explanation comes in, once, told by its %s (he had answered the first: %s)', async (who, by, answered) => {
    const NEXT = 'How deep do the posts go?', deep = ['Two feet', 'Three feet'], DEEP = 'The frost goes down two feet here.', named = by === 'name' ? { ask: 'Which depth for the posts?', same_as: T } : { ask: NEXT }
    if (who === 'the agent') await card(CODE); else { await card(ASK); await later(); await report(CODE) }
    await later()
    if (answered) { await answers(T, 'Oak'); await later() }
    await update({ state: 'needs', ask: NEXT, options: deep.map((label) => ({ label })), ...KIND })
    for (const w of [DEEP, NEW, FIRST]) { await later(); await report(w, { ...named, ask_options: deep }) }
    const [t] = await asking()
    // The words of the question before were written for that one: the new one says its own explanation alone, and they stay in the message that asked it.
    expect([t.id, drawn(t).says]).toEqual([T, DEEP])
    expect(replies(t).some((r) => r.text.includes(CODE)), 'no word is lost').toBe(true)
    expect(replies(t).filter((r) => [NEW, FIRST].some((w) => r.text.includes(w)))).toEqual([])
  })
  it('he is first asked in his own words, then to choose: the words for the choices come in, and then stay', async () => {
    await report(FIRST, { ask_kind: 'text', ask_options: undefined })
    for (const w of [NEW, CODE]) { await later(); await report(w, { ask_options: ['Larch', 'Oak', 'Pine'] }) }
    expect([drawn((await asking())[0]).says, behind(await last())]).toEqual([NEW, [FIRST]])
  })
  it('he answers in words the question whose choices were others before: what it said each time is on the card', async () => {
    await report(FIRST); await later(); await report(NEW, { ask_options: ['Larch', 'Oak', 'Pine'] })
    await answers(T, undefined, 'Neither before the spring.'); await asksNothing()
    await later(); await report(CODE, { ask: 'How deep do the posts go?', ask_options: ['Two feet', 'Three feet'] })
    for (const w of [FIRST, NEW]) expect(await saying(w), w).toEqual([w])
  })
  it('a question asked after another one says its own words alone, none of the one before', async () => {
    await card(); await later(); await storedOnly(CODE); await later(); await update({ state: 'needs', ask: 'How deep do the posts go?', reply: 'The frost goes down two feet.', options: [{ label: 'Two feet' }, { label: 'Three feet' }], ...KIND })
    await derive(); await derive()
    // The report asks the new question, its explanation still the older one's.
    for (const w of [FIRST, CODE]) { await later(); await report(w, { ask: 'How deep do the posts go?', ask_options: ['Two feet', 'Three feet'], same_as: T }) }
    const t = await last(), now = replies(t).filter((r) => r.kind === 'ask' && !r.acted && !r.undecided)
    expect([t.reply, now.map((r) => r.text)]).toEqual(['The frost goes down two feet.', ['The frost goes down two feet.']])
  })

  it('the agent writes a card that holds a report\'s words: they are an earlier wording, and a report that says them again writes nothing', async () => {
    await card(); await later(); await under(NEW); await later(); await card('The oak is sold out.')
    const t = await last()
    expect([t.reply, t.reportSaid]).toEqual(['The oak is sold out.', undefined])
    expect([behind(t).filter((w) => w.includes(NEW)), replies(t).filter((r) => r.text.includes(NEW))]).toEqual([[NEW], []])
    // The newest statement is the report's: no unread and no news with it.
    const unread = unreadOf(t), news = questionAt(t)
    await derive(); expect((await last()).reply, 'a pass never puts back what the agent said since').toBe('The oak is sold out.')
    await later(); await report(NEW)
    const now = await last()
    expect(now.reply).toBe('The oak is sold out.')
    expect([unreadOf(now), questionAt(now)]).toEqual([unread, news])
  })

  it('words of a report from before the card: the card says its own, and they are an earlier wording, once', async () => {
    await report(NEW); await later(); await card(); await derive()
    const [t] = await asking()
    expect(t).toMatchObject({ id: T, reply: FIRST })
    expect(behind(t)).toEqual([NEW])
    expect((await task()).status_report.ask).toBeUndefined()
  })

  it('a Snooze he pressed stays, with the first words under it', async () => {
    await card(ASK); await patchThread(id, T, { snooze: new Date(Date.now() + 3_600_000).toISOString() } as Any, 'human')
    const until = (await stored())[0].snoozed
    await later(); await turnEnds(answer(ASK, NEW))
    expect((await stored())[0]).toMatchObject({ state: 'needs', snoozed: until, reply: NEW })
  })

  it('his answer in between stays his answer: the card he answered is not touched', async () => {
    await card(); await later()
    await replyOnThread({ viewer: id, node: id, threadId: T, text: 'Oak', by: 'human', at: new Date().toISOString() } as Any)
    const before = JSON.stringify((await stored()).find((t) => t.id === T).messages)
    await later(); await turnEnds(answer(ASK, NEW))
    const t = (await stored()).find((x) => x.id === T)
    expect(JSON.stringify(t.messages)).toBe(before)
    expect([t.state, t.reply]).not.toContain('needs')
  })

  it('closed in between: the closed card stays as he left it, and the question asked anew brings its words', async () => {
    await card(); await patchThread(id, T, { close: 'dropped' } as Any, 'human')
    const before = JSON.stringify((await stored()).find((t) => t.id === T))
    await later(); await report(NEW, { same_ask_reason: 'The old posts have rotted.' })
    expect(JSON.stringify((await stored()).find((t) => t.id === T))).toBe(before)
    const now = await asking()
    expect(now).toHaveLength(1)
    expect(now[0].reply).toContain(NEW)
  })

  it('a question left open with no words: the first ones stand under it, his to read, and no later ones', async () => {
    await card(ASK); await later(); await update({ state: 'working', reply: 'I ask the yard for its price first.' })
    expect(keptDecisions((await stored())[0])).toHaveLength(1)
    await later(); await turnEnds(answer(ASK, NEW))
    const [t] = await stored()
    expect(keptDecisions(t)).toHaveLength(1)
    expect(replies(t).filter((r) => r.text === NEW)).toMatchObject([{ kind: 'update' }])
    expect(replies(t).find((r) => r.text === NEW).acted).toBeUndefined()
    const before = JSON.stringify(await stored())
    for (const w of [NEW, CODE]) { await later(); await turnEnds(answer(ASK, w)) }
    expect(JSON.stringify(await stored())).toBe(before)
  })

  it('a question put with no words of its own over words he had not read, and left open: the first explanation comes in, once', async () => {
    await update({ state: 'answered', reply: 'The gate is painted green.' }); await later()
    await update({ state: 'needs', ask: ASK, options: OPTIONS.map((label) => ({ label })), ...KIND }); await later()
    await update({ state: 'working', reply: 'The nails came.' })
    expect(keptDecisions((await stored())[0])).toHaveLength(1)
    for (const w of [NEW, CODE, FIRST]) { await later(); await turnEnds(answer(ASK, w)) }
    const all = replies((await stored())[0]).map((r) => r.text).join('\n')
    expect([NEW, CODE, FIRST].map((w) => all.split(w).length - 1)).toEqual([1, 0, 0])
  })

  it('the server starts again and again: each start puts the report\'s question back on the card, and its words leave one message when it goes, not one for each start', async () => {
    const goes = async () => { const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js'), { placeAsk } = await import('../../../src/core/org/thread-report-ask.js'); await later(); await writeThreadsFor(id, (f: Any) => ({ file: placeAsk(f, null, new Date().toISOString()), out: undefined }) as Any); await later() }
    const rows = async () => replies(await last()).filter((r) => r.stoodUnder).map((r) => r.text)
    await report(FIRST)
    const held = (await last()).reportAsk?.id
    expect(held, 'the report\'s question is on the card').toBeTruthy()
    for (const n of [1, 2, 3]) {
      await goes()
      expect([n, (await last()).reportAsk?.id, await rows()]).toEqual([n, undefined, [FIRST]])
      await derive()
      expect((await last()).reportAsk?.id, 'a start puts it there again').toBe(held)
    }
    // The report says it otherwise while the question is off the card, so it comes back with other words: no message more.
    await goes(); await report(NEW); await goes()
    expect([await rows(), wordings(await last()).map((w) => w.text).sort()]).toEqual([[FIRST], [FIRST, NEW].sort()])
  })

  it('what an older version left untold on a report stays as it is: only a report from now on is told', async () => {
    await card(); await later(); await report(NEW)
    const r = (await task()).status_report
    await updateTaskRaw(id, () => ({ status_report: { ...r, ask_taken: { ...r.ask_taken, ask: { ...r.ask_taken.ask, ask_more: CODE }, asked_at: new Date(Date.parse(r.at) - 1000).toISOString() } } } as Any), { push: false })
    const before = JSON.stringify(await stored())
    await derive(); expect(await explainOnCard(id, r)).toBe(false)
    expect(JSON.stringify(await stored())).toBe(before)
  })

  it('left open with the agent\'s own words between the reports: the first explanation stays the question\'s, and no other comes', async () => {
    await card(ASK); await later(); await turnEnds(answer(ASK, N(0)))
    for (let n = 1; n < 4; n++) { await later(); await update({ state: 'working', reply: `Price list ${n} is in.` }); await derive(); await later(); await turnEnds(answer(ASK, N(n))) }
    const said = replies(await last()).filter((r) => r.text.includes('Checked'))
    expect(said.filter((r) => !r.acted).map((r) => [r.kind, r.text])).toEqual([['ask', N(0)]])
    expect(said.filter((r) => r.acted).map((r) => r.text)).toEqual([])
  })

  it.each(Object.keys(WAYS).filter((way) => REPORTS_OWN.test(way)))('%s: the agent says it works on, and the question has all its words still', async (way) => {
    await WAYS[way]![0](); const [was] = await asking(), says = drawn(was).says
    expect(says).toContain(FIRST)
    await later(); await patchThread(id, was.id, { state: 'working', reply: 'I ask the yard for its price first.' } as Any, `task:${id}` as Any); await derive()
    const [now] = await asking()
    expect([now?.id, drawn(now).says.includes(FIRST)]).toEqual([was.id, true])
  })

  it.each(['working', 'pending', 'answered'])('a write that says %s and asks nothing takes nothing from the question that waits: the report\'s part stays in it, and nothing is put behind Earlier', async (state) => {
    await card(ASK); await later(); await turnEnds(answer(ASK, N(0)))
    const asked = () => last().then((t) => replies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.text)), before = await asked()
    expect(before).toEqual([N(0)])
    for (const words of ['The price list is in.', 'And the van is booked.']) { await later(); await update({ state, reply: words }); expect(await asked()).toEqual(before) }
    expect(replies(await last()).filter((r) => r.acted && r.text.includes('Checked'))).toEqual([])
  })

  it('no news of its own: nothing new to read, no newer time in the lists, and the card shows when it was said', async () => {
    await card(ASK); const was = (await asking())[0]
    await later(); await report(NEW)
    const [now] = await asking()
    expect([unreadOf(now), questionAt(now), changedForHimAt(now), now.needsAt, now.replyAt, now.updatedAt]).toEqual([unreadOf(was), questionAt(was), changedForHimAt(was), was.needsAt, was.replyAt, was.updatedAt])
    const box = (t: Any) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), true, Date.now()).decision!
    expect(box(now).saidAt).toBe((await task()).status_report.at)
    expect(box(now).at, 'and stands where it stood').toBe(box(was).at)
  })

  it('he answered after the report and before its words reached the card: the question he answered has its words, and his answer waits as it did', async () => {
    await card(); await later(); await report(NEW); const said = behind(await last())
    const r = (await task()).status_report, taken = (at: string) => ({ ...r.ask_taken, asked_at: at, ask: { ...r.ask_taken.ask, ask_more: CODE } })
    await later()
    await replyOnThread({ viewer: id, node: id, threadId: T, text: 'Oak', by: 'human', at: new Date().toISOString() } as Any)
    const facts = (t: Any) => [t.state, t.reply, t.replyAt, t.updatedAt, unreadOf(t), t.messages.map((m: Any) => [m.text, m.answers, m.delivery]), replies(t).filter((x: Any) => x.text !== CODE)]
    const before = await last()
    await updateTaskRaw(id, () => ({ status_report: { ...r, ask_taken: taken(r.at) } } as Any), { push: false })
    expect(await explainOnCard(id, null)).toBe(false)
    expect([facts(await last()), behind(await last())]).toEqual([facts(before), said])
  })
  const answers = async (T: string, askId?: string, text = 'Oak') => { await later(); await replyOnThread({ viewer: id, node: id, threadId: T, text, by: 'human', at: new Date().toISOString(), ...(askId ? { askId } : {}) } as Any) }
  it.each([['the status pass', async () => { await derive() }], ['the next report, which asks nothing', async () => { await turnEnds('FOR_USER_STATE: working\nFOR_USER_NOW: measuring the posts') }]] as Array<[string, () => Promise<void>]>)('he answers before a report\'s words land, and %s finds them: they are on the card, once', async (_by, then) => {
    await card(ASK); await later(); await storedOnly(CODE); await answers(T)
    await later(); await then(); await derive(); await derive()
    expect(behind(await last())).toEqual([CODE])
    expect(await asking(), 'and it is not asked again').toEqual([])
  })
  it.each(['the card opened for it', 'his own thread'])('he answers the report\'s own question before a pass on %s: what he decided on stays with it, and later words are not put there', async (where) => {
    if (where !== 'his own thread') await patchThread(id, T, { close: 'dropped' } as Any, 'human')
    await report(FIRST); const [c] = await asking()
    await later(); await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: OPTIONS, ask_more: CODE, ...KIND } as Any, { taskId: id, title: 'Fence', sessionId: SID })
    await answers(c.id, c.askId)
    const pass = async () => { await updateTaskRaw(id, () => ({ user_status: { state: 'working', at: new Date().toISOString(), actions: [] } } as Any), { push: false }); await keepAskOnThread(await task()) }
    await pass(); const one = (await stored()).find((t) => t.id === c.id)
    expect([behind(one), replies(one).filter((r) => r.kind === 'ask').map((r) => r.text)]).toEqual([[], [FIRST]])
    const before = JSON.stringify(await stored()); await pass(); expect(JSON.stringify(await stored())).toBe(before)
  })

  it.each([['the status pass', async () => { await derive() }], ['the next report, which asks nothing', async () => { await turnEnds('FOR_USER_STATE: working\nFOR_USER_NOW: measuring the posts') }]] as Array<[string, () => Promise<void>]>)('a write that was cut off is made good by %s', async (_by, then) => {
    await card(ASK); await later()
    await storedOnly(CODE)
    expect((await last()).reply).toBe(ASK)
    await later(); await then()
    expect((await last()).reply).toBe(CODE)
  })

  it('the agent writes its card after the report is stored and before the report\'s words land: the card says its own alone, nothing more to read', async () => {
    await card(); await later()
    await storedOnly(CODE)
    await later(); await card('The oak is sold out.')
    const unread = unreadOf(await last())
    await derive()
    const t = await last()
    expect([t.reply, t.reportSaid, unreadOf(t)]).toEqual(['The oak is sold out.', undefined, unread])
    expect(replies(t).filter((r) => r.text.includes(CODE))).toEqual([])
    const before = JSON.stringify(await stored())
    await derive(); expect(JSON.stringify(await stored()), 'a second pass writes nothing').toBe(before)
  })
  it.each([1, 2, 3])('the report and the agent\'s own write at once (%i): the card says the agent\'s', async () => {
    await card(); await later()
    await Promise.all([report(CODE, { same_as: T }), card('The oak is sold out.')]); await derive()
    const t = await last()
    expect([t.reply, replies(t).filter((r) => r.text.includes(CODE))]).toEqual(['The oak is sold out.', []])
  })

  it('a report that asks its own question again and says nothing under it: what the first one said stands', async () => {
    await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST); await later(); await report(''); await later(); await report(NEW)
    expect(drawn((await asking())[0]).says).toBe(FIRST)
  })
  it('a question first asked with nothing under it: its words come in, and the question is no older words of it', async () => {
    await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(''); await later(); await report(NEW)
    const [t] = await asking()
    expect(drawn(t).says).toBe(NEW)
    expect(replies(t).map((r) => r.text)).toEqual([NEW])
  })
  it('a card an older version placed, with no words on its place: its message has them, so the next report writes none', async () => {
    await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST)
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: null }) as Any)
    const before = JSON.stringify(await stored())
    await derive(); expect(JSON.stringify(await stored()), 'the same words write nothing').toBe(before)
    await later(); await report(NEW)
    const [t] = await asking()
    expect([drawn(t), JSON.stringify(await stored())]).toEqual([expect.objectContaining({ says: FIRST, open: [] }), before])
  })
  it('his own thread, the question put there by an older version that kept no words with it: they are filled in, and no later report puts others there', async () => {
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
    await report(FIRST)
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, explainedAt: _a, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: undefined }) as Any, { marksOnly: true })
    const was = drawn((await asking())[0])
    await derive()
    expect((await last()).reportAsk.explained).toBe(FIRST)
    expect(drawn((await asking())[0]), 'he sees nothing of it').toEqual(was)
    const filled = JSON.stringify(await stored()); await derive(); expect(JSON.stringify(await stored()), 'once').toBe(filled)
    for (const words of [NEW, CODE]) { await later(); await report(words); expect(drawn((await asking())[0]).says).toBe(FIRST) }
    expect([behind(await last()), unreadOf(await last())]).toEqual([[], 0])
  })
  it('an older version put the question there with nothing under it: that is filled in too, and the first words come with their time', async () => {
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
    await report('')
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: undefined }) as Any, { marksOnly: true })
    await derive(); await later(); await report(NEW)
    const [t] = await asking()
    expect([drawn(t).says, drawn(t).at, behind(t)]).toEqual([NEW, (await task()).status_report.at, []])
  })

  const START: Record<string, () => Promise<void>> = {
    'the card Walnut opened': async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST) },
    'his own thread': async () => { await report(FIRST) },
    'the agent\'s card': async () => { await card() },
    'a question left open under later words': async () => { await card(); await later(); await update({ state: 'working', reply: 'I ask the yard for its price first.' }) },
  }
  // A card whose last report came before its asking message followed the report (2026-12-27): the new words are on its place alone.
  const OLD = 'The yard has larch and oak in stock. Larch is the cheaper of the two and lasts about ten years; oak lasts twice as long, and both can come on Friday.'
  const LEFT_BEFORE = { 'the card Walnut opened': [NEW], 'his own thread': [NEW], 'the agent\'s card': [OLD, NEW], 'a question left open under later words': [OLD, NEW] } as const
  type Left = keyof typeof LEFT_BEFORE
  const rewrite = async (f: (t: Any) => Any) => { const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js'); await writeThreadsFor(id, (cur: Any) => ({ file: { ...cur, threads: cur.threads.map((t: Any) => (t.closed ? t : f(t))) }, out: undefined }) as Any, { marksOnly: true }) }
  /** The card `name` as that version left it, with `explained` on its place. */
  const leftBefore = async (name: Left, explained: string | null = NEW, more: (t: Any) => Any = (t) => t) => {
    await START[name](); await later()
    if (name.startsWith('the card') || name === 'his own thread') await derive()
    await rewrite((t) => {
      const r = replies(t).find((x) => x.kind === 'ask'), askId = t.reportAsk?.id ?? r.askId, at = t.reportAsk?.at ?? r.at
      const asks = { ...(r ?? { name: 'A1', id: 'rp-0c0c0c0c0c01', at, filedAt: at, kind: 'ask', from: 'ask', ask: ASK, options: OPTIONS, askId, placed: true }), text: OLD }
      const say = (m: Any) => (m.replies?.includes(r) ? { ...m, replies: m.replies.map((x: Any) => (x === r ? asks : x)) } : m)
      return more({ ...t, ...(t.reply === FIRST ? { reply: OLD } : {}), ...(t.opener ? { opener: { ...say(t.opener), text: OLD } } : {}),
        messages: t.messages.map((m: Any, i: number) => (!r && !i ? { ...m, replies: [asks] } : say(m))),
        reportAsk: { id: askId, at, ask: ASK, options: OPTIONS, ...(explained === null ? {} : { explained }), explainedAt: new Date(Date.now()).toISOString() } })
    })
  }
  /** As the threads routes serve his cards (org-threads-v1.ts shapeAnswer), each beside the one stored. */
  const served = async () => (withHeldAsk(await task(), (await stored()) as Any) as Any[]).filter((t) => !t.closed).map((t) => ({ was: t, t: servedAsking(saidNewest(t)) as Any }))
  it.each(Object.keys(LEFT_BEFORE) as Left[])('a card an older version left with the words before its last report draws the newest, on read alone: %s', async (name) => {
    await leftBefore(name)
    const raw = JSON.stringify(await stored()), [{ was, t }] = await served() as Any, page = drawn(t)
    expect(drawn(was).says, 'before').not.toContain(NEW)
    expect(page.says).toBe(LEFT_BEFORE[name].join('\n\n'))
    // Its own older words are read, whole and once, where a card of today has them; nothing is newly unread.
    expect(replies(t).filter((r) => r.text.includes(OLD)).map((r) => [r.kind, r.acted?.how])).toEqual(LEFT_BEFORE[name].length > 1 ? [['ask', undefined]] : [])
    expect([unreadOf(t), page.open.filter((x) => x.includes(OLD)), page.earlier.filter((x) => x.includes(OLD))]).toEqual([unreadOf(was), [], []])
    expect([t.askId, t.needsAt, replies(t).filter((r) => r.kind === 'ask').map((r) => [r.id, r.at])]).toEqual([(servedAsking(was) as Any).askId, (servedAsking(was) as Any).needsAt, replies(was).filter((r) => r.kind === 'ask').map((r) => [r.id, r.at])])
    // Each message has an id, the same at every read, and a status by it: the page gives one with none no line.
    const ids = replies(t).map((r) => r.id), [once] = await served() as Any
    expect([new Set(ids).size, ids.every((x) => /^rp-[0-9a-f]{12}$/.test(x)), replies(once.t).map((r) => r.id)]).toEqual([ids.length, true, ids])
    expect(ids.filter((x) => !(x in status5Of(t, Date.now()).messages))).toEqual([])
    expect(saidNewest(t), 'said once').toBe(t)
    expect(JSON.stringify(await stored()), 'nothing is written').toBe(raw)
  })
  const same: Record<string, [string | null, ((t: Any) => Any)?]> = {
    'the report said the same words': [OLD], 'the words are part of what is drawn': ['Larch is the cheaper of the two'], 'the report said nothing under it': [''], 'the place keeps no words': [null],
    'the report said the question alone': [ASK],
    'he answered it': [NEW, (t) => ({ ...t, messages: [...t.messages, { id: 'tm-0c0c0c0c0c02', at: new Date().toISOString(), text: 'Oak', via: 'follow-up', answers: { ask_id: t.reportAsk.id } }] })],
    'it is settled': [NEW, (t) => acted(t, { acted: { at: new Date().toISOString(), how: 'choice', pick: { label: 'Oak' } } })],
    'it was taken back': [NEW, (t) => acted(t, { voidWhy: 'The yard burned down', acted: { at: new Date().toISOString(), how: 'void' } })],
    'the thread asks another question': [NEW, (t) => ({ ...t, state: 'needs', ask: 'Nails or screws?', askId: 'ask-other0', reply: 'Both hold.' })],
    'the agent asked it again since': [NEW, (t) => acted(t, { at: new Date(Date.now() + 1000).toISOString() })],
    'the card is closed': [NEW, (t) => ({ ...t, closed: { how: 'dropped', at: new Date().toISOString(), by: 'agent' } })],
  }
  const acted = (t: Any, more: Any) => { const say = (m: Any) => (m?.replies ? { ...m, replies: m.replies.map((r: Any) => (r.kind === 'ask' ? { ...r, ...more } : r)) } : m); return { ...t, ...(t.opener ? { opener: say(t.opener) } : {}), messages: t.messages.map(say) } }
  it.each(Object.keys(same).flatMap((why) => (['the card Walnut opened', 'his own thread'] as const).map((name) => [why, name] as const)))('such a card draws as stored where %s: %s', async (why, name) => {
    const [explained, more] = same[why]!
    await leftBefore(name, explained)
    for (const t of await stored()) { const now = more && t.reportAsk ? more(t) : t; expect(saidNewest(now)).toBe(now) }
  })
  it.each(['the card Walnut opened', 'his own thread'] as const)('his Reply to the question, and his pick on such a card, are filed as on any other: %s', async (name) => {
    await leftBefore(name)
    const [{ t }] = await served() as Any, asks = (r: Any) => r.kind === 'ask', on = [{ ...t.opener, id: 'opener' }, ...t.messages].find((m: Any) => m.replies?.some(asks))
    await fileThreadMessage(id, { threadId: t.id, text: 'Which yard is this?', via: 'follow-up', at: new Date().toISOString(), re: on.id } as Any)
    expect((await stored()).find((x) => x.id === t.id).messages.at(-1)).toMatchObject({ text: 'Which yard is this?', by: 'human' })
    await later(); await answers(t.id, t.askId)
    const after = (await stored()).find((x) => x.id === t.id)
    expect(replies(after).filter((r) => r.kind === 'ask').map((r) => r.acted?.pick?.label)).toEqual(['Oak'])
    // What he decided on is on the card, and nothing is his to read by it.
    expect(replies(after).some((r) => r.text.includes(NEW)) || after.reportAsk?.explained === NEW).toBe(true)
    expect(unreadOf(after)).toBe(0)
  })
  it.each(['the card Walnut opened', 'his own thread'] as const)('he goes on reading what he was shown, whatever the next report says: %s', async (name) => {
    await leftBefore(name); await later(); await report(CODE)
    const [{ t, was }] = await served() as Any
    expect([drawn(t).says, behind(was)]).toEqual([NEW, []])
  })

  // An answered question that the task asks anew: the explanation behind the earlier decision stays with that answer, and the new question shows its own, so neither text is lost or stands under the wrong question.
  const ANSWERED = ['the card Walnut opened', 'his own thread', 'the agent\'s card'] as const
  const asksNothing = async () => { await later(); await setTaskReport(id, { state: 'working', next: 'measure the posts' } as Any, { taskId: id, title: 'Fence', sessionId: SID }); await derive() }
  const decided = (t: Any) => replies(t).filter((r) => r.kind === 'ask' && r.acted).map((r) => [r.ask, r.text, r.acted.how, r.acted.pick?.label])
  /** The task asks once more in the same words, and says what changed: without that it is refused. */
  const anew = async (more: string, over: Any = {}) => { await later(); await report(more, { same_ask_reason: 'The old posts have rotted.', ...over }) }
  const quiet = async () => { const was = JSON.stringify(await stored()); await derive(); await derive(); expect(JSON.stringify(await stored()), 'no pass writes again').toBe(was) }
  it.each(ANSWERED)('he answers and the question is asked anew: it says its own explanation, and the one he decided on stays with his answer: %s', async (name) => {
    await START[name]!(); const [c] = await asking(); await answers(c.id, c.askId); await derive()
    const kept = [ASK, FIRST, 'choice', 'Oak'], unread = unreadOf((await stored()).find((t) => t.id === c.id))
    for (const w of [NEW, CODE]) {
      await anew(w)
      const [t, ...more] = await asking(), page = drawn(t)
      expect([t.id, more]).toEqual([c.id, []])
      expect([page.says, page.open.filter(Boolean)]).toEqual([NEW, []])
      expect([decided(t), unreadOf(t)]).toEqual([[kept], unread])
      await quiet()
    }
    expect(behind((await stored()).find((t) => t.id === c.id))).toEqual([])
    // His second answer is of the second asking; the first stays as he gave it.
    const [t] = await asking(); await answers(t.id, t.askId); await asksNothing()
    expect(decided((await stored()).find((x) => x.id === c.id))).toEqual([kept, [ASK, NEW, 'choice', 'Oak']])
    expect(await asking()).toEqual([]); await quiet()
  })
  it.each(ANSWERED)('he answers and the next report asks nothing: what he decided on stays with his answer: %s', async (name) => {
    await START[name]!(); const [c] = await asking(); await answers(c.id, c.askId); await derive(); await asksNothing()
    const t = (await stored()).find((x) => x.id === c.id)
    expect([t.reportAsk, decided(t)]).toEqual([undefined, [[ASK, FIRST, 'choice', 'Oak']]])
    await quiet()
  })
  /** The messages and first posts that say `words`, on every card. */
  const saying = async (words: string) => (await stored()).flatMap((t) => { const its = [...replies(t), ...wordings(t).filter((w) => !w.kind)].map((r) => r.text).filter((x) => x.includes(words)); return its.length || !t.opener?.text.includes(words) ? its : [t.opener.text] })
  /** What the page sends for his answer on the card `cid`: a card's answer that quotes the question, into the task's session, on that card (OrgInlineAnswer.tsx). It names no decision id. */
  const onPage = async (cid: string, words: string, pick?: string) => {
    await later(); const sent = await prepareThreadCapture({ task: await task(), message: askAnswerText({ summary: ASK, kind: 'single' }, { words }), inChat: true, threadId: cid, key: `qm-${cid}-${words.length}`, sid: SID, ...(pick ? { press: { ask: (await asking()).find((t) => t.id === cid).askId, pick } } : {}) } as Any)
    await sent!.commit({} as Any); return sent!.hint
  }
  const hisLast = (t: Any) => t.messages.at(-1)
  it.each(ANSWERED.flatMap((name) => ([true, false] as const).map((ends) => [name, ends] as const)))('he picks on the page, and the question is asked anew: the pick is stored as one from any other card, with its question and explanation: %s (his words end a question: %s)', async (name, ends) => {
    setAnswerBeforeAsk(ends); await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_answer_before_ask: ends } } as Any); await refreshPromptInputs()
    await START[name]!(); const [c] = await asking(); const hint = await onPage(c.id, 'Oak'); await derive()
    const here = async () => (await stored()).find((t) => t.id === c.id), kept = [ASK, FIRST, 'choice', 'Oak'], one = await here()
    expect([decided(one), hint.endedAsk]).toEqual([[kept], undefined])
    // An act on the Request that asked, never a message of its own that waits for a reply.
    expect([hisLast(one).req, !!hisLast(one).reactsTo]).toEqual([undefined, true])
    expect(await asking()).toEqual([]); await quiet()
    await later(); await patchThread(id, c.id, { state: 'answered', reply: 'Noted.' } as Any, `task:${id}` as Any); await anew(NEW)
    const [t, ...more] = await asking(), page = drawn(t)
    expect([t.id, more, page.says, decided(t)]).toEqual([c.id, [], NEW, [kept]])
    expect([page.open.filter(Boolean), behind(t)], 'the words he decided on stand with his answer alone').toEqual([[], []])
    // Said before this question was put: a message of its own, his to read, and no part of the question (held-ask-view.ts saidBefore).
    expect(replies(t).filter((r) => r.text === 'Noted.').map((r) => [r.kind, r.acted])).toEqual([['answer', undefined]])
    await quiet()
  })
  it.each(['Oak\n\nbut only after the frost', 'Oak\nbut only after the frost'])('a choice he presses on the page with words of his under it is that choice: %j', async (said) => {
    await START['his own thread']!(); await onPage(T, said, 'Oak'); await derive()
    expect(decided(await last())).toEqual([[ASK, FIRST, 'choice', 'Oak']])
  })
  it('the same words typed there are his own: a reply, and no choice', async () => {
    await START['his own thread']!(); await onPage(T, 'Oak\nis too dear'); await derive()
    expect(decided(await last())).toEqual([[ASK, FIRST, 'reply', undefined]])
  })
  it.each([true, false])('words of his own on the page stay words: no pick, a message that waits for a reply, and the question kept with them, its explanation once (his words end a question: %s)', async (ends) => {
    setAnswerBeforeAsk(ends); await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_answer_before_ask: ends } } as Any); await refreshPromptInputs()
    await START['his own thread']!(); await onPage(T, 'Oak would be too dear, take the pine.'); await derive()
    expect([hisLast(await last()).answers, hisLast(await last()).req > 1, decided(await last())]).toEqual([undefined, true, [[ASK, FIRST, 'reply', undefined]]])
    await quiet(); await asksNothing()
    expect(await saying(FIRST)).toEqual([FIRST])
    await quiet()
  })
  it.each(ANSWERED.flatMap((name) => [[name, true], [name, false]] as const))('he writes and names no question, and the next report asks nothing: the explanation is on the card, once: %s (his words end a question: %s)', async (name, ends) => {
    setAnswerBeforeAsk(ends); await START[name]!(); await answers((await asking())[0].id, undefined, 'Neither before the spring.'); await asksNothing()
    expect(await saying(FIRST)).toEqual([FIRST])
    await quiet()
  })
  it.each(ANSWERED.slice(0, 2))('the task asks something else before he answered: the explanation of the question before is on a card, once: %s', async (name) => {
    await START[name]!(); await later(); await report(NEW, { ask: 'How deep do the posts go?', ask_options: ['Two feet', 'Three feet'] })
    expect(await saying(FIRST)).toEqual([FIRST])
    expect((await asking()).filter((t) => t.ask !== ASK).map((t) => drawn(t).says)).toEqual([NEW])
    await quiet()
  })
  it('another question comes to a card whose own he answered: it says its own explanation too', async () => {
    await card(); const [c] = await asking(); await answers(c.id, c.askId); await derive()
    await anew(NEW, { ask: 'How deep do the posts go?', ask_options: ['Two feet', 'Three feet'] })
    const [t] = await asking()
    expect([t.id, drawn(t).says]).toEqual([T, NEW])
    expect(decided(t)).toEqual([[ASK, FIRST, 'choice', 'Oak']])
  })
  it('the same explanation again after his answer: the one message takes his new pick, as ever', async () => {
    await START['his own thread']!(); const [c] = await asking(); await answers(c.id, c.askId); await derive(); await anew(FIRST)
    expect(drawn((await asking())[0]).says).toBe(FIRST)
    await later(); await replyOnThread({ viewer: id, node: id, threadId: c.id, text: 'Larch', by: 'human', at: new Date().toISOString(), askId: c.askId } as Any)
    expect(decided(await last())).toEqual([[ASK, FIRST, 'choice', 'Larch']])
  })
  it('asked anew by an older version, which kept no words with it, on the card opened for the question: they are filled in, and the next ones have their time', async () => {
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
    await START['the card Walnut opened']!(); const [c] = await asking(); await answers(c.id, c.askId); await derive(); await anew(NEW)
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, explainedAt: _a, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: undefined }) as Any, { marksOnly: true })
    await derive(); await quiet(); await later(); await report(CODE)
    const [t] = await asking()
    expect([drawn(t).says, behind(t)]).toEqual([NEW, []])
  })
  it('the agent says something on the card, then its report says the very same under its question: drawn once, and the message as unread as it was', async () => {
    await START['his own thread']!(); await later(); await update({ state: 'working', reply: NEW }); await derive()
    const was = unreadOf(await last())
    await later(); await report(NEW)
    const [t] = await asking(), page = drawn(t)
    expect([page.says, ...page.open, ...page.earlier].filter((x) => x.includes(NEW))).toEqual([NEW])
    expect([t.reply.split(NEW).length - 1, unreadOf(await last())]).toEqual([1, was])
  })
  it.each(ANSWERED.slice(0, 2))('a message\'s name is given once, though the one that had it left: %s', async (name) => {
    const X = 'The yard is shut.', Y = 'The yard is shut. It opens on Monday.', given = new Map<string, string>()
    await START[name]!()
    const look = async () => { for (const t of await stored()) for (const m of [t.opener, ...t.messages]) for (const r of m?.replies ?? []) { const k = `${t.id} ${m.id} ${r.name}`; expect(given.get(k) ?? r.id, `${r.name}: ${r.text}`).toBe(r.id); given.set(k, r.id) } }
    await look(); for (const [i, w] of [Y, X, Y].entries()) { await later(); await report(w, { ask_options: [...OPTIONS, `Pine ${i}`] }); await look() }
    await later(); await patchThread(id, (await asking())[0].id, { state: 'working', reply: 'The posts are cut.' } as Any, `task:${id}` as Any); await derive(); await look()
  })

  // Reports, the agent's own words, his answers, an older version's store and bare passes, one after another: two orders that failed at once.
  describe.each(ANSWERED)('any order of them on %s', (name) => {
    it.each([onDb ? 14 : 9])('%i: nothing is lost, nothing read or unread changes, one question, and it says its own explanation', async (seed) => {
      const POOL = [NEW, CODE, 'The larch is sold out at noon.'], said = new Set([FIRST]), log: string[] = []
      let x = seed * 104729; const pick = (n: number) => { x = (x * 48271) % 2147483647; return x % n }
      const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
      const read = async () => new Map((await stored()).flatMap(replies).map((r) => [r.id, !!r.acted] as const))
      await START[name]!()
      for (let i = 0; i < 10; i++) {
        await later(); const how = pick(9), w = POOL[pick(3)]!, was = await read()
        const all = (withHeldAsk(await task(), (await stored()) as Any) as Any[]).filter((t) => !t.closed), on = all.find((t) => t.state === 'needs' || keptDecisions(t).length)
        const agent = (patch: Any) => patchThread(id, on.id, { reply: w, ...patch } as Any, `task:${id}` as Any)
        let told = false
        if (how < 4) { told = await report(w).then(() => true, () => false); log.push(`report ${told ? w : 'refused'}`) }
        else if (how === 4 && on) { said.add(w); log.push(`agent ${w}`); await agent({ state: 'working' }) }
        else if (how === 5 && on) { said.add(w); log.push(`agent asks ${w}`); await agent({ state: 'needs', ask: ASK, options: OPTIONS.map((label) => ({ label })), ...KIND }) }
        else if (how === 6 && on?.state === 'needs') { log.push('he answers'); await answers(on.id, on.askId) }
        else if (how === 7) { log.push('older version'); await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, explainedAt: _a, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: undefined }) as Any, { marksOnly: true }) }
        else log.push('pass')
        await derive()
        const now = await stored(), way = log.join(' > '), hay = JSON.stringify(now)
        for (const s of said) expect(hay.includes(s), `lost "${s}" after ${way}`).toBe(true)
        if (how < 4 || how > 6) for (const [k, acted] of await read()) if (was.has(k)) expect(acted, `read mark after ${way}`).toBe(was.get(k))
        const asks = await asking(); expect(asks.length, way).toBeLessThanOrEqual(1)
        // The question asked says what it said before, with whatever a report says now; one of its words, or none, on the page beside it.
        const says = asks[0] && drawn(asks[0]).says, before = on && on.id === asks[0]?.id && on.state === 'needs' ? drawn(on).says : ''
        if (told && before) expect(says, `drawn after ${way}`).toBe(before)
        await quiet()
      }
    })
  })

  it('the same question asked twice in the same words, no report between: one decision at its own time, as ever', async () => {
    await card(); const was = (await asking())[0]
    await later(); await update({ state: 'working' }); await later(); await card()
    const [t] = await asking(), box = boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), true, Date.now()).decision!
    expect(box).not.toHaveProperty('saidAt')
    expect(drawn(t).says).toBe(drawn(was).says)
  })

  it.each([['the card\'s own question', async () => { await card(ASK) }], ['the report\'s own', async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report('') }]] as Array<[string, () => Promise<void>]>)('words of a report with a card\'s own tag in them stand once, and stay: %s', async (_name, ask) => {
    await ask()
    const tagged = `Ask the porter first. <walnut-card open="${T}" /> He has the key.`
    await later(); await report(tagged)
    const one = drawn((await asking())[0]).says
    expect(one.split('He has the key.').length - 1).toBe(1)
    await later(); await report(tagged); expect(drawn((await asking())[0]).says).toBe(one)
    await later(); await report(NEW)
    expect(drawn((await asking())[0]).says).toBe(one)
  })

  it('an older version writes the card: its words are the card\'s own, and the parts it kept unread are not used', async () => {
    await card(); await later(); await report(NEW)
    const { reportSaid } = await last()
    await patchThread(id, T, { state: 'needs', reply: 'The oak is sold out.' } as Any, `task:${id}` as Any)
    const old = { ...(await last()), reportSaid }
    expect(reportSaidOn(old)).toBeUndefined()
    expect(withReport('The oak is sold out.', NEW)).toBe(`The oak is sold out.\n\n${NEW}`)
  })

  it.each([1, 2, 3, 4, 5, 6])('any order of reports, his presses and the agent\'s own writes (%i): the card says its agent\'s words alone, nothing more to read, no message more', async (seed) => {
    let x = seed * 7919
    const pick = (n: number) => { x = (x * 48271) % 2147483647; return x % n }
    // One door a run: a task's own report stands over the status answer of its turn (own-ask-write.ts).
    const say = seed % 2 ? report : (m: string) => turnEnds(answer(ASK, m))
    await card()
    let own = FIRST
    for (let i = 0; i < 14; i++) {
      await later()
      const was = await last(), how = pick(5)
      if (how < 3) await say(N(pick(4)))
      else if (how === 3) await card(own = `Own words ${i}: larch is ${20 + i} a post.`)
      else { await patchThread(id, T, { snooze: new Date(Date.now() + 3_600_000).toISOString() } as Any, 'human'); await derive() }
      const t = await last()
      if (how !== 3) expect([unreadOf(t), replies(t).length], 'nothing more to read, no message more').toEqual([unreadOf(was), replies(was).length])
      expect(t.reply).toBe(own)
      expect(replies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.text)).toEqual([own])
    }
    expect(JSON.stringify(replies(await last()))).not.toContain('Checked again')
  })
})
