/**
 * A test run or a browser under automation never answers, replies to or settles a letter on the
 * user's own Walnut, and presses no button of a letter's item (src/core/human-inbox/letter-ops.ts
 * refuseStandIn, item-execution.ts refuseStandInItem).
 *
 * 2026-12-25: such a caller reached the letter routes as an outside one (`external`), so it could
 * answer a decision with words it quoted itself, settle a letter with none, and its answer reached
 * the sender as a task's message, which reopens a finished task. A letter's answer is the user's own
 * decision; a check's script or window gives none. The same day's review found a fourth door: the
 * buttons of a letter's item, whose press told the sender what "the user" chose.
 *
 * The class, two ways:
 *   - behaviour: every door that turns a caller into a letter's turn refuses each stand-in (a test
 *     run, a webdriver browser, a headless one), the letter stays byte for byte and nothing is
 *     delivered; the same calls with no stand-in go through, an outside caller that is no stand-in
 *     still settles and reports a renewed sign-in (a trigger's check does, daily), a press by anyone
 *     but the user goes as that caller's, and the user's own turn replayed from a replica's journal
 *     is recorded and sent on as his, whatever request is open meanwhile;
 *   - ratchet: every file in src/ that calls a writer of a letter's turn is listed with how a
 *     stand-in is refused there (or why none can reach it), call for call. A new call site fails here
 *     until it is read and listed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stand-in-never-answers', { IS_EPHEMERAL: true }))

/**
 * Every delivery to a session: the letter's origin is told the human's words here. `standIn`: the
 * stand-in whose request the send runs in, when there is one; the real queue reads the same to send
 * the words on as that stand-in's (sessions/send-sent-by.ts sendSourceOf). `texts`: what was sent.
 */
const delivered = vi.hoisted(() => ({ sends: [] as Array<{ sid: string; source?: string; standIn?: string }>, texts: [] as string[] }))
vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async (sid: string, text: string, opts: { source?: string } = {}) => {
    const { ambientStandIn } = await import('../../../src/core/sessions/stand-in-client.js')
    const standIn = ambientStandIn()?.source
    delivered.sends.push({ sid, source: opts.source, ...(standIn ? { standIn } : {}) })
    delivered.texts.push(text)
    return { id: `qm-test-${delivered.sends.length}` }
  }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { ROOT, SRC, walk } from '../../helpers/send-call-sites.js'
import { wipeInbox } from '../../helpers/wipe-inbox.js'
import { saveConfig } from '../../../src/core/config-manager.js'
import { withTestRun } from '../../../src/core/test-run.js'
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js'
import { answeredByCaller, answerLetterAndDeliver, humanReplyAndDeliver, refuseStandIn } from '../../../src/core/human-inbox/letter-ops.js'
import { getLetter, sendLetter, sendLetterOnce } from '../../../src/core/human-inbox/store.js'
import { handleHumanInboxRelayAction } from '../../../src/core/human-inbox/relay.js'
import { executeInboxItem } from '../../../src/core/human-inbox/item-execution.js'
import { registerInboxMailSource } from '../../../src/core/human-inbox/item-source-registry.js'
import { setSelfApiRoot } from '../../../src/lib/self-api-root.js'
import { settlerFor, type SettleInput } from '../../../src/core/sessions/ask-settle.js'
import { applyInboxReply } from '../../../src/core/offline-merge/apply-inbox-reply.js'
import type { V2Context, V2Record } from '../../../src/core/offline-merge/apply-v2.js'
import type { LetterRecord } from '../../../src/core/human-inbox/types.js'

/** The letters' sender: a session of a task, both made up. */
const SID = 'dddddddd-4444-4444-8444-dddddddddddd'
/** Another task's session: the caller that answers for the user where a door takes one. */
const CALLER_SID = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee'
let taskId = ''
/** Words a task quotes when it answers for the user (long enough for answer-approval.ts). */
const QUOTED = 'yes, cache it in memory as you proposed'

/** Each stand-in, as its request's scope: what runs inside is that stand-in's. */
const STAND_INS: Array<{ name: string; label: RegExp; run: <T>(fn: () => T) => T }> = [
  { name: 'a test run', label: /test run garden-check/, run: (fn) => withTestRun('garden-check', fn) },
  { name: 'a browser under automation (webdriver)', label: /browser automation \(webdriver\)/, run: (fn) => withAutomatedClient('webdriver', fn) },
  { name: 'a browser under automation (headless)', label: /browser automation \(headless browser\)/, run: (fn) => withAutomatedClient('headless', fn) },
]

const REFUSED = { name: 'LetterError', code: 'stand_in', status: 403 }
/** What the refusal says, whichever door gave it: who, what it cannot do, and where to try it. */
const SAYS = /cannot answer, reply to or settle a letter.*throwaway Walnut/

async function decisionLetter(): Promise<LetterRecord> {
  return sendLetter({
    subject: 'Cache strategy: A or B?', type: 'action_required', markdown: 'Two ways forward.',
    actions: [{ id: 'a', label: 'Cache in memory' }, { id: 'b', label: 'Recompute each time' }],
    sender: { sessionId: SID, taskId, taskTitle: 'Marina page' },
  })
}

/** A sign-in letter of one machine, as a trigger's check script sends it. */
async function signInLetter(): Promise<LetterRecord> {
  return (await sendLetterOnce({
    subject: 'cloudbox needs its login', type: 'review', markdown: 'On cloudbox.',
    credentialAsk: { host: 'cloudbox', kind: 'login-cookie', expiresAt: Date.now() - 3_600_000 }, sender: { sessionId: 'external' },
  }, { quiet: true })).letter
}

const onDisk = async (id: string) => JSON.stringify(await getLetter(id))

/** Exactly what the `walnut` CLI sends for a call with no session and no terminal (ops/executor.ts). */
const SCRIPT = { 'user-agent': 'Bun/1.4.4', 'x-walnut-op-call': '1', 'x-walnut-caller-kind': 'automation', 'x-walnut-sender': 'trigger-check' }
const HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36'
/** What each stand-in's request carries, as its client sends it. */
const REQUESTS: Array<{ name: string; headers: Record<string, string>; label: RegExp }> = [
  { name: 'a test run', headers: { 'x-walnut-test-run': 'garden-check' }, label: /test run garden-check/ },
  { name: 'a test run that names a session', headers: { 'x-walnut-test-run': 'garden-check', 'x-walnut-caller-sid': CALLER_SID }, label: /test run garden-check/ },
  { name: 'a script in a test run', headers: { ...SCRIPT, 'x-walnut-test-run': 'garden-check' }, label: /test run garden-check/ },
  { name: 'a webdriver browser', headers: { 'x-walnut-automated': 'webdriver' }, label: /browser automation \(webdriver\)/ },
  { name: 'a headless browser', headers: { 'user-agent': HEADLESS }, label: /browser automation \(headless browser\)/ },
]

/** The letter routes as the server mounts them (api-v1.ts), behind the two middlewares that mark a stand-in's request. */
async function standInApp(): Promise<express.Express> {
  // On for this rule's own test: a throwaway server lets both stand in for the user (stand-in-client.ts).
  vi.stubEnv('WALNUT_TEST_RUN_MARK', '1')
  vi.stubEnv('WALNUT_AUTOMATED_CLIENT_AGENT', '1')
  const { automatedClientMiddleware } = await import('../../../src/web/middleware/automated-client.js')
  const { testRunMiddleware } = await import('../../../src/web/middleware/test-run.js')
  const { humanInboxItemsV1Router } = await import('../../../src/web/routes/human-inbox-items-v1.js')
  const { humanInboxV1Router } = await import('../../../src/web/routes/human-inbox-v1.js')
  const { errorHandler } = await import('../../../src/web/middleware/error-handler.js')
  const app = express()
  app.use(express.json())
  app.use('/api', await automatedClientMiddleware())
  app.use('/api', await testRunMiddleware())
  app.use('/api/v1', humanInboxItemsV1Router)
  app.use('/api/v1', humanInboxV1Router)
  app.use(errorHandler)
  return app
}

beforeAll(async () => {
  await wipeInbox(WALNUT_HOME)
  const { addTask } = await import('../../../src/core/task-manager.js')
  taskId = (await addTask({ title: 'Marina page', project: 'Acme' } as never)).task.id
  const callerTask = (await addTask({ title: 'Lighthouse review', project: 'Acme' } as never)).task.id
  const { createSessionRecord } = await import('../../../src/core/session-tracker.js')
  await createSessionRecord(SID, taskId, 'Acme', '/tmp', { title: 'Build the marina page' })
  await createSessionRecord(CALLER_SID, callerTask, 'Acme', '/tmp', { title: 'Review the lighthouse' })
  await saveConfig({ hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
}, 60_000)

afterAll(async () => {
  const { closeDb } = await import('../../../src/core/task-db.js')
  closeDb()
  await fs.promises.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => { delivered.sends.length = 0; delivered.texts.length = 0 })

describe('every door refuses a stand-in, and the letter stays as it was', () => {
  for (const standIn of STAND_INS) {
    it(`${standIn.name}: the gate itself and the caller's name`, async () => {
      expect(() => standIn.run(() => refuseStandIn())).toThrowError(standIn.label)
      // Whatever session its request names, or none: never the answerer, never the user.
      for (const sid of [undefined, 'external', CALLER_SID, SID]) {
        const refusal = await standIn.run(() => answeredByCaller(sid)).then(() => null, (err: unknown) => err as Error)
        expect(refusal, String(sid)).toMatchObject(REFUSED)
        expect(refusal!.message, String(sid)).toMatch(standIn.label)
        expect(refusal!.message, String(sid)).toMatch(SAYS)
      }
    })

    it(`${standIn.name}: the two turn functions, with and without an answerer`, async () => {
      const letter = await decisionLetter()
      const before = await onDisk(letter.id)
      const by = { sessionId: CALLER_SID, userWords: QUOTED }
      await expect(standIn.run(() => answerLetterAndDeliver(letter.id, { actionId: 'a' }))).rejects.toMatchObject(REFUSED)
      await expect(standIn.run(() => answerLetterAndDeliver(letter.id, { actionId: 'a', by }))).rejects.toMatchObject(REFUSED)
      await expect(standIn.run(() => humanReplyAndDeliver(letter.id, { text: 'Go with the cache' }))).rejects.toMatchObject(REFUSED)
      await expect(standIn.run(() => humanReplyAndDeliver(letter.id, { text: 'Go with the cache', by }))).rejects.toMatchObject(REFUSED)
      expect(await onDisk(letter.id)).toBe(before)
      expect(delivered.sends).toEqual([])
    })

    it(`${standIn.name}: a replica's relayed answer, reply, settle and renewed sign-in`, async () => {
      const letter = await decisionLetter()
      const signIn = await signInLetter()
      const before = [await onDisk(letter.id), await onDisk(signIn.id)]
      for (const callerSid of [undefined, 'external', CALLER_SID]) {
        const caller = callerSid ? { callerSid } : {}
        const turns: Array<[string, Record<string, unknown>]> = [
          ['answer', { id: letter.id, actionId: 'a', user_words: QUOTED, ...caller }],
          ['human-reply', { id: letter.id, text: 'Go with the cache', user_words: QUOTED, ...caller }],
          ['settle', { id: letter.id, reason: 'No longer needed', ...caller }],
          ['settle', { id: signIn.id, renewed: { host: 'cloudbox' }, ...caller }],
        ]
        for (const [sub, p] of turns) {
          await expect(standIn.run(() => handleHumanInboxRelayAction(sub, p)), `${sub} ${String(callerSid)}`).rejects.toMatchObject(REFUSED)
        }
      }
      expect([await onDisk(letter.id), await onDisk(signIn.id)]).toEqual(before)
      expect(delivered.sends).toEqual([])
    })

    it(`${standIn.name}: answers_ask on a task whose ask is a letter, answered or withdrawn`, async () => {
      const letter = await decisionLetter()
      const before = await onDisk(letter.id)
      const input: SettleInput = {
        where: 'letter', target: { id: taskId, title: 'Marina page' }, text: 'Cache in memory', line: 'Answered for the user.',
        withdraw: false, byTitle: 'Lighthouse review', callerSessionId: CALLER_SID, userWords: QUOTED, askMe: true,
      }
      for (const withdraw of [false, true]) {
        const refusal = await standIn.run(() => settlerFor({ ...input, withdraw })).then(() => null, (err: unknown) => err as Error)
        // In answers_ask's own shape: refused before anything is sent, with the letter's sentence.
        expect(refusal).toMatchObject({ name: 'SettleError', code: 'human_approval', status: 403 })
        expect(refusal!.message).toMatch(/^Not sent: /)
        expect(refusal!.message).toMatch(standIn.label)
        expect(refusal!.message).toMatch(SAYS)
      }
      expect(await onDisk(letter.id)).toBe(before)
      expect(delivered.sends).toEqual([])
    })
  }

  it('control: with no stand-in the same calls go through, as the user or as the task that answered', async () => {
    expect(() => refuseStandIn()).not.toThrow()
    expect(await answeredByCaller(undefined)).toBeUndefined()
    expect(await answeredByCaller('external')).toEqual({ sessionId: 'external' })
    expect(await answeredByCaller(CALLER_SID)).toMatchObject({ sessionId: CALLER_SID, name: 'Lighthouse review' })

    const his = await decisionLetter()
    const answered = await answerLetterAndDeliver(his.id, { actionId: 'a' })
    expect(answered.letter.answered).toMatchObject({ actionId: 'a' })
    expect(answered.letter.answered?.by).toBeUndefined()
    expect(delivered.sends).toEqual([{ sid: SID, source: 'human-inbox' }])

    const replied = await decisionLetter()
    await humanReplyAndDeliver(replied.id, { text: 'Tell me more about B' })
    expect((await getLetter(replied.id))?.thread.at(-1)).toMatchObject({ from: 'human', text: 'Tell me more about B' })

    const relayed = await decisionLetter()
    await handleHumanInboxRelayAction('answer', { id: relayed.id, actionId: 'b', callerSid: CALLER_SID, user_words: 'recompute each time, as you said' })
    expect((await getLetter(relayed.id))?.answered).toMatchObject({ actionId: 'b', by: { sessionId: CALLER_SID } })

    await decisionLetter()
    const settle = await settlerFor({
      where: 'letter', target: { id: taskId, title: 'Marina page' }, text: 'Cache in memory', line: 'Answered for the user.',
      withdraw: false, byTitle: 'Lighthouse review', callerSessionId: CALLER_SID, userWords: QUOTED, askMe: true,
    })
    // One open decision of that task is answered, as the task that answered for the user.
    const settled = await settle!() as { via: string; letterId: string }
    expect(settled.via).toBe('letter')
    const asked = await getLetter(settled.letterId)
    expect(asked?.sender.taskId).toBe(taskId)
    expect(asked?.answered).toMatchObject({ actionId: 'a', by: { sessionId: CALLER_SID } })
  })

  it('control: an outside caller that is no stand-in still settles a letter and reports a renewed sign-in', async () => {
    // A trigger's check script, daily: caller `trigger-check`, no session, so `external` (changed-by.ts wordsCallerSid).
    const letter = await decisionLetter()
    await handleHumanInboxRelayAction('settle', { id: letter.id, reason: 'The check passed again', callerSid: 'external' })
    expect((await getLetter(letter.id))?.settled).toMatchObject({ reason: 'The check passed again', by: { sessionId: 'external' } })

    const signIn = await signInLetter()
    const said = await handleHumanInboxRelayAction('settle', { id: signIn.id, renewed: { host: 'cloudbox' }, callerSid: 'external' })
    expect(said.renewed).toBe('closed')
    expect((await getLetter(signIn.id))?.settled?.by).toEqual({ sessionId: 'external' })
  })
})

describe('the v1 routes refuse a stand-in first, before the caller is read or a replica relays', () => {
  let app: express.Express

  beforeAll(async () => { app = await standInApp() })
  afterAll(() => { vi.unstubAllEnvs() })

  const post = (route: string, headers: Record<string, string>, body: Record<string, unknown>) =>
    request(app).post(`/api/v1/human-inbox/${route}`).set(headers).send(body)

  for (const who of REQUESTS) {
    it(`${who.name}: answer, human-reply, settle and a renewed sign-in are 403 stand_in`, async () => {
      const letter = await decisionLetter()
      const signIn = await signInLetter()
      const before = [await onDisk(letter.id), await onDisk(signIn.id)]
      const turns: Array<[string, Record<string, unknown>]> = [
        [`${letter.id}/answer`, { actionId: 'a', user_words: QUOTED }],
        [`${letter.id}/human-reply`, { text: 'Go with the cache', user_words: QUOTED }],
        [`${letter.id}/settle`, { reason: 'No longer needed' }],
        [`${signIn.id}/settle`, { renewed: { host: 'cloudbox' } }],
      ]
      for (const [route, body] of turns) {
        const res = await post(route, who.headers, body)
        expect(res.status, `${route}: ${res.text}`).toBe(403)
        expect(res.body.error.code, route).toBe('stand_in')
        expect(res.body.error.message, route).toMatch(who.label)
        expect(res.body.error.message, route).toMatch(SAYS)
      }
      expect([await onDisk(letter.id), await onDisk(signIn.id)]).toEqual(before)
      expect(delivered.sends).toEqual([])
    })
  }

  it('control: the same requests with no stand-in go through, the user\'s as his own', async () => {
    const letter = await decisionLetter()
    const answered = await post(`${letter.id}/answer`, {}, { actionId: 'a' })
    expect(answered.status, answered.text).toBe(200)
    expect((await getLetter(letter.id))?.answered).toMatchObject({ actionId: 'a' })
    expect((await getLetter(letter.id))?.answered?.by).toBeUndefined()

    const other = await decisionLetter()
    const replied = await post(`${other.id}/human-reply`, {}, { text: 'Tell me more about B' })
    expect(replied.status, replied.text).toBe(200)
    const settled = await post(`${other.id}/settle`, {}, { reason: 'Decided in chat' })
    expect(settled.status, settled.text).toBe(200)
    expect((await getLetter(other.id))?.settled).toMatchObject({ reason: 'Decided in chat' })
    expect(delivered.sends.map((s) => s.source)).toEqual(['human-inbox', 'human-inbox'])
  })

  it('control: a script that is no stand-in still settles and reports a renewed sign-in, as an outside caller', async () => {
    const letter = await decisionLetter()
    const settled = await post(`${letter.id}/settle`, SCRIPT, { reason: 'The check passed again' })
    expect(settled.status, settled.text).toBe(200)
    expect((await getLetter(letter.id))?.settled).toMatchObject({ reason: 'The check passed again', by: { sessionId: 'external' } })

    const signIn = await signInLetter()
    const renewed = await post(`${signIn.id}/settle`, SCRIPT, { renewed: { host: 'cloudbox' } })
    expect(renewed.status, renewed.text).toBe(200)
    expect(renewed.body.renewed).toBe('closed')
    expect((await getLetter(signIn.id))?.settled?.by).toEqual({ sessionId: 'external' })
  })
})

describe('the buttons of a letter\'s item: a stand-in presses none, and nobody else\'s press is the user\'s', () => {
  // 2026-12-25 (review): the execute route took a stand-in for "not the person" and went on. Its
  // press wrote a receipt on the letter and told the sender what "the user" chose (a button that
  // asks the sender a question); the other buttons create or start a task and mark his mail read.
  let app: express.Express
  let forgetSource: () => void
  let mails = 0
  let presses = 0
  const REFUSED_PRESS = { code: 'stand_in', status: 403 }
  const SAYS_PRESS = /cannot press a button on a letter.*throwaway Walnut/
  type Plan = { id: string; version: unknown; actionId: string }
  type Receipt = { intent: string; status: string; delivery?: string }

  beforeAll(async () => {
    app = await standInApp()
    forgetSource = registerInboxMailSource({ resolve: async (source) => ({
      key: `cache:${JSON.stringify([source.account, source.message])}`, source,
      adapter: { legacyTaskId: async () => undefined, writeLegacy: async () => {} },
    }) })
  })
  afterAll(() => { forgetSource(); vi.unstubAllEnvs() })

  /** A letter with one mail item: a button that asks the sender a question, and one that marks the mail read. */
  async function itemLetter(): Promise<LetterRecord> {
    return sendLetter({
      subject: 'Mail summary', type: 'info', userAsked: true, markdown: 'One mail came in.',
      sender: { sessionId: SID, taskId, taskTitle: 'Marina page' },
      items: [{
        id: 'mail-one', subject: 'One mail', summary: 'A made-up mail', source: { kind: 'mail', account: 'account-a', message: `mail-${++mails}` },
        actions: [{ id: 'ask-one', kind: 'reply_ai', label: 'Explain this email', question: 'Explain this fixture update' }, { id: 'read-one', kind: 'op', intent: 'mark_read' }],
      }],
    } as never)
  }
  const item = (id: string, suffix: string) => `/api/v1/human-inbox/${id}/items/mail-one/${suffix}`
  /** The action reviewed by the caller `headers` name: the plan a press then confirms. */
  async function planOf(id: string, headers: Record<string, string> = {}): Promise<Plan> {
    const res = await request(app).post(item(id, 'prepare')).set(headers).send({ actionId: 'ask-one' })
    expect(res.status, res.text).toBe(200)
    return res.body.plan as Plan
  }
  const pressBody = (plan: Plan) => ({ actionId: plan.actionId, requestId: `press-${++presses}`, planId: plan.id, planVersion: plan.version })
  const press = (id: string, plan: Plan, headers: Record<string, string> = {}) => request(app).post(item(id, 'execute')).set(headers).send(pressBody(plan))
  const receipts = async (id: string) => (await request(app).get(item(id, 'execution'))).body.receipts as Receipt[]
  /** The press ran to its end: its receipt, as the letter's reader shows it. */
  const finished = (id: string) => vi.waitFor(async () => {
    const receipt = (await receipts(id)).find((r) => r.intent === 'reply_ai')
    expect(receipt?.status).toBe('success')
    return receipt!
  }, { timeout: 15_000 })

  for (const who of REQUESTS) {
    it(`${who.name}: its press is 403 stand_in, on an action the user reviewed and on one it reviewed itself`, async () => {
      const letter = await itemLetter()
      const before = await onDisk(letter.id)
      // Reviewing an action saves a plan that expires and nothing else: no word on the letter,
      // nothing sent. It stays open to every caller; only the press is refused.
      const plans = [await planOf(letter.id), await planOf(letter.id, who.headers)]
      for (const plan of plans) {
        const res = await press(letter.id, plan, who.headers)
        expect(res.status, res.text).toBe(403)
        expect(res.body.error.code).toBe('stand_in')
        expect(res.body.error.message).toMatch(who.label)
        expect(res.body.error.message).toMatch(SAYS_PRESS)
      }
      expect(await onDisk(letter.id)).toBe(before)
      expect(await receipts(letter.id)).toEqual([])
      expect(delivered.sends).toEqual([])
    })
  }

  for (const standIn of STAND_INS) {
    it(`${standIn.name}: the plan's own entry and a replica's relayed press refuse too`, async () => {
      const letter = await itemLetter()
      const body = pressBody(await planOf(letter.id))
      const before = await onDisk(letter.id)
      // A relayed press reads this server's own address first (ops/human-action-policy.ts humanActionApiBase).
      setSelfApiRoot('http://127.0.0.1:9')
      try {
        const refusal = await standIn.run(() => executeInboxItem(letter.id, 'mail-one', body, '__local__', 'http://127.0.0.1:9')).then(() => null, (err: unknown) => err as Error)
        expect(refusal).toMatchObject(REFUSED_PRESS)
        expect(refusal!.message).toMatch(standIn.label)
        expect(refusal!.message).toMatch(SAYS_PRESS)
        // Whatever the replica said of its caller: the person, another caller, a session.
        for (const caller of [{}, { asPerson: true }, { asPerson: false }, { asPerson: false, callerSid: CALLER_SID }]) {
          await expect(standIn.run(() => handleHumanInboxRelayAction('item-execute', { letterId: letter.id, itemId: 'mail-one', body, ...caller })), JSON.stringify(caller))
            .rejects.toMatchObject(REFUSED_PRESS)
        }
      } finally { setSelfApiRoot(null) }
      expect(await onDisk(letter.id)).toBe(before)
      expect(delivered.sends).toEqual([])
    })
  }

  it('control: the user\'s own press tells the sender what the user chose, as his', async () => {
    const letter = await itemLetter()
    const res = await press(letter.id, await planOf(letter.id))
    expect([200, 202], res.text).toContain(res.status)
    expect(await finished(letter.id)).toMatchObject({ delivery: 'queued' })
    expect(delivered.sends).toEqual([{ sid: SID, source: 'human-inbox' }])
    expect(delivered.texts[0]).toContain('Your user answered a letter you sent them.')
  })

  it('a press by a task or a script that is no stand-in goes on as that caller\'s, in the user\'s place: never as the user\'s own choice', async () => {
    // The older hole of the same door: a task's session or a script pressed, and the sender read
    // "Your user answered". Whatever the user can do an agent can too, so the press is not refused;
    // it is told as a task's answer in his place, the way a letter answered by a task is. In every
    // proof mode: this server's (off) lets a call with no proof reach what he does, and a press that
    // names a session or marks itself an automation is still not his words.
    const byTask = await itemLetter()
    await press(byTask.id, await planOf(byTask.id), { 'x-walnut-caller-sid': CALLER_SID })
    expect(await finished(byTask.id)).toMatchObject({ delivery: 'queued' })
    const byScript = await itemLetter()
    await press(byScript.id, await planOf(byScript.id), SCRIPT)
    expect(await finished(byScript.id)).toMatchObject({ delivery: 'queued' })
    expect(delivered.sends).toEqual([{ sid: SID, source: 'peer' }, { sid: SID, source: 'peer' }])
    expect(delivered.texts[0]).toContain('Another task, the task "Lighthouse review"')
    for (const text of delivered.texts) {
      expect(text).toContain('answered a letter you sent your user, in their place.')
      expect(text).not.toContain('Your user answered a letter you sent them.')
    }
    // The sender pressing a button of its own letter asks itself: nothing comes back to it.
    const byItself = await itemLetter()
    await press(byItself.id, await planOf(byItself.id), { 'x-walnut-caller-sid': SID })
    expect(await finished(byItself.id)).toMatchObject({ delivery: 'skipped' })
    expect(delivered.sends).toHaveLength(2)
  })
})

describe('the user\'s own turn, taken by a replica while this box was away, is never a stand-in\'s', () => {
  const ctx = (): V2Context => ({ hostKey: 'companion', at: Date.now(), offset: 0, conflicts: {} as never, remap: new Map(), result: { replayed: 0, skipped: 0 } })

  for (const standIn of STAND_INS) {
    it(`${standIn.name} has a request open while the journal drains: the answer and the reply are recorded as his`, async () => {
      const letter = await decisionLetter()
      const drained = ctx()
      const reply: V2Record = { kind: 'inbox-reply', seq: 1, at: Date.now(), opId: 'op-reply', letterId: letter.id, op: 'reply', text: 'Which one is cheaper?', clientId: 'rp-11111111-2222-4333-8444-555555555555', madeAt: Date.now() }
      await standIn.run(() => applyInboxReply(drained, reply))
      const answer: V2Record = { kind: 'inbox-reply', seq: 2, at: Date.now(), opId: 'op-answer', letterId: letter.id, op: 'answer', actionId: 'b', madeAt: Date.now() }
      await standIn.run(() => applyInboxReply(drained, answer))
      const after = await getLetter(letter.id)
      expect(after?.thread.filter((t) => t.from === 'human').map((t) => t.by)).toEqual([undefined, undefined])
      expect(after?.answered).toMatchObject({ actionId: 'b' })
      expect(after?.answered?.by).toBeUndefined()
      expect(drained.result).toEqual({ replayed: 2, skipped: 0 })
      // His words go to the queue as a letter's answer of his, and outside the open request's scope:
      // a send that still ran inside it would be recorded with that stand-in here, as the queue
      // would send the words on as the stand-in's (the next test shows the probe sees one).
      expect(delivered.sends).toEqual([{ sid: SID, source: 'human-inbox' }, { sid: SID, source: 'human-inbox' }])
    })
  }

  it('the probe sees a stand-in when one is there: a send inside its request is recorded with it', async () => {
    const { sendMessageToSession } = await import('../../../src/core/session-message-queue.js')
    await withTestRun('garden-check', () => sendMessageToSession(SID, 'A made-up line', { source: 'human-inbox' }))
    await withAutomatedClient('webdriver', () => sendMessageToSession(SID, 'Another made-up line', { source: 'human-inbox' }))
    expect(delivered.sends).toEqual([{ sid: SID, source: 'human-inbox', standIn: 'test-run' }, { sid: SID, source: 'human-inbox', standIn: 'browser-automation' }])
  })
})

describe('every caller of a letter\'s turn writers is listed with how a stand-in is refused there (ratchet)', () => {
  /**
   * Every function that writes a human turn, an answer or a settle onto a letter, tells its sender
   * what the user said (deliverLetterToOrigin), or runs a button of one of its items and records
   * that on the letter (executeInboxItem, writeItemReceipt).
   */
  const WRITER = /\b(answerLetterAndDeliver|humanReplyAndDeliver|settleLetter|reportSignInRenewed|answerLetter|humanReplyTurn|humanReply|endLetterQuietly|settleLettersWhere|narrowSignIn|deliverLetterToOrigin|executeInboxItem|writeItemReceipt)\(/g
  const code = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  /** Calls only: a writer's own declaration is not one. */
  const calls = (text: string) => [...text.matchAll(WRITER)].filter((m) => !/function\s+$/.test(text.slice(Math.max(0, m.index! - 12), m.index))).length

  /**
   * Each file with such calls: how many, how a stand-in is refused there or why none reaches it, and
   * the lines of its code that say so (`reads`, each must still be there).
   */
  const DOORS: Record<string, { calls: number; how: string; reads?: RegExp[] }> = {
    'src/web/routes/human-inbox-v1.ts': {
      calls: 4,
      how: 'the three routes refuse first (refuseStandInTurn), before the caller is read and before a replica relays',
      reads: [/async function refuseStandInTurn\(\): Promise<void> \{\s*\(await import\('\.\.\/\.\.\/core\/human-inbox\/letter-ops\.js'\)\)\.refuseStandIn\(\)/],
    },
    'src/web/routes/human-inbox-items-v1.ts': {
      calls: 1,
      how: 'a button of a letter\'s item: the execute route refuses first (refuseStandInItem), before a replica relays and before the caller is read',
      reads: [/\/execute`, \(req, res, next\) => guard\(res, next, async \(\) => \{\s*const \{ executeInboxItem, queryInboxItem, refuseStandInItem \} = await import\('\.\.\/\.\.\/core\/human-inbox\/item-execution\.js'\);\s*refuseStandInItem\(\);\s*if \(await relay\(req, res, 'execute'\)\) return;/],
    },
    'src/core/human-inbox/item-execution.ts': {
      calls: 4,
      how: 'the buttons\' plan: executeInboxItem refuses first, so a stand-in gets no receipt on the letter and no word to its sender; reading an execution only records what one already did',
      reads: [
        /export function refuseStandInItem\(\): void \{\s*const why = standInRefusal\('press a button on a letter'\);\s*if \(why\) throw new ItemActionError\('stand_in', why, 403\);/,
        /export async function executeInboxItem\([^\n]*\) \{\s*refuseStandInItem\(\);/,
        // Pressed by anyone but the person, the sender is told whose press it was: never the user's own choice.
        /const by = pressedBy \? await answeredByCaller\(pressedBy\) : undefined;/,
        /deliverLetterToOrigin\(letter, \{ choice: action\.label, text: action\.question, \.\.\.\(by \? \{ by \} : \{\}\) \}, \{ messageId \}\)/,
      ],
    },
    'src/core/human-inbox/letter-ops.ts': {
      calls: 3,
      how: 'the gate itself: answeredByCaller refuses, both turn functions refuse first, and the one delivery (in deliverAndRecord) is reached only through them or the journal\'s replay',
      reads: [
        /export async function answeredByCaller\(sid: string \| undefined\): Promise<LetterAnsweredBy \| undefined> \{\s*refuseStandIn\(\);/,
        /\): Promise<AnsweredLetter> \{\s*refuseStandIn\(\);\s*await refuseApprovalByTask\(id, input\.by, \{ actionId:/,
        /\): Promise<AnsweredLetter> \{\s*refuseStandIn\(\);\s*await refuseApprovalByTask\(id, input\.by, \{ text:/,
      ],
    },
    'src/core/sessions/hold-places.ts': {
      calls: 1,
      how: 'his words in the box of a letter\'s item, already sent to the task: the turn function they are recorded through refuses a stand-in first',
      reads: [/await humanReplyAndDeliver\(letter, \{ text: sent\.text, clientId: sent\.id,/],
    },
    'src/core/human-inbox/relay.ts': {
      calls: 5,
      how: 'a replica\'s relayed turn: answeredByCaller refuses before the answer, the settle, the renewal and the reply, and a relayed press runs executeInboxItem, which refuses',
      reads: [
        /case 'answer': \{\s*const by = withUserWords\(await answeredByCaller\(/,
        /case 'settle': \{\s*const by = await answeredByCaller\(/,
        /case 'human-reply': \{\s*const by = withUserWords\(await answeredByCaller\(/,
        /const pressedBy = str\(p\.callerSid\) \|\| \(asPerson \? undefined : 'external'\);\s*const receipt = await executeInboxItem\(letterId, itemId, p\.body, origin, humanActionApiBase\(\), asPerson, pressedBy\);/,
      ],
    },
    'src/core/sessions/ask-settle.ts': {
      calls: 2,
      how: 'answers_ask on a letter: answeredByCaller refuses before the settler is handed out, in answers_ask\'s own shape',
      reads: [/const by = withUserWords\(await answeredByCaller\(input\.callerSessionId\)\.catch\(/, /err\.code === 'stand_in'\s*\? new SettleError\('human_approval'/],
    },
    'src/core/org/letter-follow-up.ts': {
      calls: 1,
      how: 'his words on a thread answer a letter only for him: a stand-in gets no answer at all, before the call',
      reads: [/if \(ambientStandIn\(\)\) return null;/],
    },
    'src/core/offline-merge/apply-inbox-reply.ts': {
      calls: 2,
      how: 'replays the user\'s own turn from a replica\'s journal, outside every request\'s stand-in scope (outsideStandIn): the replica journals only a caller with no session, after its route refused a stand-in',
      reads: [/export function applyInboxReply\(ctx: V2Context, record: V2Record\): Promise<void> \{\s*return outsideStandIn\(\(\) => replayInboxReply\(ctx, record\)\);\s*\}/],
    },
    'src/core/human-inbox/sign-in-renewed.ts': { calls: 1, how: 'the renewal itself: called by the settle route and the relay, after they refused; its own sweep names no caller' },
    'src/core/human-inbox/store.ts': { calls: 3, how: 'the store: the writers call one another, and Walnut closes its own alert letter; no caller is read here' },
    'src/core/hosts/exec-grants.ts': { calls: 1, how: 'Walnut\'s own settle once a grant is decided: no caller, no `by`' },
    'src/core/private-tasks/sync-gate.ts': { calls: 1, how: 'Walnut\'s own settle once a sync hold ends: no caller, no `by`' },
    'src/core/human-inbox/complete-archive.ts': { calls: 2, how: 'Walnut\'s own settle of a closed task\'s letters: no caller, no `by`' },
    'src/core/human-inbox/walnut-letters/sweep.ts': { calls: 1, how: 'Walnut\'s own sweep of the letters it sent: no caller, no `by`' },
    'src/core/org/held-over.ts': { calls: 1, how: 'Walnut\'s own close of a question its sender replaced with a new one, recorded as Walnut\'s' },
  }

  it('the list matches the source, call for call', () => {
    const found: Record<string, number> = {}
    for (const f of walk(SRC)) {
      const rel = path.relative(ROOT, f)
      const n = calls(code(rel))
      if (n) found[rel] = n
    }
    const listed = Object.fromEntries(Object.entries(DOORS).map(([f, e]) => [f, e.calls]))
    expect(found, 'a new call that answers, replies to or settles a letter: read how a stand-in is refused there (letter-ops.ts refuseStandIn), then list it in DOORS').toEqual(listed)
  })

  for (const [file, { how, reads }] of Object.entries(DOORS)) {
    if (!reads) continue
    it(`${file}: ${how}`, () => {
      const text = code(file)
      for (const r of reads) expect(text).toMatch(r)
    })
  }

  it('each route refuses before it reads its caller, and before the replica branch', () => {
    const text = code('src/web/routes/human-inbox-v1.ts')
    const routes = [...text.matchAll(/humanInboxV1Router\.post\('\/human-inbox\/:id\/(settle|answer|human-reply)'[\s\S]*?\n\}\)\n/g)]
    expect(routes.map((m) => m[1]).sort()).toEqual(['answer', 'human-reply', 'settle'])
    for (const m of routes) {
      const body = m[0]
      const gate = body.indexOf('await refuseStandInTurn()')
      expect(gate, m[1]).toBeGreaterThan(-1)
      for (const later of ['answererSid(req)', 'isCompanion()', 'CLOUD_MODE', 'replicaLetterTurn', 'relayControlAction']) {
        const at = body.indexOf(later)
        if (at !== -1) expect(gate, `${m[1]}: ${later}`).toBeLessThan(at)
      }
    }
  })

  it('the buttons\' route refuses before the replica branch and before it reads its caller', () => {
    const text = code('src/web/routes/human-inbox-items-v1.ts')
    const route = text.slice(text.indexOf('/execute`'), text.indexOf('/execution`'))
    const gate = route.indexOf('refuseStandInItem();')
    expect(gate).toBeGreaterThan(-1)
    for (const later of ['await relay(', 'noSessionIsPerson(req)', 'wordsCallerSid(req)', 'executeInboxItem(param']) {
      expect(route.indexOf(later), later).toBeGreaterThan(gate)
    }
  })

  it('only the journal\'s replay steps outside a request\'s stand-in scopes, and a replica journals only a caller with no session', () => {
    const steps = walk(SRC).map((f) => path.relative(ROOT, f)).filter((f) => /\boutsideStandIn\(/.test(code(f))).sort()
    expect(steps, 'work that runs as no stand-in\'s whatever request is open: read why its author was judged elsewhere, then list it')
      .toEqual(['src/core/offline-merge/apply-inbox-reply.ts'])
    expect(code('src/web/routes/human-inbox-replica.ts')).toMatch(/const journalable = macDrains\([^\n]*\) && !opts\.callerSid\b/)
  })
})
