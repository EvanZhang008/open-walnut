/**
 * What he answered on other tasks' cards is listed to a task once, in the question its turn's end asks
 * (src/core/recent-answers.ts, wired in src/core/sessions/status-question.ts).
 *
 *   Orchard lead -> Pump task (its cards ask; he presses a choice on each)
 *   Allotment lead -> a task whose turns end meanwhile
 *
 * Held here on a real server: an answer is in the first question after it and not in the next one, also once
 * the server's memory is empty and the task is read back from the disk; the next answer is listed alone; one
 * the task may not be told is in none; a question that failed to reach the session marks nothing; a question of its
 * own in an answered card's very words is stored all the same; the newest come first within the cap; the switch off lists nothing.
 * Only a task with a question for him is given any: one that asks nothing is told nothing and nothing is marked, so the first
 * turn end where it asks lists them (a card line of that very turn: recent-answers-asking-turn.test.ts).
 *
 * What's real: server, task store, threads store, the status question. Mocked: constants and the
 * Claude CLI (a fake session answers the status question). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { choiceOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-recent-answers-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { __resetAskRepeat, asksOnceOn } from '../../src/core/ask-repeat.js'
import { RECENT_ANSWERS_MAX_BYTES, answerLine, answersSection } from '../../src/core/recent-answers.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'

const HEAD = 'The user answered these on cards of other tasks in the last 7 days'
const RULE = 'An answer counts only for the very thing it was asked about, so do not ask that again, but never take it as his yes to another matter, however close: ask him that one.'
const ASK = 'Restart the greenhouse pump now, or wait for the timer to restart it tonight?'
const PICKS = ['Restart it now', 'Wait for the timer']
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Raking the lower beds.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

let base = ''
let n = 0
let orchardLead = ''
let pump = ''
const sids: string[] = []

async function call(method: string, p: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

/** A task under a team of its own, with a session and, unless `asks` is false, a card of its own that waits on him; `turnEnd` ends a turn of it and gives the question it was asked. */
async function worker(title: string, project: string, over: Record<string, unknown> = {}, asks = true): Promise<{ id: string; sid: string; turnEnd(answer?: string): Promise<string> }> {
  n += 1
  const lead = (await addTask({ title: `${project} lead`, project })).task.id
  await updateTaskRaw(lead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  const id = (await addTask({ title, project, parent_task_id: lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  sids.push(sid)
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, ...over } as never, { source: 'test' })
  if (asks) await putCard(id, `th-0a0a${String(n).padStart(4, '0')}`, 'Seed order', 'Order the seed from the north nursery, or from the south one?')
  return {
    id,
    sid,
    turnEnd: async (answer = WORKING) => {
      const side = vi.fn(async () => answer)
      const fake = { sessionId: sid, askSideQuestion: side, detach: () => {}, kill: () => {}, get active() { return false } }
      ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
      await askStatus(id, sid, Date.now())
      expect(side).toHaveBeenCalledTimes(1)
      return (side.mock.calls as unknown as string[][])[0]![0]!
    },
  }
}

/** A card of `node` that waits on him. */
async function putCard(node: string, id: string, title: string, ask: string, options = PICKS): Promise<void> {
  const c = {
    id, title, titled: true, ask, state: 'needs', options: options.map((label, i) => ({ id: `o${i + 1}`, label })),
    needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${node}`, reply: 'The timer restarts it at nine tonight.', replyAt: ago(30), reply_by: `task:${node}`,
    opener: { text: 'The pump stalled at noon.', at: ago(31), from: 'node', by: `task:${node}` }, messages: [],
  } as OrgThread
  await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads, c] }, out: null }))
}

/** The pump task's card `id` asks `ask`, and he presses `chose` on it. */
async function heAnswers(id: string, title: string, ask: string, chose: string, node = pump, options = PICKS): Promise<string> {
  await putCard(node, id, title, ask, options)
  const askId = (await readThreads(node)).threads.find((t) => t.id === id)!.askId!
  const r = await call('POST', `/api/v1/tasks/${orchardLead}/threads`, { text: chose, thread: id, ask_id: askId })
  expect(r.status, r.text).toBeLessThan(300)
  return askId
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  orchardLead = (await addTask({ title: 'Orchard lead', project: 'Orchard' })).task.id
  await updateTaskRaw(orchardLead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  expect((await call('PUT', '/api/config', { experimental: { ask_threads: true, threads_pop_up: true, asks_once_across_org: true } })).status).toBe(200)
  await vi.waitFor(async () => expect(askThreadsNow() && await asksOnceOn()).toBe(true), { timeout: 5000 })
  pump = (await addTask({ title: 'Greenhouse pump', project: 'Orchard', parent_task_id: orchardLead } as never)).task.id
  await updateTaskRaw(pump, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
}, 120_000)

afterAll(async () => {
  for (const sid of sids) {
    await settleStatusQuestion(sid, 10_000)
    ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(sid)
  }
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('what he answered elsewhere, in the question at a turn\'s end', () => {
  it('nothing answered: no section; then in the first question after his answer, in no later one, and a newer one alone', async () => {
    const w = await worker('Tomato beds', 'Allotment')
    expect(await w.turnEnd()).not.toContain(HEAD)
    expect((await getTask(w.id)).answers_listed_at).toBeUndefined()

    await heAnswers('th-feed0201', 'Greenhouse pump restart', ASK, 'Wait for the timer')
    const first = await w.turnEnd()
    expect(first.split(HEAD)).toHaveLength(2)
    expect(first).toMatch(new RegExp(`- \\d\\d-\\d\\d \\d\\d:\\d\\d UTC, card th-feed0201 "Greenhouse pump restart" \\(task ${pump}\\): "Restart the greenhouse pump now, or wait for the timer to restart it tonight\\?" He chose "Wait for the timer"\\.\\n`))
    expect(first).toContain(RULE)

    expect(await w.turnEnd()).not.toContain(HEAD)
    // Not in memory alone: what the task's own row says, read back from the disk, is all that is known of it.
    __resetAskRepeat()
    const onDisk = JSON.parse(await fs.readFile(`${WALNUT_HOME}/tasks/tasks.json`, 'utf8').catch(() => '{}')) as { tasks?: Array<{ id: string; answers_listed_at?: string }> }
    if (onDisk.tasks) expect(onDisk.tasks.find((t) => t.id === w.id)?.answers_listed_at).toBeTruthy()
    expect((await getTask(w.id)).answers_listed_at).toBeTruthy()
    expect(await w.turnEnd()).not.toContain('th-feed0201')

    await heAnswers('th-feed0202', 'Lower beds', 'Mulch the lower beds with straw this week, or leave them bare?', 'Restart it now')
    const next = await w.turnEnd()
    expect(next).toContain('card th-feed0202')
    expect(next).not.toContain('th-feed0201')
  })

  it('a task that asks him nothing is told of none and nothing is marked; the first turn end where a card of its own asks lists them', async () => {
    const w = await worker('Radish rows', 'Radish', {}, false)
    expect(await w.turnEnd()).not.toContain(HEAD)
    expect(await w.turnEnd()).not.toContain('th-feed0201')
    expect((await getTask(w.id)).answers_listed_at).toBeUndefined()
    // The question comes through the op, as its session calls it in the turn that ends next.
    const put = await executeOp('thread_create', { title: 'Pick the radish seed', text: 'Two quotes in: Greenleaf at $180 delivers Monday, Rootwell at $150 delivers in two weeks.', from: 'node', state: 'needs', options: choiceOptions('Greenleaf', 'Rootwell'), user_kind: 'spending', user_kind_why: 'It spends his money on seed' }, { apiBase: `${base}/api/v1`, callerSid: w.sid, callerMode: 'session', origin: LOCAL_ORIGIN })
    expect(put.ok, JSON.stringify(put)).toBe(true)
    const asked = await w.turnEnd()
    expect(asked).toMatch(/card th-feed0202[\s\S]*card th-feed0201/)
    expect((await getTask(w.id)).answers_listed_at).toBeTruthy()
    expect(await w.turnEnd()).not.toContain(HEAD)
  })

  it('its report asks him: listed; once he wrote in the task since, that question is over and none is', async () => {
    const report = { state: 'needs', ask: 'Tie the peas to canes, or to string?', at: ago(20) }
    const over = await worker('Pea rows', 'Peas', { status_report: report }, false)
    await updateSessionRecord(over.sid, { humanInputAt: ago(5) } as never)
    expect(await over.turnEnd()).not.toContain(HEAD)
    expect((await getTask(over.id)).answers_listed_at).toBeUndefined()
    const asks = await worker('Pea canes', 'Canes', { status_report: report }, false)
    await updateSessionRecord(asks.sid, { humanInputAt: ago(25) } as never)
    expect(await asks.turnEnd()).toContain('th-feed0202')
    // A question it left to another place is that place's.
    const left = await worker('Pea netting', 'Netting', { status_report: { ...report, decision_owner: 'user' } }, false)
    expect(await left.turnEnd()).not.toContain(HEAD)
  })

  it('the session says nothing: nothing is marked, and the next question lists it', async () => {
    const w = await worker('Bean rows', 'Beans')
    expect(await w.turnEnd('')).toContain('th-feed0202')
    expect((await getTask(w.id)).answers_listed_at).toBeUndefined()
    expect(await w.turnEnd()).toContain('th-feed0202')
  })

  it('told of an answer, it asks the same all the same: stored as said, once', async () => {
    const w = await worker('Mint pots', 'Mint', { status_report: { state: 'needs', ask: 'Pot the mint in clay, or in wood?', at: ago(20) } }, false)
    expect(await w.turnEnd(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ASK}\nFOR_USER_ASK_OWN: user_own: only he knows whether the morning log may be lost\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: ${PICKS[1]} (recommended) | ${PICKS[0]}\nFOR_USER_ASK_MORE: The pump stalled at noon and the seedlings are dry. The timer restarts it at nine tonight; a restart now loses the morning log.`)).toContain(HEAD)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
  })

  it('what it may not be told is in no question: an answer on a private task\'s card, and any answer for a private task', async () => {
    const hold = { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } }
    const secret = (await addTask({ title: 'Secret seeds', project: 'Orchard', parent_task_id: orchardLead } as never)).task.id
    await updateTaskRaw(secret, { phase: 'IN_PROGRESS', threads_on: true, ...hold } as never, { source: 'test' })
    await heAnswers('th-feed0203', 'Hidden seeds', 'Sow the hidden seeds in the shed, or in the open?', 'Restart it now', secret)
    const w = await worker('Leek rows', 'Leeks')
    const asked = await w.turnEnd()
    expect(asked).toContain('th-feed0202')
    expect(asked).not.toMatch(/th-feed0203|[Hh]idden seeds|Secret seeds/)
    expect(await (await worker('Private notes', 'Dill', hold)).turnEnd()).not.toContain(HEAD)
  })

  it('an answer on its own card is not listed: it reached it as his message', async () => {
    const own = await worker('Shed door', 'Shed', { threads_on: true })
    await own.turnEnd()
    await updateTaskRaw(own.id, { parent_task_id: orchardLead } as never, { source: 'test' })
    await heAnswers('th-feed0204', 'The shed door', 'Paint the shed door green, or leave it?', 'Restart it now', own.id)
    expect(await own.turnEnd()).not.toContain('th-feed0204')
  })

  it('many long answers, in any script: the newest first, within the cap, and each line keeps the card, its id and his choice', async () => {
    // Three bytes a character: the script whose lines are longest.
    const wide = '\u571f\u58e4\u7ffb\u8015'
    const NAMED = /^- \d\d-\d\d \d\d:\d\d UTC, card (th-[0-9a-f]{8}) "([^"]+)" \(task ([\w-]+)\): "([^"]+)" He chose "([^"]+)"\.$/
    for (const [script, fill, pre] of [['plain', 'dig the clay out by hand ', '03'], ['wide', wide, '04']] as const) {
      for (let i = 0; i < 8; i += 1) await heAnswers(`th-feed${pre}${String(i).padStart(2, '0')}`, `Bed ${i} ${fill.repeat(9)}`, `Bed ${i}: ${fill.repeat(40)}or leave it?`, `Dig ${i}`, pump, [`Dig ${i}`, `Leave ${i}`])
      const q = await (await worker(`Clay beds ${script}`, `Clay ${script}`)).turnEnd()
      const from = q.indexOf(`\n\n${HEAD}`), section = q.slice(from, q.indexOf(RULE, from) + RULE.length)
      expect(from).toBeGreaterThan(0)
      const lines = section.trim().split('\n').slice(1, -1).map((l) => NAMED.exec(l))
      expect(lines.length).toBeGreaterThanOrEqual(3)
      expect(lines.map((m) => [m?.[1], m?.[3], m?.[5]])).toEqual(lines.map((_, k) => [`th-feed${pre}0${7 - k}`, pump, `Dig ${7 - k}`]))
      for (const [k, m] of lines.entries()) {
        expect(m![2]!.startsWith(`Bed ${7 - k} `)).toBe(true)
        expect(m![4]).toMatch(new RegExp(`^Bed ${7 - k}: .*\u2026$`))
        expect(m![0]).not.toContain('\ufffd')
      }
      expect(Buffer.byteLength(section)).toBeLessThanOrEqual(1000)
      console.info(`RECENT ANSWERS ${script}: ${Buffer.byteLength(section)} bytes, ${lines.length} lines`)
    }
  })

  it('the longest line there can be is listed within the cap, whatever the script', () => {
    for (const ch of ['a', '\u571f', '\u{1f331}']) {
      const line = answerLine({ node: 'c'.repeat(36), threadId: 'th-feed0500', title: ch.repeat(500), ask: ch.repeat(900), decision: '', certain: false, chose: ch.repeat(900), at: ago(1), tasks: [] }, (s) => s)
      const section = answersSection([line, line, line])
      expect(section).toContain(line)
      expect(line).toMatch(/card th-feed0500 ".+\u2026" \(task c+\): ".+\u2026" He wrote ".+\u2026"\.\n$/)
      expect(Buffer.byteLength(section)).toBeLessThanOrEqual(1000)
    }
    expect(RECENT_ANSWERS_MAX_BYTES).toBe(1000)
  })

  it('the switch off: nothing is listed', async () => {
    expect((await call('PUT', '/api/config', { experimental: { asks_once_across_org: false } })).status).toBe(200)
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    try {
      expect(await (await worker('Quiet beds', 'Quiet')).turnEnd()).not.toContain(HEAD)
    } finally {
      expect((await call('PUT', '/api/config', { experimental: { asks_once_across_org: true } })).status).toBe(200)
    }
  })
})
