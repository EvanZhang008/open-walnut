/**
 * A card that waits on him is merged with the card of a task's question, and the agent says the two are one decision (decision
 * "same"): he is asked once, and his one answer there answers the task's question too, as his own words where that question
 * offered other choices.
 *  - The node's own question: held on the kept card once, as that question (thread-merge-way.ts carriedDecision); his answer
 *    there is an answer to it.
 *  - Another task's question: the kept card keeps its own question, and that task's report is left to the kept card by its pointer (decision-twins.ts leftToMerged,
 *    decision_owner), told his answer there by sessions/card-answered.ts. The pointer follows the card or ends: never lost.
 *
 *   Garden  ->  Shed (Threads on, a session)  ->  Bed (its subtask, Threads on, a session)
 *
 * What's real: server, task store, threads store (files and the database), routes, the socket, the switches, the message queue.
 * Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-merge-same-decision-answer-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
/** What a slower machine has time for between the two writes of a merge across tasks: the card is moved to the other task, and not merged there yet. */
const between = vi.hoisted(() => ({ run: undefined as ((holder: string) => Promise<unknown>) | undefined }))
/** And between the two writes of its Undo: the card is back on its task, and that task's report not changed yet. */
const undoing = vi.hoisted(() => ({ run: undefined as (() => Promise<unknown>) | undefined }))
vi.mock('../../src/core/sessions/decision-twins.js', async (real) => {
  const twins = await real<typeof import('../../src/core/sessions/decision-twins.js')>()
  return { ...twins, mergeTakenBack: async (...args: Parameters<typeof twins.mergeTakenBack>) => { await undoing.run?.(); return twins.mergeTakenBack(...args) } }
})
vi.mock('../../src/core/org/threads-store.js', async (orig) => {
  const real = await orig() as typeof import('../../src/core/org/threads-store.js')
  return { ...real, mergeThread: async (...args: Parameters<typeof real.mergeThread>) => { await between.run?.(args[0]); return real.mergeThread(...args) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { recordTold } from '../helpers/session-told.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads, rewriteThreads } from '../../src/core/org/threads-store.js'
import { _resetThreadsBackendForTesting, threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { mergedQuestions } from '../../src/core/org/thread-merged-untold.js'
import { repliesOn } from '../../src/core/org/thread-return.js'
import { boxWire, pressWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

interface Node { id: string; sid: string; title: string }
interface Answer { status: number; text: string }
interface Decision { ask: string; picks: string[] }

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }
const CAGE: Decision = { ask: 'Where does the fruit cage go?', picks: ['The north corner', 'By the shed', 'Not this year'] }
const NETS: Decision = { ask: 'Which net goes over the fruit cage?', picks: ['The fine net', 'No net'] }
/** His own words in the question's box, no choice of either question. */
const WORDS = 'By the shed wall, with the fine net, once the frost is over'

let port = 0
let n = 0

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: Answer): void => expect(r.status, r.text.slice(0, 300)).toBe(200)

async function node(name: string, parent?: string): Promise<Node> {
  n += 1
  const title = `${name} ${n}`
  const made = await call('POST', '/api/tasks', { title, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  expect(made.status, made.text).toBeLessThan(300)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid, title }
}
const cardsOf = async (w: Node): Promise<OrgThread[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  went(r)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const cardOf = async (w: Node, id: string): Promise<OrgThread> => (await cardsOf(w)).find((x) => x.id === id)!
const stored = async (w: Node, id: string): Promise<OrgThread | undefined> => (await readThreads(w.id)).threads.find((x) => x.id === id)
/** The cards of `w` that ask him something now, as his page reads them. */
const asking = async (w: Node): Promise<string[]> => (await cardsOf(w)).filter((t) => !t.closed && !t.movedTo && asAsked(t as never).state === 'needs').map((t) => t.id)
/** A card of `w` that asks `d` and waits on him. */
async function cardAsks(w: Node, title: string, d: Decision): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  expect(r.status, r.text).toBe(201)
  const id = (JSON.parse(r.text) as { thread: { id: string } }).thread.id
  went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND }, w.sid))
  expect(await asking(w), `${title} asks him`).toContain(id)
  return id
}
const reportAsks = (w: Node, d: Decision): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND }, w.sid)
/** The card Walnut opened for the question of `w`'s report. */
const reportCard = (w: Node, d: Decision): Promise<OrgThread> => vi.waitFor(async () => {
  await syncUserStatuses(new Set([w.id]))
  const t = (await readThreads(w.id)).threads.find((x) => x.askThread && !x.closed && !x.movedTo)
  expect(t, 'the card of the report\'s question').toBeDefined()
  expect(t!.reportAsk?.options).toEqual(d.picks)
  return t!
}, SOON)

async function send(w: Node, message: string, extra: object = {}): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
/** His click on an option of the question that card asks him, in the box the card offers it from. */
async function picks(w: Node, id: string, words: string): Promise<void> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id))?.messages.at(-1)?.text).toBe(words), SOON)
}
let told: ReturnType<typeof recordTold>
const noteOf = (m: string): string => m.slice(0, m.indexOf('</walnut-message>') + '</walnut-message>'.length)
/** The notes Walnut sent the session of `w` that name the card `id`. */
const notesOn = async (w: Node, id: string): Promise<string[]> => (await told.told(w.sid, (m) => m.includes('<walnut-message') && noteOf(m).includes(id))).map(noteOf)
const needsHimNoMore = (w: Node): Promise<void> => vi.waitFor(async () => {
  await syncUserStatuses(new Set([w.id]))
  expect((await getTask(w.id)).user_status?.state === 'needs', `${w.title} still reads Needs you`).toBe(false)
}, SOON)
/** The task's next report asks nothing: its question, answered, is not kept as still asking. */
async function nextReportAsksNothing(w: Node): Promise<void> {
  went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', text: 'Setting the posts for the cage.' }, w.sid))
  expect((await getTask(w.id)).status_report?.ask, 'the next report keeps no question').toBeFalsy()
  await needsHimNoMore(w)
  expect(await asking(w)).toEqual([])
}
/** The task's own question, merged "the same" into its card `keep`: that card asks it, once, in the question's own words and choices. */
async function heldOnce(w: Node, keep: string, d: Decision): Promise<void> {
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id]))
    expect(await asking(w)).toEqual([keep])
    const shown = asAsked(await cardOf(w, keep) as never)
    expect({ state: shown.state, options: shown.options?.map((o: { label: string }) => o.label) }).toEqual({ state: 'needs', options: d.picks })
  }, SOON)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  told = recordTold()
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: SWITCHES }))
  await vi.waitFor(async () => expect(askThreadsNow() && eachMessageRead() && await asksOnceOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  told?.stop()
  await stopServer()
  vi.restoreAllMocks()
  _resetThreadsBackendForTesting(undefined)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The question of `w`'s report waits behind the card `card` of `holder`: none of its own asks him, that card does. */
async function behind(w: Node, holder: Node, card: string): Promise<void> {
  await vi.waitFor(async () => expect((await getTask(w.id)).status_report?.decision_owner).toMatchObject({ taskId: holder.id, thread: card }), SOON)
  await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await getTask(w.id)).user_status?.state).not.toBe('needs') }, SOON)
  expect(await asking(w)).toEqual([])
  expect(await asking(holder)).toContain(card)
}
/** The question of `w`'s report is before him exactly once: behind a card that asks him, or on a card of its own. */
async function askedOnce(w: Node): Promise<void> {
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id]))
    const r = (await getTask(w.id)).status_report, ref = r?.decision_owner
    expect(r?.ask, 'it still asks').toBeTruthy()
    // Behind a card only while that card asks him where the pointer names it; a pointer to a card gone from there is over.
    const there = !!ref?.thread && (await asking({ id: ref.taskId } as Node)).includes(ref.thread)
    const own = await asking(w)
    expect({ there, own: own.length }, JSON.stringify({ ref, own })).toEqual(there ? { there: true, own: 0 } : { there: false, own: 1 })
  }, SOON)
}
/** The question of `w`'s report asks him on its own card again, at once, as asked: no pointer is left, and the task reads Needs you. */
async function asksOnItsOwn(w: Node, d: Decision): Promise<void> {
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id]))
    const t = await getTask(w.id)
    expect({ ask: !!t.status_report?.ask, owner: t.status_report?.decision_owner, state: t.user_status?.state }).toEqual({ ask: true, owner: undefined, state: 'needs' })
    const own = await asking(w)
    expect(own).toHaveLength(1)
    expect(asAsked(await cardOf(w, own[0]!) as never).options?.map((o: { label: string }) => o.label)).toEqual(d.picks)
  }, SOON)
}
/** Shed's card asks first (so it is the older one and stays); Bed's report asks `d` on a card Walnut opens, merged into Shed's as one decision. */
async function mergedAcross(d: Decision): Promise<{ garden: Node; shed: Node; bed: Node; above: string }> {
  const garden = await node('Garden'), shed = await node('Shed', garden.id), bed = await node('Bed', shed.id)
  const above = await cardAsks(shed, 'The fruit cage', CAGE)
  went(await reportAsks(bed, d))
  const below = (await reportCard(bed, d)).id
  went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${below}`, { merge_into: above, decision: 'same', left_open: 'none' }, shed.sid))
  const k = (await stored(shed, above))!
  expect({ state: k.state, ask: k.ask, options: k.options?.map((o) => o.label) }).toEqual({ state: 'needs', ask: CAGE.ask, options: CAGE.picks })
  await behind(bed, shed, above)
  return { garden, shed, bed, above }
}

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  // Work of the store before may still hold it for a moment.
  beforeAll(() => vi.waitFor(async () => { _resetThreadsBackendForTesting(onDb); await readThreads('none'); expect(threadsDbOnNow()).toBe(onDb) }, SOON))

  it.each([['the same choices', CAGE], ['other choices', NETS]] as const)('the task below asked with %s: it waits behind the lead\'s card, and his pick there answers it once, as his words', async (_how, asked) => {
    const { shed, bed, above } = await mergedAcross(asked)
    await picks(shed, above, CAGE.picks[0]!)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(CAGE.picks[0]!)
    await nextReportAsksNothing(bed)
    await needsHimNoMore(bed)
    expect(await notesOn(bed, above)).toHaveLength(1)
  })

  it('he answers the lead\'s card in his own words: the task below is told them as they are, and asks no more', async () => {
    const { shed, bed, above } = await mergedAcross(NETS)
    await picks(shed, above, WORDS)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(WORDS)
    // Which question of its own his words are to: by its id and its words.
    expect(notes[0]).toMatch(/He replied to your question ask-\w+ "Which net goes over the fruit cage\?" on card /)
    await nextReportAsksNothing(bed)
  })

  /** Bed asks `asked` on a card it wrote itself, not by its report; Shed merges that card into its own. Bed's questions stand on Shed's card after Shed's. */
  async function ownMerged(...asked: Decision[]): Promise<{ shed: Node; bed: Node; above: string; below: string }> {
    const garden = await node('Garden'), shed = await node('Shed', garden.id), bed = await node('Bed', shed.id)
    const above = await cardAsks(shed, 'The fruit cage', CAGE), below = await cardAsks(bed, 'The nets', asked[0]!)
    for (const d of asked.slice(1)) went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${below}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND, beside: true }, bed.sid))
    went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${below}`, { merge_into: above, decision: 'same', left_open: 'none' }, shed.sid))
    return { shed, bed, above, below }
  }
  const asksThere = (w: Node, id: string, d: Decision): Promise<void> => vi.waitFor(async () => expect((asAsked(await cardOf(w, id) as never) as unknown as OrgThread).ask).toBe(d.ask), SOON)
  const quiet = (): Promise<void> => new Promise((r) => setTimeout(r, 1500))

  it.each([['a choice', NETS.picks[0]!], ['his own words', WORDS]])('the task below asked on a card it wrote itself: his answer there, %s, reaches it once, with the question it is to; his answer to the lead\'s question does not', async (_how, said) => {
    const { shed, bed, above } = await ownMerged(NETS)
    await picks(shed, above, CAGE.picks[1]!); await asksThere(shed, above, NETS); await quiet()
    expect(await notesOn(bed, above)).toEqual([])
    await picks(shed, above, said)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toMatch(/He replied to your question ask-\w+ "Which net goes over the fruit cage\?" on card /); expect(notes[0]).toContain(said)
    await quiet(); expect(await notesOn(bed, above)).toHaveLength(1)
  })
  it('the task below asked on a card it wrote itself, and the merge is taken back: it asks there again, and nothing on the lead\'s card reaches it', async () => {
    const { shed, bed, above, below } = await ownMerged(NETS)
    const change = (await cardsOf(shed)).flatMap((t) => ((t as OrgThread & { undoable?: Array<{ kind: string; at: string; thread?: string }> }).undoable ?? []).filter((u) => u.kind === 'merge').map((u) => ({ t, u })))[0]
    went(await call('POST', `/api/v1/tasks/${shed.id}/threads/${change!.t.id}/undo`, change!.u))
    await vi.waitFor(async () => expect(await asking(bed)).toEqual([below]), SOON)
    await picks(shed, above, CAGE.picks[0]!); await quiet()
    expect(await notesOn(bed, above)).toEqual([])
    expect((await getTask(bed.id)).card_follows ?? []).toEqual([])
  })
  it('the task below asked on a card it wrote itself, and is completed: his answer there wakes it no more', async () => {
    const { shed, bed, above } = await ownMerged(NETS)
    await updateTaskRaw(bed.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
    await picks(shed, above, CAGE.picks[0]!); await asksThere(shed, above, NETS); await picks(shed, above, NETS.picks[0]!); await quiet()
    expect(await notesOn(bed, above)).toEqual([])
  })
  it('the task below asked on a card it wrote itself: he picks, takes it back and picks another: it is told the one that stands', async () => {
    const { shed, bed, above } = await ownMerged(NETS)
    await picks(shed, above, CAGE.picks[0]!); await asksThere(shed, above, NETS); await picks(shed, above, NETS.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(bed, above)).toHaveLength(1), SOON)
    went(await call('DELETE', `/api/v1/sessions/${shed.sid}/queue/${(await stored(shed, above))!.messages.at(-1)!.key!}`)); await asksThere(shed, above, NETS)
    await picks(shed, above, NETS.picks[1]!)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all.at(-1)).toContain(NETS.picks[1]!); return all }, SOON)
    await quiet(); expect(await notesOn(bed, above)).toHaveLength(notes.length)
  })

  const PATH: Decision = { ask: 'Which stone goes on the path to the cage?', picks: ['Slate', 'Gravel'] }
  /** His answer as the page sends it: it names the question he had before him, and the choice when it is one. */
  const says = async (w: Node, id: string, words: string): Promise<void> => {
    const drawn = await cardOf(w, id), pick = drawn.options?.some((o) => o.label === words)
    await send(w, words, { threadId: id, ...pressWire({ ask: drawn.askId!, ...(pick ? { pick: words } : {}) }), ...(pick ? {} : boxWire(keptQuestionOf(asAsked(drawn as never))?.box)) })
    await vi.waitFor(async () => expect((await stored(w, id))?.messages.at(-1)?.text).toBe(words), SOON)
  }
  /** He answers what the card asks until it asks him nothing: each question by what `said` gives it. The questions, in the order he had them. */
  const answersAll = async (w: Node, id: string, said: (ask: string) => string): Promise<string[]> => {
    const had: string[] = []
    for (let i = 0; i < 3; i++) {
      const card = asAsked(await cardOf(w, id) as never) as unknown as OrgThread
      had.push(card.ask!); await says(w, id, said(card.ask!))
      if (i < 2) await vi.waitFor(async () => { const now = asAsked(await cardOf(w, id) as never) as unknown as OrgThread; expect(now.state).toBe('needs'); expect(had).not.toContain(now.ask) }, SOON)
    }
    return had
  }
  it.each([['choices', (a: string) => [CAGE, NETS, PATH].find((d) => d.ask === a)!.picks[0]!], ['his own words', (a: string) => `As you think best: ${a.split(' ')[1]}.`]])('the task below had two questions on its card: his answer to each, by %s, reaches it once', async (_how, said) => {
    const { shed, bed, above } = await ownMerged(NETS, PATH)
    expect((await answersAll(shed, above, said)).sort()).toEqual([CAGE, NETS, PATH].map((d) => d.ask).sort())
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(2); return all }, SOON)
    for (const d of [NETS, PATH]) expect(notes.filter((x) => x.includes(`"${d.ask}"`) && x.includes(said(d.ask))), d.ask).toHaveLength(1)
    await quiet(); expect(await notesOn(bed, above)).toHaveLength(2)
  })
  const DOOR: Decision = { ask: 'What colour is the barn door?', picks: ['Red', 'Blue'] }
  /** Bed's own card with these questions, merged into a card of Shed that asks nothing itself, or `own` of its own. */
  async function plainMerged(asks: Decision[], own?: Decision): Promise<{ shed: Node; bed: Node; above: string }> {
    const garden = await node('Garden'), shed = await node('Shed', garden.id), bed = await node('Bed', shed.id)
    const made = async (w: Node, title: string): Promise<string> => { const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid); expect(r.status, r.text.slice(0, 300)).toBe(201); return (JSON.parse(r.text) as { thread: { id: string } }).thread.id }
    const above = own ? await cardAsks(shed, 'The yard', own) : await made(shed, 'The yard'), below = await made(bed, 'The barn')
    for (const d of asks) went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${below}`, { state: 'needs', ask: d.ask, reply: `About it: ${d.ask}`, options: d.picks.map((label) => ({ label })), ...KIND }, bed.sid))
    went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${below}`, { merge_into: above, ...(own ? { decision: 'same' } : {}), left_open: 'none' }, shed.sid))
    return { shed, bed, above }
  }
  const HOW = { press: (d: Decision) => d.picks[0]!, box: (d: Decision) => d.picks[0]!, typed: (d: Decision) => `As before, about ${d.ask.split(' ')[1]}.` }
  type Way = keyof typeof HOW
  /** A button of a question the card only keeps open sends the message that asked it and that question's name there (kept-question.ts), a button of the one it asks its id. */
  const boxOf = (t: OrgThread, id: string): ReturnType<typeof boxWire> => { const r = repliesOn(t).find((x) => x.kind === 'ask' && x.askId === id)!, re = t.messages.find((m) => m.replies?.some((x) => x.askId === id))?.id ?? 'opener'; return boxWire({ re, at: r.at, replies: [r.name] }) }
  const WAYS = (n: number, of: Way[] = ['press', 'box', 'typed']): Way[][] => (n ? WAYS(n - 1, of).flatMap((w) => of.map((x) => [...w, x])) : [[]])
  const orders = (ds: readonly Decision[]): Decision[][] => (ds.length < 2 ? [[...ds]] : ds.flatMap((d, i) => orders([...ds.slice(0, i), ...ds.slice(i + 1)]).map((rest) => [d, ...rest])))
  const name = (d: Decision): string => (d === DOOR ? 'door' : d === PATH ? 'path' : d === CAGE ? 'the lead\'s own' : 'net')
  const saidTold = async (shed: Node, bed: Node, above: string) => { const rows = (await readThreads(shed.id)).threads; return mergedQuestions(rows.find((t) => t.id === above)!, shed.id, rows, new Map([[bed.id, await getTask(bed.id)]])) }
  /** He answers each question of the merged card by its own buttons or its own field, in this order; each one of Bed's reaches Bed once. */
  const answersEach = async (asks: Decision[], own: Decision | undefined, order: Decision[], ways: Way[], reply: boolean): Promise<void> => {
    const { shed, bed, above } = await plainMerged(asks, own), did: string[] = []; let k = 0
    for (const d of order) {
      const on = await vi.waitFor(async () => { const all = waitingOnCard((await stored(shed, above))!); expect(all.map((w) => w.ask).sort(), 'every question not answered yet waits').toEqual(order.filter((x) => !did.includes(x.ask)).map((x) => x.ask).sort()); return all.find((w) => w.ask === d.ask)! }, SOON)
      const way = d === own ? 'press' as const : ways[k++]!, words = HOW[way](d)
      did.push(d.ask); await send(shed, words, { threadId: above, ...(way === 'box' ? boxOf((await stored(shed, above))!, on.id!) : pressWire({ ask: on.id!, ...(way === 'press' ? { pick: words } : {}) })) })
      await vi.waitFor(async () => expect((await stored(shed, above))?.messages.at(-1)?.text).toBe(words), SOON)
      if (d !== own) await vi.waitFor(async () => expect((await notesOn(bed, above)).filter((x) => x.includes(`"${d.ask}"`) && x.includes(words)), `${name(d)} by ${way}, after ${did.slice(0, -1).join(' | ')}: ${JSON.stringify([(await getTask(bed.id)).card_follows, (await getTask(bed.id)).pick_follows])}`).toHaveLength(1), { timeout: 5_000, interval: 50 })
      if (reply) went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { reply: `Good, ${did.length}.` }, shed.sid))
    }
    await new Promise((r) => setTimeout(r, 200)); expect(await notesOn(bed, above)).toHaveLength(asks.length)
    expect((await saidTold(shed, bed, above)).map((q) => q.told), 'the count says of each that it was told').toEqual(asks.map(() => 'yes'))
  }
  it('the lead\'s card moves to another task before he answers: his answer there reaches the task below once, and a move onto that task itself needs no note', async () => {
    const { shed, bed, above } = await ownMerged(NETS), third = await node('Third')
    went(await call('POST', `/api/v1/tasks/${shed.id}/threads/${above}/move`, { to: third.id, why: 'The cage is theirs.' }))
    await vi.waitFor(async () => expect((await getTask(bed.id)).card_follows).toMatchObject([{ node: third.id }]), SOON)
    await picks(third, above, CAGE.picks[0]!); await asksThere(third, above, NETS); await quiet()
    expect(await notesOn(bed, above)).toEqual([])
    await picks(third, above, NETS.picks[1]!)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(NETS.picks[1]!); await quiet(); expect(await notesOn(bed, above)).toHaveLength(1)
    const own = await ownMerged(NETS)
    went(await call('POST', `/api/v1/tasks/${own.shed.id}/threads/${own.above}/move`, { to: own.bed.id, why: 'The cage is theirs.' }))
    await vi.waitFor(async () => expect((await getTask(own.bed.id)).card_follows ?? []).toEqual([]), SOON)
  })
  it('the count of such questions whose task was never told: only one he answered with nothing following it, a task kept local\'s as any other, and it writes nothing', async () => {
    const { countClosedUnread } = await import('../../src/core/org/thread-closed-unread.js')
    const count = async () => { const { merged } = await countClosedUnread(); return { merged } }
    const was = await count()
    /** As a merge left it before the task followed its question there. */
    const older = async () => { const m = await ownMerged(NETS); await updateTaskRaw(m.bed.id, { card_follows: [] } as never, { source: 'test' }); return m }
    const both = async ({ shed, above }: { shed: Node; above: string }) => { await picks(shed, above, CAGE.picks[0]!); await asksThere(shed, above, NETS); await picks(shed, above, NETS.picks[0]!) }
    const told = await ownMerged(NETS), lost = await older(), waits = await older(), local = await older()
    await updateTaskRaw(local.bed.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: new Date().toISOString() } } as never, { source: 'test' })
    await both(told); await both(lost); await both(local); await picks(waits.shed, waits.above, CAGE.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(told.bed, told.above)).toHaveLength(1), SOON); await quiet()
    const before = JSON.stringify(await cardsOf(lost.shed)), is = await count()
    expect(is.merged).toEqual({ ...was.merged, brought: was.merged.brought + 4, answered: was.merged.answered + 3, told: was.merged.told + 1, no_record: { ...was.merged.no_record, last_7_days: was.merged.no_record.last_7_days + 2 } })
    expect(await notesOn(lost.bed, lost.above)).toEqual([])
    expect(JSON.stringify(await cardsOf(lost.shed))).toBe(before)
  })

  it.each([['box', 'box'], ['box', 'press'], ['press', 'box'], ['press', 'press']] as const)('he picks by %s and another by %s before the task below can be told of any: it is told once, with the pick that stands', async (...ways) => {
    const { shed, bed, above } = await plainMerged([DOOR, PATH], CAGE), id = waitingOnCard((await stored(shed, above))!).find((w) => w.ask === DOOR.ask)!.id!
    await updateTaskRaw(shed.id, { team_stop: { at: new Date().toISOString(), members: [{ id: bed.id }] } } as never, { source: 'test' })
    for (const [i, way] of ways.entries()) {
      await send(shed, DOOR.picks[i]!, { threadId: above, ...(way === 'box' ? boxOf((await stored(shed, above))!, id) : pressWire({ ask: id, pick: DOOR.picks[i]! })) })
      await vi.waitFor(async () => expect((await stored(shed, above))?.messages.at(-1)?.text).toBe(DOOR.picks[i]), SOON)
    }
    await quiet(); expect(await notesOn(bed, above)).toEqual([])
    await updateTaskRaw(shed.id, { team_stop: null } as never, { source: 'test' }); await runCardAnswers()
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(`"${DOOR.ask}"`); expect(notes[0]).toContain(`His pick there is "${DOOR.picks[1]}" now.`)
    await runCardAnswers(); await quiet(); expect(await notesOn(bed, above)).toHaveLength(1)
    expect((await saidTold(shed, bed, above)).map((q) => q.told)).toContain('yes')
  })
  it.each(['box', 'typed'] as const)('an answer (%s) its task was not told is listed by ids and times, and told once when the call is made by hand', async (way) => {
    const { shed, bed, above } = await plainMerged([DOOR, PATH], CAGE), held = async (d: Decision) => waitingOnCard((await stored(shed, above))!).find((w) => w.ask === d.ask)!.id!
    type Listed = { merged_untold: Array<Record<string, unknown>> }
    const listed = async () => { const r = await call('GET', '/api/v1/thread-closed-unread'); went(r); return (JSON.parse(r.text) as Listed).merged_untold.filter((x) => x.asked_by === bed.id) }
    const tell = (question: string) => call('POST', '/api/v1/thread-closed-unread/tell', { question })
    const door = await held(DOOR), path = await held(PATH)
    await send(shed, DOOR.picks[0]!, { threadId: above, ...boxOf((await stored(shed, above))!, door) })
    await vi.waitFor(async () => expect(await notesOn(bed, above)).toHaveLength(1), SOON)
    expect((await tell(path)).status, 'not answered yet').toBe(409)
    // As a card left it whose end took the follow off with the answer unsaid.
    const follows = (await getTask(bed.id)).card_follows
    await updateTaskRaw(bed.id, (cur) => ({ card_follows: (cur.card_follows ?? []).filter((f) => f.decision !== path) }), { source: 'test' })
    await send(shed, HOW[way](PATH), { threadId: above, ...(way === 'box' ? boxOf((await stored(shed, above))!, path) : pressWire({ ask: path })) })
    await vi.waitFor(async () => expect((await listed()).map((x) => x.question)).toEqual([path]), SOON)
    // A choice an older Walnut stored does not say its question, and its follow may still stand: the clock's pass never sends it by itself.
    if (way === 'box') {
      await rewriteThreads(shed.id, (kept) => { const f = kept as { threads: OrgThread[] }; return { file: { ...f, threads: f.threads.map((t) => (t.id === above ? { ...t, messages: t.messages.map(({ boxAsk: _said, ...m }) => m) } : t)) }, ids: new Set([above]) } })
      await updateTaskRaw(bed.id, { card_follows: follows }, { source: 'test' })
      await runCardAnswers()
    }
    await quiet(); expect(await notesOn(bed, above)).toHaveLength(1)
    const [one] = await listed()
    expect(one).toEqual({ record: way === 'box' ? 'not_told' : 'no_record', asked_by: bed.id, question: path, card: above, card_of: shed.id, merged_at: expect.any(String), answered_at: expect.any(String), how: way === 'box' ? 'choice' : 'words', still_waits: true, task_done: false, wrote_later: false })
    expect((await tell('ask-nosuch1')).status).toBe(404); expect((await tell('')).status).toBe(400)
    went(await tell(path))
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(2); return all }, SOON)
    expect(notes[1]).toContain(`He wrote it at ${String(one!.answered_at)}`); expect(notes[1]).toContain(`"${PATH.ask}"`); expect(notes[1]).toContain(HOW[way](PATH))
    expect([(await tell(path)).status, (await tell(door)).status], 'told once').toEqual([409, 409])
    expect(await listed()).toEqual([]); await quiet(); expect(await notesOn(bed, above)).toHaveLength(2)
  })

  it.each(['at once', 'with a look at the lead\'s task between its two writes'])('the merge, made %s, is taken back: the task below asks its own question again at once, and his pick on the lead\'s card leaves it alone', async (made) => {
    let looked = 0
    if (made !== 'at once') between.run = async (holder) => { looked += 1; await syncUserStatuses(new Set([holder])) }
    const { shed, bed, above } = await mergedAcross(NETS).finally(() => { between.run = undefined })
    expect(looked > 0).toBe(made !== 'at once')
    const change = (await cardsOf(shed)).flatMap((t) => ((t as OrgThread & { undoable?: Array<{ kind: string; at: string; thread?: string }> }).undoable ?? []).filter((u) => u.kind === 'merge').map((u) => ({ t, u })))[0]
    expect(change, 'the merge can be taken back').toBeDefined()
    // A slower machine looks at the task below as its card is back and its report still leaves the question to the lead's card.
    if (made !== 'at once') undoing.run = async () => { await syncUserStatuses(new Set([bed.id])); await quiet() }
    went(await call('POST', `/api/v1/tasks/${shed.id}/threads/${change!.t.id}/undo`, change!.u).finally(() => { undoing.run = undefined }))
    await asksOnItsOwn(bed, NETS); await quiet()
    expect((await readThreads(bed.id)).threads.filter((t) => !t.closed && !t.movedTo).map((t) => [t.id, t.title]), 'on the card it had, and no other').toEqual([[change!.u.thread, NETS.ask]])
    // The merge is undone, so the two questions are apart: a pick on the lead's card answers only that card.
    await picks(shed, above, CAGE.picks[0]!)
    await vi.waitFor(async () => expect(await asking(shed)).not.toContain(above), SOON)
    await asksOnItsOwn(bed, NETS)
    expect(await notesOn(bed, above)).toEqual([])
  })

  it('the lead\'s card moves to the task above: the task below\'s question is before him once', async () => {
    const { garden, shed, bed, above } = await mergedAcross(NETS)
    went(await call('POST', `/api/v1/tasks/${shed.id}/threads/${above}/move`, { to: garden.id, why: 'The garden decides where the cage goes.' }, shed.sid))
    await askedOnce(bed)
  })

  it('the task\'s own question: it shows once, as that question, and his pick there answers it', async () => {
    const bed = await node('Bed')
    const card = await cardAsks(bed, 'The fruit cage', CAGE)
    went(await reportAsks(bed, NETS))
    const placed = (await reportCard(bed, NETS)).id
    went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${placed}`, { merge_into: card, decision: 'same', left_open: 'none' }, bed.sid))
    await heldOnce(bed, card, NETS)
    // As on the report's own card, his answer there is the task's to read: its next report asks nothing of it, and it is over.
    await picks(bed, card, NETS.picks[0]!)
    await nextReportAsksNothing(bed)
  })

  it('the task\'s own question, answered on the kept card in his own words: it asks no more', async () => {
    const bed = await node('Bed')
    const card = await cardAsks(bed, 'The fruit cage', CAGE)
    went(await reportAsks(bed, NETS))
    const placed = (await reportCard(bed, NETS)).id
    went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${placed}`, { merge_into: card, decision: 'same', left_open: 'none' }, bed.sid))
    await heldOnce(bed, card, NETS)
    // His words, no pick: as on the report's own card, the question gives way once the task reads them (its next report asks
    // nothing of it), and is not kept as asking (open-ask-kept.ts, his reply on the card that holds it).
    await picks(bed, card, WORDS)
    await nextReportAsksNothing(bed)
  })

  const TWO = [DOOR, PATH], THREE = [DOOR, PATH, NETS]
  // Every order of the two with the lead's own question, each answered each way; the lead writes between them in every second case.
  it.each(orders([CAGE, ...TWO]).flatMap((order, i) => WAYS(2).map((ways, k) => [order.map(name).join(', '), ways.join(', '), (i + k) % 2 ? 'the lead writes in between' : 'nobody writes in between', order, ways, !!((i + k) % 2)] as const)))('two questions of the task below, he answers %s; its own by %s; %s: each answer reaches it once', (_o, _w, _r, order, ways, reply) => answersEach(TWO, CAGE, order, ways, reply))
  it.each(orders(THREE).flatMap((its, i) => WAYS(3, ['box', 'typed']).filter((_w, k) => k % 3 === i % 3).map((ways) => { const order = i % 2 ? [CAGE, ...its] : [...its, CAGE]; return [order.map(name).join(', '), ways.join(', '), order, ways] as const })))('three questions of the task below, he answers %s; its own by %s: each answer reaches it once', (_o, _w, order, ways) => answersEach(THREE, CAGE, order, ways, false))
})
