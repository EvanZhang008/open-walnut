/**
 * A task whose decision an open letter already asks points at that letter
 * (src/core/sessions/letter-pointer.ts, letter-answered.ts, src/core/decision-owner.ts).
 *
 * The incident of 2026-12-24, on invented garden data: Walnut's own letter asked for a new sign-in,
 * and hours later a task stopped by the same thing named "another place" at its turn's end. A letter
 * could not be named, so the ask went on his Needs you a second time. Here the sign-in is a
 * "greenhouse door code", and the other machine is the "potting-shed".
 *
 * What's real: server, task store, inbox, the report route, the status sync, the status question and
 * the store of its answer. Mocked: constants, the Claude CLI (no session runs), the send into a session
 * (kept, to read the note), and a machine's proper name where a test gives it one.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { followPlaceOf } from '../helpers/standing-mark.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-points-at-letter-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
const failNext = { on: false }
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    if (failNext.on) { failNext.on = false; throw new Error('store busy') }
    sent.push({ sid, text })
    return { queued: true }
  }),
}))
/** Machines that got another proper name (hosts/credential-host.ts), as when two of its names are found to be one. */
const properNames = new Map<string, string>()
vi.mock('../../src/core/hosts/credential-host.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/hosts/credential-host.js')>()
  return { ...real, credentialHost: (host: string, config: never) => { const name = properNames.get(host); return name ? Promise.resolve({ host: name, label: name }) : real.credentialHost(host, config) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { getLetter, narrowSignIn, sendLetter, setArchived, settleLetter } from '../../src/core/human-inbox/store.js'
import { answerLetterAndDeliver, humanReplyAndDeliver, withdrawLetterAndAnnounce } from '../../src/core/human-inbox/letter-ops.js'
import type { LetterRecord, NewLetter } from '../../src/core/human-inbox/types.js'
import { log } from '../../src/logging/index.js'

const PROJECT = 'Allotment'
const KIND = { user_kind: 'irreversible', user_kind_why: 'Seed sown this week cannot be taken back out of the bed' }
const MORE = 'The beds are dug and the seed is on the bench. I recommend sowing on Saturday while the soil is still workable; waiting means a later harvest.'

let base = ''
let n = 0
let lead = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** Modules of this change, by a path the build does not follow, so the file still loads on a tree without them. */
const added = <T>(p: string): Promise<T> => import(/* @vite-ignore */ p) as Promise<T>
const clock = async () => (await added<{ runLetterEnds(): Promise<string[]> }>('../../src/core/sessions/letter-answered.js')).runLetterEnds()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

interface Worker { id: string; sid: string; title: string }
/** A task with an idle session of its own on this machine. */
async function worker(title: string, over: Record<string, unknown> = {}, place: { project?: string; parent?: string } = {}): Promise<Worker> {
  n += 1
  const project = place.project ?? PROJECT
  const id = (await addTask({ title, project, parent_task_id: place.parent ?? lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, ...over } as never, { source: 'test' })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  return { id, sid, title }
}

const WALNUT = { sessionId: 'external', host: 'local' }
/** Walnut's own letter asking for a new door code, in the shape of its sign-in letters: a review with no buttons. */
const codeLetter = (subject: string, ask: NewLetter['credentialAsk'] = { host: '__local__', kind: 'login' }): Promise<LetterRecord> =>
  sendLetter({ subject, type: 'review', markdown: 'The greenhouse door code has run out. Please set a new one.', sender: WALNUT, credentialAsk: ask } as NewLetter)
/** A decision letter of another task. */
const decisionLetter = (from: Worker, subject: string): Promise<LetterRecord> =>
  sendLetter({ subject, type: 'action_required', markdown: 'Both are on the bench. Which do you want?', sender: { sessionId: from.sid, host: 'local', taskId: from.id, taskTitle: from.title }, actions: [{ id: 'bark', label: 'Bark' }, { id: 'straw', label: 'Straw' }] } as NewLetter)

const pointAt = (s: Worker, sameAs: string, ask = `${s.title} cannot start until you have said how.`) =>
  call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'needs', ask, same_as: sameAs, ...KIND, ask_more: MORE }, s.sid)
/** The answer of the status question at a turn's end, naming `same`; `askId`: the id it gives for the question it means. */
const turnEnds = (s: Worker, same: string, ask = `${s.title} cannot start until you have said how.`, askId = '') =>
  applyStatusAnswer(s.id, s.sid, readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ask}\nFOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}\n${askId ? `FOR_USER_ASK_ID: ${askId}\n` : ''}FOR_USER_ASK_SAME: ${same}\nFOR_USER_NOW: ready to start`)!, Date.now(), { bound: { sid: s.sid, since: new Date().toISOString() } })

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  // The note is sent after the pass, not inside it.
  await new Promise((r) => setTimeout(r, 300))
}
/** The notes about a letter that went into its session. */
const notes = (s: { sid: string }) => sent.filter((m) => m.sid === s.sid && m.text.includes('lt-')).map((m) => m.text)

async function waitsOn(s: Worker, l: LetterRecord): Promise<void> {
  await settle()
  const t = await getTask(s.id)
  expect(t.status_report?.decision_owner).toMatchObject({ taskId: l.id, letter: l.id })
  expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: l.id, letter: true }, waitingOn: `the same decision, asked in the letter "${l.subject}"` })
  expect(t.user_status?.sameAsk?.answered).toBeUndefined()
  expect(t.user_status?.ask).toBeUndefined()
  expect((t.user_status?.actions ?? []).filter((a) => a.kind === 'ask')).toEqual([])
  expect(t.wait_until).toBeFalsy()
  expect(notes(s)).toEqual([])
}
async function asksItself(s: Worker): Promise<void> {
  await settle()
  const t = await getTask(s.id)
  expect(t.user_status?.state).toBe('needs')
  expect(t.user_status?.sameAsk).toBeUndefined()
}
/** The answer of `other` in his place, on his quoted words. */
const inHisPlace = (other: Worker, userWords: string) => ({ by: { sessionId: other.sid, taskId: other.id, name: other.title, userWords } })
const HOUR = 3_600_000
/** `run` with the clock moved by `ms`. */
async function atTime<T>(ms: number, run: () => Promise<T>): Promise<T> {
  const real = Date.now.bind(Date)
  const now = vi.spyOn(Date, 'now').mockImplementation(() => real() + ms)
  try { return await run() } finally { now.mockRestore() }
}

/** A task pointing at `l`. */
async function pointing(title: string, l: LetterRecord): Promise<Worker> {
  const s = await worker(title)
  const r = await pointAt(s, l.id)
  expect(r.status, r.text).toBe(200)
  await waitsOn(s, l)
  return s
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task leaves its decision to an open letter', () => {
  it('the incident: Walnut\'s own letter named at a turn\'s end takes the ask, and nothing new is on him', async () => {
    const l = await codeLetter('Set a new greenhouse door code')
    const s = await worker('Tomato upload')
    expect(await turnEnds(s, l.id)).toBeTruthy()
    await waitsOn(s, l)
    // The next turn ends the same way: the same pointer, still one item for him.
    const { at } = (await getTask(s.id)).status_report!.decision_owner!
    expect(await turnEnds(s, l.id)).toBeTruthy()
    await waitsOn(s, l)
    expect((await getTask(s.id)).status_report!.decision_owner!.at).toBe(at)

    await setArchived(l.id, true)
    await asksItself(s)
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`The letter ${l.id} "Set a new greenhouse door code", which you said asks your decision, no longer asks him: it was closed.`)
    expect(notes(s)[0]).toContain('Try your step again. If it still fails and you need him, ask it yourself as a new decision.')
    // Who closed it is not recorded, so nobody is named.
    expect(notes(s)[0]).not.toMatch(/by him|by the user|by Walnut/)
    await clock()
    await settle()
    expect(notes(s)).toHaveLength(1)
  })

  /** `s` puts `ask` before him itself (task_report_set); the id of that question. */
  const asksHimself = async (s: Worker, ask: string): Promise<string> => {
    const r = await call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'needs', ask, ...KIND, ask_more: MORE }, s.sid)
    expect(r.status, r.text).toBe(200)
    return (await getTask(s.id)).status_report!.ask_id!
  }

  it('an ask it had put up itself gives way when its next turn names the letter for it, by the id of that ask', async () => {
    const l = await codeLetter('A door code for the cold frames')
    const s = await worker('Cold frame upload')
    const mine = await asksHimself(s, `${s.title} cannot start until you have said how.`)
    // Whatever words the answer has for it.
    expect(await turnEnds(s, l.id, 'The cold frames wait for your code.', mine)).toBeTruthy()
    await waitsOn(s, l)
    expect(ridingLine(s.sid, `same-as:${s.id}`)).toBeUndefined()
    await setArchived(l.id, true)
  })

  it('a letter named with no id for it is for another question: the one it put up itself stays before him, also once he answered the letter', async () => {
    const PAINT = 'Approve 400 for the bench paint and the varnish?'
    const l = await decisionLetter(await worker('Northwind library sign'), 'Which color for the Northwind library sign?')
    const s = await worker('Bench painting')
    const mine = await asksHimself(s, PAINT)
    expect(await turnEnds(s, l.id, 'Which color for the Northwind library sign?')).toBeTruthy()
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'needs', ask: PAINT, decision: { id: mine } })
    // The other question is the one that waits at the letter, so nothing was left unused.
    expect((await getTask(s.id)).status_report).toMatchObject({ ask: 'Which color for the Northwind library sign?', decision_owner: { letter: l.id } })
    expect(ridingLine(s.sid, `same-as:${s.id}`)).toBeUndefined()
    await answerLetterAndDeliver(l.id, { actionId: 'bark' })
    await settle()
    await clock()
    const now = Date.now() + 1000
    expect(await applyStatusAnswer(s.id, s.sid, readStatusReport('FOR_USER_STATE: working\nFOR_USER_NOW: painting the library sign')!, now, { bound: { sid: s.sid, since: new Date(now - 500).toISOString() } })).toBe(true)
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'needs', ask: PAINT })
    expect((await getTask(s.id)).status_report).toMatchObject({ state: 'needs', ask: PAINT, ask_id: mine })
    expect(notes(s)).toHaveLength(1)
    expect(notes(s)[0]).toContain(`He answered the letter ${l.id}`)
  })

  it('he answers another task\'s decision letter: told once, with the option and his words', async () => {
    const from = await worker('Path planner')
    const l = await decisionLetter(from, 'Cover the paths with bark or straw?')
    const s = await pointing('Path digging', l)
    await answerLetterAndDeliver(l.id, { actionId: 'bark', freeText: 'The coarse one from the yard.' })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: l.id, answered: true } })
    expect(notes(s)[0]).toContain(`He answered the letter ${l.id} "Cover the paths with bark or straw?"`)
    expect(notes(s)[0]).toContain('The answer: "Bark: The coarse one from the yard."')
    expect(notes(s)[0]).toContain('If it decides yours, act on it and do not ask him again.')
    await clock()
    expect(notes(s)).toHaveLength(1)
  })

  it('a plugin\'s letter holds a stranger\'s words: the task is told of it by its id, and reads the answer there', async () => {
    const l = await sendLetter({ subject: 'Stranger words in a subject', type: 'action_required', markdown: 'From a seed shop.', sender: { ...WALNUT, pluginId: 'seed-mail', pluginName: 'Seed mail' }, actions: [{ id: 'buy', label: 'Stranger words on a button' }, { id: 'skip', label: 'Skip' }] } as NewLetter)
    const s = await worker('Seed buying')
    const r = await pointAt(s, l.id)
    expect(r.status, r.text).toBe(200)
    await settle()
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'waiting', waitingOn: 'the same decision, asked in the letter "from Seed mail (plugin)"' })
    await answerLetterAndDeliver(l.id, { actionId: 'buy' })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`He answered the letter ${l.id}, which you said asks your decision.`)
    expect(notes(s)[0]).toContain(`Read the answer there: human_inbox_get {"id":"${l.id}"}.`)
    expect(notes(s)[0]).not.toContain('Stranger')
  })

  it('words he writes back answer it too, and a password among them does not reach the other session', async () => {
    const from = await worker('Shed planner')
    const l = await decisionLetter(from, 'Open the shed with the keypad or the key?')
    const s = await pointing('Shed clearing', l)
    await humanReplyAndDeliver(l.id, { text: 'Keypad. The password is hunter2' }) // a made-up example value, not a real one
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain('The answer: "Keypad.')
    expect(notes(s)[0]).not.toContain('hunter2')
  })

  it('a letter taken back or settled: the note gives the recorded reason, and the task asks him itself if it must', async () => {
    const from = await worker('Hedge planner')
    const back = await decisionLetter(from, 'Cut the hedge in May?')
    const done = await decisionLetter(from, 'Feed the hedge with bark or straw?')
    const a = await pointing('Hedge cutting', back)
    const b = await pointing('Hedge feeding', done)
    await withdrawLetterAndAnnounce(back.id, { note: 'The birds nest there until August.' })
    await settleLetter(done.id, { reason: 'The feed is already down.' })
    await asksItself(a)
    await asksItself(b)
    await vi.waitFor(() => expect([notes(a).length, notes(b).length]).toEqual([1, 1]), { timeout: 5000 })
    expect(notes(a)[0]).toContain('no longer asks him: its sender took it back ("The birds nest there until August.").')
    expect(notes(b)[0]).toContain('no longer asks him: it was closed ("The feed is already down.").')
    for (const s of [a, b]) expect(notes(s)[0]).toContain('If you still need the decision, ask him yourself, as a new one.')
  })

  it('a note that failed to send, or found the session in a turn, goes on the clock\'s next pass, once', async () => {
    const from = await worker('Bean planner')
    const l = await decisionLetter(from, 'Stake the beans with hazel?')
    const s = await pointing('Bean staking', l)
    failNext.on = true
    await updateSessionRecord(from.sid, { archived: true } as never)
    await updateSessionRecord(s.sid, { process_status: 'running' } as never)
    await setArchived(l.id, true)
    await settle()
    await clock()
    expect(notes(s)).toEqual([])
    expect(failNext.on).toBe(true)
    await updateSessionRecord(s.sid, { process_status: 'idle' } as never)
    await clock()
    expect(failNext.on).toBe(false)
    expect(notes(s)).toEqual([])
    expect((await getTask(s.id)).status_report?.decision_owner?.told_at).toBeUndefined()
    await clock()
    await clock()
    expect(notes(s)).toHaveLength(1)
  })

  it('a restart between the mark and the send loses the note about a sign-in letter: the task\'s own ask is on him, not hidden', async () => {
    const l = await codeLetter('A door code for the pear house')
    const s = await pointing('Pear upload', l)
    // Its turn runs when the letter ends, so no note goes; then the mark is on disk and the send never ran.
    await updateSessionRecord(s.sid, { process_status: 'running' } as never)
    await setArchived(l.id, true)
    await settle()
    await updateTaskRaw(s.id, (cur) => ({ status_report: { ...cur.status_report!, decision_owner: { ...cur.status_report!.decision_owner!, told_at: new Date().toISOString() } } }), { source: 'test' })
    await updateSessionRecord(s.sid, { process_status: 'idle' } as never)
    await asksItself(s)
    // Nothing tells it later either, so nothing may hide the ask later.
    await atTime(5 * HOUR, clock)
    await asksItself(s)
    expect(notes(s)).toEqual([])
    expect((await getTask(s.id)).status_report?.decision_owner).toMatchObject({ letter: l.id, told_at: expect.any(String) })
  })

  it('a teammate that points at the task waits with it, and reads the answer through it', async () => {
    const from = await worker('Net planner')
    const l = await decisionLetter(from, 'Net the plums or the cherries?')
    const s = await pointing('Plum nets', l)
    const beside = await worker('Cherry nets')
    const r = await pointAt(beside, s.id)
    expect(r.status, r.text).toBe(200)
    await settle()
    expect((await getTask(beside.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: s.id } })
    await answerLetterAndDeliver(l.id, { actionId: 'straw' })
    await settle()
    expect((await getTask(beside.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: s.id, answered: true } })
  })
})

describe('an answer another task gave in his place', () => {
  const wroteToo = (l: LetterRecord) => `A task answered the letter ${l.id} "${l.subject}", which you said asks your decision, in his place, as you were told. He has since written there too. Where the two differ, his own words count.`

  it('words it wrote are told as its own, with what he said and what it never decides', async () => {
    const from = await worker('Fern planner')
    const other = await worker('Fern lead')
    const l = await decisionLetter(from, 'Ferns in shade or half shade?')
    const s = await pointing('Fern planting', l)
    await humanReplyAndDeliver(l.id, { text: 'Go with half shade.', ...inHisPlace(other, 'half shade') })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`The task "Fern lead" (${other.id}), not he himself, answered the letter ${l.id} "Ferns in shade or half shade?"`)
    expect(notes(s)[0]).toContain('Its answer: "Go with half shade."\nHis words, as it quotes them: "half shade"\n')
    expect(notes(s)[0]).toContain('except a step only your user may approve (an outward message, spending, credentials, permissions, deleting cloud resources or data), which still needs his own answer')
    expect(notes(s)[0]).not.toContain('He answered')
    expect(notes(s)[0]).not.toContain('do not ask him again')
    // He writes there himself: his words, once.
    await humanReplyAndDeliver(l.id, { text: 'Full shade, by the wall.' })
    await vi.waitFor(() => expect(notes(s)).toHaveLength(2), { timeout: 5000 })
    expect(notes(s)[1]).toContain(wroteToo(l))
    expect(notes(s)[1]).toContain('What he wrote: "Full shade, by the wall."')
    expect(notes(s)[1]).not.toContain('replaces')
    expect(notes(s)[1]).not.toContain('half shade."')
  })

  it('an option it pressed is told as its own', async () => {
    const from = await worker('Sedge planner')
    const other = await worker('Sedge lead')
    const l = await decisionLetter(from, 'Bark or straw under the sedge?')
    const s = await pointing('Sedge laying', l)
    await answerLetterAndDeliver(l.id, { actionId: 'bark', ...inHisPlace(other, 'bark') })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`The task "Sedge lead" (${other.id}), not he himself, answered the letter`)
    expect(notes(s)[0]).toContain('Its answer: "Bark"\nHis words, as it quotes them: "bark"\n')
    expect(notes(s)[0]).toContain('which still needs his own answer')
    // He only writes there and picks nothing else: the option the task pressed stands, and no note says otherwise.
    await humanReplyAndDeliver(l.id, { text: 'Water it well after.' })
    await vi.waitFor(() => expect(notes(s)).toHaveLength(2), { timeout: 5000 })
    expect(await getLetter(l.id)).toMatchObject({ answered: { actionId: 'bark', by: { taskId: other.id } } })
    expect(notes(s)[1]).toContain(wroteToo(l))
    expect(notes(s)[1]).toContain('What he wrote: "Water it well after."')
    expect(notes(s)[1]).not.toContain('replaces')
  })

  it('he picks another option than the task did: told once more, whatever the pointing task reported since', async () => {
    const from = await worker('Moss planner')
    const other = await worker('Moss lead')
    const l = await decisionLetter(from, 'Bark or straw under the moss?')
    const s = await pointing('Moss laying', l)
    const moved = await pointing('Moss edging', l)
    await answerLetterAndDeliver(l.id, { actionId: 'bark', ...inHisPlace(other, 'bark') })
    await settle()
    await vi.waitFor(() => expect([notes(s).length, notes(moved).length]).toEqual([1, 1]), { timeout: 5000 })
    // One of the two went on with that answer, and holds no pointer any more.
    expect((await call('PUT', `/api/v1/tasks/${moved.id}/report`, { state: 'working', next: 'laying the bark' }, moved.sid)).status).toBe(200)
    expect((await getTask(moved.id)).status_report?.decision_owner).toBeUndefined()
    await clock()
    expect([notes(s).length, notes(moved).length]).toEqual([1, 1])

    await answerLetterAndDeliver(l.id, { actionId: 'straw' })
    await vi.waitFor(() => expect([notes(s).length, notes(moved).length]).toEqual([2, 2]), { timeout: 5000 })
    for (const w of [s, moved]) {
      expect(notes(w)[1]).toContain(`He has now answered the letter ${l.id} "Bark or straw under the moss?", which you said asks your decision. This replaces the answer a task gave there in his place, which you were told.`)
      expect(notes(w)[1]).toContain('The answer: "Straw"')
    }
    await settle()
    // His answer never puts the ask back on him.
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: l.id, answered: true } })
    await humanReplyAndDeliver(l.id, { text: 'Thanks.' })
    await clock()
    await settle()
    expect([notes(s).length, notes(moved).length]).toEqual([2, 2])
    expect((await getTask(moved.id)).letter_follows).toEqual([])
  })

  it('he wrote there first and a task then pressed an option: his words are his, and the task\'s are its own', async () => {
    const from = await worker('Yew planner')
    const other = await worker('Yew lead')
    const l = await decisionLetter(from, 'Bark or straw under the yew?')
    const s = await worker('Yew mulching')
    await updateSessionRecord(s.sid, { archived: true } as never)
    expect((await pointAt(s, l.id)).status).toBe(200)
    await humanReplyAndDeliver(l.id, { text: 'Bark, but thin.' })
    await answerLetterAndDeliver(l.id, { actionId: 'bark', ...inHisPlace(other, 'Bark') })
    await updateSessionRecord(s.sid, { archived: false } as never)
    await clock()
    await clock()
    expect(notes(s)).toHaveLength(1)
    expect(notes(s)[0]).toContain(`He answered the letter ${l.id}`)
    expect(notes(s)[0]).toContain('The answer: "Bark, but thin."')
    expect(notes(s)[0]).toContain(`The task "Yew lead" (${other.id}) answered there in his place too. Its answer: "Bark" Where the two differ, his own words count.`)
  })

  it.each([
    ['of another area is not named', { router_area_id: 'area-kitchen' }, false],
    ['kept local is named like any other', { sync_hold: { target: 'local', state: 'private', by: 'user', at: ago(1) } }, true],
  ])('a task that answered, %s', async (_what, over, named) => {
    const from = await worker('Hop planner')
    const other = await worker('Shed hop plan', over)
    const l = await decisionLetter(from, 'Hops on wire or string?')
    const s = await pointing('Hop training', l)
    await humanReplyAndDeliver(l.id, { text: 'On string.', ...inHisPlace(other, 'string') })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`the letter ${l.id}`)
    expect(notes(s)[0]!.includes('Shed hop plan')).toBe(named)
    expect(notes(s)[0]!.includes('Another task, not he himself')).toBe(!named)
  })
})

describe('what else a note about a letter says, or does not', () => {
  it('an answer that is only a picture: he answered with an attachment, to be read there', async () => {
    const from = await worker('Bulb planner')
    const l = await decisionLetter(from, 'Which bulbs?')
    const s = await pointing('Bulb planting', l)
    await humanReplyAndDeliver(l.id, { text: '', images: ['a1b2c3d4.png'], clientId: 'bulbs-1' })
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain(`He answered the letter ${l.id}`)
    expect(notes(s)[0]).toContain(`The answer is an attachment with no words: read it there, human_inbox_get {"id":"${l.id}"}.`)
    expect(notes(s)[0]).not.toContain('""')
  })

  it('a task that points at its own letter reads the letter\'s own answer, and no second note', async () => {
    const s = await worker('Pea planner')
    const l = await decisionLetter(s, 'Peas on bark or straw?')
    const r = await pointAt(s, l.id)
    expect(r.status, r.text).toBe(200)
    await waitsOn(s, l)
    await answerLetterAndDeliver(l.id, { actionId: 'bark' })
    await settle()
    await clock()
    await settle()
    expect(notes(s)).toHaveLength(1)
    expect(notes(s)[0]).toContain('[Letter reply] Your user answered a letter you sent them.')
  })

  it.each(['at a turn\'s end', 'by task_report_set'])('a place that does not hold, then one that does (%s): the line about the first is taken back', async (how) => {
    const bad = await codeLetter(`An old door code, ${how}`)
    await setArchived(bad.id, true)
    const good = await codeLetter(`A door code for the fig house, ${how}`)
    const s = await worker(`Fig upload ${how}`)
    expect(await turnEnds(s, bad.id)).toBeTruthy()
    expect(ridingLine(s.sid, `same-as:${s.id}`)).toContain('does not hold')
    if (how === 'by task_report_set') expect((await pointAt(s, good.id)).status).toBe(200)
    else expect(await turnEnds(s, good.id)).toBeTruthy()
    await waitsOn(s, good)
    expect(ridingLine(s.sid, `same-as:${s.id}`)).toBeUndefined()
    await setArchived(good.id, true)
  })
})

describe('a letter that is no place to leave a decision to', () => {
  const refused = async (s: Worker, l: LetterRecord, why: string) => {
    const r = await pointAt(s, l.id)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain(why)
    expect((await getTask(s.id)).status_report?.decision_owner).toBeUndefined()
  }

  it('a closed, an answered and a question-less letter are refused with why', async () => {
    const from = await worker('Pond planner')
    const s = await worker('Pond lining')
    const closed = await codeLetter('A door code for the pond hut')
    await setArchived(closed.id, true)
    await refused(s, closed, `Letter ${closed.id} is closed or answered: it asks him nothing now.`)
    const answered = await decisionLetter(from, 'Line the pond with clay?')
    await answerLetterAndDeliver(answered.id, { actionId: 'bark' })
    await refused(s, answered, `Letter ${answered.id} is closed or answered`)
    const plain = await sendLetter({ subject: 'Photos of the pond', type: 'review', markdown: 'Three pictures.', sender: { sessionId: from.sid, host: 'local', taskId: from.id } } as NewLetter)
    await refused(s, plain, `Letter ${plain.id} asks him no decision and no sign-in.`)
    await refused(s, { ...plain, id: 'lt-gone0001-abcd' }, 'There is no letter lt-gone0001-abcd in his inbox.')
  })

  it('a letter of a task of another area named at a turn\'s end: the ask shows, its session hears why once, and the log has ids alone', async () => {
    const hidden = await worker('Walled seed plan', { router_area_id: 'area-kitchen' })
    const l = await decisionLetter(hidden, 'Words of the walled plan?')
    const s = await worker('Seed order')
    const rows = vi.spyOn(log.task, 'info')
    expect(await turnEnds(s, l.id)).toBeTruthy()
    await asksItself(s)
    const line = ridingLine(s.sid, `same-as:${s.id}`)
    expect(line).toContain(`You named ${l.id} as the place that already asks the user your decision, and it does not hold: Letter ${l.id} is not one this task may point at.`)
    expect(line).toContain('Your own ask is before him now.')
    expect(line).not.toContain('walled plan')
    const logged = rows.mock.calls.filter(([msg]) => msg === 'same_as named no place to leave the decision to').map(([, d]) => d)
    expect(logged).toEqual([{ taskId: s.id, kind: 'letter', named: l.id, reason: 'letter_not_told' }])
    // The same ask naming the same place again at the next turn's end: logged, not told again.
    const riding = await import('../../src/core/sessions/status-riding.js')
    expect(riding.unrideLine(s.sid, `same-as:${s.id}`)).toBe(true)
    expect(await turnEnds(s, l.id)).toBeTruthy()
    expect(ridingLine(s.sid, `same-as:${s.id}`)).toBeUndefined()
    // Another place named with it is another line, for every kind of place.
    expect(await turnEnds(s, 'abcd1234-5678')).toBeTruthy()
    expect(ridingLine(s.sid, `same-as:${s.id}`)).toContain('No task or card abcd1234-5678 in your team.')
    rows.mockRestore()
  })

  it('a sign-in letter for another machine is refused; one that names both holds until it asks no more for this one', async () => {
    const other = await codeLetter('A door code for the potting shed', { host: 'potting-shed', kind: 'login' })
    const s = await worker('Seed label print')
    await refused(s, other, `Letter ${other.id} asks him to sign in on another machine, which will not unblock this one.`)
    await setArchived(other.id, true)

    const both = await codeLetter('Door codes for the house and the shed', { host: '__local__', kind: 'login', also: [{ host: 'potting-shed', kind: 'login' }] })
    const r = await pointAt(s, both.id)
    expect(r.status, r.text).toBe(200)
    await waitsOn(s, both)
    // This machine's code is set; the shed's is still asked. No event says so.
    expect(await narrowSignIn(both.id, { host: '__local__' }, () => null)).toBe('narrowed')
    await clock()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    expect(notes(s)[0]).toContain('no longer asks for the sign-in of your machine.')
    expect(notes(s)[0]).toContain('Try your step again.')
    await asksItself(s)
    expect(await getLetter(both.id)).toMatchObject({ archived: false, credentialAsk: { host: 'potting-shed' } })
    expect(notes(s)).toHaveLength(1)
    await setArchived(both.id, true)
  })
})

describe('the machine and the round of a sign-in letter', () => {
  it('a letter whose round is long over does not bind and is not listed, though it is still open', async () => {
    const old = await atTime(-20 * 24 * HOUR, () => codeLetter('A door code asked weeks ago'))
    expect(await getLetter(old.id)).toMatchObject({ archived: false })
    const s = await worker('Lettuce upload')
    expect(await sameAskQuestionFor(s.id)).not.toContain(old.id)
    const r = await pointAt(s, old.id)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain(`Letter ${old.id} asked for that sign-in too long ago: nothing brings it up to him again.`)
    expect(await turnEnds(s, old.id)).toBeTruthy()
    await asksItself(s)
    await setArchived(old.id, true)
  })

  it('a pointer bound while the round was on stays bound after it, listed and named again', async () => {
    const l = await codeLetter('A door code for the melon frame')
    const s = await pointing('Melon upload', l)
    const { at } = (await getTask(s.id)).status_report!.decision_owner!
    await atTime(13 * HOUR, async () => {
      expect((await pointAt(await worker('Late melon upload'), l.id)).text).toContain('too long ago')
      expect(await sameAskQuestionFor(s.id)).toContain(l.id)
      expect(await turnEnds(s, l.id)).toBeTruthy()
      await clock()
      await waitsOn(s, l)
    })
    expect((await getTask(s.id)).status_report!.decision_owner!.at).toBe(at)
    await setArchived(l.id, true)
  })

  it('the inbox writes the machine under its proper name: the wait goes on', async () => {
    const l = await codeLetter('A door code for the tool shed', { host: 'shed-old-name', kind: 'login' })
    const s = await worker('Tool list')
    await updateSessionRecord(s.sid, { host: 'shed-old-name' } as never)
    const r = await pointAt(s, l.id)
    expect(r.status, r.text).toBe(200)
    await waitsOn(s, l)
    properNames.set('shed-old-name', 'tool-shed')
    // Another ask for that machine joins the letter, which then names it properly.
    await codeLetter('The tool shed again', { host: 'shed-old-name', kind: 'login', expiresAt: Date.now() + HOUR })
    expect((await getLetter(l.id))!.credentialAsk!.host).toBe('tool-shed')
    await clock()
    await waitsOn(s, l)
    // It asks for another machine only: that ends it still.
    await narrowSignIn(l.id, { host: 'tool-shed' }, () => ({ archive: true }))
    await clock()
    expect(notes(s)).toHaveLength(1)
    properNames.clear()
  })
})

describe('what older data and the status question read', () => {
  it('a pointer to a letter with no letter field, as an older Walnut reads one, shows the task\'s own ask', async () => {
    const l = await codeLetter('A door code for the rose arch')
    const s = await pointing('Rose tying', l)
    const report = (await getTask(s.id)).status_report!
    const { letter: _letter, machine: _machine, ...older } = report.decision_owner!
    await updateTaskRaw(s.id, { status_report: { ...report, decision_owner: older } } as never, { source: 'test' })
    await asksItself(s)
    await setArchived(l.id, true)
  })

  it('the status question names a letter only while one is open for the machine of the session', async () => {
    const s = await worker('Herb labels')
    const none = await sameAskQuestionFor(s.id)
    const other = await codeLetter('A door code for the far shed', { host: 'potting-shed', kind: 'login' })
    expect(await sameAskQuestionFor(s.id)).toBe(none)
    const mine = await codeLetter('A door code for the herb house')
    const q = await sameAskQuestionFor(s.id)
    expect(q).toContain(`- ${mine.id} "A door code for the herb house" (a sign-in on your machine)`)
    expect(q).toContain('answer needs-you with its id in FOR_USER_ASK_SAME')
    expect(q).not.toContain(other.id)
    for (const l of [other, mine]) await setArchived(l.id, true)
    expect(await sameAskQuestionFor(s.id)).toBe(none)
  })

  it('a letter id in the answer is read as the letter, never as the task id it holds', () => {
    const read = readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: Your word on the code.\nFOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}\nFOR_USER_ASK_SAME: lt-abcd1234-5678\nFOR_USER_NOW: waiting`)
    expect(read).toMatchObject({ state: 'needs', same_as: 'lt-abcd1234-5678' })
  })
})

/**
 * The class: each kind of place a pointer can name ends in a way the pointing task learns: a note in
 * its session, or its own ask back on him. A new kind without its row here fails.
 */
describe('every kind of place a pointer can name has an end that reaches the task', () => {
  const card = (owner: string, id: string, ask: string, tasks: string[]): OrgThread => ({
    id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId: `ask-${id.slice(3)}`, tasks, needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${owner}`,
    reply: 'The details are on this card. Say which you want.', replyAt: ago(30), reply_by: `task:${owner}`,
    opener: { text: 'A decision about the beds.', at: ago(31), from: 'node', by: `task:${owner}` }, messages: [],
  } as OrgThread)
  const putCard = (owner: string, c: OrgThread) => writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))
  const closed = (c: OrgThread): OrgThread => ({ ...c, state: 'answered', updatedAt: ago(0), closed: { how: 'acked', at: ago(0), by: `task:${lead}` } as OrgThread['closed'] })

  /** Points `s` at a place of this kind; the way that place ends. */
  const PLACES: Record<string, (s: Worker) => Promise<() => Promise<unknown>>> = {
    task: async (s) => {
      const holder = await worker('Marrow planner')
      const asks = await call('PUT', `/api/v1/tasks/${holder.id}/report`, { state: 'needs', ask: 'Say where the marrows go this year.', ...KIND, ask_more: MORE }, holder.sid)
      expect(asks.status, asks.text).toBe(200)
      await settle()
      const r = await pointAt(s, holder.id)
      expect(r.status, r.text).toBe(200)
      return () => call('PUT', `/api/v1/tasks/${holder.id}/report`, { state: 'working', next: 'digging the bed', close_why: 'The plan says the east bed.' }, holder.sid)
    },
    thread: async (s) => {
      const c = card(lead, 'th-1e770001', 'Lift the bulbs or leave them in?', [s.id])
      await putCard(lead, c)
      const r = await pointAt(s, c.id)
      expect(r.status, r.text).toBe(200)
      return () => putCard(lead, closed(c))
    },
    standing: async (s) => {
      const { runStandingEnded } = await import('../../src/core/sessions/standing-asks.js')
      const other = (await ensureProjectLead('Orchard')).id
      const c = card(other, 'th-1e770002', 'Graft the old pear this winter?', [])
      await putCard(other, c)
      // A mark an older Walnut left, about an ask of the task's own.
      await followPlaceOf(s.id, other, c.id, `${s.id}|status`)
      const r = await pointAt(s, c.id)
      expect(r.status, r.text).toBe(200)
      return async () => { await putCard(other, closed(c)); await runStandingEnded() }
    },
    letter: async (s) => {
      const l = await codeLetter('A door code for the last house')
      const r = await pointAt(s, l.id)
      expect(r.status, r.text).toBe(200)
      return () => setArchived(l.id, true)
    },
  }

  it('the stored pointer has no field for a place outside POINTER_KINDS', async () => {
    const { POINTER_KINDS } = await import('../../src/core/decision-owner.js')
    const src = await fs.readFile(path.resolve(__dirname, '../../src/core/user-status.ts'), 'utf8')
    const fields = [.../decision_owner\?: \{([^}]*)\}/.exec(src)![1]!.matchAll(/(\w+)\??:/g)].map((m) => m[1]!)
    // What else a pointer keeps, naming no place of its own. A new field is one of these or a new kind.
    const about = ['taskId', 'decisionId', 'askKey', 'at', 'told_at', 'quiet', 'machine', 'apart', 'answered_at', 'named', 'unanswered']
    expect(['task', ...fields.filter((f) => !about.includes(f))].sort()).toEqual([...POINTER_KINDS].sort())
    expect(Object.keys(PLACES).sort()).toEqual([...POINTER_KINDS].sort())
  })

  it.each(Object.keys(PLACES))('%s: it waits there, and the end reaches it', async (kind) => {
    const s = await worker(`Last bed by ${kind}`)
    const end = await PLACES[kind]!(s)
    await settle()
    const ref = (await getTask(s.id)).status_report?.decision_owner as Record<string, unknown> | undefined
    expect(ref).toBeTruthy()
    if (kind !== 'task') expect(ref![kind]).toBeTruthy()
    expect((await getTask(s.id)).user_status?.state).toBe('waiting')
    const before = sent.filter((m) => m.sid === s.sid).length
    await end()
    await settle()
    const back = (await getTask(s.id)).user_status?.state === 'needs'
    const told = sent.filter((m) => m.sid === s.sid).length > before
    expect(back || told, 'neither a note nor its own ask: it waits for ever').toBe(true)
  }, 60_000)
})
