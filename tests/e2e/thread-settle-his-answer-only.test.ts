/**
 * Only his own answer settles the other cards of a decision (src/core/org/one-decision-answered.ts,
 * called from threads-store.ts fileThreadMessage). 2026-12-15 review: the settle ran for every
 * filing with no `writer`, and a reply a SESSION sends on a card through the reply route
 * (POST /api/v1/tasks/:viewer/threads with a thread of a task below, core/org/thread-reply.ts)
 * comes there with no `writer`, its author kept only as `delivery.by`. So a lead's session replying
 * on one of two cards of one decision settled the other card too: the decision he never answered
 * was shown nowhere. A press he made on a button the card had since replaced (`answers.stale`)
 * settled the other cards of the card's new id the same way. And a press from a browser under
 * automation (the header `x-walnut-automated`, or a HeadlessChrome user agent) on the user's own
 * install (`WALNUT_AUTOMATED_CLIENT_AGENT=1`, read when the server starts) must settle nothing either
 * (second review, 2026-12-15). The route files such a press as an agent's (`delivery.by: 'agent'`:
 * routes/changed-by.ts, a call with no session that is not the person), and the settle refuses it on
 * that and on the request's own automation scope. A press carrying a test run's header
 * (`x-walnut-test-run`, where the server marks test runs: `WALNUT_TEST_RUN_MARK=1` here) the same
 * (2026-12-15 replay): a test run's words are never his (core/org/thread-caller.ts).
 *
 *   Garden lead (Threads on, its own session) - a task below it, two cards asking one decision id
 *
 * Held here through the real routes: a session's reply on one card leaves the other in needs with its
 * buttons; the same with the task's own question on the card Walnut opened for it or on his request
 * card (its place stays where it was); his stale press settles nothing; his own press through the same
 * route still settles both (the e2e tests/e2e/thread-merge-deadlock.test.ts holds his press through
 * his chat); a press from a browser under automation settles nothing, the task's question stays where
 * it was, and the card pressed is written by the agent, never by him (threads-model.ts fileMessage:
 * words not his record nothing of his). Every case here runs with both switches on, so his own press with no mark
 * settling both holds that the switches leave his answer as it was.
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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-settle-his-answer-only-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ASK_PLACES } from '../../src/core/org/thread-merge-way.js'

let base = ''
let leadId = ''
let switchWas: string | undefined
let markWas: string | undefined
const LEAD_SID = 'bbbbbbbb-1111-4222-8333-44444444ae01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const BEDS = ['South bed', 'East bed']
const PLACE_NAMES: Record<typeof ASK_PLACES[number], string> = { ask_thread: 'the card Walnut opened for it', his_request: 'his request card' }

async function call(p: string, method: string, body: unknown, sid?: string, extra: Record<string, string> = {}): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}), ...extra }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
const message = (r: { body: Record<string, any> }): string => r.body.error?.message ?? JSON.stringify(r.body)
async function derive(id: string): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set([id]))
  await settleUserStatusSync()
}

/** A task below the lead with a session of its own (stopped: no turn runs). */
async function taskWithSession(title: string, sid: string): Promise<string> {
  const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return id
}

/** A card of the task's node in needs with the two beds, under decision id `askId`. */
const needsCard = (id: string, cid: string, askId: string, ask: string, minAgo: number): OrgThread => ({
  id: cid, title: ask, titled: true, ask, state: 'needs', askId,
  options: BEDS.map((label, i) => ({ id: `o${i + 1}`, label })), needsAt: ago(minAgo - 1), createdAt: ago(minAgo), updatedAt: ago(minAgo - 1), by: `task:${id}`,
  reply: `${ask} I recommend the south bed.`, replyAt: ago(minAgo - 1), reply_by: `task:${id}`,
  opener: { text: 'The broad beans are ready to go out.', at: ago(minAgo), from: 'node', by: `task:${id}` }, messages: [],
} as OrgThread)

/**
 * A reply on the card through the reply route of the lead's Threads: the lead's session (`sid`), he
 * himself (none), or a browser under automation or a test run (`automated`: its marks in `extra`).
 */
async function replyOn(cardId: string, text: string, askId: string, sid?: string, extra: Record<string, string> = {}, automated = false): Promise<void> {
  const r = await call(`/tasks/${leadId}/threads`, 'POST', { text, thread: cardId, ask_id: askId }, sid, extra)
  expect(r.status, message(r)).toBeLessThan(300)
  expect(r.body.message?.text).toBe(text)
  // The route's own author mark: the lead's session's reply is that task's, his has none, and a browser
  // under automation or a test run is never he (changed-by.ts: a call with no session that is not the
  // person is 'agent'; core/org/thread-caller.ts: a test run's words are an agent's).
  expect(r.body.delivery?.by).toBe(sid ? `task:${leadId}` : automated ? 'agent' : undefined)
}

/** The two marks of a browser under automation (core/sessions/automated-client.ts automatedClientOf). */
const AUTOMATED: Record<string, Record<string, string>> = {
  'the webdriver header': { 'x-walnut-automated': 'webdriver' },
  'a HeadlessChrome user agent': { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36' },
}

/** Every mark of a press that is not his: a browser under automation's, and a test run's (core/test-run.ts). */
const NOT_HIS: Record<string, Record<string, string>> = { ...AUTOMATED, 'a test run\'s header': { 'x-walnut-test-run': 'garden-check' } }

const stored = async (id: string, cid: string): Promise<OrgThread> => (await readThreads(id)).threads.find((t) => t.id === cid)!

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  // The user's own install: a browser under automation is never he. The middleware reads it at boot.
  switchWas = process.env.WALNUT_AUTOMATED_CLIENT_AGENT
  process.env.WALNUT_AUTOMATED_CLIENT_AGENT = '1'
  // And a test run's header marks a test run, as on his install (core/test-run.ts testRunMarkingEnabled, read per request).
  markWas = process.env.WALNUT_TEST_RUN_MARK
  process.env.WALNUT_TEST_RUN_MARK = '1'
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
  // threads_pop_up: a reply on a card of a task below is filed on that task's thread (core/org/thread-popup.ts elsewhereThread).
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: true, threads_pop_up: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow() && threadsPopUpNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  if (switchWas === undefined) delete process.env.WALNUT_AUTOMATED_CLIENT_AGENT; else process.env.WALNUT_AUTOMATED_CLIENT_AGENT = switchWas
  if (markWas === undefined) delete process.env.WALNUT_TEST_RUN_MARK; else process.env.WALNUT_TEST_RUN_MARK = markWas
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('two needs cards of one decision id', () => {
  it("a session's reply on one leaves the other in needs with its buttons", async () => {
    const id = await taskWithSession('Bean beds one', 'settle-only-sess-a')
    const ask = 'Which bed do the broad beans go in, the south bed or the east bed?'
    const a = needsCard(id, 'th-a1a1a1a1', 'ask-beans01', ask, 80)
    const b = needsCard(id, 'th-b1b1b1b1', 'ask-beans01', ask, 70)
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
    await replyOn(a.id, 'Checking the soil on both beds before he picks.', a.askId!, LEAD_SID)
    // The decision he never answered still waits on him on the other card, its buttons live.
    expect(await stored(id, b.id)).toMatchObject({ state: 'needs', askId: 'ask-beans01' })
    expect((await stored(id, b.id)).options?.map((o) => o.label)).toEqual(BEDS)
  })

  it('his stale press (a button the card had since replaced) settles nothing on the other card', async () => {
    const id = await taskWithSession('Bean beds two', 'settle-only-sess-b')
    const ask = 'Which bed do the runner beans go in, the south bed or the east bed?'
    // Both cards ask the decision's new id; his card still showed the id it had before.
    const a = needsCard(id, 'th-a2a2a2a2', 'ask-beans02new', ask, 80)
    const b = needsCard(id, 'th-b2b2b2b2', 'ask-beans02new', ask, 70)
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
    await replyOn(a.id, 'South bed', 'ask-beans02old')
    expect((await stored(id, a.id)).messages.at(-1)?.answers).toEqual({ ask_id: 'ask-beans02old', stale: true })
    expect(await stored(id, b.id)).toMatchObject({ state: 'needs', askId: 'ask-beans02new' })
    expect((await stored(id, b.id)).options?.map((o) => o.label)).toEqual(BEDS)
  })

  it('his own press through the same route settles both', async () => {
    const id = await taskWithSession('Bean beds three', 'settle-only-sess-c')
    const ask = 'Which bed do the french beans go in, the south bed or the east bed?'
    const a = needsCard(id, 'th-a3a3a3a3', 'ask-beans03', ask, 80)
    const b = needsCard(id, 'th-b3b3b3b3', 'ask-beans03', ask, 70)
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
    await replyOn(a.id, 'South bed', a.askId!)
    expect((await stored(id, a.id)).state).not.toBe('needs')
    expect((await stored(id, b.id)).state).toBe('working')
    expect((await stored(id, b.id)).options).toBeUndefined()
  })
})

describe('the task\'s own question and a needs card of its decision id', () => {
  for (const where of ASK_PLACES) {
    it(`a session's reply on the needs card leaves the question where it was (the question on ${PLACE_NAMES[where]})`, async () => {
      const k = ASK_PLACES.indexOf(where)
      const SID = `settle-only-place-${k}`
      const id = await taskWithSession(`Pea beds ${k}`, SID)
      const requestId = `th-c${k}c${k}c${k}c${k}`
      if (where === 'his_request') {
        // His request card, written first with his words, so the place rule puts the task's ask on it.
        const mine = {
          id: requestId, title: 'Sow the peas', titled: true, state: 'working', createdAt: ago(120), updatedAt: ago(119), by: 'human',
          messages: [{ id: `tm-c${k}c${k}c${k}c${k}`, at: ago(120), text: 'Please sow the peas this week.', via: 'chat', answer: { text: 'Working out which bed suits them.', at: ago(119) } }],
        } as OrgThread
        await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, mine] }, out: null }))
      }
      const ask = `Which bed do the peas of row ${k} go in: the south bed or the east bed?`
      const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask, ask_more: 'The south bed gets the most sun.', ask_kind: 'single', ask_options: reportAskOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, SID)
      expect(set.status, message(set)).toBe(200)
      await derive(id)
      const holds = (t: OrgThread) => !!t.reportAsk && (where === 'ask_thread' ? !!t.askThread : t.id === requestId)
      await vi.waitFor(async () => expect((await readThreads(id)).threads.some(holds)).toBe(true), { timeout: 5000 })
      const place = (await readThreads(id)).threads.find(holds)!
      const askId = place.reportAsk!.id
      const card = needsCard(id, `th-d${k}d${k}d${k}d${k}`, askId, ask, 90)
      await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
      await replyOn(card.id, 'Measuring the light on both beds first.', askId, LEAD_SID)
      // The task's question stays on its card, unanswered there; it never moved to the card the session replied on.
      expect((await stored(id, place.id)).reportAsk?.id).toBe(askId)
      expect((await stored(id, card.id)).reportAsk).toBeUndefined()
    })
  }
})

describe('a press from a browser under automation or a test run settles nothing', () => {
  for (const [k, [mark, headers]] of Object.entries(NOT_HIS).entries()) {
    it(`a press with ${mark} on one of two needs cards leaves the other in needs with its buttons`, async () => {
      const id = await taskWithSession(`Leek beds ${k}`, `settle-only-robot-${k}`)
      const ask = `Which bed do the leeks of row ${k} go in, the south bed or the east bed?`
      const a = needsCard(id, `th-e${k}e${k}e${k}e${k}`, `ask-leeks0${k}`, ask, 80)
      const b = needsCard(id, `th-f${k}f${k}f${k}f${k}`, `ask-leeks0${k}`, ask, 70)
      await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
      await replyOn(a.id, 'South bed', a.askId!, undefined, headers, true)
      // The card pressed moves as any agent's reply moves it, written by that agent, never by him.
      expect((await stored(id, a.id)).by).toBe('agent')
      expect(await stored(id, b.id)).toMatchObject({ state: 'needs', askId: `ask-leeks0${k}` })
      expect((await stored(id, b.id)).options?.map((o) => o.label)).toEqual(BEDS)
    })

    for (const where of ASK_PLACES) {
      it(`a press with ${mark} on the needs card leaves the question where it was (the question on ${PLACE_NAMES[where]})`, async () => {
        const n = `${k}${ASK_PLACES.indexOf(where)}`
        const SID = `settle-only-robot-place-${n}`
        const id = await taskWithSession(`Onion beds ${n}`, SID)
        const requestId = `th-ee${n}ee${n}`
        if (where === 'his_request') {
          const mine = {
            id: requestId, title: 'Plant the onions', titled: true, state: 'working', createdAt: ago(120), updatedAt: ago(119), by: 'human',
            messages: [{ id: `tm-ee${n}ee${n}`, at: ago(120), text: 'Please plant the onion sets this week.', via: 'chat', answer: { text: 'Working out which bed suits them.', at: ago(119) } }],
          } as OrgThread
          await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, mine] }, out: null }))
        }
        const ask = `Which bed do the onions of row ${n} go in: the south bed or the east bed?`
        const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask, ask_more: 'The east bed drains best.', ask_kind: 'single', ask_options: reportAskOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, SID)
        expect(set.status, message(set)).toBe(200)
        await derive(id)
        const holds = (t: OrgThread) => !!t.reportAsk && (where === 'ask_thread' ? !!t.askThread : t.id === requestId)
        await vi.waitFor(async () => expect((await readThreads(id)).threads.some(holds)).toBe(true), { timeout: 5000 })
        const place = (await readThreads(id)).threads.find(holds)!
        const askId = place.reportAsk!.id
        const card = needsCard(id, `th-ff${n}ff${n}`, askId, ask, 90)
        await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null }))
        await replyOn(card.id, 'East bed', askId, undefined, headers, true)
        expect((await stored(id, place.id)).reportAsk?.id).toBe(askId)
        expect((await stored(id, card.id)).reportAsk).toBeUndefined()
      })
    }
  }
})
