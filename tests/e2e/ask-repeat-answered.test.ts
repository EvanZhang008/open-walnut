/**
 * A decision he answered is not asked again by another task (src/core/ask-repeat.ts, experiment
 * asks_once_across_org; 2026-12-16: he chose an option on one card in the evening, and overnight other
 * places in other teams asked him the same thing again).
 *
 *   Orchard lead (a top-level task) -> Pump task (its card asks the decision; he presses "Wait for the timer" from the lead's view)
 *   Allotment lead (another top-level task) -> tasks that ask the same decision through the op doors (a card, a report)
 *
 * Held here through the real routes: the same question word for word on a card (thread_update) is
 * refused once (409 same_ask) naming his card and his choice, and the same write again goes through;
 * alike words on a report (task_report_set) likewise; other words are refused once when the fast
 * model says his answer settles them (asks_same_by_meaning on), and go through when it says NONE or
 * that switch is off; a private task on either side is refused nothing, and no words of the private
 * side reach the other; the switch off is today's behaviour; an answer older than 7 days is nothing.
 *
 * What's real: server, task store, threads store, the routes, the switches. Mocked: constants, the
 * Claude CLI (no session runs) and the fast model (setMeaningJudgeOverride). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions, reportAskOptions } from '../helpers/choice-card.js'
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
import { asksOnceOn, repeatOf } from '../../src/core/ask-repeat.js'
import { replyTagOn } from '../../src/core/org/reply-card-switch.js'
import { clearMeaningCache, meaningCheckOn, setMeaningJudgeOverride } from '../../src/core/same-ask-meaning.js'

const ASK = 'Restart the greenhouse pump now, or wait for the timer to restart it tonight?'
const ALIKE = 'Should I restart the greenhouse pump now, or wait for the timer to restart it tonight for us?'
/** The same decision in words that share no question with ASK: only the model can tell. */
const OTHER_WORDS = 'The pump firmware has an update waiting. Shall I install it this afternoon, which restarts the pump?'
const CHOSE = 'Wait for the timer'
const OPTIONS = [{ label: 'Restart now' }, { label: CHOSE }]
const PUMP_PICKS = [CHOSE, 'Restart now']
/** An ask is the decision he answered only when its choices hold the one he chose (ask-repeat.ts). */
const UPDATE_PICKS = [CHOSE, 'Install the update']
const KIND = { user_kind: 'irreversible', user_kind_why: 'A restart now loses the morning log for good' }
const REPLY = 'The pump stalled at noon and the seedlings are dry. The timer restarts it at nine tonight; a restart now loses the morning log. I recommend waiting for the timer.'

let base = ''
let n = 0
let orchardLead = ''
let allotmentLead = ''
let pumpTask = ''
let cardId = ''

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
const card2 = (w: { id: string; sid: string }, tid: string, ask: string, options: Array<{ label: string }>) =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${tid}`, { state: 'needs', ask, reply: REPLY, options, ...KIND }, w.sid)
/** `picks`: the choices of an ask that has him choose, his pick first. */
const report = (w: { id: string; sid: string }, ask: string, picks: string[] = []) =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ask_more: REPLY, ...(picks.length ? { ask_kind: 'single', ask_options: reportAskOptions(...picks) } : {}), ...KIND }, w.sid)
/** A team of its own (a top-level task leading its project), so no ask of another case meets the team check of today. */
/**
 * Waits until the question `w` reported is on his Needs you: the status the user reads is derived
 * after the report's write answers (user-status-sync.ts), and only a question shown there is read
 * as asked by another team (ask-open.ts openStatusAsks). A writer that asks before it is shown is
 * told nothing, which read as a failure of the check on a busy runner (2026-12-17, main CI).
 */
const shownOnNeedsYou = (w: { id: string }) =>
  vi.waitFor(async () => expect((await getTask(w.id)).user_status).toMatchObject({ state: 'needs', source: 'session' }), { timeout: 10_000 })

async function teamOf(project: string): Promise<string> {
  const id = (await addTask({ title: `${project} lead`, project })).task.id
  await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  return id
}
/** The model's stand-in: SAME for the listed answered request whose line holds `needle`, else NONE; every input kept. */
const judged: string[] = []
function sameAs(needle: string | null): void {
  setMeaningJudgeOverride(async (input) => {
    judged.push(input)
    if (!needle) return 'NONE'
    const m = input.split('\n').map((l) => /^(\d+)\. From .*$/.exec(l)).find((x) => x && x[0].includes(needle))
    return m ? `SAME: ${m[1]}` : 'NONE'
  })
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
  const pressed = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: CHOSE, thread: cardId, ask_id: 'ak-pump0001' })
  expect(pressed.status, pressed.text).toBeLessThan(300)
  const stored = (await readThreads(pumpTask)).threads.find((t) => t.id === cardId)!
  expect(stored, 'the card is stored on the pump task').toBeDefined()
  expect(stored.state).not.toBe('needs')
  expect(stored.messages.at(-1)).toMatchObject({ text: CHOSE, answers: { ask_id: 'ak-pump0001' } })
}, 120_000)

afterAll(async () => {
  setMeaningJudgeOverride(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('another team asks the decision he answered', () => {
  it('the same question word for word on a card: refused once naming his card and his choice; the same write again goes through', async () => {
    const w = await taskWithSession('North greenhouse watering', 'Allotment', allotmentLead)
    const tid = await openCard(w, 'Pump for the north greenhouse')
    const first = await toNeeds(w, tid)
    expect(first.status, first.text).toBe(409)
    expect(first.text).toContain('same_ask')
    expect(first.text).toContain('Greenhouse pump restart')
    expect(first.text).toContain(`he chose \\"${CHOSE}\\"`)
    expect(first.text).toContain(pumpTask)
    expect((await readThreads(w.id)).threads.find((t) => t.id === tid)?.state).not.toBe('needs')
    const again = await toNeeds(w, tid)
    expect(again.status, again.text).toBe(200)
    expect((await readThreads(w.id)).threads.find((t) => t.id === tid)?.state).toBe('needs')
  })

  it('alike words on a report: refused once, said as a likeness; the same report again goes through', async () => {
    const w = await taskWithSession('Seedling trays', 'Allotment', allotmentLead)
    const first = await report(w, ALIKE, PUMP_PICKS)
    expect(first.status, first.text).toBe(409)
    expect(first.text).toContain('answered what looks like this decision on the card')
    expect(first.text).toContain('Greenhouse pump restart')
    expect(first.text).toContain(`he chose \\"${CHOSE}\\"`)
    const again = await report(w, ALIKE, PUMP_PICKS)
    expect(again.status, again.text).toBe(200)
  })

  it('other words: refused once when the fast model says his answer settles it; NONE, or that switch off, lets it through', async () => {
    // Each writer in a team of its own, so today's team check finds none of the other writers' asks.
    // The words alone find nothing: the switch for the model off, the report goes through and the model is not asked.
    sameAs('Greenhouse pump restart')
    const plain = await taskWithSession('Vine watering', 'Vines', await teamOf('Vines'))
    // (Each writer's own wording: a question one of them already has on his Needs you is refused for the next by the words.)
    expect((await report(plain, OTHER_WORDS.replace('this afternoon', 'tomorrow at dawn'), UPDATE_PICKS)).status).toBe(200)
    expect(judged).toEqual([])
    // The next writers are read against it only once it is on his Needs you.
    await shownOnNeedsYou(plain)
    await setSwitches({ asks_same_by_meaning: true })
    await vi.waitFor(async () => expect(await meaningCheckOn()).toBe(true), { timeout: 5000 })
    try {
      // NONE: it goes through, and the model read his answered card under the answered rule.
      clearMeaningCache()
      sameAs(null)
      const none = await taskWithSession('Hop pruning', 'Hops', await teamOf('Hops'))
      const noneWords = OTHER_WORDS.replace('this afternoon', 'on Sunday evening')
      expect((await report(none, noneWords, UPDATE_PICKS)).status).toBe(200)
      const read = judged.find((i) => i.includes('requests he answered'))
      expect(read, judged.join('\n---\n')).toBeDefined()
      expect(read).toContain(`a card on its Threads "Greenhouse pump restart": ${ASK} He answered: ${CHOSE}`)
      expect(read).toContain(noneWords)
      // What waits on him in other teams is judged apart, under the rule for open requests.
      expect(judged.some((i) => i.includes('open requests') && i.includes('Vine watering'))).toBe(true)
      // SAME: refused once, said as a likeness, naming his card and his choice; again, it goes through.
      clearMeaningCache()
      judged.length = 0
      sameAs('Greenhouse pump restart')
      const w = await taskWithSession('Berry feeding', 'Berries', await teamOf('Berries'))
      const first = await report(w, OTHER_WORDS, UPDATE_PICKS)
      expect(first.status, first.text).toBe(409)
      expect(first.text).toContain('same_ask')
      expect(first.text).toContain('answered what looks like this decision on the card')
      expect(first.text).toContain(`he chose \\"${CHOSE}\\"`)
      const asked = judged.length
      const again = await report(w, OTHER_WORDS, UPDATE_PICKS)
      expect(again.status, again.text).toBe(200)
      expect(judged.length, 'the same write again asks the model nothing new').toBe(asked)
    } finally {
      setMeaningJudgeOverride(null)
      await setSwitches({ asks_same_by_meaning: false })
      await vi.waitFor(async () => expect(await meaningCheckOn()).toBe(false), { timeout: 5000 })
    }
  })

  it('the node that holds his answered card asks the same again: its own Threads are never read, nothing is refused here', async () => {
    const wellsLead = await teamOf('Wells')
    const own = await taskWithSession('Orchard well', 'Wells', wellsLead)
    const ask = 'Drill the orchard well deeper this spring, or wait a season?'
    const wellPicks = ['Wait a season', 'Drill it this spring']
    const card = needsCard(own.id, 'th-feed0004', 'ak-pump0004', ask)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Orchard well depth' }] }, out: null }))
    // He presses his choice from the lead's Threads, as in the first case: the press is filed on the task's card.
    expect((await call('POST', `/api/v1/tasks/${wellsLead}/threads`, { text: 'Wait a season', thread: card.id, ask_id: 'ak-pump0004' })).status).toBeLessThan(300)
    expect((await readThreads(own.id)).threads.find((t) => t.id === card.id)?.messages.at(-1)).toMatchObject({ text: 'Wait a season', answers: { ask_id: 'ak-pump0004' } })
    // Another task asking it is refused: the card is read for everyone else.
    const other = await taskWithSession('Well pump', 'Springs', await teamOf('Springs'))
    const refused = await report(other, ask, wellPicks)
    expect(refused.status, refused.text).toBe(409)
    expect(refused.text).toContain('Orchard well depth')
    // The node itself is told nothing of its own card by this check.
    const r = await report(own, ask, wellPicks)
    expect(r.text).not.toContain('Orchard well depth')
    expect(r.text).not.toContain('he chose')
  })

  it('a private writer: nothing refused', async () => {
    const hold = { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } }
    const w = await taskWithSession('Private greenhouse notes', 'Beans', await teamOf('Beans'), hold)
    const tid = await openCard(w, 'Pump, my own notes')
    const r = await toNeeds(w, tid)
    expect(r.status, r.text).toBe(200)
    expect(r.text).not.toContain('he chose')
    expect(r.text).not.toContain('Greenhouse pump restart')
  })

  it('a private card: its words reach no other task', async () => {
    const hold = { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } }
    const secret = await taskWithSession('Private pump', 'Orchard', orchardLead, hold)
    const ask = 'Cover the private fig tree with fleece tonight, or leave it open to the frost?'
    const card = needsCard(secret.id, 'th-feed0002', 'ak-pump0002', ask)
    await writeThreadsFor(secret.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Private seal' }] }, out: null }))
    expect((await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: 'Cover it', thread: card.id, ask_id: 'ak-pump0002' })).status).toBeLessThan(300)
    // His press is on the record (so the case below proves the rule, not an empty record).
    expect((await readThreads(secret.id)).threads.find((t) => t.id === card.id)?.messages.at(-1)).toMatchObject({ text: 'Cover it', answers: { ask_id: 'ak-pump0002' } })
    const w = await taskWithSession('Fig tree in the yard', 'Figs', await teamOf('Figs'))
    const tid = await openCard(w, 'Seal')
    const r = await toNeeds(w, tid, ask)
    expect(r.status, r.text).toBe(200)
    expect(r.text).not.toContain('Private seal')
    expect(r.text).not.toContain('Cover it')
    // The model reads none of it either: an ask that shares words with the private card and with the
    // pump card is judged against the pump card alone.
    await setSwitches({ asks_same_by_meaning: true })
    await vi.waitFor(async () => expect(await meaningCheckOn()).toBe(true), { timeout: 5000 })
    try {
      clearMeaningCache()
      judged.length = 0
      sameAs(null)
      const asker = await taskWithSession('Fig frost watch', 'Quinces', await teamOf('Quinces'))
      expect((await report(asker, 'Is tonight the night to wrap the private fig tree in fleece against the frost?')).status).toBe(200)
      const read = judged.join('\n')
      expect(read).toContain('Greenhouse pump restart')
      expect(read).not.toContain('Private seal')
      expect(read).not.toContain('Cover it')
      // (The question's own words are on the Figs task's card too, which is not private: the private card is known by its title, its task and his words.)
      expect(read).not.toContain('Private pump')
      expect(read).not.toContain('He answered: Cover')
    } finally {
      setMeaningJudgeOverride(null)
      await setSwitches({ asks_same_by_meaning: false })
      await vi.waitFor(async () => expect(await meaningCheckOn()).toBe(false), { timeout: 5000 })
    }
  })

  it('he asked back instead of choosing: no answer of his, another team\'s ask goes through', async () => {
    const hivesLead = await teamOf('Hives')
    const own = await taskWithSession('Hive frames', 'Hives', hivesLead)
    const ask = 'Replace the old hive frames this month, or keep them one more season?'
    const card = needsCard(own.id, 'th-feed0005', 'ak-pump0005', ask)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Hive frames' }] }, out: null }))
    expect((await call('POST', `/api/v1/tasks/${hivesLead}/threads`, { text: 'Which hive do you mean?', thread: card.id, ask_id: 'ak-pump0005' })).status).toBeLessThan(300)
    expect((await readThreads(own.id)).threads.find((t) => t.id === card.id)?.messages.at(-1)).toMatchObject({ text: 'Which hive do you mean?', answers: { ask_id: 'ak-pump0005' } })
    const r = await report(await taskWithSession('Honey shed', 'Clover', await teamOf('Clover')), ask, ['Keep them one more season', 'Replace them this month'])
    expect(r.status, r.text).toBe(200)
    expect(r.text).not.toContain('he chose')
  })

  it('the card asks a reworded question after his answer: his choice is not put beside words he never saw', async () => {
    const pondsLead = await teamOf('Ponds')
    const own = await taskWithSession('Pond liner', 'Ponds', pondsLead)
    const first = 'Patch the pond liner this week, or drain the pond first?'
    const reworded = 'Buy a whole new pond liner now, or keep patching the old one?'
    const card = needsCard(own.id, 'th-feed0006', 'ak-pump0006', first)
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...card, title: 'Pond liner' }] }, out: null }))
    expect((await call('POST', `/api/v1/tasks/${pondsLead}/threads`, { text: 'Patch it this week', thread: card.id, ask_id: 'ak-pump0006' })).status).toBeLessThan(300)
    // While the card holds what he answered, another team asking it is refused.
    const held = await report(await taskWithSession('Reed bed', 'Reeds', await teamOf('Reeds')), first, ['Patch it this week', 'Drain the pond first'])
    expect(held.status, held.text).toBe(409)
    expect(held.text).toContain('Pond liner')
    // The task asks again on the same card in other words: needs, a new time (the store gives these words an id of their own;
    // words alike keep the old one, which the unit test of answersOn holds).
    await writeThreadsFor(own.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === card.id ? { ...t, state: 'needs', ask: reworded, needsAt: new Date().toISOString(), askId: 'ak-pump0006', options: card.options } as OrgThread : t)) }, out: null }))
    const stored = (await readThreads(own.id)).threads.find((t) => t.id === card.id)!
    expect(stored).toMatchObject({ state: 'needs', ask: reworded })
    // The words he answered are no longer on the card: nothing. The new words wait on him there: said as asked, never as answered.
    const old = await report(await taskWithSession('Lily pads', 'Lilies', await teamOf('Lilies')), first, ['Patch it this week', 'Drain the pond first'])
    expect(old.status, old.text).toBe(200)
    expect(old.text).not.toContain('he chose')
    const now = await report(await taskWithSession('Water lilies', 'Lotus', await teamOf('Lotus')), reworded, ['Keep patching the old one', 'Buy a new liner now'])
    expect(now.status, now.text).toBe(409)
    expect(now.text).toContain('The user is already asked this on the card \\"Pond liner\\"')
    expect(now.text).not.toContain('he chose')
  })

  it('the lookup misses its deadline: nothing is found and the ask goes as today', async () => {
    const w = await taskWithSession('Late watering', 'Sorrel', await teamOf('Sorrel'))
    expect((await repeatOf(w.id, { text: ASK }))?.level).toBe('words')
    expect(await repeatOf(w.id, { text: ASK }, { deadlineMs: 0 })).toBeNull()
  })

  it('a card of another team asks it right now: refused naming that card each time, until the write says how its decision differs', async () => {
    const holder = await taskWithSession('Compost heap', 'Compost', await teamOf('Compost'))
    const ask = 'Turn the compost heap this weekend, or leave it until the rain stops?'
    const picks = ['Leave it until the rain stops', 'Turn it this weekend']
    await writeThreadsFor(holder.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...needsCard(holder.id, 'th-feed0007', 'ak-pump0007', ask), title: 'Compost heap turning' }] }, out: null }))
    const w = await taskWithSession('Leaf mould', 'Mulch', await teamOf('Mulch'))
    const first = await report(w, ask, picks)
    expect(first.status, first.text).toBe(409)
    expect(first.text).toContain('same_ask')
    expect(first.text).toContain('The user is already asked this on the card \\"Compost heap turning\\" (th-feed0007) of Compost heap')
    expect(first.text).toContain('Ask that task for it (task_send: it owes you a reply once he answers) and wait on that.')
    expect(first.text).toContain('send it again with same_ask_reason')
    expect(first.text).not.toContain('he chose')
    expect(first.text).not.toContain('it goes through')
    // Nothing is chosen yet: the same write again would put a second card before him, so it is refused again.
    expect((await report(w, ask, picks)).status).toBe(409)
    const differs = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ask_more: REPLY, ask_kind: 'single', ask_options: reportAskOptions(...picks), ...KIND, same_ask_reason: 'Ours is the leaf mould heap behind the shed, another heap.' }, w.sid)
    expect(differs.status, differs.text).toBe(200)
    // The holder itself, and a task of its own team, are not told by this check (the team's own rules read those).
    expect((await toNeeds(holder, 'th-feed0007', ask)).text).not.toContain('is already asked')
  })

  it('a task of another team asks it on his Needs you right now: refused once naming that task', async () => {
    const holder = await taskWithSession('Water butts', 'Butts', await teamOf('Butts'))
    const ask = 'Buy two more water butts before summer, or make do with the three we have?'
    const picks = ['Make do with the three', 'Buy two more']
    expect((await report(holder, ask, picks)).status).toBe(200)
    await shownOnNeedsYou(holder)
    const w = await taskWithSession('Drip lines', 'Drips', await teamOf('Drips'))
    const first = await report(w, ask, picks)
    expect(first.status, first.text).toBe(409)
    expect(first.text).toContain('The user is already asked this on the Needs you of Water butts')
    expect((await report(w, ask, picks)).status).toBe(409)
  })

  it('the one that asked first keeps its ask: a later card of another team is never held against it', async () => {
    const firstAsker = await taskWithSession('Bean poles', 'Beans', await teamOf('Beans'))
    const ask = 'Cut new bean poles from the hazel this month, or buy bamboo canes instead?'
    const picks = ['Cut hazel poles this month', 'Buy bamboo canes']
    expect((await report(firstAsker, ask, picks)).status).toBe(200)
    await shownOnNeedsYou(firstAsker)
    // Another team puts the same question up after it.
    const later = await taskWithSession('Hazel coppice', 'Coppice', await teamOf('Coppice'))
    await writeThreadsFor(later.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...needsCard(later.id, 'th-feed0008', 'ak-pump0008', ask), title: 'Hazel for poles', needsAt: new Date().toISOString() }] }, out: null }))
    // Its report written again, and the same question on a card of its own: neither gives way.
    const again = await report(firstAsker, ask, picks)
    expect(again.status, again.text).toBe(200)
    const own = await toNeeds(firstAsker, await openCard(firstAsker, 'Bean poles for the summer'), ask)
    expect(own.text).not.toContain('is already asked')
    // A third team asking it now is sent to a place that asks it.
    const third = await report(await taskWithSession('Runner beans', 'Runners', await teamOf('Runners')), ask, picks)
    expect(third.status, third.text).toBe(409)
    expect(third.text).toContain('The user is already asked this')
  })

  it('a card of a task that is complete, and a question of two words, hold nothing', async () => {
    const done = await taskWithSession('Cold frame', 'Frames', await teamOf('Frames'))
    const ask = 'Glaze the cold frame with glass again, or switch to polycarbonate sheets?'
    await writeThreadsFor(done.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...needsCard(done.id, 'th-feed0009', 'ak-pump0009', ask), title: 'Cold frame glazing' }] }, out: null }))
    await updateTaskRaw(done.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
    expect((await report(await taskWithSession('Seed trays', 'Trays', await teamOf('Trays')), ask, ['Glaze it with glass', 'Switch to polycarbonate'])).status).toBe(200)
    // "Proceed now?" on two teams' cards is two decisions: too few words to read by the words.
    const short = await taskWithSession('Nettle feed', 'Nettles', await teamOf('Nettles'))
    await writeThreadsFor(short.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { ...needsCard(short.id, 'th-feed000a', 'ak-pump000a', 'Proceed now?'), title: 'Nettle feed brewing' }] }, out: null }))
    expect((await report(await taskWithSession('Comfrey bed', 'Comfrey', await teamOf('Comfrey')), 'Proceed now?')).text).not.toContain('is already asked')
  })

  it('an answer older than 7 days: nothing', async () => {
    const old = await taskWithSession('Old pump', 'Orchard', orchardLead)
    const ask = 'Drain the rain barrels before the frost, or leave them full this year?'
    const card: OrgThread = {
      ...needsCard(old.id, 'th-feed0003', 'ak-pump0003', ask), state: 'working', options: undefined, needsAt: ago(9 * 24 * 60), createdAt: ago(9 * 24 * 60),
      messages: [{ id: 'tm-feed0003', at: ago(8 * 24 * 60), text: 'Drain them', via: 'follow-up', delivery: { state: 'delivered', at: ago(8 * 24 * 60) }, answers: { ask_id: 'ak-pump0003' } }],
    } as OrgThread
    await writeThreadsFor(old.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
    const w = await taskWithSession('Rain barrels', 'Barrels', await teamOf('Barrels'))
    const tid = await openCard(w, 'Barrels')
    const r = await toNeeds(w, tid, ask)
    expect(r.status, r.text).toBe(200)
  })

  it('its own card for the decision its Needs you already asks, in other words with the same choices: refused until it says the ask word for word, or how it differs', async () => {
    await setSwitches({ threads_reply_tag: true })
    await vi.waitFor(async () => expect(await replyTagOn()).toBe(true), { timeout: 5000 })
    try {
      const w = await taskWithSession('Tomato planting', 'Tomatoes', await teamOf('Tomatoes'))
      const ask = 'Raised bed or planting straight in the ground for the tomatoes?'
      const reworded = 'Pick where the tomatoes go: in a raised bed, or planted straight in the ground?'
      const beds = choiceOptions('Raised bed', 'In the ground')
      const put = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ask_more: REPLY, ask_kind: 'single', ask_options: beds, ...KIND }, w.sid)
      expect(put.status, put.text).toBe(200)
      expect((await getTask(w.id)).status_report?.ask_id).toMatch(/^ask-/)
      // A new card in needs, by its own session (thread_create: its question is its summary's first sentence), and a card of its made earlier moved to needs (thread_update).
      const make = (title: string, words: string, more: Record<string, unknown> = {}) =>
        call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: 'The tomato seedlings have four true leaves.', from: 'task', state: 'needs', reply: `${words} ${REPLY}`, options: beds, ...KIND, ...more }, w.sid)
      const card = (tid: string, words: string, more: Record<string, unknown> = {}) =>
        call('PATCH', `/api/v1/tasks/${w.id}/threads/${tid}`, { state: 'needs', ask: words, reply: REPLY, options: beds, ...KIND, ...more }, w.sid)
      // Walnut puts the task's ask on a card of its own once its status is derived: the cards are counted after that.
      await shownOnNeedsYou(w)
      await vi.waitFor(async () => expect((await readThreads(w.id)).threads.some((t) => t.reportAsk)).toBe(true), { timeout: 10_000 })
      const before = (await readThreads(w.id)).threads.length
      const first = await make('Where the tomatoes go', reworded)
      expect(first.status, first.text).toBe(409)
      expect(first.text).toContain('same_ask')
      expect(first.text).toContain(`your own Needs you asks this decision already, in other words with the same choices (\\"${ask}\\")`)
      // Not once only: the same write again would still put the decision in two places.
      expect((await make('Where the tomatoes go', reworded)).status).toBe(409)
      expect((await readThreads(w.id)).threads.length).toBe(before)
      expect((await readThreads(w.id)).threads.some((t) => t.title === 'Where the tomatoes go')).toBe(false)
      // A card made earlier, not the place Walnut keeps the task's ask on, moved to needs with those words: the same.
      const a1 = await openCard(w, 'Tomato seedlings')
      const a2 = await openCard(w, 'Tomato stakes')
      const place = (await readThreads(w.id)).threads.find((t) => t.reportAsk)?.id
      const free = [a1, a2].find((id) => id !== place)!
      const moved = await card(free, reworded)
      expect(moved.status, moved.text).toBe(409)
      expect(moved.text).toContain('your own Needs you asks this decision already')
      // Other choices are another decision by this rule, and a write that says how it differs goes through.
      const others = await call('PATCH', `/api/v1/tasks/${w.id}/threads/${free}`, { state: 'needs', ask: reworded, reply: REPLY, options: choiceOptions('Greenhouse', 'Polytunnel'), ...KIND }, w.sid)
      expect(others.status, others.text).toBe(200)
      // That card, waiting on him now, reworded by its author into the task's own ask (the same choices): refused too.
      const back = await call('PATCH', `/api/v1/tasks/${w.id}/threads/${free}`, { ask: reworded, options: beds, decision: 'same' }, w.sid)
      expect(back.status, back.text).toBe(409)
      expect(back.text).toContain('your own Needs you asks this decision already')
      // A write that says its decision is a new one has said how it stands, as a card line does (decision="new" is never braked).
      expect((await call('PATCH', `/api/v1/tasks/${w.id}/threads/${free}`, { ask: reworded, options: beds, decision: 'new' }, w.sid)).text).not.toContain('your own Needs you asks this decision already')
      expect((await make('The second tomato bed', reworded, { same_ask_reason: 'This card is about the second bed, by the shed, another bed.' })).text).not.toContain('your own Needs you asks this decision already')
      // Word for word, the card is that decision: not refused by this rule (the two are one place).
      expect((await make('Tomato bed choice', ask)).text).not.toContain('your own Needs you asks this decision already')
      // Another task's session is not this rule's: its card is read by the team's and the org's checks only.
      const other = await taskWithSession('Tomato feed', 'Tomatoes', w.id)
      const theirs = await card2(other, await openCard(other, 'Tomato beds'), reworded, beds)
      expect(theirs.text).not.toContain('your own Needs you asks this decision already')
      // The other order: a card of its own asks first, then its report is set asking that decision in other words.
      const s = await taskWithSession('Squash planting', 'Squash', await teamOf('Squash'))
      const squash = 'Raised bed or planting straight in the ground for the squash?'
      const squashAgain = 'Pick where the squash go: in a raised bed, or planted straight in the ground?'
      const up = await call('POST', `/api/v1/tasks/${s.id}/threads/open`, { title: 'Where the squash go', text: 'The squash seedlings have four true leaves.', from: 'task', state: 'needs', reply: `${squash} ${REPLY}`, options: beds, ...KIND }, s.sid)
      expect(up.status, up.text).toBe(201)
      const set = (more: Record<string, unknown> = {}) => call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'needs', ask: squashAgain, ask_more: REPLY, ask_kind: 'single', ask_options: beds, ...KIND, ...more }, s.sid)
      const held = await set()
      expect(held.status, held.text).toBe(409)
      expect(held.text).toContain('asks him this decision already, in other words with the same choices')
      expect(held.text).toContain('leave the ask out of your report')
      expect((await set()).status).toBe(409)
      expect((await set({ same_ask_reason: 'This is the second squash bed by the shed, another bed.' })).status).toBe(200)
      // The ask it shows now, written again, is not held back again.
      expect((await set()).text).not.toContain('asks him this decision already')
    } finally {
      await setSwitches({ threads_reply_tag: false })
      await vi.waitFor(async () => expect(await replyTagOn()).toBe(false), { timeout: 5000 })
    }
  })

  it('the switch off: today\'s behaviour, nothing checked', async () => {
    await setSwitches({ asks_once_across_org: false })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    const herbLead = await teamOf('Herbs')
    const w = await taskWithSession('South greenhouse watering', 'Herbs', herbLead)
    const tid = await openCard(w, 'Pump for the south greenhouse')
    const r = await toNeeds(w, tid)
    expect(r.status, r.text).toBe(200)
    expect(r.text).not.toContain('he chose')
    expect(r.text).not.toContain('Greenhouse pump restart')
    const trays = await taskWithSession('Trays two', 'Herbs', herbLead)
    const rep = await report(trays, ALIKE, PUMP_PICKS)
    expect(rep.status, rep.text).toBe(200)
    await setSwitches({ asks_once_across_org: true })
  })
})
