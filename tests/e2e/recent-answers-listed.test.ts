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
 * own in an answered card's very words is stored all the same; the newest come first within the cap, and the heading says how many
 * are not shown; the switch off lists nothing. An answer in a local project is listed only inside that project or the card's own task
 * tree. A session that ends its question on the list finds the same lines in its conversation (the question is a side question).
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
/** The read of every task's cards, counted. */
vi.mock('../../src/core/ask-repeat.js', async (orig) => {
  const real = await orig() as typeof import('../../src/core/ask-repeat.js')
  return { ...real, answersToldTo: vi.fn(real.answersToldTo) }
})
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { __resetAskRepeat, answersToldTo, asksOnceOn, type HisAnswer } from '../../src/core/ask-repeat.js'
import { RECENT_ANSWERS_MAX_BYTES, answersSection, inScope, recentAnswersFor } from '../../src/core/recent-answers.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import type { Task } from '../../src/core/types.js'

const HEAD = 'The user answered these on cards of other tasks in the last 7 days'
const RULE = 'An answer counts only for the very thing it was asked about, which that card\'s task carries out: do not ask that again or do it a second time, but never take it as his yes to another matter, or to the same step for another person, thing, amount or day, however close: ask him that one.'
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

/** What the session finds in its conversation: a note, or what rides its next message. */
const hears = (sid: string): string => [...sent.filter((m) => m.sid === sid).map((m) => m.text), pendingRiding(sid)?.text ?? ''].join('\n')

/** A task of the pump's project under a lead of its own, with a session and, unless `asks` is false, a card of its own that waits on him; `turnEnd` ends a turn of it and gives the question it was asked. */
async function worker(title: string, project: string, over: Record<string, unknown> = {}, asks = true): Promise<{ id: string; sid: string; turnEnd(answer?: string): Promise<string> }> {
  n += 1
  const lead = (await addTask({ title: `${title} lead`, project })).task.id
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
    const w = await worker('Tomato beds', 'Orchard')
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
    const w = await worker('Radish rows', 'Orchard', {}, false)
    vi.mocked(answersToldTo).mockClear()
    expect(await w.turnEnd()).not.toContain(HEAD)
    // Its own records say it asks nothing: no other task's cards are read.
    expect(answersToldTo).not.toHaveBeenCalled()
    expect(await w.turnEnd()).not.toContain('th-feed0201')
    expect((await getTask(w.id)).answers_listed_at).toBeUndefined()
    // The question comes through the op, as its session calls it in the turn that ends next.
    const put = await executeOp('thread_create', { request: { title: 'Say where this stands' }, title: 'Pick the radish seed', text: 'Two seeds are in the shed: Greenleaf grows fast, Rootwell keeps longer.', from: 'node', state: 'needs', options: choiceOptions('Greenleaf', 'Rootwell'), user_kind: 'user_own', user_kind_why: 'It is his own garden.' }, { apiBase: `${base}/api/v1`, callerSid: w.sid, callerMode: 'session', origin: LOCAL_ORIGIN })
    expect(put.ok, JSON.stringify(put)).toBe(true)
    const asked = await w.turnEnd()
    expect(asked).toMatch(/card th-feed0202[\s\S]*card th-feed0201/)
    expect((await getTask(w.id)).answers_listed_at).toBeTruthy()
    expect(await w.turnEnd()).not.toContain(HEAD)
  })

  it('its report asks him: listed; once he wrote in the task since, that question is over and none is', async () => {
    const report = { state: 'needs', ask: 'Tie the peas to canes, or to string?', at: ago(20) }
    const over = await worker('Pea rows', 'Orchard', { status_report: report }, false)
    await updateSessionRecord(over.sid, { humanInputAt: ago(5), chatInputAt: ago(5) } as never)
    expect(await over.turnEnd()).not.toContain(HEAD)
    expect((await getTask(over.id)).answers_listed_at).toBeUndefined()
    const asks = await worker('Pea canes', 'Orchard', { status_report: report }, false)
    await updateSessionRecord(asks.sid, { humanInputAt: ago(25), chatInputAt: ago(25) } as never)
    expect(await asks.turnEnd()).toContain('th-feed0202')
    // What he sent it outside its chat, on another question, is no word on this one (sessions/person-inputs.ts).
    const elsewhere = await worker('Pea stakes', 'Orchard', { status_report: report }, false)
    await updateSessionRecord(elsewhere.sid, { humanInputAt: ago(5) } as never)
    expect(await elsewhere.turnEnd()).toContain('th-feed0202')
    // A question it left to another place is that place's.
    const left = await worker('Pea netting', 'Orchard', { status_report: { ...report, decision_owner: 'user' } }, false)
    expect(await left.turnEnd()).not.toContain(HEAD)
  })

  it('the session says nothing: nothing is marked, and the next question lists it', async () => {
    const w = await worker('Bean rows', 'Orchard')
    expect(await w.turnEnd('')).toContain('th-feed0202')
    expect((await getTask(w.id)).answers_listed_at).toBeUndefined()
    expect(await w.turnEnd()).toContain('th-feed0202')
  })

  it('its question ends on the list: what he chose is in its conversation too, once; a question it still asks brings nothing there', async () => {
    const report = { state: 'needs', ask: ASK, ask_id: 'ask-0b0b0b0b', at: ago(20) }
    const w = await worker('Pot stand', 'Orchard', { status_report: report }, false)
    expect(await w.turnEnd(`${WORKING}\nFOR_USER_ASK_CLOSE_WHY: You answered it on another card.`)).toContain('th-feed0202')
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'working', last_ask: { over: { by: `task:${w.id}` } } })
    const heard = hears(w.sid)
    // A note of its own: nobody else wakes it to go on.
    expect(sent.filter((m) => m.sid === w.sid)).toHaveLength(1)
    expect(heard).toContain(`your question to the user "${ASK}" was taken off him, on your word`)
    expect(heard).toMatch(/card th-feed0201 "Greenhouse pump restart" .* He chose "Wait for the timer"/)
    expect(heard).toContain(RULE)
    expect(heard.split('th-feed0201')).toHaveLength(2)
    expect(await w.turnEnd()).not.toContain(HEAD)
    expect(hears(w.sid)).toBe(heard)
    // Without the closing line the question stays with him, so nothing of it is over.
    const kept = await worker('Pot rack', 'Orchard', { status_report: { ...report, ask_id: 'ask-0b0b0b0c' } }, false)
    expect(await kept.turnEnd()).toContain(HEAD)
    expect((await getTask(kept.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
    expect(hears(kept.sid)).not.toContain('th-feed0201')
  })

  it('the question is on its own card and it works on: the lines ride its next message, with no turn for them; waiting on him brings none', async () => {
    const w = await worker('Pot shelf', 'Orchard')
    expect(await w.turnEnd()).toContain(HEAD)
    expect(sent.filter((m) => m.sid === w.sid)).toEqual([])
    expect(pendingRiding(w.sid)?.text).toContain('you said the work goes on while your card asks the user "Order the seed from the north nursery, or from the south one?"')
    expect(pendingRiding(w.sid)?.text).toMatch(/card th-feed0202[\s\S]*card th-feed0201/)
    const waits = await worker('Pot table', 'Orchard')
    expect(await waits.turnEnd('FOR_USER_STATE: needs-you\nFOR_USER_NOW: The seed order waits for him.')).toContain(HEAD)
    expect(hears(waits.sid)).not.toContain('th-feed0201')
  })

  it('a question list that ends later never moves the mark back', async () => {
    const w = await worker('Pot bench', 'Orchard')
    const early = await recentAnswersFor(await getTask(w.id))
    expect(early.block).toContain('th-feed0202')
    const ahead = new Date(Date.now() + 60_000).toISOString()
    await updateTaskRaw(w.id, { answers_listed_at: ahead } as never, { source: 'test' })
    await early.listed()
    expect((await getTask(w.id)).answers_listed_at).toBe(ahead)
  })

  it('told of an answer, it asks the same all the same: stored as said, once', async () => {
    const w = await worker('Mint pots', 'Orchard', { status_report: { state: 'needs', ask: 'Pot the mint in clay, or in wood?', at: ago(20) } }, false)
    expect(await w.turnEnd(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ASK}\nFOR_USER_ASK_OWN: user_own: only he knows whether the morning log may be lost\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: ${PICKS[1]} (recommended) | ${PICKS[0]}\nFOR_USER_ASK_MORE: The pump stalled at noon and the seedlings are dry. The timer restarts it at nine tonight; a restart now loses the morning log.`)).toContain(HEAD)
    expect((await getTask(w.id)).status_report).toMatchObject({ state: 'needs', ask: ASK })
  })

  it('what it may not be told is in no question: an answer on a private task\'s card, and any answer for a private task', async () => {
    const hold = { sync_hold: { target: 'tracker', state: 'chosen', by: 'user', reason: 'Kept local when it was created', at: ago(5) } }
    const secret = (await addTask({ title: 'Secret seeds', project: 'Orchard', parent_task_id: orchardLead } as never)).task.id
    await updateTaskRaw(secret, { phase: 'IN_PROGRESS', threads_on: true, ...hold } as never, { source: 'test' })
    await heAnswers('th-feed0203', 'Hidden seeds', 'Sow the hidden seeds in the shed, or in the open?', 'Restart it now', secret)
    const w = await worker('Leek rows', 'Orchard')
    const asked = await w.turnEnd()
    expect(asked).toContain('th-feed0202')
    expect(asked).not.toMatch(/th-feed0203|[Hh]idden seeds|Secret seeds/)
    expect(await (await worker('Private notes', 'Orchard', hold)).turnEnd()).not.toContain(HEAD)
  })

  it('an answer in a local project is told to the tasks of that project, never to a task of another one with a question of its own', async () => {
    const herbs = await addTask({ title: 'Herb bed visit', project: 'Herbs', local: true } as never)
    await updateTaskRaw(herbs.task.id, { phase: 'IN_PROGRESS', threads_on: true, parent_task_id: orchardLead } as never, { source: 'test' })
    await heAnswers('th-feed0302', 'Herb bed visit', 'Tell the visitors about the nettles, or wait for the gardener?', 'Tell the visitors', herbs.task.id, ['Tell the visitors', 'Wait'])
    const other = await worker('Public readme', 'Openrepo')
    expect(await other.turnEnd()).not.toMatch(/th-feed|nettles|Tell the visitors|Herb bed/)
    expect((await getTask(other.id)).answers_listed_at).toBeUndefined()
    expect(await (await worker('Herb tea', 'Herbs')).turnEnd()).toContain('card th-feed0302 "Herb bed visit"')
  })

  it('who shares a local answer: one project that is not the Inbox, or one task tree; Main, a VP or a lead above two tasks makes them none', () => {
    const t = (id: string, project: string, over: Record<string, unknown> = {}) => ({ id, project, source: 'local', ...over }) as unknown as Task
    const rows = [
      t('me', 'Repo', { parent_task_id: 'top' }), t('top', 'Repo', { parent_task_id: 'vp' }), t('vp', 'Inbox', { org_role: 'lead' }),
      t('repo', 'repo '), t('home', 'Herbs', { parent_task_id: 'vp' }), t('under', 'Herbs', { parent_task_id: 'top' }), t('mine', 'Herbs', { parent_task_id: 'me' }),
      t('box', 'Inbox'), t('box2', 'Inbox'), t('boxkid', 'Inbox', { parent_task_id: 'box' }), t('sync', 'Tracker', { source: 'svc-a' }),
    ]
    const byId = new Map(rows.map((r) => [r.id, r]))
    const sees = (who: string, ...tasks: string[]) => inScope(byId.get(who)!, { tasks }, byId, (x) => x.source !== 'local')
    expect(['repo', 'top', 'under', 'mine', 'sync'].filter((id) => !sees('me', id))).toEqual([])
    expect(['home', 'box', 'vp', 'gone'].filter((id) => sees('me', id))).toEqual([])
    expect([sees('box2', 'box'), sees('boxkid', 'box'), sees('box', 'boxkid')]).toEqual([false, true, true])
    expect(sees('vp', 'home')).toBe(true)
    // Each task the card lists, not the one that holds it alone.
    expect(sees('me', 'repo', 'home')).toBe(false)
  })

  it('an answer on its own card is not listed: it reached it as his message', async () => {
    const own = await worker('Shed door', 'Orchard', { threads_on: true })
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
      const q = await (await worker(`Clay beds ${script}`, 'Orchard')).turnEnd()
      const from = q.indexOf(`\n\n${HEAD}`), section = q.slice(from, q.indexOf(RULE, from) + RULE.length)
      expect(from).toBeGreaterThan(0)
      const lines = section.trim().split('\n').slice(1, -1).map((l) => NAMED.exec(l))
      expect(lines.length).toBeGreaterThanOrEqual(2)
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

  const answered = (i: number, over: Partial<HisAnswer> = {}): HisAnswer => ({ node: 'c'.repeat(36), threadId: `th-feed05${String(i).padStart(2, '0')}`, title: `Bed ${i}`, ask: `Mulch bed ${i} with straw?`, decision: '', certain: false, pick: 'Yes', chose: 'Yes', at: ago(i + 1), tasks: [], ...over })
  const size = (list: HisAnswer[]): number => Buffer.byteLength(answersSection(list, (s) => s).block)

  it('the longest line there can be is listed within the cap, whatever the script', () => {
    for (const ch of ['a', '\u571f', '\u{1f331}']) {
      const long = (i: number) => answered(i, { title: ch.repeat(500), ask: ch.repeat(900), pick: undefined, chose: ch.repeat(900) })
      const { block } = answersSection([long(0), long(1), long(2)], (s) => s)
      expect(block).toMatch(/card th-feed0500 ".+\u2026" \(task c+\): ".+\u2026" He wrote ".+\u2026"\.\n/)
      expect(block).toContain('(each is told to you once; 2 older ones are not shown)')
      expect(Buffer.byteLength(block)).toBeLessThanOrEqual(1000)
    }
    expect(RECENT_ANSWERS_MAX_BYTES).toBe(1000)
  })

  it('a question is whole while there is room, and cut only once the section is full, the newest keeping the most', () => {
    const DRAFT = 'Should I send the lighthouse model outline in the file by mail to Alice at the village library, without the drawings, or wait for the paint list?'
    const two = answersSection([0, 1].map((i) => answered(i, { ask: `${i}: ${DRAFT}` })), (s) => s)
    for (const i of [0, 1]) expect(two.block).toContain(`"${i}: ${DRAFT}"`)
    expect(two.block).toContain('(each is told to you once):')
    const three = [0, 1, 2].map((i) => answered(i, { ask: `${i}: ${DRAFT}` })), { block, lines } = answersSection(three, (s) => s)
    const asks = lines.trim().split('\n').map((l) => /: "(.*)" He chose/.exec(l)![1]!)
    expect(asks.map((a) => a.slice(0, 2))).toEqual(['0:', '1:', '2:'])
    expect(asks[0]!.length).toBeGreaterThan(asks[1]!.length)
    for (const a of asks) expect(a).toMatch(/^\d: Should I send .*\u2026$/)
    expect(size(three)).toBeLessThanOrEqual(1000)
    expect(size(three)).toBeGreaterThan(990)
    expect(answersSection([], (s) => s).block).toBe('')
  })

  it('the heading says how many older ones are not shown', () => {
    const { block, lines } = answersSection(Array.from({ length: 30 }, (_, i) => answered(i)), (s) => s)
    const shown = lines.trim().split('\n').length
    expect(block).toContain(`(each is told to you once; ${30 - shown} older ones are not shown):`)
    expect(Buffer.byteLength(block)).toBeLessThanOrEqual(1000)
  })

  it('the switch off: nothing is listed', async () => {
    expect((await call('PUT', '/api/config', { experimental: { asks_once_across_org: false } })).status).toBe(200)
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    try {
      expect(await (await worker('Quiet beds', 'Orchard')).turnEnd()).not.toContain(HEAD)
    } finally {
      expect((await call('PUT', '/api/config', { experimental: { asks_once_across_org: true } })).status).toBe(200)
    }
  })
})
