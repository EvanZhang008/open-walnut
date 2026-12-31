/**
 * A task told to leave its decision to another team's place can really give way
 * (src/core/decision-owner.ts, src/core/sessions/standing-pointer.ts, standing-asks.ts).
 *
 * A replay of 2026-12-23 on invented garden data: a task was told to leave its decision to a task of
 * another team. It ended its turn saying FOR_USER_ASK_SAME with that task's id, which was refused
 * as outside its team, so its ask stayed on him beside the other one.
 *
 *   Orchard lead -> keeper tasks: each asks on a card of its own (one asks in its status)
 *   Allotment lead -> follower tasks: each asks the same in its status, and follows that place
 *
 * What's real: server, task store, threads store, the routes, the switches, the pass, the status
 * sync, the turn-end answer's store. Seeded: the mark (tests/helpers/standing-mark.ts). Mocked: constants,
 * the Claude CLI (no session runs), the send into a session (kept, to count the notes).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-standing-give-way-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
/** The next send into this session fails once. */
const failFor = { sid: '' }
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    if (sid === failFor.sid) { failFor.sid = ''; throw new Error('store busy') }
    sent.push({ sid, text })
    return { queued: true }
  }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { mergeThreads, moveThreadIn, moveThreadOut, type OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { exactWords } from '../../src/core/same-ask.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { runStandingEnded } from '../../src/core/sessions/standing-asks.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { followPlaceOf } from '../helpers/standing-mark.js'
import { itsQuestion } from '../helpers/its-question.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { recheckDue } from '../../src/core/sessions/needs-recheck.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

const KIND = { user_kind: 'irreversible', user_kind_why: 'Seed that is sown cannot be taken back' }
const MORE = 'The beds are ready and the frost has passed. Say which you want before the weekend.'
const OPTIONS = [{ label: 'Do it this week' }, { label: 'Wait for March' }]

let base = ''
let n = 0
let orchardLead = ''
let allotmentLead = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

interface Worker { id: string; sid: string }
async function worker(title: string, project: string, parent: string): Promise<Worker> {
  n += 1
  const id = (await addTask({ title, project, parent_task_id: parent } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

/** A card of `owner` that has asked him `ask` for two days. */
const card = (owner: string, id: string, ask: string, title = ask.slice(0, 40)): OrgThread => ({
  id, title, titled: true, ask, state: 'needs', askId: `ask-${id.slice(3)}`, needsAt: ago(2880), createdAt: ago(2890), updatedAt: ago(2880), by: `task:${owner}`,
  reply: 'The details are on this card. Say which you want.', replyAt: ago(2880), reply_by: `task:${owner}`,
  options: OPTIONS, opener: { text: 'The beds need an answer.', at: ago(2890), from: 'node', by: `task:${owner}` }, messages: [],
} as OrgThread)
const putCard = (taskId: string, c: OrgThread) => writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null }))
const changeCard = (taskId: string, id: string, over: Partial<OrgThread>) =>
  writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...over, updatedAt: new Date().toISOString() } as OrgThread : t)) }, out: null }))
/** He presses on the keeper's card from its lead's view (the card's reply route). */
const reply = async (thread: string, text: string, askId: string) => {
  const r = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text, thread, ask_id: askId })
  expect(r.status, r.text).toBeLessThan(300)
}

/** The turn-end status answer of `t`, stored the way a real one is. */
async function turnEnd(t: Worker, ask: string, same?: string, askId?: string): Promise<void> {
  const answer = readStatusReport([
    'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, `FOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}`,
    'FOR_USER_ASK_NEW:', ...(askId ? [`FOR_USER_ASK_ID: ${askId}`] : []), ...(same ? [`FOR_USER_ASK_SAME: ${same}`] : []), 'FOR_USER_NOW: the beds are ready',
  ].join('\n'))!
  await new Promise((r) => setTimeout(r, 5))
  expect(await applyStatusAnswer(t.id, t.sid, answer, Date.now())).toBe(true)
  await settle()
}
const report = (t: Worker, ask: string, more: Record<string, unknown> = {}) =>
  call('PUT', `/api/v1/tasks/${t.id}/report`, {
    state: 'needs', ask, ask_more: `${MORE} Once you pick, I do it and show you the result.`, ask_kind: 'single',
    ask_options: [{ label: 'Do it this week', recommended: true, detail: 'The work starts on Monday' }, { label: 'Wait for March', detail: 'Nothing is done until then' }],
    ...KIND, ...more,
  }, t.sid)

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  // A note is sent after the pass, not inside it.
  await new Promise((r) => setTimeout(r, 300))
}
const sentTo = (t: Worker) => sent.filter((m) => m.sid === t.sid).map((m) => m.text)
/** Every clock that could wake a task about its decision, once. */
async function clocks(): Promise<void> {
  await runStandingEnded()
  await runCardAnswers()
  await settle()
}

/** A keeper of the Orchard asking `ask` on a card, and a follower of the Allotment that was told to leave it there. */
async function told(cardId: string, ask: string, title: string): Promise<{ keeper: Worker; follower: Worker }> {
  const keeper = await worker(`${title} keeper`, 'Orchard', orchardLead)
  await putCard(keeper.id, card(keeper.id, cardId, ask))
  const follower = await worker(`${title} follower`, 'Allotment', allotmentLead)
  await turnEnd(follower, ask)
  await followPlaceOf(follower.id, keeper.id, cardId, `${follower.id}:status`)
  sent.length = 0
  return { keeper, follower }
}

/** It waits on the keeper: not on his Needs you, and nothing that would wake it on a clock. */
async function gaveWay(follower: Worker, keeper: Worker): Promise<void> {
  const t = await getTask(follower.id)
  expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, elsewhere: true } })
  expect(t.user_status?.ask).toBeUndefined()
  expect((t.user_status?.actions ?? []).filter((a) => a.kind === 'ask')).toEqual([])
  expect(t.phase).toBe('NEED_ACTION')
  expect(t.wait_until).toBeUndefined()
  expect(recheckDue(t, { nowMs: Date.now() + 30 * 24 * 60 * 60_000 })).toBe(false)
  expect((await readThreads(follower.id)).threads.filter((c) => c.state === 'needs' && !c.closed)).toEqual([])
}
async function stillAsks(follower: Worker, ask: string): Promise<void> {
  const t = await getTask(follower.id)
  expect(t.status_report?.decision_owner).toBeUndefined()
  expect(t.status_report?.same_as).toBeUndefined()
  expect(t.user_status).toMatchObject({ state: 'needs', ask })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  orchardLead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  allotmentLead = (await addTask({ title: 'Allotment lead', project: 'Allotment' })).task.id
  for (const id of [orchardLead, allotmentLead]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await setSwitches({ ask_threads: true, threads_pop_up: true, asks_once_across_org: true })
  await vi.waitFor(async () => expect(threadsPopUpNow() && await asksOnceOn()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('it was told so, and it says the same at its turn end', () => {
  const ASK = 'Sow the broad beans in the south beds this week, or wait for March?'
  let keeper: Worker
  let follower: Worker

  beforeAll(async () => { ({ keeper, follower } = await told('th-bea50001', ASK, 'Broad beans')) })

  it('its ask leaves his Needs you, the keeper\'s stays, and no clock is put on it', async () => {
    await turnEnd(follower, ASK, keeper.id)
    await gaveWay(follower, keeper)
    expect((await getTask(follower.id)).status_report?.decision_owner).toMatchObject({ taskId: keeper.id, standing: expect.any(String) })
  })

  it('the keeper is snoozed: it stays given way, and nothing is sent', async () => {
    await updateTaskRaw(keeper.id, { start_date: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString() } as never, { source: 'test' })
    await clocks()
    await gaveWay(follower, keeper)
    expect(sentTo(follower)).toEqual([])
    await updateTaskRaw(keeper.id, { start_date: undefined } as never, { source: 'test' })
  })

  it('the same turn end again changes nothing', async () => {
    const before = (await getTask(follower.id)).status_report?.decision_owner
    await turnEnd(follower, ASK, keeper.id)
    await gaveWay(follower, keeper)
    expect((await getTask(follower.id)).status_report?.decision_owner).toEqual(before)
    expect(sentTo(follower)).toEqual([])
  })

  it('he answers there: one note with his choice, from one mechanism only', async () => {
    await reply('th-bea50001', 'Wait for March', 'ask-bea50001')
    await clocks()
    await clocks()
    const notes = sentTo(follower)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('He answered it there')
    expect(notes[0]).toContain('Wait for March')
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, answered: true } })
  })

  it('the same turn end after the note: still not on him, and no second note', async () => {
    await turnEnd(follower, ASK, keeper.id)
    await clocks()
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { answered: true } })
    expect(sentTo(follower)).toHaveLength(1)
  })

  it('a new question after the note, still naming that place, is on him', async () => {
    const next = 'The beans wait for March: shall the south beds take early spinach until then?'
    await turnEnd(follower, next, keeper.id)
    await stillAsks(follower, next)
  })
})

describe('the keeper asks in its status, not on a card', () => {
  it('it gives way, and hears his choice once when he answers there', async () => {
    const ASK = 'Order the grey stone for the garden steps this week, or use the old bricks?'
    const keeper = await worker('Stone steps keeper', 'Orchard', orchardLead)
    await turnEnd(keeper, ASK)
    const follower = await worker('Stone steps follower', 'Allotment', allotmentLead)
    await turnEnd(follower, ASK)
    await followPlaceOf(follower.id, keeper.id, '', `${follower.id}:status`)
    sent.length = 0
    await turnEnd(follower, ASK, keeper.id)
    await gaveWay(follower, keeper)
    // His answer, recorded on the keeper as its doors record one.
    const a = { key: exactWords(ASK), ask: ASK, text: 'Use the old bricks', by: 'human', byTitle: 'The user', at: new Date().toISOString() }
    await updateTaskRaw(keeper.id, { ask_answered: a, asks_answered: [a], status_report: { ...(await getTask(keeper.id)).status_report, state: 'working', ask: undefined } } as never, { source: 'test' })
    await clocks()
    await clocks()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('Use the old bricks')
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: keeper.id, answered: true } })
  })
})

describe('the doors that name the place', () => {
  it('task_report_set with the card\'s id gives way the same way', async () => {
    const ASK = 'Buy straw mulch for the strawberry rows now, or use the leaves we have?'
    const { keeper, follower } = await told('th-57aa0001', ASK, 'Strawberry straw')
    const r = await report(follower, ASK, { same_as: 'th-57aa0001' })
    expect(r.status, r.text).toBe(200)
    await settle()
    await gaveWay(follower, keeper)
  })

  /** A task that wrote `ASK` itself in an earlier turn, and follows the card `th` of another team. */
  async function wroteItself(title: string, ASK: string, th: string): Promise<{ keeper: Worker; follower: Worker; mine: string }> {
    const follower = await worker(`${title} follower`, 'Allotment', allotmentLead)
    const own = await report(follower, ASK)
    expect(own.status, own.text).toBe(200)
    await settle()
    // It wrote that ten minutes ago, in a turn that ended then: the next answer is a later turn's.
    const wrote = (await getTask(follower.id)).status_report!
    await updateTaskRaw(follower.id, { status_report: { ...wrote, at: ago(10), turn_ended_at: ago(10), own_write_at: ago(10) } } as never, { source: 'test' })
    await settle()
    await updateSessionRecord(follower.sid, { turnEnds: { prev: ago(9), last: new Date().toISOString() } } as never)
    const keeper = await worker(`${title} keeper`, 'Orchard', orchardLead)
    await putCard(keeper.id, card(keeper.id, th, ASK))
    await followPlaceOf(follower.id, keeper.id, th, `${follower.id}:status`)
    return { keeper, follower, mine: wrote.ask_id! }
  }

  it.each(['task', 'card'])('an ask it wrote itself in an earlier turn gives way at a turn end that names the place for it by its id (the place named by its %s)', async (by) => {
    const th = by === 'task' ? 'th-90ad0001' : 'th-90ad0002'
    const { keeper, follower, mine } = await wroteItself(`Pond pump ${by}`, `Mend the ${by} pond pump before the weekend, or order a new one from the nursery?`, th)
    await turnEnd(follower, 'The pump waits for your word.', by === 'task' ? keeper.id : th, mine)
    await gaveWay(follower, keeper)
    expect(ridingLine(follower.sid, `same-as:${follower.id}`)).toBeUndefined()
  })

  it.each(['task', 'card'])('a place named for a question in other words, with no id: that is another question, and the one it wrote itself still waits on him beside it (the place named by its %s)', async (by) => {
    const th = by === 'task' ? 'th-90ad0003' : 'th-90ad0004'
    const ASK = `Blue or green for the ${by} bench?`
    const { keeper, follower, mine } = await wroteItself(`Bench paint ${by}`, ASK, th)
    await turnEnd(follower, 'Shall the path go left of the pond?', by === 'task' ? keeper.id : th)
    const r = (await getTask(follower.id)).status_report!
    expect(r.decision_owner).toMatchObject({ taskId: keeper.id })
    expect(r.ask_id).not.toBe(mine)
    const waits = (await readThreads(follower.id)).threads.filter((c) => c.state === 'needs' && !c.closed)
    expect(waits.map((c) => [c.ask, c.askId])).toEqual([[ASK, mine]])
  })

  it('a teammate already waiting on it keeps waiting on it', async () => {
    const ASK = 'Net the cherry trees this week, or leave the first fruit to the birds?'
    const keeper = await worker('Cherry net keeper', 'Orchard', orchardLead)
    await putCard(keeper.id, card(keeper.id, 'th-c4e70001', ASK))
    const follower = await worker('Cherry net follower', 'Allotment', allotmentLead)
    await turnEnd(follower, ASK)
    const mate = await worker('Cherry ladder', 'Allotment', allotmentLead)
    const r = await report(mate, 'The ladder job cannot start until you have said how.', { same_as: follower.id })
    expect(r.status, r.text).toBe(200)
    await settle()
    await followPlaceOf(follower.id, keeper.id, 'th-c4e70001', `${follower.id}:status`)
    await turnEnd(follower, ASK, keeper.id)
    await gaveWay(follower, keeper)
    expect((await getTask(mate.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: follower.id } })
  })
})

describe('nothing is hidden on a guess', () => {
  it('a task of another team with no mark: the ask stays, and the door refuses it', async () => {
    const ASK = 'Lime the north field this autumn, or test the soil first?'
    const other = await worker('Lime keeper', 'Orchard', orchardLead)
    await putCard(other.id, card(other.id, 'th-11e00001', 'Shall the hen house be moved to the far paddock?'))
    const t = await worker('Lime follower', 'Allotment', allotmentLead)
    await turnEnd(t, ASK, other.id)
    await stillAsks(t, ASK)
    const r = await report(t, ASK, { same_as: other.id })
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('in your team')
  })

  it('a place he snoozed still asks: it gives way to it at its first turn end', async () => {
    const ASK = 'Move the compost bins behind the tool shed, or leave them by the gate?'
    const { keeper, follower } = await told('th-c0b10001', ASK, 'Compost bins')
    await updateTaskRaw(keeper.id, { start_date: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString() } as never, { source: 'test' })
    await turnEnd(follower, ASK, keeper.id)
    await gaveWay(follower, keeper)
  })

  it('the place was answered before it pointed there: the ask stays', async () => {
    const ASK = 'Prune the pear trees before the frost, or after the blossom?'
    const { keeper, follower } = await told('th-9ea40001', ASK, 'Pear pruning')
    await reply('th-9ea40001', 'Wait for March', 'ask-9ea40001')
    await turnEnd(follower, ASK, keeper.id)
    await stillAsks(follower, ASK)
    const r = await report(follower, ASK, { same_as: keeper.id })
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('no longer asks him')
  })

  it('the place is closed with no answer: its own ask comes back, with one note', async () => {
    const ASK = 'Rent the rotovator for the east plot, or dig it over by hand?'
    const { keeper, follower } = await told('th-4070a001', ASK, 'Rotovator')
    await turnEnd(follower, ASK, keeper.id)
    await gaveWay(follower, keeper)
    await changeCard(keeper.id, 'th-4070a001', { state: 'answered', options: undefined, closed: { at: new Date().toISOString(), by: 'agent' } } as never)
    await clocks()
    await clocks()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('no longer waits on him there')
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'needs', ask: ASK })
  })

  it('the switch for one decision once is off: the place it named holds all the same, and its end is told', async () => {
    const ASK = 'Rake the leaves off the lawn now, or leave them for the hedgehogs?'
    const { keeper, follower } = await told('th-1eaf0001', ASK, 'Leaf raking')
    await turnEnd(follower, ASK, keeper.id)
    await setSwitches({ asks_once_across_org: false })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    await settle()
    await gaveWay(follower, keeper)
    await changeCard(keeper.id, 'th-1eaf0001', { state: 'answered', options: undefined, closed: { at: new Date().toISOString(), by: 'agent' } } as never)
    await clocks()
    expect(sentTo(follower)).toHaveLength(1)
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'needs', ask: ASK })
    await setSwitches({ asks_once_across_org: true })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(true), { timeout: 5000 })
  })
})

describe('the place was kept local since it was told', () => {
  for (const team of [false, true]) {
    it(`it gives way, no word of what that place asks is copied onto it, and its title is told to a task of ${team ? 'the same' : 'another'} project`, async () => {
      const ASK = team ? 'Have the thatcher mend the summer house, or lay felt on it ourselves?' : 'Book the village carpenter for the shed roof before the rains, or patch it ourselves?'
      const { keeper, follower } = await told(`th-5ced000${team ? 2 : 1}`, ASK, team ? 'Summer house' : 'Shed roof')
      await updateTaskRaw(keeper.id, { title: 'Cedar plan', sync_hold: { reason: 'private', at: new Date().toISOString() } } as never, { source: 'test' })
      if (team) await updateTaskRaw(follower.id, { project: 'Orchard' } as never, { source: 'test' })
      const own = team ? 'The bench inside stays wet until you have said who mends it.' : 'The gutter job cannot start until you have said who does the roof.'
      // Its question in other words, by its id: with none it would be another question.
      await turnEnd(follower, own, keeper.id, (await getTask(follower.id)).status_report!.ask_id)
      await gaveWay(follower, keeper)
      const t = await getTask(follower.id)
      const copied = JSON.stringify([t.user_status, t.status_report])
      expect(copied).toContain('Cedar plan')
      expect(copied).not.toMatch(/village carpenter|thatcher/)
    })
  }
})

describe('the title of the place it gave way to is judged each time its line is written', () => {
  it('that place came into another area after: its title is told no more, and is again once it left; kept local, it is told all along', async () => {
    const { keeper, follower } = await givenWay('th-5ced0003', 'Have the well rope renewed before the summer, or keep the old one until it frays?', 'Well rope')
    const line = async () => { await settle(); return (await getTask(follower.id)).user_status }
    expect((await line())?.waitingOn).toContain('Well rope keeper')
    await updateTaskRaw(keeper.id, { router_area_id: 'area-kitchen', sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } } as never, { source: 'test' })
    const hidden = await line()
    expect(JSON.stringify(hidden)).not.toContain('Well rope keeper')
    expect(hidden?.waitingOn).toContain(`the task ${keeper.id}`)
    await updateTaskRaw(keeper.id, { router_area_id: null } as never, { source: 'test' })
    expect((await line())?.waitingOn).toContain('Well rope keeper')
  })

  it('a pointer bound as one that may not be told, by a task of the very project: the title is told', async () => {
    const { keeper, follower } = await givenWay('th-5ced0004', 'Have the cellar steps relaid in brick this year, or patch the two loose ones?', 'Cellar steps')
    await updateTaskRaw(keeper.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } } as never, { source: 'test' })
    const report = (await getTask(follower.id)).status_report!
    await updateTaskRaw(follower.id, { project: 'Orchard', status_report: { ...report, decision_owner: { ...report.decision_owner!, quiet: true } } } as never, { source: 'test' })
    await settle()
    await gaveWay(follower, keeper)
    expect((await getTask(follower.id)).user_status?.waitingOn).toContain('Cellar steps keeper')
  })
})

/** Told, and given way at its turn end. */
async function givenWay(cardId: string, ask: string, title: string): Promise<{ keeper: Worker; follower: Worker }> {
  const pair = await told(cardId, ask, title)
  await turnEnd(pair.follower, ask, pair.keeper.id)
  await gaveWay(pair.follower, pair.keeper)
  return pair
}

/** The card goes from one task's Threads to another's, as a hand-over of work takes it. */
async function moveCard(from: Worker, to: Worker, id: string): Promise<void> {
  const at = new Date().toISOString()
  let moved: OrgThread | undefined
  await writeThreadsFor(from.id, (cur) => {
    const r = moveThreadOut(cur, id, { task: to.id, title: 'New keeper' }, `task:${from.id}`, at)
    moved = r.thread
    return { file: r.file, out: null }
  })
  await writeThreadsFor(to.id, (cur) => ({ file: moveThreadIn(cur, moved!, { task: from.id, title: 'Old keeper' }, `task:${from.id}`, at).file, out: null }))
}

/** Every clock, twice: a pass tells a few tasks only, so ends left by earlier tests are told first. */
async function twice(): Promise<void> {
  await clocks()
  await clocks()
}

describe('the keeper\'s card went somewhere else', () => {
  it('moved to another task and answered there: one note with his choice', async () => {
    const ASK = 'Plant the beech hedge along the lower fence this week, or wait for March?'
    const { keeper, follower } = await givenWay('th-30fe0001', ASK, 'Beech hedge')
    const next = await worker('Beech hedge new keeper', 'Orchard', orchardLead)
    await moveCard(keeper, next, 'th-30fe0001')
    await twice()
    expect(sentTo(follower)).toEqual([])
    await reply('th-30fe0001', 'Do it this week', 'ask-30fe0001')
    await changeCard(next.id, 'th-30fe0001', { state: 'answered' })
    await twice()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('He answered it there')
    expect(sentTo(follower)[0]).toContain('Do it this week')
    expect(sentTo(follower)[0]).toContain(next.id)
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { answered: true } })
  })

  it('merged into another card and answered there: one note with his choice', async () => {
    const ASK = 'Clip the holly arch before the guests come, or leave it until spring?'
    const { keeper, follower } = await givenWay('th-30fe0002', ASK, 'Holly arch')
    await putCard(keeper.id, { ...card(keeper.id, 'th-30fe0003', ASK), askId: 'ask-30fe0002', createdAt: ago(5000), needsAt: ago(4990) })
    await writeThreadsFor(keeper.id, (cur) => ({ file: mergeThreads(cur, 'th-30fe0002', 'th-30fe0003', `task:${keeper.id}`, new Date().toISOString(), { sameDecision: true }).file, out: null }))
    await twice()
    expect(sentTo(follower)).toEqual([])
    await reply('th-30fe0003', 'Do it this week', 'ask-30fe0002')
    await changeCard(keeper.id, 'th-30fe0003', { state: 'answered' })
    await twice()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('He answered it there')
  })

  it('moved and then gone from there: the mark ends, its own ask is back, told once', async () => {
    const ASK = 'Stake the young plum before the wind, or trust the shelter of the wall?'
    const { keeper, follower } = await givenWay('th-30fe0004', ASK, 'Plum stake')
    const next = await worker('Plum stake new keeper', 'Orchard', orchardLead)
    await putCard(next.id, card(next.id, 'th-30fe0005', 'Shall the water butt stand by the shed door?'))
    await moveCard(keeper, next, 'th-30fe0004')
    await writeThreadsFor(next.id, (cur) => ({ file: { ...cur, threads: cur.threads.filter((t) => t.id !== 'th-30fe0004') }, out: null }))
    await twice()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('no longer waits on him there')
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'needs', ask: ASK })
  })
})

describe('the end note fails to send', () => {
  it('the mark stays open and the next pass sends it, once', async () => {
    const ASK = 'Sow the hazel nuts in pots this autumn, or buy whips in the spring?'
    const { keeper, follower } = await givenWay('th-fa110001', ASK, 'Hazel pots')
    await twice()
    await reply('th-fa110001', 'Do it this week', 'ask-fa110001')
    await changeCard(keeper.id, 'th-fa110001', { state: 'answered' })
    failFor.sid = follower.sid
    await runStandingEnded()
    expect(failFor.sid).toBe('')
    expect(sentTo(follower)).toEqual([])
    expect((await getTask(follower.id)).standing_asks?.filter((m) => m.ended || m.how)).toEqual([])
    await twice()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('He answered it there')
  })
})

describe('the keeper\'s card only points back at the follower\'s own ask', () => {
  const pointBack = (keeper: Worker, id: string, follower: Worker) =>
    changeCard(keeper.id, id, { askOwner: { task: follower.id, at: new Date().toISOString() } })

  it('it is no place to give way to: the ask stays on him', async () => {
    const ASK = 'Grease the mower blades before storing it, or take it to the smith?'
    const { keeper, follower } = await told('th-a5c00001', ASK, 'Mower blades')
    await pointBack(keeper, 'th-a5c00001', follower)
    await turnEnd(follower, ASK, keeper.id)
    await stillAsks(follower, ASK)
  })

  it('one that had given way gets its ask back, with one note', async () => {
    const ASK = 'Lift the dahlia tubers now, or mulch them where they stand?'
    const { keeper, follower } = await givenWay('th-a5c00002', ASK, 'Dahlia tubers')
    await pointBack(keeper, 'th-a5c00002', follower)
    await twice()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain('no longer waits on him there')
    expect((await getTask(follower.id)).user_status).toMatchObject({ state: 'needs', ask: ASK })
  })
})

describe('it points at a card of its own team that it also follows by a mark', () => {
  it('one answer, one note: the card pointer\'s', async () => {
    const ASK = 'Cut the yew back hard this winter, or only trim the sides?'
    const follower = await worker('Yew steps follower', 'Orchard', orchardLead)
    await putCard(orchardLead, card(orchardLead, 'th-0e110001', ASK))
    await followPlaceOf(follower.id, orchardLead, 'th-0e110001')
    const r = await report(follower, 'The yew steps cannot start until you have said how.', { same_as: 'th-0e110001' })
    expect(r.status, r.text).toBe(200)
    await settle()
    expect((await getTask(follower.id)).status_report?.decision_owner).toMatchObject({ thread: 'th-0e110001' })
    sent.length = 0
    // Answered on the lead's own card, where `reply` (a press from the lead's view of a subtask's card) does not reach.
    await replyOnThread({ viewer: orchardLead, node: orchardLead, threadId: 'th-0e110001', text: 'Do it this week', askId: 'ask-0e110001', by: 'human', at: new Date().toISOString() })
    await changeCard(orchardLead, 'th-0e110001', { state: 'answered' })
    await settle()
    await twice()
    expect(sentTo(follower)).toHaveLength(1)
    expect(sentTo(follower)[0]).toContain(`He replied to your question ${await itsQuestion(follower.id)} on card th-0e110001`)
  })
})
