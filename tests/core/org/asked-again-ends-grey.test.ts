/**
 * A question that waits on him is his at once on a page he keeps open: the grey his own words or his Acknowledge left on its card ends, the
 * question stands there to answer, and the top counts the card, all by one reading (web kept-question.ts askCame). Whoever opened the card:
 * a card Walnut opened for a task's own question only holds that question, whose time is beside it and no part of the thread's own times
 * (OrgThread.heldAsk), so asked once more it was no news and the card stood grey, "WIP", till it was drawn anew (QA, 2027-01-01: 0 of 12).
 * Every shape: what he did on the card, who opened it, the answer and the question in one write or in two, the same words or other ones, each
 * write read by the page or all of them in one go. Through the real store, with the page's own stay. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-asked-again-grey'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { drawnGroups, FOR_HIM_GROUPS, groupThreads, threadGroupOf } from '../../../src/core/org/thread-groups.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { listedForHim } from '../../../src/core/org/thread-view.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import type { OrgThread } from '../../../web/src/api/org-threads'
import { boxPressAnswered, DECISION_BOX, elseWaits, NO_STAYS, stayAcked, stayChose, stayLastBox, type AckStays } from '../../../web/src/components/org/ack-stay'
import { drawStays, settleStays } from '../../../web/src/components/org/ack-stay-draw'
import { asksHim, heldAsAsked } from '../../../web/src/components/org/kept-question'
import { leftOnPress } from '../../../web/src/components/org/thread-pressed'
import { heldBy, pageSweep } from '../../../web/src/components/org/thread-sweep-page-model'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { requestSwitches } from '../../helpers/request-page'

type Raw = Record<string, any>
const Q = 'Larch or oak for the raised bed?', OTHER_WORDS = 'Which wood goes round the raised bed, then?', OPTIONS = ['Larch', 'Oak']
const WROTE = 'How long does larch last?', WROTE_AGAIN = 'And how much does it cost?', ANSWER = 'Larch lasts twenty years.', MORE = 'Both are in the shed.'
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }, SID = '5e55104a-0000-4000-8000-0000000a5c04'
let N = ''

beforeEach(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(true)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); requestSwitches(true); setAnswerBeforeAsk(true)
})
/** Each walk on a task of its own. */
const newTask = async (title: string) => { N = (await addTask({ title, project: 'Garden' } as never)).task.id; await updateTaskRaw(N, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' }) }
afterAll(async () => { requestSwitches(false); setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** Each write at a time of its own. */
const tick = () => { const from = Date.now(); return vi.waitFor(() => { if (Date.now() <= from + 1) throw new Error('the clock has not moved') }, { interval: 1 }) }
/** The card as the page is served it, a question it only holds on it. */
const row = async (id: string): Promise<OrgThread> => { const t = (withHeldAsk((await getTask(N))! as never, (await readThreads(N)).threads as never) as OrgThread[]).find((x) => x.id === id)!; return { ...t, status5: status5Of(t as never, Date.now()) } as never }
const patch = async (id: string, p: Raw) => { await tick(); await patchThread(N, id, p as never, `task:${N}` as never, {} as never, { author: true } as never); await derive() }
/** The task's status as its report left it, and its question on the card that holds it. */
async function derive(): Promise<void> {
  const r = ((await getTask(N)) as Raw).status_report, asks = r?.state === 'needs' && r.ask && !r.same_as && !r.decision_owner
  await updateTaskRaw(N, () => ({ user_status: asks ? { state: 'needs', source: 'session', at: r.at, ask: r.ask, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, detail: r.ask_more, options: r.ask_options }] } : { state: 'working', at: r?.at, actions: [] } }) as never, { push: false } as never)
  await keepAskOnThread((await getTask(N))! as never)
}
/** `id`: the question it is, said by the task as it puts it in other words. */
const report = async (ask: string, more: string, id?: string) => { await tick(); await setTaskReport(N, { state: 'needs', ask, ask_kind: 'single', ask_options: OPTIONS, ask_more: more, ...(id ? { ask_id: id } : {}), ...KIND } as never, { taskId: N, title: 'Mend the bed', sessionId: SID } as never); await derive() }

const listed = (t: OrgThread) => new Set(listedForHim([t] as never, Date.now()).map((x) => x.id))
const needs = (t: OrgThread) => FOR_HIM_GROUPS.includes(threadGroupOf(t as never, listed(t).has(t.id), Date.now()) as never)
/** The stays as the page settles them on that read, till they rest (useAckStay.tsx). */
function settle(m: AckStays, t: OrgThread): AckStays {
  for (let i = 0; i < 8; i++) { const next = settleStays(m, [t], listed(t), true, new Set(), needs); if (next === m) return m; m = next }
  throw new Error('the stays never rest')
}
const unread = (t: OrgThread) => statusItemsOf(t as never).filter((x) => x.item.author === 'node' && x.item.kind !== 'ask' && !x.item.acted).map((x) => ({ id: x.boxes!.at(-1)!, at: x.reply!.r.at }))
const reads = async (id: string, seen: Array<{ id: string; at: string }>) => { await tick(); await patchThread(N, id, { ack_answers: seen } as never, 'human' as never) }
/** His Acknowledge of the newest answer, by its own key. */
async function pressBox(id: string): Promise<AckStays> {
  const t = await row(id), seen = unread(t).slice(-1), m = stayLastBox(NO_STAYS, t, seen.map((x) => x.id), Date.now(), Object.fromEntries(seen.map((x) => [x.id, x.at])))
  await reads(id, seen)
  return boxPressAnswered(m, id, true, Date.now(), leftOnPress(await row(id), []).his)
}
const fromChat = async (id: string) => { await tick(); await fileThreadMessage(N, { text: WROTE_AGAIN, at: new Date().toISOString(), via: 'chat', threadId: id } as never); await derive() }

const OPENED: Record<string, () => Promise<string>> = {
  'Walnut opened for the task\'s question': async () => { await report(Q, MORE); return (await readThreads(N)).threads.find((t) => !t.closed)!.id },
  'the agent opened': async () => (await openNodeThread(N, { title: 'The raised bed', text: MORE, from: 'node', state: 'needs', ask: Q, options: OPTIONS, ...KIND } as never, `task:${N}` as never, { sid: SID } as never, { author: true } as never)).id,
}
/** What he did on it: the page's stay of that press, with the server having it. */
const DID: Record<string, (id: string) => Promise<AckStays>> = {
  'he wrote a question back in its field': async (id) => {
    const was = await row(id), held = heldAsAsked(was), m = stayChose(NO_STAYS, held, Date.now(), 'Replied', elseWaits(NO_STAYS, id, undefined, held, [{ id: DECISION_BOX }]), WROTE)
    await tick(); await replyOnThread({ viewer: N, node: N, threadId: id, text: WROTE, by: 'human', at: new Date().toISOString(), askId: was.askId } as never); await derive()
    return m
  },
  'he wrote back, and once more from the chat': async (id) => { const m = await wrote(id); await fromChat(id); return m },
  'he acknowledged its answer, the whole card': async (id) => { await wrote(id); await patch(id, { state: 'answered', reply: ANSWER }); const t = await row(id); await reads(id, unread(t)); return stayAcked(NO_STAYS, t, Date.now()) },
  'he acknowledged its answer, by the answer\'s key': async (id) => { await wrote(id); await patch(id, { state: 'answered', reply: ANSWER }); return pressBox(id) },
  'he acknowledged one of two answers': async (id) => { await wrote(id); await patch(id, { state: 'answered', reply: ANSWER }); await fromChat(id); await patch(id, { state: 'answered', reply: 'Ninety for the lot.' }); return pressBox(id) },
}
const wrote = (id: string) => DID['he wrote a question back in its field']!(id)
/** How the agent asks it once more. */
const ASKS: Record<string, (id: string, ask: string, read: () => Promise<void>, its?: string) => Promise<void>> = {
  'the task reports it, the answer with it': async (_id, ask, _read, its) => report(ask, `${ANSWER} ${MORE}`, its),
  'an answer on the card, then the report': async (id, ask, read, its) => { await patch(id, { state: 'answered', reply: ANSWER }); await read(); await report(ask, MORE, its) },
  'an answer on the card, then the question there': async (id, ask, read) => { await patch(id, { state: 'answered', reply: ANSWER }); await read(); await patch(id, { state: 'needs', ask, reply: `${ask} ${MORE}`, options: OPTIONS, ...KIND }) },
}

/**
 * A sentence of his that nothing answers yet: the server puts no question over it (asked-over-his-words.test.ts), so nothing is asked of him. A card Walnut
 * opened holds its task's question all the same, and a card the agent opened takes its own one back from a report in the very words it asked it in
 * (ask-again-after-chat-words.test.ts); in other words the report only says the card has it (StatusReport.ask_taken), and the card answers him first.
 */
const keptFrom = (o: string, d: string, a: string, same: boolean): boolean =>
  (d.includes('from the chat') && a.endsWith('the question there')) || (o === 'the agent opened' && !same && (d.includes('from the chat') || (d.startsWith('he wrote') && a.startsWith('the task reports'))))

const shapes = Object.keys(OPENED).flatMap((o) => Object.keys(DID).flatMap((d) => Object.keys(ASKS).map((a) => [o, d, a] as const)))
describe('a question asked again while he looks at its card', () => {
  it.each(shapes)('a card %s; %s; %s', async (o, d, a) => {
    for (const [says, ask] of [['the same words', Q], ['other words', OTHER_WORDS]] as const) for (const each of [true, false]) {
      await newTask(`Mend the bed, ${says} ${each}`)
      const id = await OPENED[o]!(), its = ask === Q ? undefined : (await row(id)).askId
      let m = await DID[d]!(id)
      const read = async () => { if (each) m = settle(m, await row(id)) }
      await read()
      const asked = ASKS[a]!(id, ask, read, its)
      if (keptFrom(o, d, a, ask === Q)) { await asked.catch(() => {}); expect(asksHim(await row(id)), `${o}; ${d}; ${a}`).toBe(false); continue }
      await asked
      const t = await row(id)
      m = settle(m, t)
      const s = m.stays.get(id), drawn = drawStays([t], m)![0]!, of = `${says}, ${each ? 'each write read' : 'read in one go'}`
      expect(needs(t), of).toBe(true)
      expect({ grey: !!s?.whole, answered: !!s?.boxes.has(DECISION_BOX), asks: asksHim(drawn), ask: drawn.ask }, of).toEqual({ grey: false, answered: false, asks: true, ask })
      const sweep = pageSweep({ groups: drawnGroups(groupThreads([t] as never, Date.now())) as never, rows: [t], held: heldBy(m.stays), shown: () => true, shared: new Set<string>() }, undefined, Date.now())
      expect(sweep.count.needs, `${of}: the top counts it`).toEqual([id])
    }
  })
})
