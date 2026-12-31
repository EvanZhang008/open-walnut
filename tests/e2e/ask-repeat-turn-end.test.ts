/**
 * A decision he answered, named again by its id at a turn's end (src/core/ask-repeat.ts askAgainIfRepeat,
 * wired in src/core/sessions/status-question.ts; experiment asks_once_across_org). A status answer
 * cannot be refused, so an ask that names, by its id, a decision he answered on a card of another team is
 * not stored at once: the session is asked the status lines once more with where he answered, the
 * question that card asked and what he chose. Its second answer is kept as it is.
 *
 *   Orchard lead -> Pump task (its card asks; he presses "Wait for the timer" from the lead's view)
 *   Allotment lead -> a task whose turn ends naming it; the Meadow lead (an org node) naming it in its chat
 *
 * Held here on a real server: an ask in that card's very words with no id is stored, asked about no more and
 * told nothing; the second question's words; no ask stored when the session leaves it
 * out, and the session told in its conversation where he answered (a Walnut note to a live session,
 * a line on the next message of one with no CLI); the same ask stored and never asked about again
 * when the session keeps it, at an op door either; the first answer kept when the second does not
 * parse; an answer given while a turn runs not stored; told once across restarts; a task kept
 * local told like any other; the switch off asked once.
 *
 * What's real: server, task store, threads store, the status question. Mocked: constants and the
 * Claude CLI (a fake session answers the status question). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-repeat-turn-end-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { __resetAskRepeat, asksOnceOn } from '../../src/core/ask-repeat.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { recordTold } from '../helpers/session-told.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'

const ASK = 'Restart the greenhouse pump now, or wait for the timer to restart it tonight?'
const CHOSE = 'Wait for the timer'
const MORE = 'The pump stalled at noon and the seedlings are dry. The timer restarts it at nine tonight; a restart now loses the morning log. I recommend waiting for the timer.'
const LATER = 'Prune the old pear tree before the frost, or leave it until spring?'

let base = ''
let n = 0
let orchardLead = ''
const sids: string[] = []

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

/** The decision he answered on the pump card, by its id. */
let decided = ''
/** The status lines a session answers with: asking `ask`, naming the decision `id` ('' for none), or asking nothing. */
const asking = (ask: string, options = 'Wait for the timer (recommended) | Restart now', id = decided) => [
  'FOR_USER_STATE: needs-you',
  `FOR_USER_ASK: ${ask}`,
  'FOR_USER_ASK_OWN: user_own: only he knows whether the morning log may be lost',
  'FOR_USER_ASK_KIND: single',
  `FOR_USER_ASK_OPTIONS: ${options}`,
  `FOR_USER_ASK_MORE: ${MORE}`,
  ...(id ? [`FOR_USER_ASK_ID: ${id}`] : []),
].join('\n')
const WORKING = ['FOR_USER_STATE: working', 'FOR_USER_NOW: Leaving the pump to its timer, as he chose.'].join('\n')

/**
 * A task under a team of its own, with a fake session that answers the status question with `answers`
 * in turn. `live`: its session has a record with an idle CLI (a note can start a turn there); false:
 * no CLI, so a note rides its next message.
 */
async function asker(title: string, project: string, over: Record<string, unknown> = {}, live = true): Promise<{ id: string; sid: string; answer(answers: string[]): ReturnType<typeof vi.fn> }> {
  n += 1
  const lead = (await addTask({ title: `${project} lead`, project })).task.id
  await updateTaskRaw(lead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  const id = (await addTask({ title, project, parent_task_id: lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  sids.push(sid)
  if (live) {
    await createSessionRecord(sid, id, project, WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'idle' } as never)
  }
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, ...over } as never, { source: 'test' })
  return { id, sid, answer: (answers) => fakeSession(sid, answers) }
}
function fakeSession(sid: string, answers: string[]) {
  let i = 0
  const side = vi.fn(async () => answers[Math.min(i++, answers.length - 1)])
  const fake = { sessionId: sid, askSideQuestion: side, detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return side
}

/** A card of `task` in needs asking `ask`; `press`: he answers it from the Orchard lead's Threads. */
async function card(task: string, id: string, title: string, ask: string): Promise<{ press(chose: string): Promise<string> }> {
  const c = {
    id, title, titled: true, ask, state: 'needs',
    options: [{ id: 'o1', label: 'Restart now' }, { id: 'o2', label: CHOSE }], needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${task}`,
    reply: MORE, replyAt: ago(30), reply_by: `task:${task}`,
    opener: { text: 'The greenhouse pump stalled at noon.', at: ago(31), from: 'node', by: `task:${task}` }, messages: [],
  } as OrgThread
  await writeThreadsFor(task, (cur) => ({ file: { ...cur, threads: [...cur.threads, c] }, out: null }))
  return {
    press: async (chose) => {
      const askId = (await readThreads(task)).threads.find((t) => t.id === id)!.askId!
      expect(askId).toMatch(/^ask-/)
      expect((await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: chose, thread: id, ask_id: askId })).status).toBeLessThan(300)
      expect((await readThreads(task)).threads.find((t) => t.id === id)?.messages.at(-1)).toMatchObject({ text: chose, answers: { ask_id: askId } })
      return askId
    },
  }
}
let pump = ''

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  orchardLead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  await updateTaskRaw(orchardLead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await setSwitches({ ask_threads: true, threads_pop_up: true, asks_once_across_org: true })
  await vi.waitFor(async () => expect(askThreadsNow() && threadsPopUpNow() && await asksOnceOn()).toBe(true), { timeout: 5000 })
  // His evening answer: the pump task's card asks; he presses "Wait for the timer" from the lead's Threads.
  pump = (await addTask({ title: 'Greenhouse pump', project: 'Orchard', parent_task_id: orchardLead } as never)).task.id
  await updateTaskRaw(pump, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  decided = await (await card(pump, 'th-feed0101', 'Greenhouse pump restart', ASK)).press(CHOSE)
}, 120_000)

// What each session was told, taken by a CLI or not (tests/helpers/session-told.ts).
const toldLog = recordTold()
afterAll(async () => {
  toldLog.stop()
  for (const sid of sids) {
    await settleStatusQuestion(sid, 10_000)
    ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(sid)
  }
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a turn ends asking, word for word, what he answered in another team, with no id', () => {
  it('it is his decision again: asked once, stored as said, the session told nothing', async () => {
    const w = await asker('Bean watering', 'Runner beans')
    const side = w.answer([asking(ASK, undefined, ''), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(1)
    await vi.waitFor(async () => {
      const now = await getTask(w.id)
      expect([now.status_report?.state, now.status_report?.ask, now.user_status?.state]).toEqual(['needs', ASK, 'needs'])
    }, { timeout: 10_000 })
    expect(await getQueue(w.sid)).toEqual([])
    expect(pendingRiding(w.sid) ?? null).toBeNull()
  })
})

describe('a turn ends naming a decision he answered in another team', () => {
  it('the session is asked once more with where he answered, the question and his choice; leaving the ask out, nothing is put on him', async () => {
    const w = await asker('North greenhouse watering', 'Allotment')
    const side = w.answer([asking(ASK), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    const retry = side.mock.calls[1][0] as string
    expect(retry).toContain('Your FOR_USER_ASK is not shown to the user yet. The user already answered this on the card "Greenhouse pump restart" of Greenhouse pump')
    expect(retry).toContain(`asked "${ASK}", he chose "${CHOSE}"`)
    expect(retry).toContain('Kept as it is, it is not shown. A term of it changed since: keep it with FOR_USER_ASK_NEW, saying which.')
    expect(retry).toContain('leave it out (with the state that is true without it) when that covers it.')
    // The side question keeps no memory of the first answer: it reads back what it wrote.
    expect(retry).toContain(`Your answer was:\nFOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ASK}`)
    const report = (await getTask(w.id)).status_report!
    expect(report.state).not.toBe('needs')
    expect(report.ask ?? '').toBe('')
    expect((await getTask(w.id)).user_status?.state).not.toBe('needs')
    // The side question never entered its conversation: a Walnut note there says where he answered, and starts a turn.
    const note = JSON.stringify(await getQueue(w.sid))
    expect(note).toContain('the user already answered what your turn asked')
    expect(note).toContain('It is not on him: asked your status again, you left it out. The user already answered this on the card')
    expect(note).toContain(`he chose \\"${CHOSE}\\"`)
    // It says how the question may still be asked.
    expect(note).toContain('send it with same_ask_reason')
    // The turn that note starts ends asking it again: not put on him, asked about no more, and no second note.
    const notes = async () => (await toldLog.told(w.sid, (m) => m.includes('the user already answered what your turn asked'))).length
    expect(await notes()).toBe(1)
    const woken = w.answer([asking(ASK)])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(woken).toHaveBeenCalledTimes(1)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    expect(await notes()).toBe(1)
  })

  it('an engine asked in its own conversation heard the line there: no note, no extra turn', async () => {
    const w = await asker('West greenhouse watering', 'Mint')
    const { readStatusReport } = await import('../../src/core/session-hooks/builtins.js')
    const { askAgainIfRepeat } = await import('../../src/core/ask-repeat.js')
    const out = await askAgainIfRepeat({ sessionId: w.sid, taskId: w.id, report: readStatusReport(asking(ASK))!, answer: asking(ASK), prompt: 'Where does this task stand?', ask: async () => WORKING, read: readStatusReport, inConversation: true })
    expect(out?.report.state).not.toBe('needs')
    expect(out?.after).toBeUndefined()
    expect(await getQueue(w.sid)).toEqual([])
  })

  it('a turn starts while the status is asked again: nothing stored, nothing spent, that turn\'s end is asked and checked', async () => {
    const w = await asker('Dawn watering', 'Thyme')
    let calls = 0
    const running = vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation(() => calls >= 2)
    const side = w.answer([asking(ASK), WORKING])
    side.mockImplementation(async () => { calls += 1; return calls === 1 ? asking(ASK) : WORKING })
    try {
      expect(await askStatus(w.id, w.sid, Date.now())).toBe(false)
    } finally { running.mockRestore() }
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    expect(await getQueue(w.sid)).toEqual([])
    const next = w.answer([asking(ASK), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(next).toHaveBeenCalledTimes(2)
  })

  it('a session with no CLI alive is never started for it: the same words ride its next message', async () => {
    const w = await asker('East greenhouse watering', 'Leeks', {}, false)
    const side = w.answer([asking(ASK), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    expect(await getQueue(w.sid)).toEqual([])
    expect(pendingRiding(w.sid)?.text).toContain('It is not on him: asked your status again, you left it out. The user already answered this on the card "Greenhouse pump restart"')
  })

  it('keeping the ask with nothing new said, it is not put on him, at that turn end or the next; with what changed it is', async () => {
    const w = await asker('Seedling trays', 'Beans')
    const side = w.answer([asking(ASK), asking(ASK)])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    expect((await getTask(w.id)).user_status?.state).not.toBe('needs')
    const next = w.answer([asking(ASK)])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(next).toHaveBeenCalledTimes(1)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    // It kept the ask, so it is told in its conversation that he answered it, and its own call is refused until it says what changed.
    expect(JSON.stringify(await getQueue(w.sid))).toContain('It is not on him: he answered it. The user already answered this on the card')
    const put = (more: object = {}) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: ASK, ask_id: decided, ask_more: MORE, ask_kind: 'single', ask_options: reportAskOptions(CHOSE, 'Restart now'), user_kind: 'irreversible', user_kind_why: 'A restart now loses the morning log for good', ...more }, w.sid)
    expect([(await put()).status, (await put()).status]).toEqual([409, 409])
    const set = await put({ same_ask_reason: 'The timer broke this morning, so waiting for it is no longer open.' })
    expect(set.status, set.text).toBe(200)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
  })

  it('refused at an op door first, the same ask at its turn end is asked about no more, and is not put on him', async () => {
    const w = await asker('Tray heating', 'Chard')
    const set = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: ASK, ask_id: decided, ask_more: MORE, ask_kind: 'single', ask_options: reportAskOptions(CHOSE, 'Restart now'), user_kind: 'irreversible', user_kind_why: 'A restart now loses the morning log for good' }, w.sid)
    expect(set.status, set.text).toBe(409)
    expect(set.text).toContain('Greenhouse pump restart')
    const side = w.answer([asking(ASK), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(1)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
  })

  it('a second answer that asks it again saying how it differs is stored in those words', async () => {
    const w = await asker('Pump log', 'Parsnips')
    const DIFFERS = 'Restart the greenhouse pump by hand now? Its timer failed twice since you chose to wait for it, and the seedlings wilt by evening.'
    const side = w.answer([asking(ASK), `${asking(DIFFERS, 'Restart it by hand now (recommended) | Keep waiting for the timer')}\nFOR_USER_ASK_NEW: its timer failed twice since`])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: DIFFERS })
    expect(await getQueue(w.sid)).toEqual([])
  })

  it('an ask the task already showed under the id of another team\'s card, answered there since: asked once more at its next turn end', async () => {
    const pear = await card(pump, 'th-feed0102', 'Old pear tree', LATER)
    const id = (await readThreads(pump)).threads.find((t) => t.id === 'th-feed0102')!.askId!
    const w = await asker('Pear pruning', 'Pears')
    const line = asking(LATER, 'Leave it until spring (recommended) | Prune it before the frost', id)
    await updateTaskRaw(w.id, { status_report: { state: 'needs', ask: LATER, ask_id: id, ask_said: true, at: ago(20), by: 'session' } } as never, { source: 'test' })
    await pear.press('Leave it until spring')
    const side = w.answer([line, WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect(side.mock.calls[1][0] as string).toContain('asked this on card th-feed0102 of ')
    const after = (await getTask(w.id)).status_report
    expect([after?.ask ?? '', after?.last_ask?.over?.why]).toEqual(['', 'You answered it on the card "Old pear tree".'])
  })

  it('an answer given while a turn runs (a watch) that asks it is not stored: that turn\'s own end is asked', async () => {
    const w = await asker('Night watering', 'Fennel')
    const side = w.answer([asking(ASK), asking(ASK), WORKING])
    const running = vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(true)
    try {
      expect(await askStatus(w.id, w.sid, Date.now(), 'watch')).toBe(false)
    } finally { running.mockRestore() }
    expect(side).toHaveBeenCalledTimes(1)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    // Its turn's end: asked, and checked then.
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(3)
  })

  it('a task kept local is told like any other: asked once more, and what he answered is not put on him', async () => {
    const w = await asker('Local greenhouse notes', 'Dill', { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } })
    const side = w.answer([asking(ASK), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
  })

  it('a second answer that does not parse: what he answered is not put on him, and the session is told so', async () => {
    const w = await asker('Vine watering', 'Vines')
    const side = w.answer([asking(ASK), 'I cannot answer that now.'])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
    expect(JSON.stringify(await getQueue(w.sid))).toContain('It is not on him: he answered it. The user already answered this on the card')
  })

  it('an org node asking it in its chat (its status answer) is asked once more too', async () => {
    const w = await asker('Meadow lead', 'Meadow', { org_role: 'lead', threads_on: true })
    const side = w.answer([asking(ASK), WORKING])
    await askStatus(w.id, w.sid, Date.now())
    expect(side).toHaveBeenCalledTimes(2)
    expect(side.mock.calls[1][0] as string).toContain('on the card "Greenhouse pump restart"')
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
  })

  it('told once of his answer, it names it again at a turn end after each restart: its status is put right each time, and it is told nothing again', async () => {
    const w = await asker('Hedge trimming', 'Hedges')
    const notes = async () => (await toldLog.told(w.sid, (m) => m.includes('the user already answered what your turn asked'))).length
    for (let wake = 0; wake < 3; wake += 1) {
      __resetAskRepeat()
      const side = w.answer([asking(ASK), WORKING])
      expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
      expect(side).toHaveBeenCalledTimes(2)
      expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
      expect(await notes()).toBe(1)
    }
  })

  it('the switch off: today\'s behaviour, asked once', async () => {
    await setSwitches({ asks_once_across_org: false })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    try {
      const w = await asker('South greenhouse watering', 'Herbs')
      const side = w.answer([asking(ASK), WORKING])
      expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
      expect(side).toHaveBeenCalledTimes(1)
      expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
    } finally {
      await setSwitches({ asks_once_across_org: true })
    }
  })
})
