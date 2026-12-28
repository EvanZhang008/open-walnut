/**
 * Every text a task writes to the user reaches his card, once, with its time (src/core/org/ask-explained.ts). The case: a
 * card asked a question, a week later the task reported the same question with "checked again at 09:00 ...", and the card
 * went on saying what it said a week before; a one-time code told that way would never be seen.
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
import { __resetOwnCardAsks, askAgainBesideOwnCard } from '../../../src/core/org/own-card-asks.js'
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
const KIND = { user_kind: 'spending', user_kind_why: 'the dearer one costs twice the budget he set' }
const OPTIONS = ['Larch', 'Oak'], ASK = 'Larch or oak for the fence posts?', OTHER_WORDS = 'Which wood should the posts of the fence be?'
const FIRST = 'Larch is cheaper, oak lasts: https://yard.example/prices', NEW = 'Checked again at 09:00: the yard is still shut.', CODE = 'The gate code is 483920, good until noon.'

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
  const last = async (): Promise<Any> => (await stored()).find((x) => x.id === T)
  const unreadOf = (t: Any): number => replies(t).filter((r) => !r.acted).length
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
  const answer = (ask: string, more: string, same = '') => `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ask}\nFOR_USER_ASK_OWN: spending: the dearer one costs twice the budget he set\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Larch | Oak\nFOR_USER_ASK_MORE: ${more}${same}`
  const turnEnds = async (text: string) => { expect(await applyStatusAnswer(id, SID, readStatusReport(text)!, Date.now())).toBe(true); await derive() }
  const line = async (part: Any) => { const c = { state: 'needs', thread: T, ask: ASK, options: OPTIONS, kind: KIND.user_kind, why: KIND.user_kind_why, ...part }; if (!upAlready(await stored(), c as Any)) await applyNeedsCard(id, SID, c as Any); await derive() }

  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs(); __resetOwnCardAsks()
    id = (await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)).task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    T = (await fileThreadMessage(id, { text: 'Which wood for the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
  })
  afterEach(async () => { setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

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
    'a status answer asked once more, that names the card then': [onCard, async (m) => {
      const first = answer(OTHER_WORDS, m)
      const out = await askAgainBesideOwnCard({ sessionId: SID, taskId: id, report: readStatusReport(first)!, answer: first, prompt: 'Where does it stand?', read: readStatusReport, ask: async () => answer(OTHER_WORDS, m, `\nFOR_USER_ASK_SAME: ${T}`) })
      expect(await applyStatusAnswer(id, SID, out.report, Date.now())).toBe(true); await derive()
    }],
    'task_report_set in the card\'s words': [onCard, (m) => report(m)],
    'task_report_set that names the card': [onCard, (m) => report(m, { ask: OTHER_WORDS, same_as: T })],
    'thread_update': [onCard, (m) => update({ state: 'needs', ask: ASK, reply: m })],
    'a card line': [onCard, (m) => line({ summary: m })],
    'a card line that calls it new': [onCard, (m) => line({ summary: m, decision: 'new' })],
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
  it.each(Object.keys(WAYS))('%s: new words stand on the one card at their own time, and the same ones again write nothing', async (way) => {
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
    // The words before stand with the new ones where they are the card's own, else behind Earlier, whole and read: never both, never lost.
    if (REPORTS_OWN.test(way)) {
      expect(page.says).not.toContain(FIRST)
      if (!/asked nothing/.test(way)) expect(replies(now[0]).filter((r) => r.text === FIRST)).toMatchObject([{ kind: 'update', acted: { how: 'legacy' } }])
    }
    expect(unreadOf(now[0]), 'nothing more to read').toBeLessThanOrEqual(unreadOf(was))
    if (ITS_OWN.test(way)) expect(questionAt(now[0])! > questionAt(was)!, 'news').toBe(true)
    else expect(questionAt(now[0]), 'the question waits on him since it was asked: no news').toBe(questionAt(was))
    // One question: the same words and buttons, asked by one message.
    expect([now[0].ask, now[0].options.map((o: Any) => o.label)]).toEqual([ASK, OPTIONS])
    expect(replies(now[0]).filter((r) => r.kind === 'ask' && !r.acted).length).toBeLessThanOrEqual(1)
    // A thread_update moves its thread's own change time each time, as ever: what he reads is what stays.
    const seen = async () => JSON.stringify(way === 'thread_update' ? (await stored()).map((t) => [t.state, t.reply, t.replyAt, questionAt(t), replies(t).map((r) => [r.name, r.text, r.at, r.acted])]) : await stored())
    const before = await seen()
    await later(); await again(NEW)
    expect(await seen(), 'nothing moves').toBe(before)
  })

  it('what the card says stays; the next report\'s words take the place of the ones before, which stay behind it', async () => {
    await card(); await later(); await turnEnds(answer(ASK, NEW))
    expect((await asking())[0].reply).toBe(`${FIRST}\n\n${NEW}`)
    await later(); await turnEnds(answer(ASK, CODE))
    const [t] = await asking()
    expect(t.reply).toBe(`${FIRST}\n\n${CODE}`)
    // Its own words alone, never a copy of the card's.
    expect(replies(t).filter((r) => r.text.includes(NEW))).toMatchObject([{ text: NEW, acted: { how: 'legacy' } }])
  })

  it('the agent writes the card itself: those are its own words, the report\'s go behind Earlier, and said again after that they stand again', async () => {
    await card(); await later(); await report(NEW); await later(); await card('The oak is sold out.')
    const t = await last()
    expect([t.reply, t.reportSaid]).toEqual(['The oak is sold out.', undefined])
    expect(replies(t).filter((r) => r.text.includes(NEW))).toMatchObject([{ text: NEW, acted: { how: 'legacy' } }])
    // The newest statement is the report's: no unread and no news with it.
    const unread = unreadOf(t), news = questionAt(t)
    await derive(); expect((await last()).reply, 'a pass never puts back what the agent said since').toBe('The oak is sold out.')
    await later(); await report(NEW)
    const now = await last()
    expect(now.reply).toBe(`The oak is sold out.\n\n${NEW}`)
    expect([unreadOf(now), questionAt(now)]).toEqual([unread, news])
  })

  it('a longer explanation that begins with the words he has is told', async () => {
    await card('The yard is shut.'); await later(); await report(`The yard is shut. ${CODE}`)
    expect((await asking())[0].reply).toContain(CODE)
  })

  it('words of a report from before the card: the card says its own, and they are behind Earlier, once', async () => {
    await report(NEW); await later(); await card(); await derive()
    const [t] = await asking()
    expect(t).toMatchObject({ id: T, reply: FIRST })
    expect(replies(t).filter((r) => r.text.includes(NEW))).toMatchObject([{ text: NEW, acted: { how: 'legacy' } }])
    expect((await task()).status_report.ask).toBeUndefined()
  })

  it('a Snooze he pressed stays, with the new words under it', async () => {
    await card(); await patchThread(id, T, { snooze: new Date(Date.now() + 3_600_000).toISOString() } as Any, 'human')
    const until = (await stored())[0].snoozed
    await later(); await turnEnds(answer(ASK, NEW))
    expect((await stored())[0]).toMatchObject({ state: 'needs', snoozed: until, reply: `${FIRST}\n\n${NEW}` })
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
    await later(); await report(NEW)
    expect(JSON.stringify((await stored()).find((t) => t.id === T))).toBe(before)
    const now = await asking()
    expect(now).toHaveLength(1)
    expect(now[0].reply).toContain(NEW)
  })

  it('a question left open under later words: the new ones stand under it, his to read, and it is asked once', async () => {
    await card(); await later(); await update({ state: 'working', reply: 'I ask the yard for its price first.' })
    expect(keptDecisions((await stored())[0])).toHaveLength(1)
    await later(); await turnEnds(answer(ASK, NEW))
    const [t] = await stored()
    expect(keptDecisions(t)).toHaveLength(1)
    expect(replies(t).filter((r) => r.text === NEW)).toMatchObject([{ kind: 'update' }])
    expect(replies(t).find((r) => r.text === NEW).acted).toBeUndefined()
    const before = JSON.stringify(await stored())
    await later(); await turnEnds(answer(ASK, NEW))
    expect(JSON.stringify(await stored())).toBe(before)
  })

  it('what an older version left untold on a report stays as it is: only a report from now on is told', async () => {
    await card(); await later(); await report(NEW)
    const r = (await task()).status_report
    await updateTaskRaw(id, () => ({ status_report: { ...r, ask_taken: { ...r.ask_taken, ask: { ...r.ask_taken.ask, ask_more: CODE }, asked_at: new Date(Date.parse(r.at) - 1000).toISOString() } } } as Any), { push: false })
    const before = JSON.stringify(await stored())
    await derive(); expect(await explainOnCard(id, r)).toBe(false)
    expect(JSON.stringify(await stored())).toBe(before)
  })

  const N = (n: number) => `Checked again at ${9 + n}:00: the yard is still shut.`
  const DOORS = { report: (m: string) => report(m), 'a status answer': (m: string) => turnEnds(answer(ASK, m)) }
  describe.each(Object.entries(DOORS))('the next report\'s words take the place of the ones before, by %s', (_door, say) => {
    it('three in a row: the last stands', async () => {
      await card(); for (let n = 0; n < 3; n++) { await later(); await say(N(n)) }
      expect((await last()).reply).toBe(`${FIRST}\n\n${N(2)}`)
    })
    it('shut, open, shut ends on shut', async () => {
      await card(); for (const w of ['The yard is shut.', 'The yard is open.', 'The yard is shut.']) { await later(); await say(w) }
      const t = await last()
      expect(t.reply).toBe(`${FIRST}\n\nThe yard is shut.`)
      expect(t.reportSaid.at).toBe((await task()).status_report.at)
    })
    it('the card\'s own words stay when a report begins with them', async () => {
      await card('The yard is shut.'); await later(); await say(`The yard is shut. ${CODE}`)
      expect((await last()).reply, 'said once').toBe(`The yard is shut. ${CODE}`)
      await later(); await say('Oak is ten percent off today.')
      expect((await last()).reply).toBe('The yard is shut.\n\nOak is ten percent off today.')
    })
    it('past what one text holds both stay whole, on the card and in the message that asks', async () => {
      const own = `Larch ${'and oak '.repeat(1960)}last.`, said = `The yard ${'and the mill '.repeat(140)}are shut.`
      await card(own); await later(); await say(said); await later(); await say(CODE); await later(); await say(said)
      const t = await last()
      expect(own.length + said.length).toBeGreaterThan(16_000)
      expect(descriptionOf(t)).toBe(`${own}\n\n${said}`)
      expect(replies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.text)).toEqual([`${own}\n\n${said}`])
    })
  })

  it('a report with no explanation in between: the last one that has one stands', async () => {
    await card(); await later(); await turnEnds(answer(ASK, N(0)))
    await later(); await turnEnds(answer(ASK, '').replace(/\nFOR_USER_ASK_MORE: $/, ''))
    expect((await last()).reply).toBe(`${FIRST}\n\n${N(0)}`)
    await later(); await turnEnds(answer(ASK, N(1)))
    expect((await last()).reply).toBe(`${FIRST}\n\n${N(1)}`)
  })

  it('left open under later words: one message for him to read, with the last report\'s words and time', async () => {
    await card(); await later(); await update({ state: 'working', reply: 'I ask the yard for its price first.' })
    for (let n = 0; n < 5; n++) { await later(); await turnEnds(answer(ASK, N(n))) }
    const t = await last(), said = replies(t).filter((r) => r.text.startsWith('Checked'))
    expect(said.filter((r) => !r.acted)).toMatchObject([{ text: N(4), at: (await task()).status_report.at }])
    expect(said.filter((r) => r.acted).map((r) => r.text)).toEqual([N(0), N(1), N(2), N(3)])
    expect(keptDecisions(t)).toHaveLength(1)
    // The agent asks it again as the card's own, and its report says more: that message is behind it too.
    await later(); await card(); await later(); await turnEnds(answer(ASK, CODE))
    const now = await last()
    expect(now.reply).toBe(`${FIRST}\n\n${CODE}`)
    expect(replies(now).filter((r) => r.text.startsWith('Checked') && !r.acted)).toEqual([])
  })

  it('left open with the agent\'s own words between the reports: they take each other\'s place in the question, and none is said twice', async () => {
    await card(); await later(); await turnEnds(answer(ASK, N(0)))
    for (let n = 1; n < 4; n++) { await later(); await update({ state: 'working', reply: `Price list ${n} is in.` }); await derive(); await later(); await turnEnds(answer(ASK, N(n))) }
    const said = replies(await last()).filter((r) => r.text.includes('Checked'))
    expect(said.filter((r) => !r.acted).map((r) => [r.kind, r.text])).toEqual([['ask', `${FIRST}\n\n${N(3)}`]])
    expect(said.filter((r) => r.acted).map((r) => r.text).sort()).toEqual([N(0), N(1), N(2)].sort())
  })

  it.each(Object.keys(WAYS).filter((way) => REPORTS_OWN.test(way)))('%s: the agent says it works on, and the question has all its words still', async (way) => {
    await WAYS[way]![0](); const [was] = await asking(), says = drawn(was).says
    expect(says).toContain(FIRST)
    await later(); await patchThread(id, was.id, { state: 'working', reply: 'I ask the yard for its price first.' } as Any, `task:${id}` as Any); await derive()
    const [now] = await asking()
    expect([now?.id, drawn(now).says.includes(FIRST)]).toEqual([was.id, true])
  })

  it.each(['working', 'pending', 'answered'])('a write that says %s and asks nothing takes nothing from the question that waits: the report\'s part stays in it, and nothing is put behind Earlier', async (state) => {
    await card(); await later(); await turnEnds(answer(ASK, N(0)))
    const asked = () => last().then((t) => replies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.text)), before = await asked()
    expect(before).toEqual([`${FIRST}\n\n${N(0)}`])
    for (const words of ['The price list is in.', 'And the van is booked.']) { await later(); await update({ state, reply: words }); expect(await asked()).toEqual(before) }
    expect(replies(await last()).filter((r) => r.acted && r.text.includes('Checked'))).toEqual([])
  })

  it('left open by a state alone, no words since: the reports still take each other\'s place in the question, nothing more to read', async () => {
    await card(); await later(); await turnEnds(answer(ASK, N(0))); await later(); await update({ state: 'pending' })
    const unread = unreadOf(await last())
    for (let n = 1; n < 4; n++) { await derive(); await later(); await turnEnds(answer(ASK, N(n))) }
    const t = await last()
    expect(replies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.text)).toEqual([`${FIRST}\n\n${N(3)}`])
    expect([t.reply, unreadOf(t)]).toEqual([`${FIRST}\n\n${N(3)}`, unread])
  })

  it('a question with no words of its own: the first report leaves it for the next ones too, each behind Earlier once', async () => {
    await card(ASK); await later(); await turnEnds(answer(ASK, N(0)))
    for (let n = 1; n < 4; n++) { await later(); await update({ state: 'working', reply: `Price list ${n} is in.` }); await derive(); await later(); await turnEnds(answer(ASK, N(n))) }
    const said = replies(await last()).filter((r) => r.kind === 'ask' || r.text.includes('Checked'))
    expect(said.filter((r) => !r.acted).map((r) => [r.kind, r.ask, r.text])).toEqual([['ask', ASK, N(3)]])
    expect(said.filter((r) => r.acted).map((r) => r.text).sort()).toEqual([N(0), N(1), N(2)].sort())
  })

  it('no news of its own: nothing new to read, no newer time in the lists, and the card shows when it was said', async () => {
    await card(); const was = (await asking())[0]
    await later(); await report(NEW)
    const [now] = await asking()
    expect([unreadOf(now), questionAt(now), changedForHimAt(now), now.needsAt, now.replyAt, now.updatedAt]).toEqual([unreadOf(was), questionAt(was), changedForHimAt(was), was.needsAt, was.replyAt, was.updatedAt])
    const box = (t: Any) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), true, Date.now()).decision!
    expect(box(now).saidAt).toBe((await task()).status_report.at)
    expect(box(now).at, 'and stands where it stood').toBe(box(was).at)
  })

  it('he answered after the report and before its words reached the card: they are with the question he answered, and his answer waits as it did', async () => {
    await card(); await later(); await report(NEW)
    const r = (await task()).status_report, taken = (at: string) => ({ ...r.ask_taken, asked_at: at, ask: { ...r.ask_taken.ask, ask_more: CODE } })
    await later()
    await replyOnThread({ viewer: id, node: id, threadId: T, text: 'Oak', by: 'human', at: new Date().toISOString() } as Any)
    const facts = (t: Any) => [t.state, t.reply, t.replyAt, t.updatedAt, unreadOf(t), t.messages.map((m: Any) => [m.text, m.answers, m.delivery]), replies(t).filter((x: Any) => x.text !== CODE)]
    const before = await last()
    await updateTaskRaw(id, () => ({ status_report: { ...r, ask_taken: taken(r.at) } } as Any), { push: false })
    expect(await explainOnCard(id, null)).toBe(true)
    const t = await last()
    expect(facts(t)).toEqual(facts(before))
    expect(replies(t).filter((x) => x.text === CODE)).toMatchObject([{ kind: 'update', at: r.at, stoodUnder: before.askId ?? r.ask_taken.ask.ask_id, noAnswer: true, acted: { how: 'legacy' } }])
    expect(await explainOnCard(id, null), 'once').toBe(false)
  })
  const answers = async (T: string, askId?: string, text = 'Oak') => { await later(); await replyOnThread({ viewer: id, node: id, threadId: T, text, by: 'human', at: new Date().toISOString(), ...(askId ? { askId } : {}) } as Any) }
  const behind = (t: Any) => replies(t).filter((r) => r.stoodUnder).map((r) => [r.text, r.acted?.how])
  it.each([['the status pass', async () => { await derive() }], ['the next report, which asks nothing', async () => { await turnEnds('FOR_USER_STATE: working\nFOR_USER_NOW: measuring the posts') }]] as Array<[string, () => Promise<void>]>)('he answers before a report\'s words land, and %s finds them: they are on the card, once', async (_by, then) => {
    await card(); await later(); await storedOnly(CODE); await answers(T)
    await later(); await then(); await derive(); await derive()
    expect(behind(await last())).toEqual([[CODE, 'legacy']])
    expect(await asking(), 'and it is not asked again').toEqual([])
  })
  it.each(['the card opened for it', 'his own thread'])('he answers the report\'s own question before a pass puts its new words on %s: they are there with it, once', async (where) => {
    if (where !== 'his own thread') await patchThread(id, T, { close: 'dropped' } as Any, 'human')
    await report(FIRST); const [c] = await asking()
    await later(); await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: OPTIONS, ask_more: CODE, ...KIND } as Any, { taskId: id, title: 'Fence', sessionId: SID })
    await answers(c.id, c.askId)
    const pass = async () => { await updateTaskRaw(id, () => ({ user_status: { state: 'working', at: new Date().toISOString(), actions: [] } } as Any), { push: false }); await keepAskOnThread(await task()) }
    await pass(); const one = (await stored()).find((t) => t.id === c.id)
    expect(behind(one)).toEqual([[CODE, 'legacy']])
    const before = JSON.stringify(await stored()); await pass(); expect(JSON.stringify(await stored())).toBe(before)
  })

  it.each([['the status pass', async () => { await derive() }], ['the next report, which asks nothing', async () => { await turnEnds('FOR_USER_STATE: working\nFOR_USER_NOW: measuring the posts') }]] as Array<[string, () => Promise<void>]>)('a write that was cut off is made good by %s', async (_by, then) => {
    await card(); await later()
    await storedOnly(CODE)
    expect((await last()).reply).toBe(FIRST)
    await later(); await then()
    expect((await last()).reply).toBe(`${FIRST}\n\n${CODE}`)
  })

  /** The code stands once on the card: under the question, or behind Earlier, read. */
  const codeOnce = (t: Any) => expect([t.reply.includes(CODE), replies(t).filter((r) => r.text === CODE).map((r) => !!r.acted)]).toEqual(t.reportSaid ? [true, []] : [false, [true]])
  it('the agent writes its card after the report is stored and before the report\'s words land: they are behind Earlier, once, nothing more to read', async () => {
    await card(); await later()
    await storedOnly(CODE)
    await later(); await card('The oak is sold out.')
    const unread = unreadOf(await last())
    await derive()
    const t = await last()
    expect([t.reply, t.reportSaid, unreadOf(t)]).toEqual(['The oak is sold out.', undefined, unread])
    expect(replies(t).filter((r) => r.text === CODE)).toMatchObject([{ kind: 'update', at: (await task()).status_report.at, acted: { how: 'legacy' } }])
    const before = JSON.stringify(await stored())
    await derive(); expect(JSON.stringify(await stored()), 'a second pass writes nothing').toBe(before)
  })
  it.each([1, 2, 3])('the report and the agent\'s own write at once (%i): neither is lost', async () => {
    await card(); await later()
    await Promise.all([report(CODE, { same_as: T }), card('The oak is sold out.')]); await derive()
    const t = await last()
    expect(t.reply.startsWith('The oak is sold out.')).toBe(true)
    codeOnce(t)
  })
  it('left open, then asked again by the agent before the report\'s words land: they are behind Earlier', async () => {
    await card(); await later(); await update({ state: 'working', reply: 'I ask the yard for its price first.' }); await later()
    await storedOnly(CODE)
    await later(); await card('The oak is sold out.'); await derive()
    const t = await last()
    expect(t.reply).toBe('The oak is sold out.')
    expect(replies(t).filter((x) => x.text === CODE).map((x) => !!x.acted)).toEqual([true])
  })

  it('a report that asks its own question again and says nothing under it: what the last one said stands', async () => {
    await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST); await later(); await report(NEW); await later(); await report('')
    expect(drawn((await asking())[0]).says).toBe(NEW)
  })
  it('a question first asked with nothing under it: its words come in, and the question is no older words of it', async () => {
    await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(''); await later(); await report(NEW)
    const [t] = await asking()
    expect(drawn(t).says).toBe(NEW)
    expect(replies(t).map((r) => r.text)).toEqual([NEW])
  })
  it('a card an older version placed, with no words on its place: the next report\'s stand all the same', async () => {
    await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST)
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: null }) as Any)
    const before = JSON.stringify(await stored())
    await derive(); expect(JSON.stringify(await stored()), 'the same words write nothing').toBe(before)
    await later(); await report(NEW)
    const [t] = await asking()
    expect(drawn(t)).toMatchObject({ says: NEW, open: [] })
    expect(replies(t).filter((r) => r.text === FIRST).map((r) => !!r.acted)).toEqual([true])
  })
  it('his own thread, the question put there by an older version that kept no words with it: they are filled in, so the next report has its time and the words before are kept', async () => {
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js')
    await report(FIRST)
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => { if (!t.reportAsk) return t; const { explained: _e, explainedAt: _a, ...reportAsk } = t.reportAsk; return { ...t, reportAsk } }) }, out: undefined }) as Any, { marksOnly: true })
    const was = drawn((await asking())[0])
    await derive()
    expect((await last()).reportAsk.explained).toBe(FIRST)
    expect(drawn((await asking())[0]), 'he sees nothing of it').toEqual(was)
    const filled = JSON.stringify(await stored()); await derive(); expect(JSON.stringify(await stored()), 'once').toBe(filled)
    for (const [words, kept] of [[NEW, [FIRST]], [CODE, [FIRST, NEW]]] as Array<[string, string[]]>) {
      await later(); await report(words)
      const [t] = await asking(), page = drawn(t)
      expect(page.says).toBe(words)
      expect(page.at, 'the time of the new words').toBe((await task()).status_report.at)
      expect(behind(t)).toEqual(kept.map((w) => [w, 'legacy']))
      expect(unreadOf(t)).toBe(0)
    }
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
  it.each(Object.keys(START))('words that stand again are behind Earlier no more: %s', async (name) => {
    await START[name]!()
    for (const w of [NEW, CODE, NEW, CODE, NEW]) { await later(); await report(w) }
    const all = (await stored()).filter((t) => !t.closed), copies = (w: string) => all.flatMap(replies).filter((r) => r.stoodUnder && r.text === w).length
    expect([copies(NEW), copies(CODE)]).toEqual([0, 1])
    expect(copies(FIRST), 'the first report\'s own, once').toBe(/opened|own thread/.test(name) ? 1 : 0)
    // As the page draws it: in the decision alone, and in no other box.
    const [t] = await asking()
    if (t) { const page = drawn(t); expect([page.says.split(NEW).length - 1, [...page.open, ...page.earlier].filter((x) => x.includes(NEW))]).toEqual([1, []]) }
  })
  it('asked again by the agent after its report spoke under it left open: those words leave Earlier when the report says them again', async () => {
    await START['a question left open under later words']!(); await later(); await report(NEW); await later(); await card(); await later(); await report(CODE)
    expect(behind(await last()), 'read by no press of his').toEqual([[NEW, 'legacy']])
    await later(); await report(NEW)
    expect(behind(await last())).toEqual([[CODE, 'legacy']])
  })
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
    expect(replies(t).filter((r) => r.text.includes(OLD)).map((r) => [r.kind, r.acted?.how])).toEqual([LEFT_BEFORE[name].length > 1 ? ['ask', undefined] : ['update', 'legacy']])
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
  it.each(['the card Walnut opened', 'his own thread'] as const)('his Reply to the older words, and his pick on such a card, are filed as on any other: %s', async (name) => {
    await leftBefore(name)
    const [{ t }] = await served() as Any, on = [{ ...t.opener, id: 'opener' }, ...t.messages].find((m: Any) => m.replies?.some((r: Any) => r.text === OLD)), old = on.replies.find((r: Any) => r.text === OLD)
    await fileThreadMessage(id, { threadId: t.id, text: 'Which yard is this?', via: 'follow-up', at: new Date().toISOString(), re: on.id, reReplies: [old.name] } as Any)
    expect((await stored()).find((x) => x.id === t.id).messages.at(-1)).toMatchObject({ text: 'Which yard is this?', by: 'human' })
    await later(); await answers(t.id, t.askId)
    const after = (await stored()).find((x) => x.id === t.id)
    expect(replies(after).filter((r) => r.kind === 'ask').map((r) => r.acted?.pick?.label)).toEqual(['Oak'])
    // What he decided on is on the card, and nothing is his to read by it.
    expect(replies(after).some((r) => r.text.includes(NEW)) || after.reportAsk?.explained === NEW).toBe(true)
    expect(unreadOf(after)).toBe(0)
  })
  it.each(['the card Walnut opened', 'his own thread'] as const)('the next report takes the place of what he was shown, and no words are lost: %s', async (name) => {
    await leftBefore(name); await later(); await report(CODE)
    const [{ t }] = await served() as Any
    expect(drawn(t).says).toBe(CODE)
    for (const w of [OLD, NEW]) expect(replies(t).filter((r) => r.text === w).map((r) => r.acted?.how), w).toEqual(['legacy'])
    // The first words once more: they stand again.
    await later(); await report(OLD)
    const [now] = await served() as Any
    expect(drawn(now.t).says).toBe(OLD)
    expect(replies(now.t).filter((r) => r.text === OLD && r.stoodUnder)).toEqual([])
  })
  it('one behind Earlier that he replied to stays, though its words stand again', async () => {
    await START['the card Walnut opened']!(); await later(); await report(NEW); const [c] = await asking()
    const { writeThreadsFor } = await import('../../../src/core/org/threads-store.js'), old = replies(c).find((r) => r.stoodUnder)
    expect(old.id).toBeTruthy()
    await fileThreadMessage(id, { threadId: c.id, text: 'Which yard is this?', via: 'chat', at: new Date().toISOString() } as Any)
    await writeThreadsFor(id, (f: Any) => ({ file: { ...f, threads: f.threads.map((t: Any) => (t.id !== c.id ? t : { ...t, messages: t.messages.map((m: Any, i: number) => (i ? m : { ...m, replyTo: { thread: c.id, id: old.id } })) })) }, out: undefined }) as Any, { marksOnly: true })
    await later(); await report(FIRST)
    expect((await stored()).flatMap(replies).filter((r) => r.id === old.id)).toHaveLength(1)
  })

  // He answers, and the task asks the same question anew (2026-12-27: what he had decided on was on no card, or stood under the new question in place of its own).
  const ANSWERED = ['the card Walnut opened', 'his own thread', 'the agent\'s card'] as const
  const asksNothing = async () => { await later(); await setTaskReport(id, { state: 'working', next: 'measure the posts' } as Any, { taskId: id, title: 'Fence', sessionId: SID }); await derive() }
  const decided = (t: Any) => replies(t).filter((r) => r.kind === 'ask' && r.acted).map((r) => [r.ask, r.text, r.acted.how, r.acted.pick?.label])
  /** The task asks once more in the same words; asked in the very turn that answered, it is refused till a pass saw his answer. */
  const anew = async (more: string, over: Any = {}) => { await later(); await report(more, over).catch(() => {}); if (!(await asking()).length) { await later(); await report(more, over) } }
  const quiet = async () => { const was = JSON.stringify(await stored()); await derive(); await derive(); expect(JSON.stringify(await stored()), 'no pass writes again').toBe(was) }
  it.each(ANSWERED)('he answers and the question is asked anew: it says its own explanation, and the one he decided on stays with his answer: %s', async (name) => {
    await START[name]!(); const [c] = await asking(); await answers(c.id, c.askId); await derive()
    const kept = [ASK, FIRST, 'choice', 'Oak'], unread = unreadOf((await stored()).find((t) => t.id === c.id))
    for (const w of [NEW, CODE]) {
      await anew(w)
      const [t, ...more] = await asking(), page = drawn(t)
      expect([t.id, more]).toEqual([c.id, []])
      expect([page.says, page.open.filter(Boolean)]).toEqual([w, []])
      expect(page.at >= (await task()).status_report.at, 'at its own time').toBe(true)
      expect(page.earlier.filter((x) => x.includes(w))).toEqual([])
      expect([decided(t), unreadOf(t)]).toEqual([[kept], unread])
      await quiet()
    }
    expect(behind((await stored()).find((t) => t.id === c.id))).toEqual([[NEW, 'legacy']])
    // His second answer is of the second asking; the first stays as he gave it.
    const [t] = await asking(); await answers(t.id, t.askId); await asksNothing()
    expect(decided((await stored()).find((x) => x.id === c.id))).toEqual([kept, [ASK, CODE, 'choice', 'Oak']])
    expect(await asking()).toEqual([]); await quiet()
  })
  it.each(ANSWERED)('he answers and the next report asks nothing: what he decided on stays with his answer: %s', async (name) => {
    await START[name]!(); const [c] = await asking(); await answers(c.id, c.askId); await derive(); await asksNothing()
    const t = (await stored()).find((x) => x.id === c.id)
    expect([t.reportAsk, decided(t)]).toEqual([undefined, [[ASK, FIRST, 'choice', 'Oak']]])
    await quiet()
  })
  /** The messages and first posts that say `words`, on every card. */
  const saying = async (words: string) => (await stored()).flatMap((t) => { const its = replies(t).filter((r) => r.text.includes(words)).map((r) => r.text); return its.length || !t.opener?.text.includes(words) ? its : [t.opener.text] })
  /** What the page sends for his answer on the card `cid`: a card's answer that quotes the question, into the task's session, on that card (OrgInlineAnswer.tsx). It names no decision id. */
  const onPage = async (cid: string, words: string) => {
    await later(); const sent = await prepareThreadCapture({ task: await task(), message: askAnswerText({ summary: ASK, kind: 'single' }, { words }), inChat: true, threadId: cid, key: `qm-${cid}-${words.length}`, sid: SID } as Any)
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
    expect([page.open.filter(Boolean), behind(t)], 'the words he decided on stand with his answer alone').toEqual([['Noted.'], []])
    await quiet()
  })
  it.each(['Oak\n\nbut only after the frost', 'Oak\nbut only after the frost'])('a choice he picks or types on the page with words of his under it is that choice: %j', async (said) => {
    await START['his own thread']!(); await onPage(T, said); await derive()
    expect(decided(await last())).toEqual([[ASK, FIRST, 'choice', 'Oak']])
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
    expect([drawn(t).says, drawn(t).at, behind(t)]).toEqual([CODE, (await task()).status_report.at, [[NEW, 'legacy']]])
  })
  it('the agent says something on the card, then its report says the very same under its question: drawn once, and the message as unread as it was', async () => {
    await START['his own thread']!(); await later(); await update({ state: 'working', reply: NEW }); await derive()
    const was = unreadOf(await last())
    await later(); await report(NEW)
    const [t] = await asking(), page = drawn(t)
    expect([page.says, ...page.open, ...page.earlier].filter((x) => x.includes(NEW))).toEqual([NEW])
    expect([t.reply.split(NEW).length - 1, unreadOf(await last())]).toEqual([1, was])
  })
  it.each(ANSWERED)('a message\'s name is given once, though the one that had it left: %s', async (name) => {
    const X = 'The yard is shut.', Y = 'The yard is shut. It opens on Monday.', given = new Map<string, string>()
    await START[name]!()
    const look = async () => { for (const t of await stored()) for (const m of [t.opener, ...t.messages]) for (const r of m?.replies ?? []) { const k = `${t.id} ${m.id} ${r.name}`; expect(given.get(k) ?? r.id, `${r.name}: ${r.text}`).toBe(r.id); given.set(k, r.id) } }
    await look(); for (const w of [Y, X, Y]) { await later(); await report(w); await look() }
    await later(); await patchThread(id, (await asking())[0].id, { state: 'working', reply: 'The posts are cut.' } as Any, `task:${id}` as Any); await derive(); await look()
    expect(new Set([...given.keys()].map((k) => k.split(' ')[2])).size, 'the one that came last has a name of its own').toBeGreaterThan(name === 'the agent\'s card' ? 1 : 2)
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
        if (how < 4) { told = await report(w).then(() => true, () => false); if (told) said.add(w); log.push(`report ${told ? w : 'refused'}`) }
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
        if (told && asks[0]) {
          const page = drawn(asks[0])
          expect([page.says, ...page.open].filter((s) => s.includes(w)), `drawn after ${way}`).toEqual([page.says])
          // Behind Earlier only in the words of a question he answered, which are that one's too.
          for (const s of page.earlier.filter((e) => e.includes(w))) expect(decided(asks[0]).map((d) => d[1]), way).toContain(s)
        }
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

  it.each([['the card\'s own question', async () => { await card() }], ['the report\'s own', async () => { await patchThread(id, T, { close: 'dropped' } as Any, 'human'); await report(FIRST) }]] as Array<[string, () => Promise<void>]>)('words of a report with a card\'s own tag in them stand once, and the next ones take their place: %s', async (_name, ask) => {
    await ask()
    const tagged = `Ask the porter first. <walnut-card open="${T}" /> He has the key.`
    await later(); await report(tagged)
    const one = drawn((await asking())[0]).says
    expect(one.split('He has the key.').length - 1).toBe(1)
    await later(); await report(tagged); expect(drawn((await asking())[0]).says).toBe(one)
    await later(); await report(NEW)
    const says = drawn((await asking())[0]).says
    expect(says).toContain(NEW); expect(says).not.toContain('He has the key.')
  })

  it('an older version writes the card: its words are the card\'s own, and the parts it kept unread are not used', async () => {
    await card(); await later(); await report(NEW)
    const { reportSaid } = await last()
    await patchThread(id, T, { state: 'needs', reply: 'The oak is sold out.' } as Any, `task:${id}` as Any)
    const old = { ...(await last()), reportSaid }
    expect(reportSaidOn(old)).toBeUndefined()
    expect(withReport('The oak is sold out.', NEW)).toBe(`The oak is sold out.\n\n${NEW}`)
  })

  it.each([1, 2, 3, 4, 5, 6])('any order of reports, his presses and the agent\'s own writes (%i): each word once, nothing more to read, no growth past what was written', async (seed) => {
    let x = seed * 7919
    const pick = (n: number) => { x = (x * 48271) % 2147483647; return x % n }
    // One door a run: a task's own report stands over the status answer of its turn (own-ask-write.ts).
    const say = seed % 2 ? report : (m: string) => turnEnds(answer(ASK, m))
    await card()
    let own = FIRST, said = '', wrote = FIRST.length + ASK.length
    const behind = new Set<string>()
    for (let i = 0; i < 14; i++) {
      await later()
      const was = await last(), how = pick(5)
      if (how < 3) {
        const next = N(pick(4))
        if (said && said !== next) behind.add(said)
        said = next; wrote += next.length
        await say(next)
        expect(unreadOf(await last()), 'a report adds nothing to read').toBe(unreadOf(was))
      } else if (how === 3) {
        own = `Own words ${i}: larch is ${20 + i} a post.`; wrote += own.length + ASK.length
        if (said) behind.add(said)
        said = ''
        await card(own)
      } else {
        await patchThread(id, T, { snooze: new Date(Date.now() + 3_600_000).toISOString() } as Any, 'human')
        await derive()
      }
      const t = await last()
      expect(t.reply).toBe(said ? `${own}\n\n${said}` : own)
      expect(replies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.text)).toEqual([t.reply])
      for (const w of behind) if (w !== said) expect(replies(t).filter((r) => standsIn(w, r.text)).map((r) => r.text), 'reachable, once').toEqual([w])
    }
    expect(replies(await last()).reduce((n, r) => n + r.text.length, 0)).toBeLessThanOrEqual(wrote)
  })
})
