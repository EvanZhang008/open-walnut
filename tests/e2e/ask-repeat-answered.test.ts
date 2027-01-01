/**
 * A decision he answered, asked again by another task (src/core/ask-repeat.ts, experiment
 * asks_once_across_org).
 *
 *   Orchard lead (a top-level task) -> Pump task (its card asks the decision; he presses "Wait for the timer" from the lead's view)
 *   Allotment lead (another top-level task) -> tasks that ask the same decision through a report or a card
 *
 * Held here through the real routes: the same question word for word, with no decision id named, is written
 * on a report and on a card, three days after his answer and while a card asks him it now, and the
 * task is told nothing (2026-12-27: equal words refused questions that were other decisions). A report
 * that names his decision by its id is refused once (409 same_ask) naming his card and his choice, and
 * the same write again goes through; a task kept local, on either side, is refused and told like any other; the switch off is today's behaviour; an answer older than 7 days is nothing.
 *
 * What's real: server, task store, threads store, the routes, the switches. Mocked: constants and the
 * Claude CLI (no session runs). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-repeat-answered-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { answeredAlready, asksOnceOn } from '../../src/core/ask-repeat.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'

const ASK = 'Restart the greenhouse pump now, or wait for the timer to restart it tonight?'
const CHOSE = 'Wait for the timer'
const OPTIONS = [{ label: 'Restart now' }, { label: CHOSE }]
const PUMP_PICKS = [CHOSE, 'Restart now']
const KIND = { user_kind: 'irreversible', user_kind_why: 'A restart now loses the morning log for good' }
const REPLY = 'The pump stalled at noon and the seedlings are dry. The timer restarts it at nine tonight; a restart now loses the morning log. I recommend waiting for the timer.'

let base = ''
let n = 0
let orchardLead = ''
let allotmentLead = ''
let pumpTask = ''
let cardId = ''
/** The decision he answered on the pump card, by its id. */
let decided = ''

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

/** A task with a session of its own (idle: no turn runs), under `parent`. */
async function taskWithSession(title: string, project: string, parent: string, over: Record<string, unknown> = {}): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project, parent_task_id: parent } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true, ...over } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return { id, sid }
}

/** The decision id the stored card shows, the one his press names (the store gives each decision its own). */
const shownId = async (taskId: string, id: string): Promise<string> => {
  const askId = (await readThreads(taskId)).threads.find((t) => t.id === id)?.askId
  expect(askId).toMatch(/^ask-/)
  return askId!
}

/** A card of the task in needs asking ASK with the two choices. */
const needsCard = (taskId: string, id: string, askId: string, ask = ASK): OrgThread => ({
  id, title: 'Greenhouse pump restart', titled: true, ask, state: 'needs', askId,
  options: OPTIONS.map((o, i) => ({ id: `o${i + 1}`, label: o.label })), needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${taskId}`,
  reply: REPLY, replyAt: ago(30), reply_by: `task:${taskId}`,
  opener: { text: 'The greenhouse pump stalled at noon.', at: ago(31), from: 'node', by: `task:${taskId}` }, messages: [],
} as OrgThread)

/** The writer's own card, opened answered, then moved to needs asking `ask`. */
async function openCard(w: { id: string; sid: string }, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: 'The pump in the north greenhouse stopped.', reply: 'Looking at the pump.', from: 'task', state: 'answered' }, w.sid)
  expect(r.status, r.text).toBe(201)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
}
const toNeeds = (w: { id: string; sid: string }, tid: string, ask = ASK) =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${tid}`, { state: 'needs', ask, reply: REPLY, options: OPTIONS, ...KIND }, w.sid)
/** `picks`: the choices of an ask that has him choose, his pick first. `askId`: the decision it names. */
const report = (w: { id: string; sid: string }, ask: string, picks: string[] = [], askId = '', more: object = {}) =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ...(askId ? { ask_id: askId } : {}), ask_more: REPLY, ...(picks.length ? { ask_kind: 'single', ask_options: reportAskOptions(...picks) } : {}), ...KIND, ...more }, w.sid)
/** A team of its own (a top-level task leading its project). */
async function teamOf(project: string): Promise<string> {
  const id = (await addTask({ title: `${project} lead`, project })).task.id
  await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  return id
}
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // Two teams: two top-level tasks, each leading its own project (same-ask-tree.ts teamKeysOf).
  orchardLead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  allotmentLead = (await addTask({ title: 'Allotment lead', project: 'Allotment' })).task.id
  for (const id of [orchardLead, allotmentLead]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await setSwitches({ ask_threads: true, threads_pop_up: true, asks_once_across_org: true })
  await vi.waitFor(async () => expect(askThreadsNow() && threadsPopUpNow() && await asksOnceOn()).toBe(true), { timeout: 5000 })
  // His evening answer: the pump task's card asks; he presses "Wait for the timer" from the lead's Threads.
  pumpTask = (await taskWithSession('Greenhouse pump', 'Orchard', orchardLead)).id
  const card = needsCard(pumpTask, 'th-feed0001', 'ak-pump0001')
  cardId = card.id
  await writeThreadsFor(pumpTask, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
  const askId = decided = await shownId(pumpTask, cardId)
  const pressed = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: CHOSE, thread: cardId, ask_id: askId })
  expect(pressed.status, pressed.text).toBeLessThan(300)
  const stored = (await readThreads(pumpTask)).threads.find((t) => t.id === cardId)!
  expect(stored, 'the card is stored on the pump task').toBeDefined()
  expect(stored.state).not.toBe('needs')
  expect(stored.messages.at(-1)).toMatchObject({ text: CHOSE, answers: { ask_id: askId } })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** What the session `w` was told or is to be told next. */
const toldAnything = async (w: { sid: string }) => [...await getQueue(w.sid), pendingRiding(w.sid)].filter(Boolean)

describe('another team asks, in the very words, what he answered, with no id named', () => {
  it('three days after his answer: the report and the card are both written, nothing is refused and nothing is told', async () => {
    const rows = await taskWithSession('Bean rows', 'Rows', await teamOf('Rows'))
    const ask = 'Move the bean rows to the south bed this spring, or keep them by the wall?'
    const picks = ['Keep them by the wall', 'Move them to the south bed']
    const options = picks.map((label, i) => ({ id: `o${i + 1}`, label }))
    const day = 24 * 60
    await writeThreadsFor(rows.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...needsCard(rows.id, 'th-feed000b', 'ask-beanrows01', ask), title: 'Bean rows', options, needsAt: ago(3 * day + 60), createdAt: ago(3 * day + 61), updatedAt: ago(3 * day + 60), replyAt: ago(3 * day + 60) }] }, out: null }))
    const id = await shownId(rows.id, 'th-feed000b')
    await writeThreadsFor(rows.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === 'th-feed000b' ? { ...t, state: 'working', messages: [{ id: 'tm-feed000b', at: ago(3 * day), text: picks[0], via: 'follow-up', delivery: { state: 'delivered', at: ago(3 * day) }, answers: { ask_id: id } }] } as OrgThread : t)) }, out: null }))
    const w = await taskWithSession('Runner beans', 'Runners', await teamOf('Runners'))
    const rep = await report(w, ask, picks)
    expect(rep.status, rep.text).toBe(200)
    expect(rep.text).not.toMatch(/already (?:answered|asked)/)
    await vi.waitFor(async () => expect((await getTask(w.id)).user_status).toMatchObject({ state: 'needs' }), { timeout: 10_000 })
    const other = await taskWithSession('Broad beans', 'Broad', await teamOf('Broad'))
    const card = await toNeeds(other, await openCard(other, 'Bean rows this spring'), ask)
    expect(card.status, card.text).toBe(200)
    expect(card.text).not.toMatch(/already (?:answered|asked)/)
    expect([...await toldAnything(w), ...await toldAnything(other)]).toEqual([])
    // His answer is on the record: the same question naming that decision is told of it.
    const named = await report(await taskWithSession('Dwarf beans', 'Dwarf', await teamOf('Dwarf')), ask, picks, id)
    expect(named.status, named.text).toBe(409)
    expect(named.text).toContain(`he chose \\"${picks[0]}\\"`)
  })

  it('a card of another team asks it right now: the report and a card in the same words are written, and he sees both', async () => {
    const holder = await taskWithSession('Compost heap', 'Compost', await teamOf('Compost'))
    const ask = 'Turn the compost heap this weekend, or leave it until the rain stops?'
    await writeThreadsFor(holder.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...needsCard(holder.id, 'th-feed0007', 'ak-pump0007', ask), title: 'Compost heap turning' }] }, out: null }))
    const w = await taskWithSession('Leaf mould', 'Mulch', await teamOf('Mulch'))
    const rep = await report(w, ask, ['Leave it until the rain stops', 'Turn it this weekend'])
    expect(rep.status, rep.text).toBe(200)
    const other = await taskWithSession('Green waste', 'Waste', await teamOf('Waste'))
    const tid = await openCard(other, 'The heap')
    const card = await toNeeds(other, tid, ask)
    expect(card.status, card.text).toBe(200)
    await vi.waitFor(async () => expect((await getTask(w.id)).user_status).toMatchObject({ state: 'needs', source: 'session' }), { timeout: 10_000 })
    expect((await readThreads(holder.id)).threads.find((t) => t.id === 'th-feed0007')?.state).toBe('needs')
    expect((await readThreads(other.id)).threads.find((t) => t.id === tid)?.state).toBe('needs')
    expect([...await toldAnything(w), ...await toldAnything(other)]).toEqual([])
  })
})

describe('another team names the decision he answered', () => {
  it('refused every time naming his card and his choice, in whatever words it asks; with what changed since it goes through', async () => {
    const w = await taskWithSession('North greenhouse watering', 'Allotment', allotmentLead)
    const own = 'The pump stands still. Do I wait for its timer?'
    const first = await report(w, own, PUMP_PICKS, decided)
    expect(first.status, first.text).toBe(409)
    expect(first.text).toContain('same_ask')
    expect(first.text).toContain('Greenhouse pump restart')
    expect(first.text).toContain(`asked \\"${ASK}\\", he chose \\"${CHOSE}\\"`)
    expect(first.text).toContain(pumpTask)
    const again = await report(w, own, PUMP_PICKS, decided)
    expect(again.status, again.text).toBe(409)
    expect(again.text).toContain('send it with same_ask_reason')
    const changed = await report(w, own, PUMP_PICKS, decided, { same_ask_reason: 'The timer broke this morning.' })
    expect(changed.status, changed.text).toBe(200)
  })

  it('the node that holds his answered card names it again: refused every time with his choice, and it goes through with what changed since', async () => {
    const wellsLead = await teamOf('Wells')
    const own = await taskWithSession('Orchard well', 'Wells', wellsLead)
    const ask = 'Drill the orchard well deeper this spring, or wait a season?'
    const wellPicks = ['Wait a season', 'Drill it this spring']
    const card = needsCard(own.id, 'th-feed0004', 'ak-pump0004', ask)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Orchard well depth', options: wellPicks.map((label) => ({ label })) }] }, out: null }))
    // He presses his choice from the lead's Threads, as in the first case: the press is filed on the task's card.
    const askId = await shownId(own.id, card.id)
    expect((await call('POST', `/api/v1/tasks/${wellsLead}/threads`, { text: 'Wait a season', thread: card.id, ask_id: askId })).status).toBeLessThan(300)
    const r = await report(own, ask, wellPicks, askId)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('The user already answered this on the card \\"Orchard well depth\\"')
    expect(r.text).toContain('he chose \\"Wait a season\\"')
    const again = await report(own, ask, wellPicks, askId)
    expect(again.status, again.text).toBe(409)
    const changed = await report(own, ask, wellPicks, askId, { same_ask_reason: 'The well ran dry this week.' })
    expect(changed.status, changed.text).toBe(200)
  })

  it('a task kept local that names his decision: refused and told like any other', async () => {
    const hold = { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } }
    const w = await taskWithSession('Local greenhouse notes', 'Beans', await teamOf('Beans'), hold)
    const r = await report(w, ASK, PUMP_PICKS, decided)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('Greenhouse pump restart')
  })

  it.each([
    ['kept local: its words reach the task of another team that names the decision', { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } }, true, 2],
    ['of another area: its words reach no task outside it', { router_area_id: 'area-kitchen' }, false, 3],
  ])('a card of a task %s', async (_what, over, told, n) => {
    const own = await taskWithSession(`Fig pump ${n}`, 'Orchard', orchardLead, over)
    const ask = `Cover the fig tree ${n} with fleece tonight, or leave it open to the frost?`
    const card = needsCard(own.id, `th-feed000${n}`, `ak-pump000${n}`, ask)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Fig fleece' }] }, out: null }))
    const askId = await shownId(own.id, card.id)
    expect((await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: 'Cover it', thread: card.id, ask_id: askId })).status).toBeLessThan(300)
    // His press is on the record (so the case below proves the rule, not an empty record).
    expect((await readThreads(own.id)).threads.find((t) => t.id === card.id)?.messages.at(-1)).toMatchObject({ text: 'Cover it', answers: { ask_id: askId } })
    const w = await taskWithSession(`Fig tree in the yard ${n}`, 'Figs', await teamOf(`Figs ${n}`))
    const r = await report(w, 'Fleece over the fig tree tonight?', ['Fleece on', 'No fleece'], askId)
    expect(r.status, r.text).toBe(told ? 409 : 200)
    // Words that pick no choice are quoted with the card's id and question, not its title.
    for (const word of [card.id, ask, 'Cover it']) expect(r.text.includes(word), word).toBe(told)
    expect(r.text).not.toContain('Fig fleece')
  })

  it('he asked back instead of choosing: another team\'s ask is told his words once, as any he wrote, and then goes through', async () => {
    const hivesLead = await teamOf('Hives')
    const own = await taskWithSession('Hive frames', 'Hives', hivesLead)
    const ask = 'Replace the old hive frames this month, or keep them one more season?'
    const card = needsCard(own.id, 'th-feed0005', 'ak-pump0005', ask)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Hive frames' }] }, out: null }))
    const askId = await shownId(own.id, card.id)
    expect((await call('POST', `/api/v1/tasks/${hivesLead}/threads`, { text: 'Which hive do you mean?', thread: card.id, ask_id: askId })).status).toBeLessThan(300)
    expect((await readThreads(own.id)).threads.find((t) => t.id === card.id)?.messages.at(-1)).toMatchObject({ text: 'Which hive do you mean?', answers: { ask_id: askId } })
    const shed = await taskWithSession('Honey shed', 'Clover', await teamOf('Clover')), again = () => report(shed, ask, ['Keep them one more season', 'Replace them this month'], askId)
    const no = await again(); expect(no.status, no.text).toBe(409); expect(no.text).toContain('Which hive do you mean?')
    const r = await again(); expect(r.status, r.text).toBe(200)
    expect(r.text).not.toMatch(/he (?:chose|wrote) /)
  })

  it('the card asks another question after his answer: his choice is told for the decision he answered, never for the new one', async () => {
    const pondsLead = await teamOf('Ponds')
    const own = await taskWithSession('Pond liner', 'Ponds', pondsLead)
    const first = 'Patch the pond liner this week, or drain the pond first?'
    const reworded = 'Buy a whole new pond liner now, or keep patching the old one?'
    const card = needsCard(own.id, 'th-feed0006', 'ak-pump0006', first)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Pond liner' }] }, out: null }))
    const answered = await shownId(own.id, card.id)
    expect((await call('POST', `/api/v1/tasks/${pondsLead}/threads`, { text: 'Patch it this week', thread: card.id, ask_id: answered })).status).toBeLessThan(300)
    // The task asks something else on the same card: the store gives these words an id of their own.
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === card.id ? { ...t, state: 'needs', ask: reworded, needsAt: new Date().toISOString(), askId: 'ak-pump0006', options: card.options } as OrgThread : t)) }, out: null }))
    const asksNow = await shownId(own.id, card.id)
    expect(asksNow).not.toBe(answered)
    const old = await report(await taskWithSession('Lily pads', 'Lilies', await teamOf('Lilies')), first, ['Patch it this week', 'Drain the pond first'], answered)
    expect(old.status, old.text).toBe(409)
    // That card listed no such choice, so these are words he wrote, not a choice he took.
    expect(old.text).toContain('and wrote: \\"Patch it this week\\"')
    const now = await report(await taskWithSession('Water lilies', 'Lotus', await teamOf('Lotus')), reworded, ['Keep patching the old one', 'Buy a new liner now'], asksNow)
    expect(now.status, now.text).toBe(200)
    expect(now.text).not.toMatch(/he (?:chose|wrote) /)
  })

  it('the lookup misses its deadline: nothing is found and the ask goes as today', async () => {
    const w = await taskWithSession('Late watering', 'Sorrel', await teamOf('Sorrel'))
    expect((await answeredAlready(w.id, { id: decided, said: true }))?.answer.threadId).toBe(cardId)
    expect(await answeredAlready(w.id, { id: decided, said: true }, { deadlineMs: 0 })).toBeNull()
    // An id Walnut kept for the writer, not its own word, names nothing.
    expect(await answeredAlready(w.id, { id: decided })).toBeNull()
  })

  it('an answer older than 7 days: nothing', async () => {
    const old = await taskWithSession('Old pump', 'Orchard', orchardLead)
    const ask = 'Drain the rain barrels before the frost, or leave them full this year?'
    const card: OrgThread = {
      ...needsCard(old.id, 'th-feed0003', 'ask-barrels01', ask), state: 'working', options: undefined, needsAt: ago(9 * 24 * 60), createdAt: ago(9 * 24 * 60),
      messages: [{ id: 'tm-feed0003', at: ago(8 * 24 * 60), text: 'Drain them', via: 'follow-up', delivery: { state: 'delivered', at: ago(8 * 24 * 60) }, answers: { ask_id: 'ask-barrels01' } }],
    } as OrgThread
    await writeThreadsFor(old.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
    const w = await taskWithSession('Rain barrels', 'Barrels', await teamOf('Barrels'))
    const r = await report(w, ask, ['Drain them', 'Leave them full'], 'ask-barrels01')
    expect(r.status, r.text).toBe(200)
  })

  it('the switch off: today\'s behaviour, nothing checked', async () => {
    await setSwitches({ asks_once_across_org: false })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    const herbLead = await teamOf('Herbs')
    const w = await taskWithSession('South greenhouse watering', 'Herbs', herbLead)
    const r = await report(w, ASK, PUMP_PICKS, decided)
    expect(r.status, r.text).toBe(200)
    expect(r.text).not.toMatch(/he (?:chose|wrote) /)
    expect(r.text).not.toContain('Greenhouse pump restart')
    await setSwitches({ asks_once_across_org: true })
  })
})
