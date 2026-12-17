/**
 * A decision he answered, asked again at a turn's end (src/core/ask-repeat.ts askAgainIfRepeat,
 * wired in src/core/sessions/status-question.ts; experiment asks_once_across_org). A status answer
 * cannot be refused, so a NEW ask that repeats a decision he answered on a card of another team is
 * not stored at once: the session is asked the status lines once more with where he answered, the
 * question that card asked and what he chose. Its second answer is kept as it is.
 *
 *   Orchard lead -> Pump task (its card asks; he presses "Wait for the timer" from the lead's view)
 *   Allotment lead -> a task whose turn ends asking the same; the Meadow lead (an org node) asking it in its chat
 *
 * Held here on a real server: the second question's words, no ask stored when the session leaves it
 * out, the same ask stored and never asked about again when the session keeps it, the first answer
 * kept when the second does not parse, another decision asked once, the switch off asked once.
 *
 * What's real: server, task store, threads store, the status question. Mocked: constants and the
 * Claude CLI (a fake session answers the status question). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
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
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'

const ASK = 'Restart the greenhouse pump now, or wait for the timer to restart it tonight?'
const CHOSE = 'Wait for the timer'
const MORE = 'The pump stalled at noon and the seedlings are dry. The timer restarts it at nine tonight; a restart now loses the morning log. I recommend waiting for the timer.'
const OTHER = 'Order forty more seed trays for the spring sowing, or reuse the cracked ones for one more year?'

let base = ''
let n = 0
let orchardLead = ''
const sids: string[] = []

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
async function call(method: string, p: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

/** The status lines a session answers with: asking `ask`, or asking nothing. */
const asking = (ask: string, options = 'Wait for the timer (recommended) | Restart now') => [
  'FOR_USER_STATE: needs-you',
  `FOR_USER_ASK: ${ask}`,
  'FOR_USER_ASK_OWN: user_own: only he knows whether the morning log may be lost',
  'FOR_USER_ASK_KIND: single',
  `FOR_USER_ASK_OPTIONS: ${options}`,
  `FOR_USER_ASK_MORE: ${MORE}`,
].join('\n')
const WORKING = ['FOR_USER_STATE: working', 'FOR_USER_NOW: Leaving the pump to its timer, as he chose.'].join('\n')

/** A task under a team of its own, with a fake session that answers the status question with `answers` in turn. */
async function asker(title: string, project: string, over: Record<string, unknown> = {}): Promise<{ id: string; sid: string; answer(answers: string[]): ReturnType<typeof vi.fn> }> {
  n += 1
  const lead = (await addTask({ title: `${project} lead`, project })).task.id
  await updateTaskRaw(lead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  const id = (await addTask({ title, project, parent_task_id: lead } as never)).task.id
  const sid = `turn-end-session-${n}`
  sids.push(sid)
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

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  orchardLead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  await updateTaskRaw(orchardLead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await setSwitches({ ask_threads: true, threads_pop_up: true, asks_once_across_org: true })
  await vi.waitFor(async () => expect(askThreadsNow() && threadsPopUpNow() && await asksOnceOn()).toBe(true), { timeout: 5000 })
  // His evening answer: the pump task's card asks; he presses "Wait for the timer" from the lead's Threads.
  const pump = (await addTask({ title: 'Greenhouse pump', project: 'Orchard', parent_task_id: orchardLead } as never)).task.id
  await updateTaskRaw(pump, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  const card = {
    id: 'th-feed0101', title: 'Greenhouse pump restart', titled: true, ask: ASK, state: 'needs', askId: 'ak-pump0101',
    options: [{ id: 'o1', label: 'Restart now' }, { id: 'o2', label: CHOSE }], needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${pump}`,
    reply: MORE, replyAt: ago(30), reply_by: `task:${pump}`,
    opener: { text: 'The greenhouse pump stalled at noon.', at: ago(31), from: 'node', by: `task:${pump}` }, messages: [],
  } as OrgThread
  await writeThreadsFor(pump, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
  expect((await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: CHOSE, thread: card.id, ask_id: 'ak-pump0101' })).status).toBeLessThan(300)
  expect((await readThreads(pump)).threads.find((t) => t.id === card.id)?.messages.at(-1)).toMatchObject({ text: CHOSE, answers: { ask_id: 'ak-pump0101' } })
}, 120_000)

afterAll(async () => {
  for (const sid of sids) {
    await settleStatusQuestion(sid, 10_000)
    ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(sid)
  }
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a turn ends asking a decision he answered in another team', () => {
  it('the session is asked once more with where he answered, the question and his choice; leaving the ask out, nothing is put on him', async () => {
    const w = await asker('North greenhouse watering', 'Allotment')
    const side = w.answer([asking(ASK), WORKING])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    const retry = side.mock.calls[1][0] as string
    expect(retry).toContain('Your FOR_USER_ASK is not shown to the user yet. The user already answered this on the card "Greenhouse pump restart" of Greenhouse pump')
    expect(retry).toContain(`asked "${ASK}", he chose "${CHOSE}"`)
    expect(retry).toContain('leave it out (with the state that is true without it) when his answer covers it, or keep it when it is another decision')
    // The side question keeps no memory of the first answer: it reads back what it wrote.
    expect(retry).toContain(`Your answer was:\nFOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ASK}`)
    const report = (await getTask(w.id)).status_report!
    expect(report.state).not.toBe('needs')
    expect(report.ask ?? '').toBe('')
    expect((await getTask(w.id)).user_status?.state).not.toBe('needs')
  })

  it('keeping the ask, it is stored as said; the same ask at the next turn end is asked about no more', async () => {
    const w = await asker('Seedling trays', 'Beans')
    const side = w.answer([asking(ASK), asking(ASK)])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
    const next = w.answer([asking(ASK)])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(next).toHaveBeenCalledTimes(1)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
  })

  it('a second answer that does not parse keeps the first: the ask is never dropped', async () => {
    const w = await asker('Vine watering', 'Vines')
    const side = w.answer([asking(ASK), 'I cannot answer that now.'])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(2)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
  })

  it('an org node asking it in its chat (its status answer) is asked once more too', async () => {
    const w = await asker('Meadow lead', 'Meadow', { org_role: 'lead', threads_on: true })
    const side = w.answer([asking(ASK), WORKING])
    await askStatus(w.id, w.sid, Date.now())
    expect(side).toHaveBeenCalledTimes(2)
    expect(side.mock.calls[1][0] as string).toContain('on the card "Greenhouse pump restart"')
    expect((await getTask(w.id)).status_report?.ask ?? '').toBe('')
  })

  it('another decision: asked once, stored as said', async () => {
    const w = await asker('Seed trays', 'Hops')
    const side = w.answer([asking(OTHER, 'Order forty new trays (recommended) | Reuse the cracked ones')])
    expect(await askStatus(w.id, w.sid, Date.now())).toBe(true)
    expect(side).toHaveBeenCalledTimes(1)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: OTHER })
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
