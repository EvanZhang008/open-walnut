/**
 * A task asks one question in its report, then another in its next report, with choices of its own and no id named. The two are two
 * questions, whatever words they share: his press, or his words, on the second is stored on the second, and the first keeps what it had.
 * (Both begin with "which": with the id of the first, a choice on the second would be stored as the answer to the first.)
 *
 * What's real: server, task store, threads store on both backends, the report's route, the socket he sends over, the status sync.
 * Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-press-stored-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { askNowOnThread } from '../../src/core/org/thread-report-ask.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

type Any = any
interface Node { id: string; sid: string }
interface Question { ask: string; picks: string[]; more: string }
const TREE: Question = { ask: 'Which tree is best beside a gate?', picks: ['Apple', 'Pear'], more: 'The apple fruits sooner.' }
const TIN: Question = { ask: 'Which paint is best for a fence?', picks: ['The green tin', 'The white tin'], more: 'The green one is nearly dry.' }
const TYPED = 'Neither for now, I look in the shed first.'
const SOON = { timeout: 15_000, interval: 100 }

let port = 0, n = 0
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Any> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.status, text.slice(0, 600)).toBeLessThan(300)
  return JSON.parse(text)
}
/** A task whose session reports, with a thread of his on it, or none. */
async function gardenOf(his: boolean): Promise<Node> {
  n += 1
  const { id } = (await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })).task, w: Node = { id, sid: `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd` }
  await createSessionRecord(w.sid, id, '', WALNUT_HOME); await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: w.sid, threads_on: true } as never, { source: 'test' })
  if (his) await call('POST', `/api/v1/tasks/${id}/threads/open`, { title: 'The garden', text: 'The garden came up this morning.', reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  return w
}
const settled = async (w: Node) => { for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync() } }
const report = async (w: Node, q: Question, askId?: string) => {
  const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: q.ask, ask_more: q.more, ask_kind: 'single', ask_options: q.picks, user_kind: 'user_own', user_kind_why: 'He works in the garden himself', ...(askId ? { ask_id: askId } : {}) }, w.sid)
  await settled(w)
  return r
}
/** A turn of the task ends on a card line that asks `q`, `words` above it. `began`: when the turn did. */
const line = async (w: Node, card: string, q: Question, words: string, more: string, began = new Date().toISOString()) => {
  await new Promise((r) => setTimeout(r, 20)); const endedAt = new Date().toISOString()
  const text = `${words}\n\n<walnut-card thread="${card}" needs="you" ask="${q.ask}" options="${q.picks.join('; ')}" kind="user_own" why="The hedge is his own" latest="Hedge"${more}/>`
  const told = await applyReplyCards({ task: await getTask(w.id), sessionId: w.sid, reply: text, replies: [text], endedAt, prevEndedAt: began, turn: { after: began, upTo: endedAt } } as never)
  await settled(w)
  return told
}
const stored = async (w: Node): Promise<Any[]> => (await readThreads(w.id)).threads as Any[]
/** Every stored message that asks: its question, his choice on it, whether he acted on it, the choices it offers. */
const asked = async (w: Node) => (await stored(w)).flatMap((t) => [t.opener, ...t.messages]).flatMap((m: Any) => m?.replies ?? []).filter((r: Any) => r.kind === 'ask')
  .map((r: Any) => ({ ask: r.ask, id: r.askId, pick: r.acted?.pick?.label, acted: !!r.acted, options: r.options }))
/** The questions that wait for him on his cards, as his page is served them: each card's own and those left open beside it. */
const waiting = async (w: Node): Promise<Array<[string, string]>> => ((await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)).threads as Any[]).filter((t) => !t.closed)
  .flatMap((t) => [...(t.heldAsk ? [[t.heldAsk.id, t.heldAsk.more]] : []), ...[t.opener, ...t.messages].flatMap((m: Any) => m?.replies ?? []).filter((r: Any) => r.kind === 'ask' && !r.acted && r.askId !== t.heldAsk?.id).map((r: Any) => [r.askId, r.text])] as Array<[string, string]>)
/** The card that asks him `q` now, as his page is served it. */
const cardOf = (w: Node, q: Question): Promise<Any> => vi.waitFor(async () => {
  const t = (await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)).threads.find((x: Any) => x.ask === q.ask && x.state === 'needs' && !x.closed)
  expect(t, `a card asks: ${q.ask}`).toBeDefined()
  return t
}, SOON)
/** His answer on that card, over the page's socket: its question by its id, and the option he pressed. */
async function answers(w: Node, card: Any, words: string): Promise<void> {
  const pick = card.options.some((o: Any) => o.label === words)
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const got = await new Promise<Any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message: words, threadId: card.id, ...pressWire({ ask: card.askId, ...(pick ? { pick: words } : {}) }) } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) } })
    })
    expect(got.ok, got.error).toBe(true)
  } finally { ws.close() }
  await vi.waitFor(async () => expect((await stored(w)).find((t) => t.id === card.id).messages.at(-1)?.text).toBe(words), SOON)
  await settled(w)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the database', true], ['files', false]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })

  it.each((['on his thread', 'on a card Walnut opened'] as const).flatMap((where) => (['open', 'answered'] as const).flatMap((was) => (['presses', 'types'] as const).map((how) => [where, was, how] as const))))('%s, the first %s: he %s on the second, and that is stored on the second', async (where, was, how) => {
    const w = await gardenOf(where === 'on his thread'), { id } = w
    await report(w, TREE); const one = (await getTask(id)).status_report!.ask_id
    if (was === 'answered') {
      const card = await cardOf(w, TREE)
      await answers(w, card, 'Apple')
      await call('PATCH', `/api/v1/tasks/${id}/threads/${card.id}`, { state: 'answered', reply: 'An apple tree it is.' }, w.sid); await settled(w)
    }
    await report(w, TIN); const two = (await getTask(id)).status_report!.ask_id
    expect(two, 'two questions, two ids').not.toBe(one)
    await answers(w, await cardOf(w, TIN), how === 'presses' ? 'The green tin' : TYPED)

    const got = await asked(w), tin = got.filter((r) => r.ask === TIN.ask)
    expect(tin).toEqual([{ ask: TIN.ask, id: two, pick: how === 'presses' ? 'The green tin' : undefined, acted: true, options: TIN.picks }])
    // The first keeps his answer to it, or has none.
    expect(got.filter((r) => r.ask === TREE.ask && r.pick).map((r) => [r.id, r.pick, r.options])).toEqual(was === 'answered' ? [[one, 'Apple', TREE.picks]] : [])
  })

  // The report asks one; a later turn puts another on a card, in the very same words, and says it is new.
  it.each((['a thread_update', 'a card line'] as const).flatMap((door) => (['another card', 'the card that shows it'] as const).map((on) => [door, on] as const)))('%s puts a new question in the words of the report\'s, on %s: both wait, each under its id, and his press on one leaves the other', async (door, on) => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id!
    const shown = (await stored(w)).find((t) => t.reportAsk?.id === shed)!.id
    const card = on === 'another card' ? (await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The hedge', text: 'The hedge is high.', reply: 'It is measured.', from: 'task', state: 'answered' }, w.sid)).thread.id : shown
    await new Promise((r) => setTimeout(r, 20)); const began = new Date().toISOString(); await updateSessionRecord(w.sid, { turnEnds: { last: began } } as never); await new Promise((r) => setTimeout(r, 20))
    // The status passes of a live server run all along: one between the write of the card and that of the report joined the two by their words.
    let over = false; const passes = (async () => { while (!over) { await askNowOnThread(w.id); await new Promise((r) => setTimeout(r, 0)) } })()
    try {
      if (door === 'a thread_update') await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: HEDGE.ask, options: HEDGE.picks, reply: HEDGE.more, decision: 'new', user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }, w.sid)
      else await line(w, card, HEDGE, HEDGE.more, ' decision="new"', began)
    } finally { over = true; await passes }
    await settled(w)
    const hedge = (await stored(w)).find((t) => t.id === card)!.askId
    expect(hedge).toMatch(/^ask-/); expect(hedge).not.toBe(shed)
    const both = async () => { const r = (await getTask(w.id)).status_report!; return [[...(await asked(w)).filter((x) => !x.acted), ...(r.state === 'needs' && r.ask ? [{ id: r.ask_id }] : [])].some((x) => x.id === shed) ? shed : undefined, (await asked(w)).filter((x) => !x.acted && x.id === hedge).length] }
    expect(await both()).toEqual([shed, 1])
    // His page draws what the cards hold: left to the report alone, the first would be on none once the card asks the other.
    const shedWaits = async () => (await waiting(w)).filter(([id]) => id === shed); expect(await shedWaits()).toEqual([[shed, SHED.more]])
    // Its next report says its own question again, with no id: still that one.
    await report(w, SHED); expect(await both()).toEqual([shed, 1]); expect(await shedWaits()).toEqual([[shed, SHED.more]])
    // A later line that asks it with other words, however it says so: the card's own question has them, and the report's is as it was.
    for (const [i, more] of ['', ' covers="yes"', ' decision="same"'].entries()) {
      const words = `I cut the hedge on day ${i + 1}.`
      await line(w, card, HEDGE, words, more)
      expect((await stored(w)).find((t) => t.id === card), more || 'nothing said').toMatchObject({ askId: hedge, reply: words }); expect(await both(), more || 'nothing said').toEqual([shed, 1])
      expect(await shedWaits(), more || 'nothing said').toEqual([[shed, SHED.more]])
    }
    const t = (await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)).threads.find((x: Any) => x.id === card)
    await answers(w, { ...t, askId: hedge, options: HEDGE.picks.map((label) => ({ label })) }, 'No')
    expect(await both()).toEqual([shed, 0]); expect(await shedWaits()).toEqual([[shed, SHED.more]])
    // And it is his to answer where it waits, by its own id.
    const asks = ((await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)).threads as Any[]).find((x) => x.heldAsk?.id === shed || x.messages.concat(x.opener ?? []).some((m: Any) => m.replies?.some((r: Any) => r.askId === shed)))
    await answers(w, { ...asks, askId: shed, options: SHED.picks.map((label) => ({ label })) }, 'Yes')
    expect([await both(), await waiting(w)]).toEqual([[undefined, 0], []])
    expect((await asked(w)).filter((r) => r.pick).map((r) => [r.id, r.pick]).sort()).toEqual([[shed, 'Yes'], [hedge, 'No']].sort())
  })

  // Out of needs the card shows no choices, and in the same words nothing but its id says which of the two is its own.
  it.each((['a thread_update', 'a card line', 'a card line with "same"'] as const).flatMap((door) => (['the agent only replies there', 'he picks on the report\'s', 'the agent only replies there, and he picks on the report\'s'] as const).map((first) => [door, first] as const)))('both wait on one card, %s says the card\'s own again with no id of it, after %s: the words are that one\'s, and so is his press', async (door, first) => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }, AGAIN = 'I cut the hedge on Monday.'
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id!, card = (await stored(w)).find((t) => t.reportAsk?.id === shed)!.id
    const turn = async () => { await new Promise((r) => setTimeout(r, 20)); const at = new Date().toISOString(); await updateSessionRecord(w.sid, { turnEnds: { last: at } } as never); await new Promise((r) => setTimeout(r, 20)); return at }
    const press = (id: string, pick: string) => answers(w, { id: card, askId: id, options: SHED.picks.map((label) => ({ label })) }, pick)
    await line(w, card, HEDGE, HEDGE.more, ' decision="new"', await turn()); const hedge = (await stored(w)).find((t) => t.id === card)!.askId!
    expect(new Map(await waiting(w))).toEqual(new Map([[shed, SHED.more], [hedge, HEDGE.more]]))
    const picked = first.endsWith('the report\'s'), left: Array<[string, string]> = picked ? [] : [[shed, SHED.more]]
    if (first.startsWith('the agent')) { await turn(); await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'answered', reply: 'The ladder is here.' }, w.sid); await settled(w) }
    if (picked) await press(shed, 'Yes')
    expect(new Map(await waiting(w))).toEqual(new Map([...left, [hedge, HEDGE.more]]))
    const began = await turn()
    if (door !== 'a thread_update') await line(w, card, HEDGE, AGAIN, door === 'a card line' ? '' : ' decision="same"', began)
    else { await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: HEDGE.ask, options: HEDGE.picks, reply: AGAIN, user_kind: 'user_own', user_kind_why: 'The hedge is his own' }, w.sid); await settled(w) }
    expect(new Map(await waiting(w))).toEqual(new Map([...left, [hedge, AGAIN]])); expect(await waiting(w)).toHaveLength(left.length + 1)
    await press(hedge, 'No')
    expect(await waiting(w)).toEqual(left); expect(new Map((await asked(w)).filter((r) => r.pick).map((r) => [r.id, r.pick]))).toEqual(new Map([...(picked ? [[shed, 'Yes'] as const] : []), [hedge, 'No'] as const]))
  })

  it.each([['said to be new', { decision: 'new' }], ['with no mark', {}]] as const)('two in the same words on one card, the agent replied there and he picks on the report\'s: the very write of that one, %s, is refused with his pick, and the other waits', async (_mark, more) => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id!, card = (await stored(w)).find((t) => t.reportAsk?.id === shed)!.id
    await line(w, card, HEDGE, HEDGE.more, ' decision="new"'); const hedge = (await stored(w)).find((t) => t.id === card)!.askId!
    await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'answered', reply: 'The ladder is here.' }, w.sid); await settled(w)
    await answers(w, { id: card, askId: shed, options: SHED.picks.map((label) => ({ label })) }, 'Yes')
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${w.id}/threads/${card}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': w.sid }, body: JSON.stringify({ state: 'needs', ask: SHED.ask, options: SHED.picks, reply: SHED.more, user_kind: 'user_own', user_kind_why: 'He works in the garden himself', ...more }) })
    expect(res.status).toBe(409); expect(await res.text()).toContain('He picked \\"Yes\\" on this very question'); await settled(w)
    expect(await waiting(w)).toEqual([[hedge, HEDGE.more]])
  })

  it.each(['a thread_update', 'a card line'] as const)('two wait in the same words beside the card\'s own in others, and %s says those words with no id: nothing says which of the two, so both stand as they were and it is a question of its own', async (door) => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }, AGAIN = 'I cut the hedge on Monday.'
    await report(w, SHED); const card = (await stored(w)).find((t) => t.reportAsk)!.id
    await line(w, card, HEDGE, HEDGE.more, ' decision="new"'); await line(w, card, TREE, TREE.more, ' decision="new"')
    const before = await waiting(w); expect(before.map(([, words]) => words).sort()).toEqual([HEDGE.more, SHED.more, TREE.more].sort())
    if (door === 'a card line') await line(w, card, HEDGE, AGAIN, '')
    else { await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: HEDGE.ask, options: HEDGE.picks, reply: AGAIN, user_kind: 'user_own', user_kind_why: 'The hedge is his own' }, w.sid); await settled(w) }
    const after = await waiting(w), ids = new Set(before.map(([id]) => id)); expect(after).toHaveLength(4)
    expect(after.filter(([id]) => ids.has(id)).sort()).toEqual([...before].sort()); expect(after.filter(([id]) => !ids.has(id)).map(([, words]) => words)).toEqual([AGAIN])
    // The card asks the other one again, and the very same write comes once more: that one, never one more.
    await line(w, card, TREE, 'The pear keeps longer.', '')
    if (door === 'a card line') await line(w, card, HEDGE, AGAIN, '')
    else { await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: HEDGE.ask, options: HEDGE.picks, reply: AGAIN, user_kind: 'user_own', user_kind_why: 'The hedge is his own' }, w.sid); await settled(w) }
    expect((await waiting(w)).map(([id]) => id).sort()).toEqual(after.map(([id]) => id).sort())
  })

  it('a card asks, and two reports later the task puts the same words as a new question: each waits on a card, with what was said of it', async () => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    await line(w, (await stored(w))[0].id, HEDGE, HEDGE.more, ' decision="new"')
    await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', does: 'Measuring the shed.' }, w.sid); await settled(w); await new Promise((r) => setTimeout(r, 20))
    await report(w, SHED, 'new')
    const all = await waiting(w); expect(all.map(([, words]) => words).sort()).toEqual([HEDGE.more, SHED.more]); expect(new Set(all.map(([id]) => id)).size).toBe(2)
  })

  // One turn's two doors in the very same words are one question, said new or not: its writer hears it, or takes one answer for two.
  it.each(['a thread_update', 'a card line', 'the report'] as const)('one turn puts the same words twice, the second by %s and said to be new: one question, and the answer of the write says so', async (door) => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    const began = new Date().toISOString(), card = (await stored(w))[0].id, KIND = { user_kind: 'user_own', user_kind_why: 'The hedge is his own' }; await updateSessionRecord(w.sid, { turnEnds: { last: began } } as never); await new Promise((r) => setTimeout(r, 20))
    const update = (q: Question, more: object = {}) => call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: q.ask, options: q.picks, reply: q.more, ...KIND, ...more }, w.sid)
    if (door === 'the report') await update(SHED); else await report(w, SHED)
    // A status pass between the steps of the write takes the question first: the words come all the same.
    let over = false; const passes = (async () => { while (!over) { await askNowOnThread(w.id); await new Promise((r) => setTimeout(r, 0)) } })()
    let said: Any
    try { said = door === 'the report' ? await report(w, HEDGE, 'new') : door === 'a card line' ? await line(w, card, HEDGE, HEDGE.more, ' decision="new"', began) : await update(HEDGE, { decision: 'new' }) } finally { over = true; await passes }
    await settled(w)
    const waits = (await asked(w)).filter((r) => !r.acted), r = (await getTask(w.id)).status_report!
    expect([waits.length, r.state === 'needs' && !!r.ask], 'one waits').toEqual([1, false])
    expect(JSON.stringify(said)).toContain(`Counted as the same question as ${waits[0]!.id}, asked already; another matter needs other words.`)
    // Explained twice, as two: the one that waits says both, each once.
    const says = async () => { const t = (await stored(w)).find((x) => x.id === card), on = (await waiting(w)).find(([x]) => x === waits[0]!.id)!; return [t.reply, on[1]].map((x: string) => [HEDGE.more, SHED.more].map((words) => x.split(words!).length - 1)) }
    expect(await says()).toEqual([[1, 1], [1, 1]])
    // A report that asks it once more in other words adds none: the card's words are its writer's from there on.
    await report(w, { ...SHED, more: 'The paint is dry by noon.' }); expect(await says()).toEqual([[1, 1], [1, 1]]); expect(JSON.stringify(await stored(w))).not.toContain('dry by noon')
    // The card's own, by the very same write again.
    if (door === 'a thread_update') expect((await update(HEDGE, { decision: 'new' })).card_note).toContain(`Counted as the same question as ${waits[0]!.id},`)
  })

  // The report asks nothing of its own once a card took its question, and remembers it in the same words.
  it.each(['a thread_update', 'a card line'] as const)('a card took the report\'s question, and a later turn puts the same words there as a new one by %s: both wait, each under its id', async (door) => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id, card = (await stored(w)).find((t) => t.reportAsk?.id === shed)!.id
    await line(w, card, SHED, SHED.more, '')
    expect((await stored(w)).find((t) => t.id === card)).toMatchObject({ state: 'needs', askId: shed })
    await new Promise((r) => setTimeout(r, 20)); const began = new Date().toISOString(); await updateSessionRecord(w.sid, { turnEnds: { last: began } } as never)
    if (door === 'a card line') await line(w, card, HEDGE, HEDGE.more, ' decision="new"', began)
    else { await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: HEDGE.ask, options: HEDGE.picks, reply: HEDGE.more, decision: 'new', user_kind: 'user_own', user_kind_why: 'The hedge is his own' }, w.sid); await settled(w) }
    const waits = (await asked(w)).filter((r) => !r.acted).map((r) => r.id)
    expect([waits.length, new Set(waits).size, waits.includes(shed)]).toEqual([2, 2, true])
  })

  it('nothing says when the turn began: the report\'s question and the one a card calls new both wait, and no answer says they are one', async () => {
    const w = await gardenOf(true), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id, card = (await stored(w))[0].id
    const said = await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: SHED.ask, options: SHED.picks, reply: 'I cut the hedge.', decision: 'new', user_kind: 'user_own', user_kind_why: 'The hedge is his own' }, w.sid)
    await settled(w)
    expect(said.card_note ?? '').not.toContain('Counted as')
    expect(await waiting(w)).toContainEqual([shed, SHED.more]); expect(await waiting(w)).toHaveLength(2)
    const own = (await stored(w)).find((t) => t.id === card)!.askId; expect(own).toMatch(/^ask-/); expect(own).not.toBe(shed)
  })

  it.each(['on his thread', 'on a card Walnut opened'] as const)('%s: the very same words said to be a new question are one, with an id of its own, and his press is stored on that', async (where) => {
    const w = await gardenOf(where === 'on his thread'), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id
    await report(w, SHED); expect((await getTask(w.id)).status_report!.ask_id, 'said again with no id: that question').toBe(shed)
    await report(w, HEDGE, 'new'); const hedge = (await getTask(w.id)).status_report!.ask_id
    expect(hedge).toMatch(/^ask-/); expect(hedge).not.toBe(shed)
    const card = await cardOf(w, HEDGE); expect(card.askId).toBe(hedge)
    await answers(w, card, 'No')
    expect((await asked(w)).filter((r) => r.pick).map((r) => [r.id, r.pick])).toEqual([[hedge, 'No']])
  })
})
