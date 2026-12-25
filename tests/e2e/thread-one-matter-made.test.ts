/**
 * One matter, one card on a real server (experiment threads_card_check, its own switch, with
 * threads_one_matter on as production runs it; src/core/org/thread-one-matter-check.ts,
 * threads-store.ts openNodeThreadChecks). A lead holds an answered card on a
 * greenhouse vent motor; it opens another card through the thread_create op as a session would:
 *   - switch on, the check reads the same matter: refused 409 naming that card and the call that
 *     writes there; again with separate_reason it is made and recorded as kept apart;
 *   - switch on, the model gives no answer in time: the card is made as before;
 *   - switch on, a decision about the matter: refused as a new card, asked on the card instead, its
 *     earlier result still on the card under the question;
 *   - switch off (threads_one_matter alone on): nothing is checked, the card is made as today;
 *   - a status answer's new subject, beside an open card of its matter (its own, or a task's below
 *     it): it opens nothing (only thread_create opens a thread), no matter is read, nothing is told.
 * Mocked: constants and the model (the check's read seams); no CLI is started.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { withAnswerBy } from '../../src/lib/answer-by.js'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { never, timersRanOut } from '../helpers/wall-clock-cures.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-one-matter-made-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { readAudit } from '../../src/core/org/thread-audit-store.js'
import { resetOneMatterForTests } from '../../src/core/org/thread-one-matter-check.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { applyThreadLines } from '../../src/core/sessions/status-threads.js'
import { applyNeedsCard } from '../../src/core/org/reply-card-decision.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { choiceOptions, withAfterPick } from '../helpers/choice-card.js'

let server: Server
let root = ''
interface Lead { id: string; sid: string }
let n = 0
async function newLead(): Promise<Lead> {
  const lead = (await addTask({ title: `Garden VP ${++n}`, project: `MatterProj${n}`, source: 'local', org_role: 'lead' } as never)).task
  const sid = `matter-lead-${n}`
  await createSessionRecord(sid, lead.id, `MatterProj${n}`, undefined, { initialProcessStatus: 'idle' })
  return { id: lead.id, sid }
}
async function api<T = Record<string, any>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${root}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
/** threads_one_matter stays on (as his production runs it); `on` is the card check's own switch. */
const setSwitches = async (on: boolean) =>
  expect((await api('PUT', '/api/config', { experimental: { threads_one_matter: true, threads_card_check: on } })).status).toBe(200)
const op = (lead: Lead, name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
const open = async (lead: Lead) => (await readThreads(lead.id)).threads.filter((t) => !t.closed && !t.movedTo)

/** An answered card of his on the vent motor, with its result. */
async function ventCard(lead: Lead, extra: Partial<OrgThread> = {}): Promise<string> {
  const id = (await fileThreadMessage(lead.id, { text: 'the greenhouse vents stay shut at noon', via: 'chat', at: ago(120) })).thread.id
  await writeThreadsFor(lead.id, (cur) => ({
    file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, title: 'Greenhouse vents shut at noon', titled: true, state: 'answered' as const, reply: 'The vent motor burned out; a new one is fitted and the vents open at noon again.', replyAt: ago(60), messages: t.messages.map((m) => ({ ...m, answer: { text: 'Replaced the vent motor.', at: ago(61) } })), ...extra } : t)) },
    out: undefined,
  }))
  return id
}
const RESULT = { title: 'Vent motor replaced', text: 'The greenhouse vent motor was replaced this morning.', reply: 'A new vent motor is in; the vents open at noon again.', from: 'node', state: 'answered' }

const reads = { matter: [] as string[] }
let matterAnswer: () => Promise<string> = async () => '1 SAME: one greenhouse vent motor'

beforeAll(async () => {
  process.env.WALNUT_ONE_MATTER_DEADLINE_MS = '300'
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  setAuditReadOverride('matter', async (input) => { reads.matter.push(input); return matterAnswer() })
}, 60_000)
afterAll(async () => {
  delete process.env.WALNUT_ONE_MATTER_DEADLINE_MS
  setAuditReadOverride('matter', null)
  _resetOrgEnabledForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

async function until<T>(read: () => Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe('one matter, one card', () => {
  it('a card on a matter that has one is refused naming it; with separate_reason it is made and recorded as kept apart', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    const card = await ventCard(lead)
    const refused = await op(lead, 'thread_create', RESULT)
    expect(refused.ok).toBe(false)
    const words = JSON.stringify(refused)
    expect(words).toContain('same_subject')
    expect(words).toContain(card)
    expect(words).toContain(`thread_update {\\"id\\":\\"${card}\\",\\"state\\":\\"done\\"`)
    expect(words).toContain('separate_reason')
    expect(await open(lead)).toHaveLength(1)
    // The model read the card being made against the open one, never his messages.
    expect(reads.matter.at(-1)).toContain('Title: Greenhouse vents shut at noon')
    expect(reads.matter.at(-1)).toContain('Title: Vent motor replaced')
    expect(reads.matter.at(-1)).not.toContain('stay shut at noon')

    const apart = await op(lead, 'thread_create', { ...RESULT, separate_reason: 'This is the supplier invoice for the motor, not the fault.' })
    expect(apart.ok, JSON.stringify(apart)).toBe(true)
    const made = (await open(lead)).find((t) => t.id !== card)!
    expect(made.title).toBe('Vent motor replaced')
    const entry = await until(async () => Object.values((await readAudit()).nodes[lead.id]?.judged ?? {}).find((j) => j.apart))
    expect(entry).toMatchObject({ verdict: 'same', by: 'made', outcome: { how: 'left', code: 'kept_apart' } })


    // The call the refusal named loses nothing he has not read: his unread result stays a message of its own.
    expect(words).toContain('a result there he has not read stays, a message of its own')
    const wrote = await op(lead, 'thread_update', { id: card, state: 'answered', reply: RESULT.reply })
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true)
    const after = (await open(lead)).find((t) => t.id === card)!
    expect(after.reply).toMatch(/^A new vent motor is in/)
    expect(after.reply).not.toContain('The vent motor burned out')
    expect(JSON.stringify([after.opener, ...after.messages]).split('The vent motor burned out; a new one is fitted')).toHaveLength(2)
  })

  it('no answer in time: the card is made as before', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    // The read never answers: only the check's own deadline can let the write return.
    matterAnswer = () => never()
    const lead = await newLead()
    await ventCard(lead)
    const made = await op(lead, 'thread_create', RESULT)
    expect(made.ok, JSON.stringify(made)).toBe(true)
    expect(await open(lead)).toHaveLength(2)
  })

  // 2026-11-30 review: the matter read is awaited by the card's write, after the same-ask and the
  // whole-card reads; with its own deadline only, it ran on after the write's caller had given up.
  it('the matter read never outlasts the write\'s caller: the call answers before its deadline, the card made', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    process.env.WALNUT_ONE_MATTER_DEADLINE_MS = '20000'
    try {
      matterAnswer = () => new Promise<string>(() => {})
      const lead = await newLead()
      await ventCard(lead)
      // The read never answers, and its own deadline (20 s) outlasts this test: only the caller's 4 s
      // can let the write go. The timer that let it go is the longest that ran out, and it was armed
      // for at most what the caller left (a busy machine only shortens that).
      const callerWaitsMs = 4_000
      const { outcome, ranOut } = await timersRanOut(() => withAnswerBy(Date.now() + callerWaitsMs, () => op(lead, 'thread_create', RESULT)))
      if (outcome.status === 'rejected') throw outcome.reason
      const made = outcome.value
      expect(ranOut, 'a deadline let the write go').not.toEqual([])
      expect(Math.max(...ranOut), `timers that ran out: ${ranOut.join(', ')}`).toBeLessThanOrEqual(callerWaitsMs)
      expect(made.ok, JSON.stringify(made)).toBe(true)
      expect(await open(lead)).toHaveLength(2)
    } finally { process.env.WALNUT_ONE_MATTER_DEADLINE_MS = '300' }
  }, 15_000)

  it('a decision about the matter is asked on its card, and its earlier result stays readable there', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: the vent motor again'
    const lead = await newLead()
    const card = await ventCard(lead)
    const ask = {
      ask: 'Which spare vent motor do we keep in stock?', reply: 'Keep motor A in stock: it fits both greenhouses; B fits only the small one.',
      options: choiceOptions('Motor A', 'Motor B'), user_kind: 'spending', user_kind_why: 'It spends his money on a spare motor for the greenhouse.',
    }
    const { ask: question, ...rest } = ask
    const refused = await op(lead, 'thread_create', { title: 'Spare vent motor', text: question, from: 'node', state: 'needs', ...rest })
    expect(refused.ok).toBe(false)
    expect(JSON.stringify(refused)).toContain(`thread_update {\\"id\\":\\"${card}\\",\\"needs\\":\\"you\\"`)
    const asked = await op(lead, 'thread_update', { id: card, state: 'needs', ...ask })
    expect(asked.ok, JSON.stringify(asked)).toBe(true)
    const [t] = await open(lead)
    expect(t.id).toBe(card)
    expect(t.state).toBe('needs')
    expect(t.options?.map((o) => o.label)).toEqual(['Motor A', 'Motor B'])
    expect(t.reply).toContain('Keep motor A in stock')
    // The result it held stands once, as a reply of its own.
    expect(t.reply).not.toContain('The vent motor burned out')
    expect(JSON.stringify([t.opener, ...t.messages]).split('The vent motor burned out')).toHaveLength(2)
    expect((await open(lead))).toHaveLength(1)
  })

  /**
   * Production, 2026-12-02: a card had asked him a decision, he wrote back, and the node had another
   * decision on the same matter. thread_update refused it there ("a new decision is its own card",
   * naming thread_create); thread_create's check then named that same card ("write it there
   * instead"); the node passed decision "same" for the new decision to get through.
   */
  it('a new decision on a matter whose card asked him before opens as its own card: the two doors never point at each other', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: the vent motor again'
    const lead = await newLead()
    const card = await ventCard(lead)
    // It asked him which motor, he wrote back, and the node answered his message there, as thread_update's refusal says to.
    const askedBefore = (node: string, id: string) => writeThreadsFor(node, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, needsAt: ago(100), ask: 'Which vent motor do we order?', messages: [...t.messages, { id: 'tm-0d0d0d0d0d0d', at: ago(90), text: 'order the quiet one', via: 'follow-up' as const, answer: { text: 'Ordered motor A.', at: ago(80) } }] } : t)) },
      out: undefined,
    }))
    await askedBefore(lead.id, card)
    const decision = {
      reply: 'Keep motor A in stock: it fits both greenhouses; B fits only the small one.',
      options: choiceOptions('Motor A', 'Motor B'), user_kind: 'spending', user_kind_why: 'It spends his money on a spare motor for the greenhouse.',
    }
    // Written on the card that asked before, it is before him there with its choices (2026-12-23: a question with its choices is never refused for the word new).
    const second = await newLead()
    const there = await ventCard(second)
    await askedBefore(second.id, there)
    const onCard = await op(second, 'thread_update', { id: there, state: 'needs', decision: 'new', since_you_wrote: 'Ordered motor A as you said.', ask: 'Which spare vent motor do we keep in stock?', ...decision })
    expect(onCard.ok, JSON.stringify(onCard)).toBe(true)
    expect((await open(second)).find((t) => t.id === there)).toMatchObject({ state: 'needs', ask: 'Which spare vent motor do we keep in stock?', options: [{ label: 'Motor A' }, { label: 'Motor B' }] })
    const before = reads.matter.length
    const made = await op(lead, 'thread_create', { title: 'Spare vent motor', text: 'Which spare vent motor do we keep in stock?', from: 'node', state: 'needs', ...decision })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    // The only open card of the node asked before: no card could take a decision, so no model was asked.
    expect(reads.matter.length).toBe(before)
    const cards = await open(lead)
    expect(cards).toHaveLength(2)
    const old = cards.find((t) => t.id === card)!
    expect(old.state).toBe('answered')
    expect(old.ask).toBe('Which vent motor do we order?')
    expect(old.reply).toContain('The vent motor burned out')
    const fresh = cards.find((t) => t.id !== card)!
    expect(fresh.state).toBe('needs')
    expect(fresh.options?.map((o) => o.label)).toEqual(['Motor A', 'Motor B'])
    // A result about that matter is still read against the card and written there.
    const result = await op(lead, 'thread_create', RESULT)
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).toContain(`thread_update {\\"id\\":\\"${card}\\",\\"state\\":\\"done\\"`)
  })

  it('a card that names the open card as the thread it branches from is made under it, never sent back to it', async () => {
    expect((await api('PUT', '/api/config', { experimental: { threads_one_matter: true, threads_card_check: true, threads_layers: true } })).status).toBe(200)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: the vent motor again'
    const lead = await newLead()
    const card = await ventCard(lead)
    const refused = await op(lead, 'thread_create', RESULT)
    expect(refused.ok).toBe(false)
    const made = await op(lead, 'thread_create', { ...RESULT, title: 'Vent motor warranty', reply: 'The new vent motor is under warranty until May.', branch_of: card })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const cards = await open(lead)
    expect(cards).toHaveLength(2)
    expect(cards.find((t) => t.id !== card)!.branchOf?.id).toBe(card)
    expect((await api('PUT', '/api/config', { experimental: { threads_layers: false } })).status).toBe(200)
  })

  it('a card line\'s new decision reads its matter once: a read that timed out is not asked again for the open', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    const lead = await newLead()
    await ventCard(lead)
    // A decision he was asked before, then a follow-up of his: a new decision there is its own card.
    const asked = (await fileThreadMessage(lead.id, { text: 'which vent motor do we order?', via: 'chat', at: ago(90) })).thread.id
    await writeThreadsFor(lead.id, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === asked ? { ...t, title: 'Vent motor order', titled: true, state: 'working' as const, needsAt: ago(80), ask: 'Which motor?', reply: 'Order motor A: it is quieter.', replyAt: ago(80), messages: [...t.messages, { id: 'tm-0c0c0c0c0c0c', at: ago(20), text: 'is A in stock?', via: 'follow-up' }] } : t)) },
      out: undefined,
    }))
    // The read never answers: only its deadline ends it, and a second ask would wait out a second one.
    matterAnswer = () => never()
    const before = reads.matter.length
    const r = await applyNeedsCard(lead.id, lead.sid, { thread: asked, state: 'needs', ask: 'Which seed tray size do we buy?', summary: withAfterPick('Buy the large trays: they fit the new bench; the small ones fit only the old shelf.'), options: ['Large trays', 'Small trays'], kind: 'spending', why: 'It spends his money on seed trays.', since: 'Motor A is in stock; it ships Monday.', decision: 'new' } as never)
    expect(r.opened).toBeTruthy()
    expect(reads.matter.length - before).toBe(1)
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
  })

  it('switch off: nothing is checked, the card is made as today', async () => {
    await setSwitches(false)
    resetOneMatterForTests()
    const before = reads.matter.length
    const lead = await newLead()
    await ventCard(lead)
    const made = await op(lead, 'thread_create', RESULT)
    expect(made.ok, JSON.stringify(made)).toBe(true)
    expect(await open(lead)).toHaveLength(2)
    expect(reads.matter.length).toBe(before)
  })

  // A status answer's new subject (threads_new) opens nothing, whatever it says: thread_create alone opens a
  // thread (status-threads.ts applyThreadLines; QA 2026-12-18 N2). So no card is made, no matter is read
  // and nothing is told for it, beside an open card of the same matter, its own or a task's below it.
  it('a status answer\'s new subject opens nothing: no card, no matter read, nothing told; the open cards stay as they were', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    const vent = await ventCard(lead)
    const sub = (await addTask({ title: `Vent repair ${n}`, project: `MatterProj${n}`, source: 'local', parent_task_id: lead.id } as never)).task
    await updateTaskRaw(sub.id, { threads_on: true } as never)
    const below = await ventCard({ id: sub.id, sid: 'unused' })
    const here = JSON.stringify((await readThreads(lead.id)).threads)
    const there = JSON.stringify((await readThreads(sub.id)).threads)
    const read = reads.matter.length
    for (const state of ['working', 'done'] as const) {
      const changed = await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state, progress: 'Fitting the new vent motor today.' }] }, null, undefined, lead.sid)
      expect(changed, state).toEqual([])
    }
    expect(JSON.stringify((await readThreads(lead.id)).threads)).toBe(here)
    expect(JSON.stringify((await readThreads(sub.id)).threads)).toBe(there)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === vent)?.closed).toBeUndefined()
    expect((await readThreads(sub.id)).threads.find((t) => t.id === below)?.closed).toBeUndefined()
    expect(reads.matter.length).toBe(read)
    expect(ridingKeys(lead.sid).filter((k) => k.startsWith('card-same:'))).toEqual([])
  })
})
