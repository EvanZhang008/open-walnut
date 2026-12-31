/**
 * A request came to one team and another team did the work: the task that did it wrote the answer and the decision
 * on the card of the first team, where the user reads it, and names that card as the place that asks its decision.
 * The card is on no Threads list of its own team, so the pointer was refused and Walnut opened a second card with the
 * same choices beside the first (src/core/decision-owner.ts otherTeamCard, cardInReach).
 *
 *   Orchard lead -> its card, about a request of the user's
 *   a task of Allotment -> writes the decision on that card, and points at it
 *
 * What's real: server, stores, the report and thread routes, the status sync, the turn-end answer. Mocked: constants, the
 * Claude CLI (no session runs), the send into a session (kept, to read the note). The data is made up.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-points-at-other-team-card-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, mergeThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { saidInHoldBox } from '../../src/core/sessions/hold-box.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'

type Own = { id: string; sid: string; title: string }
const KIND = { user_kind: 'irreversible', user_kind_why: 'Seed sown this week cannot be taken back out of the bed' }
const MORE = 'The beds are dug and the seed is on the bench. I recommend sowing on Saturday while the soil is still workable; waiting means a later harvest.'
let base = ''
let n = 0
let lead = ''
let other = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

async function subtask(title: string, parent = lead): Promise<Own> {
  n += 1
  const id = (await addTask({ title, project: 'Allotment', parent_task_id: parent } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, 'Allotment', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return { id, sid, title }
}

/** A card of the other team's lead as that lead wrote it, about the tasks in `tasks`. */
const card = (id: string, askId: string, ask: string, tasks: string[] = []): OrgThread => ({
  id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId, tasks, needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${other}`,
  reply: 'The details are on this card. Say which you want.', replyAt: ago(30), reply_by: `task:${other}`,
  opener: { text: 'A decision about the trees.', at: ago(31), from: 'node', by: `task:${other}` }, messages: [],
} as OrgThread)
const putCard = (c: OrgThread) => writeThreadsFor(other, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))
const changeCard = (id: string, over: Partial<OrgThread>) =>
  writeThreadsFor(other, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...over, updatedAt: new Date().toISOString() } as OrgThread : t)) }, out: null, changed: { kind: 'updated', threadId: id } }))
const cardOf = async (id: string) => (await readThreads(other)).threads.find((t) => t.id === id)!

const words = (s: Own) => `${s.title} cannot start until you have said how.`
const pointAt = (s: Own, sameAs: string) => call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'needs', ask: words(s), same_as: sameAs, ...KIND, ask_more: MORE }, s.sid)
const turnEnd = (s: Own, same: string | null, at = Date.now()) => applyStatusAnswer(s.id, s.sid, readStatusReport(
  `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${words(s)}\nFOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}\n${same ? `FOR_USER_ASK_SAME: ${same}\n` : ''}FOR_USER_NOW: ready to dig`)!, at)

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  await new Promise((r) => setTimeout(r, 300))
}
const sentTo = (sid: string) => sent.filter((m) => m.sid === sid)
/** The cards on the task's own Threads that put a question to him (a report's question is held in `reportAsk`): the second place he would be asked at. */
const ownAsks = async (s: Own) => (await readThreads(s.id)).threads.filter((t) => !t.closed && (t.state === 'needs' || !!t.reportAsk))

/** He is asked at the other team's card alone. */
async function waitsThere(s: Own, threadId: string): Promise<void> {
  await settle()
  const t = await getTask(s.id)
  expect(t.status_report?.decision_owner).toMatchObject({ taskId: other, thread: threadId })
  expect(t.status_report?.same_as_unbound).toBeUndefined()
  expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: other, team: true, elsewhere: true, ask: '' } })
  expect(t.user_status?.sameAsk?.answered).toBeUndefined()
  expect(await ownAsks(s)).toEqual([])
}

/** He asked the other team's lead; the task that did the work wrote its result and the decision on that card. */
async function wroteOn(s: Own, text: string, ask: string): Promise<string> {
  const filed = await fileThreadMessage(other, { text, via: 'chat', at: ago(40) } as never)
  const id = filed.thread.id
  const r = await call('PATCH', `/api/v1/tasks/${s.id}/threads/${id}`, {
    state: 'needs', reply: `The soil is tested. ${ask}`, ask, options: [{ label: 'Yes, this week', recommended: true }, { label: 'No, leave it' }], ...KIND,
  }, s.sid)
  expect(r.status, r.text).toBe(200)
  return id
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  expect((await call('PUT', '/api/config', { experimental: LIVE_THREADS_FLAGS })).status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow() && eachMessageRead()).toBe(true), { timeout: 10_000 })
  lead = (await ensureProjectLead('Allotment')).id
  other = (await ensureProjectLead('Orchard')).id
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task leaves its decision to a card of another team', () => {
  it('the card it wrote the decision on itself: one place asks him, before and after a turn end, and his answer is told once', async () => {
    const s = await subtask('Pear graft')
    const id = await wroteOn(s, 'Can the old pear be grafted this winter?', 'Graft the old pear this week?')
    // As such a card is stored: no decision id of a report, only the one the card gave itself.
    expect((await cardOf(id)).askId).toMatch(/^ak-/)
    await changeCard(id, { tasks: [] })
    const r = await pointAt(s, id)
    expect(r.status, r.text).toBe(200)
    await waitsThere(s, id)
    // Not one word of the other team's card is kept on this task.
    expect(JSON.stringify((await getTask(s.id)).status_report!.decision_owner)).not.toMatch(/pear|week/i)
    // The question at its turn's end names the card, and an answer that names it, or the lead, stays there.
    expect(await sameAskQuestionFor(s.id)).toContain(`[${other}]`)
    expect(await sameAskQuestionFor(s.id)).toContain(`its card ${id}`)
    for (const [i, same] of [id, other, null].entries()) {
      expect(await turnEnd(s, same, Date.now() + i * 600_000)).toBeTruthy()
      await waitsThere(s, id)
    }
    expect(sentTo(s.sid)).toEqual([])
    await replyOnThread({ viewer: other, node: other, threadId: id, text: 'Yes, but only the north branch.', askId: (await cardOf(id)).askId!, by: 'human', at: new Date().toISOString() })
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ sameAsk: { id: other, answered: true } })
    await vi.waitFor(() => expect(sentTo(s.sid)).toHaveLength(1), { timeout: 10_000 })
    expect(sentTo(s.sid)[0]!.text).toContain(id)
    expect(await ownAsks(s)).toEqual([])
    await settle()
    expect(sentTo(s.sid)).toHaveLength(1)
  })

  it('first named at a turn end: no card of its own is opened', async () => {
    const s = await subtask('Plum prop')
    const id = await wroteOn(s, 'Will the plum need a prop?', 'Prop the plum with a stake?')
    expect(await turnEnd(s, id)).toBeTruthy()
    await waitsThere(s, id)
  })

  it('a card of its own that asked it already comes off once it names the other team\'s card', async () => {
    const s = await subtask('Quince fence')
    const id = await wroteOn(s, 'Can the quince go by the fence?', 'Move the quince to the fence?')
    expect(await turnEnd(s, null)).toBeTruthy()
    await settle()
    await vi.waitFor(async () => expect(await ownAsks(s)).toHaveLength(1), { timeout: 10_000 })
    const r = await pointAt(s, id)
    expect(r.status, r.text).toBe(200)
    await waitsThere(s, id)
  })

  it('a card that lists it, by its id or by the other lead\'s; it holds when the card lists it no more, and ends with the card', async () => {
    const s = await subtask('Fig wall')
    await putCard(card('th-0c0d0001', 'ask-figs0001', 'Net the figs before the birds get them?', [s.id]))
    expect((await pointAt(s, other)).status).toBe(200)
    await waitsThere(s, 'th-0c0d0001')
    expect((await getTask(s.id)).status_report?.decision_owner?.decisionId).toBe('ask-figs0001')
    await changeCard('th-0c0d0001', { tasks: [] })
    await waitsThere(s, 'th-0c0d0001')
    await changeCard('th-0c0d0001', { state: 'answered', closed: { how: 'acked', at: new Date().toISOString(), by: `task:${other}` } })
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'needs', ask: words(s) })
  })

  it('two cards of that lead list it: the lead\'s id is refused with their ids', async () => {
    const s = await subtask('Medlar bed')
    await putCard(card('th-0c0d0002', 'ask-medl0001', 'Prune the medlar hard?', [s.id]))
    await putCard(card('th-0c0d0003', 'ask-medl0002', 'Feed the medlar in spring?', [s.id]))
    const r = await pointAt(s, other)
    expect(r.status).toBe(409)
    expect(r.text).toContain('name you (th-0c0d0002, th-0c0d0003)')
    expect((await pointAt(s, 'th-0c0d0003')).status).toBe(200)
    await waitsThere(s, 'th-0c0d0003')
  })

  it('a card that has nothing of it, a closed one and one of another area are refused, and its own ask stays with him', async () => {
    const s = await subtask('Cherry net')
    await putCard(card('th-0c0d0004', 'ask-cher0001', 'Sell the cherries at the gate?'))
    await putCard({ ...card('th-0c0d0005', 'ask-cher0002', 'Net the cherry in May?', [s.id]), closed: { how: 'acked', at: ago(1), by: `task:${other}` } } as OrgThread)
    for (const id of ['th-0c0d0004', 'th-0c0d0005', other]) expect((await pointAt(s, id)).status, id).toBe(409)
    await putCard(card('th-0c0d0006', 'ask-cher0003', 'Net the cherry in June?', [s.id]))
    await updateTaskRaw(s.id, { router_area_id: 'area-garden' } as never, { source: 'test' })
    expect((await pointAt(s, 'th-0c0d0006')).status).toBe(409)
    expect(await turnEnd(s, 'th-0c0d0004')).toBeTruthy()
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'needs' })
    expect((await getTask(s.id)).status_report?.same_as_unbound).toContain('th-0c0d0004')
  })

  it('the card is merged into another one of that lead: it is still where he is asked', async () => {
    const s = await subtask('Walnut row')
    await putCard({ ...card('th-0c0d0007', 'ask-waln0001', 'Fell the third tree in the row?', [s.id]), createdAt: ago(5) } as OrgThread)
    await putCard(card('th-0c0d0008', 'ask-waln0001', 'Fell the third tree in the row?'))
    expect((await pointAt(s, 'th-0c0d0007')).status).toBe(200)
    await waitsThere(s, 'th-0c0d0007')
    await mergeThread(other, 'th-0c0d0007', 'th-0c0d0008', `task:${other}`)
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: other, elsewhere: true } })
    expect(await ownAsks(s)).toEqual([])
  })

  it('a teammate that waits on the task goes on waiting on it', async () => {
    const s = await subtask('Apple store')
    const mate = await subtask('Apple crates')
    await putCard(card('th-0c0d0009', 'ask-appl0001', 'Rent the cold store for the apples?', [s.id]))
    expect((await pointAt(s, 'th-0c0d0009')).status).toBe(200)
    await waitsThere(s, 'th-0c0d0009')
    const r = await pointAt(mate, s.id)
    expect(r.status, r.text).toBe(200)
    await settle()
    expect((await getTask(mate.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: s.id } })
    expect(await ownAsks(mate)).toEqual([])
    await replyOnThread({ viewer: other, node: other, threadId: 'th-0c0d0009', text: 'Rent it until March.', askId: 'ask-appl0001', by: 'human', at: new Date().toISOString() })
    await settle()
    await vi.waitFor(() => expect([sentTo(s.sid).length, sentTo(mate.sid).length]).toEqual([1, 1]), { timeout: 10_000 })
    expect(sentTo(s.sid)[0]!.text).toContain('Rent it until March.')
    for (const t of [s, mate]) expect(await ownAsks(t)).toEqual([])
  })

  it('a card of a lead kept local that it wrote on and that does not list it: refused, for it could not read his answer there', async () => {
    const s = await subtask('Rowan gap')
    const id = await wroteOn(s, 'Is there room for a rowan?', 'Plant a rowan in the gap?')
    await changeCard(id, { tasks: [] })
    await updateTaskRaw(other, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } } as never, { source: 'test' })
    try {
      expect((await call('GET', `/api/v1/tasks/${s.id}/threads/${id}`, undefined, s.sid)).status).toBe(403)
      expect((await pointAt(s, id)).status).toBe(409)
    } finally { await updateTaskRaw(other, { sync_hold: null } as never, { source: 'test' }) }
    expect((await pointAt(s, id)).status).toBe(200)
  })

  it('its last turn ended with nothing said of how it stands, and he answers there after: the task is told, on another team\'s card and on its own lead\'s', async () => {
    for (const [n, node] of [other, lead].entries()) {
      const s = await subtask(`Lupin seed ${n}`), id = `th-0c0d00e${n}`, askId = `ask-lupi000${n}`
      const its = { ...card(id, askId, `Save the lupin seed ${n}?`, [s.id]), by: `task:${node}`, reply_by: `task:${node}` } as OrgThread
      await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads, its] }, out: null, changed: { kind: 'updated', threadId: id } }))
      expect((await pointAt(s, id)).status).toBe(200)
      await settle()
      expect((await getTask(s.id)).user_status?.sameAsk?.id).toBe(node)
      // He wrote to it since, and that turn's status question got no answer: the report is an older turn's, and its ask reads as over.
      const r = (await getTask(s.id)).status_report!
      await updateTaskRaw(s.id, { phase: 'NEED_ACTION', phase_changed_at: new Date().toISOString(), status_report: { ...r, at: ago(5), turn_ended_at: ago(5), own_move: undefined } } as never, { source: 'test' })
      await updateSessionRecord(s.sid, { humanInputAt: ago(3) } as never)
      await settle()
      expect((await getTask(s.id)).user_status?.sameAsk).toBeUndefined()
      await replyOnThread({ viewer: node, node, threadId: id, text: 'Save half of it.', askId, by: 'human', at: new Date().toISOString() })
      await vi.waitFor(async () => { await runCardAnswers(); expect(sentTo(s.sid)).toHaveLength(1) }, { timeout: 10_000 })
      expect(sentTo(s.sid)[0]!.text).toContain('Save half of it.')
      await runCardAnswers()
      expect(sentTo(s.sid)).toHaveLength(1)
    }
  })

  it('he asks back there and that lead asks the same question again: a task the card does not list may leave it there again', async () => {
    const s = await subtask('Tansy edge')
    const id = await wroteOn(s, 'Which side is the tansy on?', 'Cut the tansy back?')
    await changeCard(id, { tasks: [] })
    expect((await pointAt(s, id)).status).toBe(200)
    await waitsThere(s, id)
    await replyOnThread({ viewer: other, node: other, threadId: id, text: 'Which side do you mean?', askId: (await cardOf(id)).askId!, by: 'human', at: new Date().toISOString() })
    await settle()
    await vi.waitFor(() => expect(sentTo(s.sid)).toHaveLength(1), { timeout: 10_000 })
    const sid = '99999999-aaaa-4bbb-8ccc-eeeeeeeeeeee'
    await createSessionRecord(sid, other, 'Orchard', WALNUT_HOME)
    for (const body of [{ state: 'answered', reply: 'The north side, by the shed.' }, { state: 'needs', reply: 'The north side. Cut the tansy back?', ask: 'Cut the tansy back?', options: [{ label: 'Yes, this week', recommended: true }, { label: 'No, leave it' }], ...KIND }]) {
      const r = await call('PATCH', `/api/v1/tasks/${other}/threads/${id}`, body, sid)
      expect(r.status, r.text).toBe(200)
    }
    await settle()
    const r = await pointAt(s, id)
    expect(r.status, r.text).toBe(200)
    await waitsThere(s, id)
    // Another question on that card is none it left there.
    await changeCard(id, { ask: 'Sell the tansy at the gate?', askId: 'ask-tans0009', reply: 'Sell the tansy at the gate?' })
    expect((await pointAt(s, id)).status).toBe(409)
  })

  it('what he says in the box a close left him goes on that card only where its lead may be told it', async () => {
    const HOLD = { target: 'local', state: 'private', by: 'user', at: ago(1) }
    for (const [n, own] of [false, true].entries()) {
      const s = await subtask(`Thyme path ${n}`), id = `th-0c0d00d${n}`
      await putCard(card(id, `ask-thym000${n}`, `Lay the thyme path ${n}?`, [s.id]))
      expect((await pointAt(s, id)).status).toBe(200)
      await waitsThere(s, id)
      const r = (await getTask(s.id)).status_report!, item = r.ask!
      await updateTaskRaw(s.id, { ...(own ? { sync_hold: HOLD } : {}), result_report: { result: 'Dug.', at: ago(2), by: `task:${s.id}`, not_done: [item], owed: { items: [item], ask: item, at: ago(2), by: `task:${s.id}`, ids: { [item]: r.ask_id! }, item_ids: { [item]: `hold-00000000000${n}` } } } } as never, { source: 'test' })
      expect(await saidInHoldBox(s.id, { id: `qm-thyme-${n}`, sessionId: s.sid, text: 'Lay it in flat stones.' }, { ask: `hold-00000000000${n}` } as never)).toBe(true)
      const now = await cardOf(id)
      expect(JSON.stringify(now).includes('flat stones'), `private: ${own}`).toBe(!own)
      // Not said there, the question is still before him on the card: it is never lost.
      expect(now.state === 'needs' && !now.closed, `private: ${own}`).toBe(own)
    }
  })

  it('a card its private task keeps from this one: refused word for word as an id nothing has, and the turn-end question does not name it', async () => {
    const s = await subtask('Sorrel patch')
    const HOLD = { target: 'local', state: 'private', by: 'user', at: ago(1) }
    const refusal = async (id: string) => { const r = await pointAt(s, id); expect(r.status, id).toBe(409); return r.text.replaceAll(id, 'ID') }
    const open = await wroteOn(s, 'Is the sorrel too sour?', 'Dig the sorrel out?')
    const over = await wroteOn(s, 'Is the sorrel in the shade?', 'Move the sorrel into the sun?')
    await changeCard(open, { tasks: [] })
    await changeCard(over, { tasks: [], closed: { how: 'acked', at: ago(1), by: `task:${other}` } } as Partial<OrgThread>)
    expect((await pointAt(s, open)).status).toBe(200)
    await waitsThere(s, open)
    // The same holds for a private task of its own team that works in another project, and for the other team's task under a private one, on whose card it wrote the question.
    const mate = (await addTask({ title: 'Cellar key', project: 'Cellar', parent_task_id: lead } as never)).task.id
    const kept = (await addTask({ title: 'Cellar door', project: 'Orchard', parent_task_id: other } as never)).task.id
    const under = (await addTask({ title: 'Cellar shelf', project: 'Orchard', parent_task_id: kept } as never)).task.id
    for (const [node, id, by] of [[mate, 'th-0c0d00c1', `task:${mate}`], [under, 'th-0c0d00c2', `task:${s.id}`]] as const) {
      await updateTaskRaw(node, { threads_on: true } as never, { source: 'test' })
      await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [{ ...card(id, `ask-${id.slice(3)}`, 'Where is the cellar key kept?'), by, reply_by: by } as OrgThread] }, out: null, changed: { kind: 'updated', threadId: id } }))
    }
    // Without the marks the card it wrote on is one it may name.
    expect((await pointAt(s, 'th-0c0d00c2')).status).toBe(200)
    expect((await pointAt(s, open)).status).toBe(200)
    await waitsThere(s, open)
    for (const node of [mate, kept, other]) await updateTaskRaw(node, { sync_hold: HOLD } as never, { source: 'test' })
    try {
      const question = await sameAskQuestionFor(s.id)
      expect(question).toContain(`[${other}]`)
      for (const told of [open, over, 'sorrel out', 'too sour', 'Orchard', 'th-0c0d00c', 'cellar key']) expect(question, told).not.toContain(told)
      const t = await subtask('Sorrel soup')
      const nothing = await refusal('th-0c0dffff')
      for (const id of [open, over, 'th-0c0d00c1', 'th-0c0d00c2']) {
        if (id !== open) expect(await refusal(id), id).toBe(nothing)
        const r = await pointAt(t, id)
        expect([r.status, r.text.replaceAll(id, 'ID').replaceAll(t.title, s.title)], id).toEqual([409, nothing])
      }
      for (const id of [other, mate]) expect((await pointAt(t, id)).text, id).not.toMatch(/th-(?!\.)|Orchard|Cellar/)
    } finally { await updateTaskRaw(other, { sync_hold: null } as never, { source: 'test' }) }
  })

  it('a lead kept local: the task is told of the card by ids and of his answer, never of the card\'s words', async () => {
    const s = await subtask('Hazel hedge')
    await putCard(card('th-0c0d000a', 'ask-haze0001', 'Lay the hazel along the lane?', [s.id]))
    await updateTaskRaw(other, { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } } as never, { source: 'test' })
    try {
      expect((await pointAt(s, 'th-0c0d000a')).status).toBe(200)
      await waitsThere(s, 'th-0c0d000a')
      const t = await getTask(s.id)
      expect(t.user_status?.sameAsk?.title).toBe(`the task ${other}`)
      expect(JSON.stringify(t)).not.toMatch(/along the lane|Orchard/)
      await replyOnThread({ viewer: other, node: other, threadId: 'th-0c0d000a', text: 'Along the lane, both sides.', askId: 'ask-haze0001', by: 'human', at: new Date().toISOString() })
      await settle()
      await vi.waitFor(() => expect(sentTo(s.sid)).toHaveLength(1), { timeout: 10_000 })
      expect(sentTo(s.sid)[0]!.text).toContain(`card th-0c0d000a of the task ${other}`)
      expect(sentTo(s.sid)[0]!.text).not.toMatch(/Lay the hazel|Orchard/)
    } finally { await updateTaskRaw(other, { sync_hold: null } as never, { source: 'test' }) }
    await settle()
    expect((await getTask(s.id)).user_status?.sameAsk).toMatchObject({ answered: true, title: expect.stringContaining('Orchard') })
  })
})
