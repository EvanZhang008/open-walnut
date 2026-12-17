/**
 * One matter, one card on a real server (experiments threads_card_check and threads_merge_lossless,
 * each its own switch, with threads_one_matter on as production runs it; src/core/org/thread-one-matter-check.ts,
 * threads-store.ts openNodeThreadChecks, thread-audit-merge.ts). A lead holds an answered card on a
 * greenhouse vent motor; it opens another card through the thread_create op as a session would:
 *   - switch on, the check reads the same matter: refused 409 naming that card and the call that
 *     writes there; again with separate_reason it is made, recorded as kept apart, and the thread
 *     check's pass neither tells nor merges the pair while both read so;
 *   - switch on, the model gives no answer in time: the card is made as before;
 *   - switch on, a decision about the matter: refused as a new card, asked on the card instead, its
 *     earlier result still on the card under the question;
 *   - switch off (threads_one_matter alone on): nothing is checked, the card is made as today;
 *   - threads_auto_merge on, threads_merge_lossless off: the second read is asked, as today;
 *   - both on with threads_auto_merge: a pair that loses nothing as one card is merged with no
 *     second read, the moving card's summary carried onto the kept one; a second read's KEEP stored
 *     for cards that read the same since stands;
 *   - a status answer's new subject read as an open card's matter (its own, or a task's below it):
 *     opened as given, the old card's summary, state and open card untouched, the node told which
 *     card and the merge call.
 * Mocked: constants and the model (the check's read seams); no CLI is started.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { withAnswerBy } from '../../src/lib/answer-by.js'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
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
import { setAuditJudgeOverride, setAuditReadOverride, THREAD_AUDIT_SOURCE } from '../../src/core/org/thread-audit.js'
import { readAudit } from '../../src/core/org/thread-audit-store.js'
import { resetOneMatterForTests } from '../../src/core/org/thread-one-matter-check.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { applyThreadLines } from '../../src/core/sessions/status-threads.js'
import { applyNeedsCard } from '../../src/core/org/reply-card-decision.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'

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
/** threads_one_matter stays on (as his production runs it); `on` is the card check's own switch, `lossless` the merge's. */
const setSwitches = async (on: boolean, autoMerge = false, lossless = autoMerge) =>
  expect((await api('PUT', '/api/config', { experimental: { threads_audit: true, threads_one_matter: true, threads_card_check: on, threads_auto_merge: autoMerge, threads_merge_lossless: lossless } })).status).toBe(200)
const op = (lead: Lead, name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
const notes = async (lead: Lead) => (await getQueue(lead.sid)).filter((m) => m.source === THREAD_AUDIT_SOURCE || m.message.includes('outcome="threads-audit"'))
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
/** A second answered card on the same motor, all its words answered: a pair that loses nothing as one card. */
async function lossless2nd(lead: Lead): Promise<string> {
  const b = (await fileThreadMessage(lead.id, { text: 'is the vent motor under warranty?', via: 'chat', at: ago(30) })).thread.id
  await writeThreadsFor(lead.id, (cur) => ({
    file: { ...cur, threads: cur.threads.map((t) => (t.id === b ? { ...t, title: 'Vent motor warranty', titled: true, state: 'answered' as const, reply: 'The vent motor is under warranty until May; the supplier sends a spare.', replyAt: ago(10), messages: t.messages.map((m) => ({ ...m, answer: { text: 'Yes, until May.', at: ago(11) } })) } : t)) },
    out: undefined,
  }))
  return b
}
const RESULT = { title: 'Vent motor replaced', text: 'The greenhouse vent motor was replaced this morning.', reply: 'A new vent motor is in; the vents open at noon again.', from: 'node', state: 'answered' }

const reads = { matter: [] as string[], judge: [] as string[], merge: [] as string[] }
let matterAnswer: () => Promise<string> = async () => '1 SAME: one greenhouse vent motor'
let proposal = 'NONE'

beforeAll(async () => {
  process.env.WALNUT_ONE_MATTER_DEADLINE_MS = '300'
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  setAuditReadOverride('matter', async (input) => { reads.matter.push(input); return matterAnswer() })
  setAuditJudgeOverride(async (input) => { reads.judge.push(input); return '1 SAME: one greenhouse vent motor' })
  setAuditReadOverride('propose', async () => proposal)
  setAuditReadOverride('merge', async (input) => { reads.merge.push(input); return '1 KEEP: not asked here' })
}, 60_000)
afterAll(async () => {
  delete process.env.WALNUT_ONE_MATTER_DEADLINE_MS
  for (const r of ['matter', 'propose', 'merge'] as const) setAuditReadOverride(r, null)
  setAuditJudgeOverride(null)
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
  it('a card on a matter that has one is refused naming it; with separate_reason it is made and no check flags the pair', async () => {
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
    expect(words).toContain(`thread_update {\\"id\\":\\"${card}\\",\\"state\\":\\"answered\\"`)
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

    // The clocked check nominates the pair by meaning, then judges it no more, tells no one, merges nothing.
    proposal = 'GROUP 1, 2: one greenhouse vent motor'
    const judgedBefore = reads.judge.length
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ran: true, merged: 0 })
    expect(r.json.told.filter((f: { kind: string }) => f.kind === 'repeat')).toEqual([])
    expect(reads.judge.length).toBe(judgedBefore)
    expect(await notes(lead)).toHaveLength(0)
    const dup = await api('GET', `/api/v1/tasks/${lead.id}/threads/duplicates`)
    expect(dup.json.rows).toHaveLength(1)
    expect(dup.json.rows[0]).toMatchObject({ nominatedBy: 'made', verdict: 'same', outcome: { how: 'left', code: 'kept_apart' } })
    proposal = 'NONE'

    // The call the refusal named loses nothing he has not read: his unread result stays under the node's.
    expect(words).toContain('a result there he has not read stays under yours')
    const wrote = await op(lead, 'thread_update', { id: card, state: 'answered', reply: RESULT.reply })
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true)
    const after = (await open(lead)).find((t) => t.id === card)!
    expect(after.reply).toMatch(/^A new vent motor is in/)
    expect(after.reply).toContain('The vent motor burned out; a new one is fitted')
  })

  it('with threads_card_check off a pair kept apart acts no more: the clocked check judges it as today', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    await ventCard(lead)
    expect((await op(lead, 'thread_create', { ...RESULT, separate_reason: 'This is the supplier invoice for the motor, not the fault.' })).ok).toBe(true)
    await until(async () => Object.values((await readAudit()).nodes[lead.id]?.judged ?? {}).find((j) => j.apart))
    await setSwitches(false)
    proposal = 'GROUP 1, 2: one greenhouse vent motor'
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    proposal = 'NONE'
    expect(r.status).toBe(200)
    expect(r.json.told.filter((f: { kind: string }) => f.kind === 'repeat')).toHaveLength(1)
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
      options: [{ label: 'Motor A', recommended: true }, { label: 'Motor B' }], user_kind: 'spending', user_kind_why: 'It spends his money on a spare motor for the greenhouse.',
    }
    const { ask: question, ...rest } = ask
    const refused = await op(lead, 'thread_create', { title: 'Spare vent motor', text: question, from: 'node', state: 'needs', ...rest })
    expect(refused.ok).toBe(false)
    expect(JSON.stringify(refused)).toContain(`thread_update {\\"id\\":\\"${card}\\",\\"state\\":\\"needs\\"`)
    const asked = await op(lead, 'thread_update', { id: card, state: 'needs', ...ask })
    expect(asked.ok, JSON.stringify(asked)).toBe(true)
    const [t] = await open(lead)
    expect(t.id).toBe(card)
    expect(t.state).toBe('needs')
    expect(t.options?.map((o) => o.label)).toEqual(['Motor A', 'Motor B'])
    expect(t.reply).toContain('Keep motor A in stock')
    expect(t.reply).toContain('**Earlier on this card:** The vent motor burned out')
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
    await writeThreadsFor(lead.id, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === card ? { ...t, needsAt: ago(100), ask: 'Which vent motor do we order?', messages: [...t.messages, { id: 'tm-0d0d0d0d0d0d', at: ago(90), text: 'order the quiet one', via: 'follow-up' as const, answer: { text: 'Ordered motor A.', at: ago(80) } }] } : t)) },
      out: undefined,
    }))
    const decision = {
      reply: 'Keep motor A in stock: it fits both greenhouses; B fits only the small one.',
      options: [{ label: 'Motor A', recommended: true }, { label: 'Motor B' }], user_kind: 'spending', user_kind_why: 'It spends his money on a spare motor for the greenhouse.',
    }
    const onCard = await op(lead, 'thread_update', { id: card, state: 'needs', decision: 'new', since_you_wrote: 'Ordered motor A as you said.', ask: 'Which spare vent motor do we keep in stock?', ...decision })
    expect(onCard.ok).toBe(false)
    expect(JSON.stringify(onCard)).toMatch(/a new decision is its own card.*thread_create/)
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
    expect(JSON.stringify(result)).toContain(`thread_update {\\"id\\":\\"${card}\\",\\"state\\":\\"answered\\"`)
  })

  it('a card that names the open card as the thread it branches from is made under it, never sent back to it', async () => {
    expect((await api('PUT', '/api/config', { experimental: { threads_audit: true, threads_one_matter: true, threads_card_check: true, threads_layers: true, threads_auto_merge: false, threads_merge_lossless: false } })).status).toBe(200)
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
    const r = await applyNeedsCard(lead.id, lead.sid, { thread: asked, state: 'needs', ask: 'Which seed tray size do we buy?', summary: 'Buy the large trays: they fit the new bench; the small ones fit only the old shelf.', options: ['Large trays', 'Small trays'], kind: 'spending', why: 'It spends his money on seed trays.', since: 'Motor A is in stock; it ships Monday.', decision: 'new' } as never)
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

  it('a status answer\'s new subject read as an open card\'s matter opens as given; the old card is untouched and the node is told', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    const vent = await ventCard(lead)
    const before = (await readThreads(lead.id)).threads.find((t) => t.id === vent)!
    // A card the lead opened itself on the same motor, which an old done line closed as dropped.
    await writeThreadsFor(lead.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { id: 'th-0a0a0a0a0a0a', title: 'Vent motor order', titled: true, state: 'answered', createdAt: ago(50), updatedAt: ago(40), reply: 'The new vent motor is ordered.', replyAt: ago(40), messages: [], opener: { by: `task:${lead.id}`, from: 'task', at: ago(50), text: 'Order a vent motor' } } as OrgThread] }, out: undefined }))
    const changed = await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'working', progress: 'Fitting the new vent motor today.' }] }, null, undefined, lead.sid)
    const after = (await readThreads(lead.id)).threads
    const made = after.find((t) => t.title === 'Vent motor fitted')
    expect(made, 'the new subject is open as its own card').toBeTruthy()
    expect(changed).toContain(made!.id)
    const old = after.find((t) => t.id === vent)!
    expect(old.reply).toBe(before.reply)
    expect(old.state).toBe('answered')
    expect(old.closed).toBeUndefined()
    expect(after.find((t) => t.id === 'th-0a0a0a0a0a0a')!.closed).toBeUndefined()
    const told = ridingLine(lead.sid, `card-same:${made!.id}`)
    expect(told, ridingKeys(lead.sid).join(', ')).toMatch(new RegExp(`"id":"${made!.id}","merge_into":"(${vent}|th-0a0a0a0a0a0a)"`))
    // The verdict is in the thread check's store, so Walnut's own merge judges the pair with its guards.
    const judged = Object.values((await readAudit()).nodes[lead.id]?.judged ?? {})
    expect(judged.some((j) => j.verdict === 'same' && j.by === 'made')).toBe(true)
  })

  it('a subject the node merged into an open card, said new again by a status answer: no card is made, it is that card\'s line', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    // A card the node opened itself for the motor's replacement.
    expect((await op(lead, 'thread_create', RESULT)).ok).toBe(true)
    const vent = (await open(lead)).find((t) => t.title === 'Vent motor replaced')!.id
    // The first time it opens as given and the node is told; the node merges it as told.
    await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'working', progress: 'Fitting the new vent motor today.' }] }, null, undefined, lead.sid)
    const made = (await readThreads(lead.id)).threads.find((t) => t.title === 'Vent motor fitted')!
    const merged = await op(lead, 'thread_update', { id: made.id, merge_into: vent })
    expect(merged.ok, JSON.stringify(merged)).toBe(true)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === made.id)?.mergedInto?.id).toBe(vent)
    const count = (await readThreads(lead.id)).threads.length
    const kept = (await readThreads(lead.id)).threads.find((t) => t.id === vent)!
    const read = reads.matter.length
    // Its next status answers name the same subject as new again (in other letter case): no card, no model read, nothing told.
    const changed = await applyThreadLines(lead.id, { threads_new: [{ title: 'vent motor  Fitted', state: 'working', progress: 'The new vent motor is being wired in.' }] }, null, undefined, lead.sid)
    let after = (await readThreads(lead.id)).threads
    expect(after).toHaveLength(count)
    expect(after.filter((t) => !t.closed && /vent motor\s+fitted/i.test(t.title))).toEqual([])
    // It went to that card as its line, under that card's own rules: a result he has not read is kept as it is.
    expect(changed).toEqual([])
    expect(after.find((t) => t.id === vent)).toMatchObject({ title: 'Vent motor replaced', reply: kept.reply, state: 'answered' })
    expect(reads.matter.length).toBe(read)
    // Said done, it writes nothing: the card it was merged into is never closed by it.
    await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'done', progress: 'Fitted.' }] }, null, undefined, lead.sid)
    after = (await readThreads(lead.id)).threads
    expect(after).toHaveLength(count)
    expect(after.find((t) => t.id === vent)?.closed).toBeUndefined()
    // Once that card is closed, the subject is new again: it opens as given.
    await writeThreadsFor(lead.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === vent ? { ...t, closed: { at: new Date().toISOString(), by: 'human', how: 'acked' } as OrgThread['closed'] } : t)) }, out: undefined }))
    expect((await readThreads(lead.id)).threads.find((t) => t.id === vent)?.closed).toBeTruthy()
    await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'working', progress: 'A second motor is going in.' }] }, null, undefined, lead.sid)
    expect((await readThreads(lead.id)).threads.filter((t) => !t.closed && t.title === 'Vent motor fitted')).toHaveLength(1)
  })

  it('a merged subject said new again is the line of the card it went into: a card at work takes it under its own title, once', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    // A card the node opened itself, at work, with no result yet.
    const kept = 'th-0b0b0b0b0b0b'
    await writeThreadsFor(lead.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { id: kept, title: 'Vent motor on order', titled: true, state: 'working', createdAt: ago(50), updatedAt: ago(40), messages: [], opener: { by: `task:${lead.id}`, from: 'task', at: ago(50), text: 'Order a vent motor' } } as OrgThread] }, out: undefined }))
    // Two subjects, each opened and merged into it.
    for (const title of ['Vent motor fitted', 'Vent motor wiring']) {
      await applyThreadLines(lead.id, { threads_new: [{ title, state: 'working', progress: `${title}: started.` }] }, null, undefined, lead.sid)
      const made = (await readThreads(lead.id)).threads.find((t) => !t.closed && t.title === title)!
      expect((await op(lead, 'thread_update', { id: made.id, merge_into: kept })).ok).toBe(true)
    }
    const count = (await readThreads(lead.id)).threads.length
    // Both said new again in one answer: no card, and the card they went into is written once, its title kept.
    const changed = await applyThreadLines(lead.id, { threads_new: [
      { title: 'Vent motor fitted', state: 'working', progress: 'The motor is bolted in; wiring is next.' },
      { title: 'Vent motor wiring', state: 'working', progress: 'Wiring the motor to the timer.' },
    ] }, null, undefined, lead.sid)
    const after = (await readThreads(lead.id)).threads
    expect(after).toHaveLength(count)
    expect(changed).toEqual([kept])
    expect(after.find((t) => t.id === kept)).toMatchObject({ title: 'Vent motor on order', state: 'working' })
    expect(JSON.stringify(after.find((t) => t.id === kept))).toContain('The motor is bolted in; wiring is next.')
    expect(JSON.stringify(after.find((t) => t.id === kept))).not.toContain('Wiring the motor to the timer.')
  })

  it('a subject merged onto a card of a task below the node, said new again: that task keeps it, nothing opens here', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    const sub = (await addTask({ title: `Vent repair ${n}`, project: `MatterProj${n}`, source: 'local', parent_task_id: lead.id } as never)).task
    await updateTaskRaw(sub.id, { threads_on: true } as never)
    // A card that task opened itself, with its result.
    const below = 'th-0c0c0c0c0c0c'
    await writeThreadsFor(sub.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, { id: below, title: 'Vent motor order', titled: true, state: 'answered', createdAt: ago(50), updatedAt: ago(40), reply: 'The new vent motor is ordered.', replyAt: ago(40), messages: [], opener: { by: `task:${sub.id}`, from: 'task', at: ago(50), text: 'Order a vent motor' } } as OrgThread] }, out: undefined }))
    await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'working', progress: 'Fitting the new vent motor today.' }] }, null, undefined, lead.sid)
    const made = (await readThreads(lead.id)).threads.find((t) => t.title === 'Vent motor fitted')!
    // The node merges it as it was told, with the call the line names.
    const told = ridingLine(lead.sid, `card-same:${made.id}`)!
    const call = /thread_update (\{[^}]*\})/.exec(told)
    expect(call, told).toBeTruthy()
    const merged = await op(lead, 'thread_update', JSON.parse(call![1]!) as Record<string, unknown>)
    expect(merged.ok, JSON.stringify(merged)).toBe(true)
    expect((await readThreads(lead.id)).threads.find((t) => t.id === made.id)?.mergedInto).toMatchObject({ id: below, task: sub.id })
    const here = (await readThreads(lead.id)).threads.length
    const there = JSON.stringify((await readThreads(sub.id)).threads.find((t) => t.id === below))
    const read = reads.matter.length
    const changed = await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'working', progress: 'The new vent motor is being wired in.' }] }, null, undefined, lead.sid)
    expect(changed).toEqual([])
    expect((await readThreads(lead.id)).threads).toHaveLength(here)
    expect(JSON.stringify((await readThreads(sub.id)).threads.find((t) => t.id === below))).toBe(there)
    expect(reads.matter.length).toBe(read)
  })

  it('a status answer\'s new subject read as the matter of a card below the node opens here, and names that task', async () => {
    await setSwitches(true)
    resetOneMatterForTests()
    matterAnswer = async () => '1 SAME: one greenhouse vent motor'
    const lead = await newLead()
    const sub = (await addTask({ title: `Vent repair ${n}`, project: `MatterProj${n}`, source: 'local', parent_task_id: lead.id } as never)).task
    await updateTaskRaw(sub.id, { threads_on: true } as never)
    const below = await ventCard({ id: sub.id, sid: 'unused' })
    const changed = await applyThreadLines(lead.id, { threads_new: [{ title: 'Vent motor fitted', state: 'working', progress: 'Fitting the new vent motor today.' }] }, null, undefined, lead.sid)
    const made = (await readThreads(lead.id)).threads.find((t) => t.title === 'Vent motor fitted')
    expect(made, 'opened here, not only a log row').toBeTruthy()
    expect(changed).toContain(made!.id)
    const keep = (await readThreads(sub.id)).threads.find((t) => t.id === below)!
    expect(keep.reply).toContain('The vent motor burned out')
    const told = ridingLine(lead.sid, `card-same:${made!.id}`)
    expect(told, ridingKeys(lead.sid).join(', ')).toContain(`"merge_into":"${below}"`)
    expect(told).toContain(sub.id)
  })

  it('threads_auto_merge on and threads_merge_lossless off: the pair asks the second read, as today', async () => {
    await setSwitches(false, true, false)
    resetOneMatterForTests()
    const lead = await newLead()
    await ventCard(lead)
    await lossless2nd(lead)
    const merges = reads.merge.length
    proposal = 'GROUP 1, 2: one greenhouse vent motor'
    await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(reads.merge.length).toBeGreaterThan(merges)
  })

  it('a second read\'s KEEP stored for cards that read the same since stands: the lossless rule never merges that pair', async () => {
    await setSwitches(false, true, false)
    resetOneMatterForTests()
    const lead = await newLead()
    await ventCard(lead)
    await lossless2nd(lead)
    proposal = 'GROUP 1, 2: one greenhouse vent motor'
    const merges = reads.merge.length
    await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(reads.merge.length).toBeGreaterThan(merges)
    const kept = await until(async () => Object.values((await readAudit()).nodes[lead.id]?.judged ?? {}).find((j) => j.second?.verdict === 'keep'))
    expect(kept.second?.verdict).toBe('keep')
    await setSwitches(true, true)
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect((r.json as { merged?: number }).merged ?? 0).toBe(0)
    expect(await open(lead)).toHaveLength(2)
  })

  it('with threads_auto_merge too, a pair that loses nothing is merged with no second read, the summary carried', async () => {
    await setSwitches(true, true)
    resetOneMatterForTests()
    const lead = await newLead()
    const a = await ventCard(lead)
    const b = await lossless2nd(lead)
    const merges = reads.merge.length
    proposal = 'GROUP 1, 2: one greenhouse vent motor'
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, merged: 1 })
    expect(reads.merge.length).toBe(merges)
    const [kept] = await open(lead)
    expect([a, b]).toContain(kept.id)
    expect(kept.reply).toContain('under warranty until May')
    expect(kept.reply).toContain('The vent motor burned out')
    expect(kept.state).toBe('answered')
  })
})
