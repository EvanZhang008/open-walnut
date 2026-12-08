/**
 * The thread check on a real server (experiment threads_audit, src/core/org/thread-audit.ts,
 * routes src/web/routes/thread-audit-v1.ts, op thread_audit). A lead holds two cards on one subject
 * (an orchard's irrigation timer) and a card whose summary asks him to pick while it sits in
 * answered. One pass with an injected judge tells both to the lead's session in ONE note that
 * wakes it; the counts route and the op show them; a second pass tells nothing new; after the lead
 * merges the two and rewrites the summary, the next pass counts both fixed. A lead with only a
 * quiet card hears it on its next message, no wake, and a second such note while the first is
 * unread carries its finding. An unasked decision goes into a session mid-turn (queued), even right
 * after another note; a repeat that rode and was lost to a restart is told again. With the switch
 * off, or the org off, a pass does nothing.
 * Mocked: constants and the model (the judge seam). A note that wakes a lead starts the test run's
 * stand-in CLI, which reads it: the row is in its hands for about a second, then leaves the queue.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-audit-e2e'))
// Passes here run by hand: the buffer of new threads (thread-audit-buffer.ts) must not start one of its own.
process.env.WALNUT_THREAD_BUFFER_COUNT = '100000'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { getOp } from '../../src/ops/registry.js'
import { REQUEST_TIMEOUT_MS } from '../../src/ops/executor.js'
import { RUN_HOLD_MS } from '../../src/web/routes/thread-audit-v1.js'
import { ANSWER_BY_HEADER } from '../../src/lib/answer-by.js'
import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { deleteMessage, getQueue } from '../../src/core/session-message-queue.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { AFTER_TURN_REASON, isAfterTurnHold } from '../../src/core/sessions/queue-after-turn.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { resetThreadAuditSoonForTests, runThreadAuditPass, runThreadAuditSoon, setAuditJudgeOverride, startThreadAudit, threadAuditClockRuns, threadAuditSoonWaiting, THREAD_AUDIT_SOURCE } from '../../src/core/org/thread-audit.js'
import { lockNode, unlockNode } from '../../src/core/org/thread-audit-outstanding.js'
import { clearRiding, dropRidingStoreForTest, pendingRiding, ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import { readAudit, updateAudit } from '../../src/core/org/thread-audit-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { log } from '../../src/logging/index.js'

let server: Server
let root = ''
interface Lead { id: string; sid: string }
let n = 0
async function newLead(status: 'idle' | 'running' = 'idle'): Promise<Lead> {
  const lead = (await addTask({ title: `Orchard VP ${++n}`, project: `AuditProj${n}`, source: 'local', org_role: 'lead' } as never)).task
  const sid = `audit-lead-${n}`
  // Idle between turns by default: the check's note may start a turn (thread-audit-tell.ts).
  await createSessionRecord(sid, lead.id, `AuditProj${n}`, undefined, { initialProcessStatus: status })
  return { id: lead.id, sid }
}
async function api<T = Record<string, any>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${root}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const setThread = (taskId: string, id: string, patch: Partial<OrgThread>) =>
  writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) }, out: undefined }))
// Walnut's own notification under the check's source (thread-audit.ts auditMessage), never his words.
const notes = async (lead: Lead) => (await getQueue(lead.sid)).filter((m) => m.source === THREAD_AUDIT_SOURCE || m.message.includes('outcome="threads-audit"'))
// The rows a session read (SESSION_MESSAGES_DELIVERED: told at the proof its CLI has the line, before the row leaves the queue).
const readRows = new Set<string>()
const READ_ROWS = 'thread-audit-e2e-read-rows'
/** Where a note of the check is: its row's status while it is in the queue; once gone, `read` when its session read it, else `taken back`. */
const noteFate = async (lead: Lead, id: string): Promise<string> =>
  (await notes(lead)).find((m) => m.id === id)?.status ?? (readRows.has(id) ? 'read' : 'taken back')
/** The two places of a note its session took: in its CLI's hands, or read. */
const TAKEN = ['processing', 'read']
const setSwitch = async (on: boolean) => expect((await api('PUT', '/api/config', { experimental: { threads_audit: on } })).status).toBe(200)

let judged: string[] = []

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  setAuditJudgeOverride(async (input) => { judged.push(input); return '1 SAME: one irrigation timer, told twice' })
  bus.subscribe(READ_ROWS, (event) => {
    for (const id of (event.data as { messageIds?: string[] } | undefined)?.messageIds ?? []) readRows.add(id)
  }, { global: true, interest: [EventNames.SESSION_MESSAGES_DELIVERED] })
}, 60_000)
afterAll(async () => {
  bus.unsubscribe(READ_ROWS)
  setAuditJudgeOverride(null)
  _resetOrgEnabledForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('the thread check', () => {
  let lead: Lead
  let timerA = ''
  let timerB = ''
  let paint = ''
  let noteId = ''

  it('with the switch off a pass does nothing', async () => {
    lead = await newLead()
    timerA = (await fileThreadMessage(lead.id, { text: 'the pear orchard irrigation timer drifts at night', via: 'chat', at: ago(120) })).thread.id
    timerB = (await fileThreadMessage(lead.id, { text: 'irrigation timer drift in the pear orchard again', via: 'chat', at: ago(60) })).thread.id
    paint = (await fileThreadMessage(lead.id, { text: 'what color for the new gate', via: 'chat', at: ago(30) })).thread.id
    expect(new Set([timerA, timerB, paint]).size).toBe(3)
    await setThread(lead.id, timerA, { title: 'Pear orchard irrigation timer drifts at night', titled: true, state: 'answered', reply: 'The timer loses ten minutes a night; a new battery is ordered for Friday.' })
    await setThread(lead.id, timerB, { title: 'Irrigation timer drift in the pear orchard', titled: true, state: 'working', reply: 'Looking at the timer log of the pear orchard pump.' })
    // A card written before the refusal of an ask outside needs existed: it asks him from answered.
    await setThread(lead.id, paint, { title: 'Gate paint color', titled: true, state: 'answered', reply: 'The new gate is hung and primed. Please pick a paint color: white or barn red.' })

    await setSwitch(false)
    const off = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(off.status).toBe(200)
    expect(off.json).toMatchObject({ ran: false, why: 'off' })
    expect(await runThreadAuditPass()).toEqual([])
    expect(await notes(lead)).toHaveLength(0)
    expect(judged).toHaveLength(0)
    const counts = await api('GET', '/api/v1/thread-audit')
    expect(counts.json).toMatchObject({ on: false, days: [] })
  })

  it('one pass tells the repeat and the unasked decision in one note that wakes the lead', async () => {
    await setSwitch(true)
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ran: true, delivery: 'woke', calls: 1 })
    expect(r.json.told.map((f: { kind: string }) => f.kind).sort()).toEqual(['repeat', 'unasked'])
    // The judge read titles and summary sentences, never his messages.
    expect(judged).toHaveLength(1)
    expect(judged[0]).toContain('Title: Pear orchard irrigation timer drifts at night')
    expect(judged[0]).not.toContain('again')
    const sent = await notes(lead)
    expect(sent).toHaveLength(1)
    noteId = sent[0].id
    const note = sent[0].message
    expect(note).toContain('Walnut\'s thread check')
    expect(note).toMatch(new RegExp(`thread_update \\{"id":"(${timerA}|${timerB})","merge_into":"(${timerA}|${timerB})"\\}`))
    expect(note).toContain(`- unasked: ${paint}`)
    expect(note).toContain('one irrigation timer, told twice')
    // Nothing on the threads was changed by the check.
    const threads = (await readThreads(lead.id)).threads
    expect(threads.filter((t) => !t.closed)).toHaveLength(3)
    expect(threads.find((t) => t.id === paint)?.state).toBe('answered')
  })

  it('the counts route and the op show what was found and told', async () => {
    const c = await api('GET', `/api/v1/thread-audit?days=3&task=${lead.id}`)
    expect(c.status).toBe(200)
    expect(c.json.on).toBe(true)
    expect(c.json.totals).toMatchObject({ passes: 1, calls: 1 })
    expect(c.json.totals.found).toMatchObject({ repeat: 1, unasked: 1, stale: 0, thin: 0 })
    expect(c.json.totals.reported).toMatchObject({ repeat: 1, unasked: 1 })
    expect(c.json.days[0].nodes[lead.id]).toBeTruthy()
    const out = await executeOp('thread_audit', { days: 3 }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
    expect(out.ok).toBe(true)
    expect(JSON.stringify(out)).toMatch(/found 2 \(1 repeat, 1 unasked\), told 2/)
    expect((await api('GET', '/api/v1/thread-audit?days=0')).status).toBe(400)
  })

  it('a second pass tells nothing new and makes no second model call', async () => {
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, delivery: 'none', calls: 0, told: [] })
    expect(r.json.found).toMatchObject({ repeat: 1, unasked: 1 })
    expect(await notes(lead)).toHaveLength(1)
    expect(judged).toHaveLength(1)
  })

  it('once the lead merges the two and rewrites the summary, the next pass counts both fixed', async () => {
    // Idle, the lead's session takes the note at once. The merge waits for that: a note still waiting in
    // its queue would be taken back, and the lead merges because it read the note.
    await vi.waitFor(async () => expect(TAKEN).toContain(await noteFate(lead, noteId)), { timeout: 15_000, interval: 250 })
    const merged = await executeOp('thread_update', { id: timerB, merge_into: timerA }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid })
    expect(merged.ok, JSON.stringify(merged)).toBe(true)
    await setThread(lead.id, paint, { reply: 'The new gate is hung and primed; it gets barn red on Saturday, as you picked.' })
    const r = await api('POST', '/api/v1/thread-audit/run', { task: lead.id })
    expect(r.json).toMatchObject({ ran: true, told: [] })
    expect(r.json.fixed).toMatchObject({ repeat: 1, unasked: 1 })
    // The note named the pair merged since. Its session took it, so it is never taken back: in its CLI's
    // hands it stays in the queue as it was, and once read it left the queue by that read. Its review ends.
    const left = await notes(lead)
    expect(left.map((m) => m.id).filter((id) => id !== noteId)).toEqual([])
    expect(left.map((m) => m.status).filter((status) => status !== 'processing')).toEqual([])
    expect(TAKEN).toContain(await noteFate(lead, noteId))
    expect((await readAudit()).nodes[lead.id]?.sent).toBeUndefined()
    const c = await api('GET', `/api/v1/thread-audit?task=${lead.id}`)
    expect(c.json.totals.fixed).toMatchObject({ repeat: 1, unasked: 1, stale: 0, thin: 0 })
    expect(c.json.totals.passes).toBe(3)
  })

  it('a lead with only a quiet card hears it on its next message, with no wake', async () => {
    const quiet = await newLead()
    const id = (await fileThreadMessage(quiet.id, { text: 'mend the north fence', via: 'chat', at: ago(3000) })).thread.id
    await setThread(quiet.id, id, { title: 'North fence', titled: true, state: 'working', reply: 'Posts are ordered.', updatedAt: ago(26 * 60) })
    const r = await api('POST', '/api/v1/thread-audit/run', { task: quiet.id })
    expect(r.json).toMatchObject({ ran: true, delivery: 'rode' })
    expect(r.json.told.map((f: { kind: string }) => f.kind)).toEqual(['stale'])
    expect(await notes(quiet)).toHaveLength(0)
    expect(ridingKeys(quiet.sid)).toContain('thread-audit')
    expect(ridingLine(quiet.sid, 'thread-audit')).toContain(`- stale: ${id}`)

    // A second riding note while the first is unread carries its finding: the one slot never drops it.
    const gate = (await fileThreadMessage(quiet.id, { text: 'oil the barn gate hinges', via: 'chat', at: ago(2900) })).thread.id
    await setThread(quiet.id, gate, { title: 'Barn gate hinges', titled: true, state: 'working', reply: 'Oil is on the shelf.', updatedAt: ago(30 * 60) })
    const again = await api('POST', '/api/v1/thread-audit/run', { task: quiet.id })
    expect(again.json).toMatchObject({ ran: true, delivery: 'rode' })
    const line = ridingLine(quiet.sid, 'thread-audit')!
    expect(line).toContain(`- stale: ${id}`)
    expect(line).toContain(`- stale: ${gate}`)
    // Told once each, though the first went twice.
    const counted = await api('GET', `/api/v1/thread-audit?task=${quiet.id}`)
    expect(counted.json.totals.reported.stale).toBe(2)

    // Read with its next message: the next note holds only what is new.
    pendingRiding(quiet.sid)!.markTold()
    expect(ridingLine(quiet.sid, 'thread-audit')).toBeUndefined()
    const well = (await fileThreadMessage(quiet.id, { text: 'clean the well cover', via: 'chat', at: ago(2800) })).thread.id
    await setThread(quiet.id, well, { title: 'Well cover', titled: true, state: 'working', reply: 'Brush is ordered.', updatedAt: ago(28 * 60) })
    await api('POST', '/api/v1/thread-audit/run', { task: quiet.id })
    const third = ridingLine(quiet.sid, 'thread-audit')!
    expect(third).toContain(`- stale: ${well}`)
    expect(third).not.toContain(id)
    expect(third).not.toContain(gate)
  })

  // Review 2026-11-29: an unasked decision of a node in a turn rode its next message, and a repeat that
  // rode instead of waking was lost when a restart emptied the slot before any message carried it.
  it('an unasked decision for a session mid-turn is held in the queue until that turn ends, even right after another note', async () => {
    const busy = await newLead('running')
    const id = (await fileThreadMessage(busy.id, { text: 'which apples for the cider batch', via: 'chat', at: ago(40) })).thread.id
    await setThread(busy.id, id, { title: 'Cider batch apples', titled: true, state: 'answered', reply: 'Both presses are clean. Please pick the apples: russet or crab.' })
    // The check sent this node a note a minute ago: the gap holds repeats back, never an unasked decision.
    await updateAudit((cur) => ({ ...cur, nodes: { ...cur.nodes, [busy.id]: { told: {}, judged: {}, wokeAt: ago(1) } } }))
    const r = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
    expect(r.json).toMatchObject({ ran: true, delivery: 'woke' })
    expect(r.json.told.map((f: { kind: string }) => f.kind)).toEqual(['unasked'])
    const sent = await notes(busy)
    expect(sent).toHaveLength(1)
    expect(sent[0].message).toContain(`- unasked: ${id}`)
    // Held for the end of the running turn: never written into the reply the node is giving him.
    expect(isAfterTurnHold(sent[0])).toBe(true)
    expect(sent[0].parkedReason).toBe(AFTER_TURN_REASON)
    expect(ridingLine(busy.sid, 'thread-audit')).toBeUndefined()
  })

  it('the same note to an idle session is an ordinary queued row: its turn starts at once', async () => {
    const idle = await newLead('idle')
    const id = (await fileThreadMessage(idle.id, { text: 'which hops for the autumn ale', via: 'chat', at: ago(40) })).thread.id
    await setThread(idle.id, id, { title: 'Autumn ale hops', titled: true, state: 'answered', reply: 'Both kettles are clean. Please pick the hops: fuggle or cascade.' })
    const r = await api('POST', '/api/v1/thread-audit/run', { task: idle.id })
    expect(r.json).toMatchObject({ ran: true, delivery: 'woke' })
    const sent = await notes(idle)
    expect(sent).toHaveLength(1)
    expect(isAfterTurnHold(sent[0])).toBe(false)
  })

  it('a repeat that rode and was never read (a restart emptied its slot) is told again at the next pass', async () => {
    const node = await newLead()
    const a = (await fileThreadMessage(node.id, { text: 'the plum orchard sprinkler valve sticks', via: 'chat', at: ago(90) })).thread.id
    const b = (await fileThreadMessage(node.id, { text: 'sprinkler valve sticking in the plum orchard', via: 'chat', at: ago(80) })).thread.id
    await setThread(node.id, a, { title: 'Plum orchard sprinkler valve sticks', titled: true, state: 'answered', reply: 'The valve is cleaned; a new seal comes Monday.' })
    await setThread(node.id, b, { title: 'Sprinkler valve sticking in the plum orchard', titled: true, state: 'working', reply: 'Reading the valve log of the plum orchard line.' })
    // Woken by the check within the gap: this repeat rides instead.
    await updateAudit((cur) => ({ ...cur, nodes: { ...cur.nodes, [node.id]: { told: {}, judged: {}, wokeAt: ago(5) } } }))
    const first = await api('POST', '/api/v1/thread-audit/run', { task: node.id })
    expect(first.json).toMatchObject({ ran: true, delivery: 'rode' })
    expect(first.json.told.map((f: { kind: string }) => f.kind)).toEqual(['repeat'])
    expect(ridingLine(node.sid, 'thread-audit')).toContain('merge_into')
    expect(await notes(node)).toHaveLength(0)

    // A restart before the slot was saved: what rode is gone, and no message carried it.
    clearRiding()
    await dropRidingStoreForTest()
    expect(ridingLine(node.sid, 'thread-audit')).toBeUndefined()
    const again = await api('POST', '/api/v1/thread-audit/run', { task: node.id })
    expect(again.json).toMatchObject({ ran: true, delivery: 'rode' })
    expect(again.json.told.map((f: { kind: string }) => f.kind)).toEqual(['repeat'])
    expect(ridingLine(node.sid, 'thread-audit')).toContain('merge_into')
    // One finding, counted told once.
    const counted = await api('GET', `/api/v1/thread-audit?task=${node.id}`)
    expect(counted.json.totals.reported.repeat).toBe(1)

    // Once a message carries it, the next pass tells nothing more.
    pendingRiding(node.sid)!.markTold()
    const read = await api('POST', '/api/v1/thread-audit/run', { task: node.id })
    expect(read.json).toMatchObject({ ran: true, delivery: 'none', told: [] })
    expect((await readAudit()).nodes[node.id]?.ride).toBeUndefined()
  })

  // 2026-11-30, real use: a note held for the end of a running turn reached the node hours after it had
  // merged the pair the other way round, and told it to merge a thread into its own merged-away id.
  it('a held note whose pair the node merged since is taken back before it is read, and never told again', async () => {
    const busy = await newLead('running')
    // Its turn runs the whole time (no CLI here: the runner is asked), so only a take-back empties its queue.
    const { sessionRunner } = await import('../../src/providers/claude-code-session.js')
    const running = vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid) => sid === busy.sid)
    const taken = vi.spyOn(log.task, 'info')
    try {
      const a = (await fileThreadMessage(busy.id, { text: 'the quince hedge needs trimming before frost', via: 'chat', at: ago(90) })).thread.id
      const b = (await fileThreadMessage(busy.id, { text: 'trim the quince hedge before the frost comes', via: 'chat', at: ago(80) })).thread.id
      await setThread(busy.id, a, { title: 'Quince hedge trimming before frost', titled: true, state: 'answered', reply: 'The quince hedge is booked for trimming on Thursday morning.' })
      await setThread(busy.id, b, { title: 'Trim the quince hedge before frost', titled: true, state: 'working', reply: 'Checking the quince hedge shears and the ladder.' })
      const first = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
      expect(first.json).toMatchObject({ ran: true, delivery: 'woke' })
      const held = await notes(busy)
      expect(held).toHaveLength(1)
      expect(isAfterTurnHold(held[0])).toBe(true)
      const told = first.json.told[0] as { thread: { id: string }; other: { id: string } }
      expect((await readAudit()).nodes[busy.id]?.sent?.map((n) => n.qm)).toEqual([held[0].id])

      // The node merges the pair the other way round, as the store's rules made it do.
      const merged = await executeOp('thread_update', { id: told.other.id, merge_into: told.thread.id }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: busy.sid })
      expect(merged.ok, JSON.stringify(merged)).toBe(true)
      // The note is taken back by the review the change arms, before any turn end reads it.
      await vi.waitFor(async () => expect(await notes(busy)).toHaveLength(0), { timeout: 15_000, interval: 250 })
      expect((await readAudit()).nodes[busy.id]?.sent).toBeUndefined()

      // The next pass tells nothing about it, and its stored records are settled.
      const next = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
      expect(next.json).toMatchObject({ ran: true, told: [], delivery: 'none' })
      expect(next.json.fixed.repeat).toBe(1)
      const state = (await readAudit()).nodes[busy.id]!
      expect(Object.keys(state.told)).toEqual([])
      expect(Object.values(state.judged).map((j) => j.outcome?.how)).toEqual(['merged'])
      expect(await notes(busy)).toHaveLength(0)
      expect(taken.mock.calls.some(([m, d]) => m === 'thread audit: a note on its way names a card no longer open as itself' && (d as { back?: string })?.back === 'taken' && (d as { taskId?: string })?.taskId === busy.id)).toBe(true)
    } finally {
      running.mockRestore()
      taken.mockRestore()
    }
  })

  // Review 2026-11-30: a pass took the row back and stopped before it wrote, so the store still held the
  // note; the next review found the row nowhere, read it as read, and the standing decision was never told.
  it('a note taken back whose write was lost: its outdated repeat is never told, its standing decision is told again', async () => {
    const busy = await newLead('running')
    const { sessionRunner } = await import('../../src/providers/claude-code-session.js')
    const running = vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid) => sid === busy.sid)
    try {
      const a = (await fileThreadMessage(busy.id, { text: 'the medlar tree needs netting against birds', via: 'chat', at: ago(90) })).thread.id
      const b = (await fileThreadMessage(busy.id, { text: 'net the medlar tree against the birds', via: 'chat', at: ago(80) })).thread.id
      const ask = (await fileThreadMessage(busy.id, { text: 'which mesh for the berry cage', via: 'chat', at: ago(70) })).thread.id
      await setThread(busy.id, a, { title: 'Medlar tree netting against birds', titled: true, state: 'answered', reply: 'Netting for the medlar tree is cut and goes up on Friday.' })
      await setThread(busy.id, b, { title: 'Net the medlar tree against birds', titled: true, state: 'working', reply: 'Measuring the medlar tree crown for its net.' })
      await setThread(busy.id, ask, { title: 'Berry cage mesh', titled: true, state: 'answered', reply: 'Both meshes are in stock. Please pick the mesh: fine or coarse.' })
      const first = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
      expect(first.json).toMatchObject({ ran: true, delivery: 'woke' })
      expect(first.json.told.map((f: { kind: string }) => f.kind).sort()).toEqual(['repeat', 'unasked'])
      const [row] = await notes(busy)
      expect((await readAudit()).nodes[busy.id]?.sent?.map((n) => n.qm)).toEqual([row.id])
      // The take-back of a pass that stopped before it wrote: the row is gone, the store still holds the note.
      expect(await deleteMessage(busy.sid, row.id)).toBe(true)
      const told = first.json.told.find((f: { kind: string }) => f.kind === 'repeat') as { thread: { id: string }; other: { id: string } }
      const merged = await executeOp('thread_update', { id: told.other.id, merge_into: told.thread.id }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: busy.sid })
      expect(merged.ok, JSON.stringify(merged)).toBe(true)
      // The review the merge arms reads the note as taken back: its standing decision waits to be told again.
      await vi.waitFor(async () => expect((await readAudit()).nodes[busy.id]?.again).toEqual([`unasked:${ask}`]), { timeout: 15_000, interval: 250 })
      const next = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
      expect(next.json).toMatchObject({ ran: true, delivery: 'woke' })
      expect(next.json.told.map((f: { kind: string }) => f.key)).toEqual([`unasked:${ask}`])
      const [again] = await notes(busy)
      expect(again.message).toContain(`- unasked: ${ask}`)
      expect(again.message).not.toContain('merge_into')
      // Counted told once.
      expect((await api('GET', `/api/v1/thread-audit?task=${busy.id}`)).json.totals.reported.unasked).toBe(1)
    } finally {
      running.mockRestore()
    }
  })

  it('a riding note lost to a restart whose pair was merged since is not told again', async () => {
    const node = await newLead()
    const a = (await fileThreadMessage(node.id, { text: 'the walnut tree needs a brace on its north limb', via: 'chat', at: ago(90) })).thread.id
    const b = (await fileThreadMessage(node.id, { text: 'brace the north limb of the walnut tree', via: 'chat', at: ago(80) })).thread.id
    await setThread(node.id, a, { title: 'Walnut tree north limb brace', titled: true, state: 'answered', reply: 'A cable brace for the north limb is ordered for next week.' })
    await setThread(node.id, b, { title: 'Brace the walnut tree north limb', titled: true, state: 'working', reply: 'Measuring the north limb of the walnut tree for its brace.' })
    await updateAudit((cur) => ({ ...cur, nodes: { ...cur.nodes, [node.id]: { told: {}, judged: {}, wokeAt: ago(5) } } }))
    const first = await api('POST', '/api/v1/thread-audit/run', { task: node.id })
    expect(first.json).toMatchObject({ ran: true, delivery: 'rode' })
    expect((await readAudit()).nodes[node.id]?.ride?.findings?.map((f) => f.kind)).toEqual(['repeat'])
    // A restart before any message carried it, and the node merges the two meanwhile.
    clearRiding()
    await dropRidingStoreForTest()
    const merged = await executeOp('thread_update', { id: b, merge_into: a }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: node.sid })
    expect(merged.ok, JSON.stringify(merged)).toBe(true)
    const again = await api('POST', '/api/v1/thread-audit/run', { task: node.id })
    expect(again.json).toMatchObject({ ran: true, told: [], delivery: 'none' })
    expect(ridingLine(node.sid, 'thread-audit')).toBeUndefined()
    expect((await readAudit()).nodes[node.id]?.ride).toBeUndefined()
  })

  // Review 2026-11-30: a soon read that met the node held by a review of its notes was dropped.
  it('a soon read that meets the node held by a review is asked again once, never dropped', async () => {
    const node = await newLead()
    await fileThreadMessage(node.id, { text: 'the pear press needs a new screw', via: 'chat', at: ago(30) })
    expect(lockNode(node.id)).toBe(true)
    try {
      const r = await runThreadAuditSoon(node.id, Date.now(), { buffered: true })
      expect(r).toMatchObject({ ran: false, why: 'busy' })
      expect(threadAuditSoonWaiting()).toContain(node.id)
    } finally {
      unlockNode(node.id)
      resetThreadAuditSoonForTests()
    }
  })

  /** Cards that name each other by id: every two of them are a pair worth asking about, whatever their words. */
  const naming = async (to: Lead, subjects: string[]): Promise<void> => {
    const ids: string[] = []
    for (const [i, subject] of subjects.entries()) {
      const id = (await fileThreadMessage(to.id, { text: `please look at the ${subject}`, via: 'chat', at: ago(200 - i) })).thread.id
      await setThread(to.id, id, { title: `The ${subject}`, titled: true, state: 'answered', reply: `The ${subject} is looked at and written up.${ids.length ? ` See also ${ids.join(', ')}.` : ''}` })
      ids.push(id)
    }
  }

  it('a lead with more pairs than one list holds: one pass reads up to three lists, the next pass the rest (2026-11-26)', async () => {
    const busy = await newLead()
    await naming(busy, ['north fence posts', 'pear press belt', 'well pump fuse', 'barn roof gutter', 'seed drill chain', 'cider cellar vent', 'goat shed latch', 'orchard ladder rung', 'herb bed netting'])
    const lists: number[] = []
    setAuditJudgeOverride(async (input) => {
      const n = (input.match(/^\d+\. A: /gm) ?? []).length
      lists.push(n)
      return Array.from({ length: n }, (_, i) => `${i + 1} DIFFERENT: another block of the grove`).join('\n')
    })
    try {
      const first = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
      expect(first.json).toMatchObject({ ran: true, delivery: 'none', told: [] })
      const pairs: number = first.json.pairs
      expect(pairs).toBeGreaterThan(30)
      // Three lists of ten, best first: no more in one pass.
      expect(first.json.calls).toBe(3)
      expect(lists).toEqual([10, 10, 10])
      // The next pass reads only what is left; the one after has nothing to ask.
      const second = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
      expect(second.json.calls).toBe(Math.min(3, Math.ceil((pairs - 30) / 10)))
      expect(lists.slice(3).reduce((a, b) => a + b, 0)).toBe(Math.min(30, pairs - 30))
      if (pairs <= 60) {
        const third = await api('POST', '/api/v1/thread-audit/run', { task: busy.id })
        expect(third.json).toMatchObject({ ran: true, calls: 0 })
      }
      // A list the judge does not answer ends the pass: the rest waits, nothing is lost.
      const quietLead = await newLead()
      await naming(quietLead, ['frost fan bearing', 'plum drier tray', 'bee hive stand', 'tool shed hinge', 'cart wheel spoke', 'rain barrel tap'])
      let asked = 0
      setAuditJudgeOverride(async () => { asked++; throw new Error('no answer') })
      const none = await api('POST', '/api/v1/thread-audit/run', { task: quietLead.id })
      expect(none.json).toMatchObject({ ran: true, calls: 1, told: [] })
      expect(asked).toBe(1)
    } finally {
      setAuditJudgeOverride(async (input) => { judged.push(input); return '1 SAME: one irrigation timer, told twice' })
    }
  })

  it('a check run by hand does nothing while the org is off', async () => {
    _resetOrgEnabledForTesting(false)
    try {
      expect((await api('POST', '/api/v1/thread-audit/run', { task: lead.id })).json).toMatchObject({ ran: false, why: 'org_off' })
    } finally {
      _resetOrgEnabledForTesting(true)
    }
  })

  it('the clock checks nothing under a test run (background AI is off), and the switch off ends its pass', async () => {
    expect(await runThreadAuditPass()).toEqual([])
    await setSwitch(false)
    expect((await api('POST', '/api/v1/thread-audit/run', { task: lead.id })).json).toMatchObject({ ran: false, why: 'off' })
  })

  it('the switch turned off while a list is read: no further list is asked', async () => {
    await setSwitch(true)
    const stopped = await newLead()
    await naming(stopped, ['hay loft ladder', 'duck pond pump', 'grape arbor wire', 'root cellar door', 'chicken run gate', 'compost bin lid'])
    let read = 0
    setAuditJudgeOverride(async (input) => {
      read++
      await setSwitch(false)
      return Array.from({ length: (input.match(/^\d+\. A: /gm) ?? []).length }, (_, i) => `${i + 1} DIFFERENT: another thing`).join('\n')
    })
    try {
      const off = await api('POST', '/api/v1/thread-audit/run', { task: stopped.id })
      expect(off.json).toMatchObject({ ran: true, calls: 1 })
      expect(off.json.pairs).toBeGreaterThan(10)
      expect(read).toBe(1)
    } finally {
      setAuditJudgeOverride(async (input) => { judged.push(input); return '1 SAME: one irrigation timer, told twice' })
      await setSwitch(true)
    }
  })
})

// Review 2026-11-25: the clock was started inside a promise the server did not wait for, so a stop
// that came first left it running, and the module's mark then made every later start a no-op.
describe('the clock\'s start and stop', () => {
  it('the server\'s start has its clock running before it returns', () => {
    expect(threadAuditClockRuns()).toBe(true)
  })

  it('a start replaces a clock left running, and a stop stops only its own: none is left behind', () => {
    const left = startThreadAudit()
    const next = startThreadAudit()
    expect(threadAuditClockRuns()).toBe(true)
    // The replaced handle's stop leaves the new clock alone.
    left.stop()
    expect(threadAuditClockRuns()).toBe(true)
    next.stop()
    expect(threadAuditClockRuns()).toBe(false)
    // An ephemeral server starts none.
    startThreadAudit({ ephemeral: true })
    expect(threadAuditClockRuns()).toBe(false)
  })

  it('a server stopped and started again runs one clock, and its stop leaves none', async () => {
    await stopServer()
    expect(threadAuditClockRuns()).toBe(false)
    server = await startServer({ port: 0, dev: true })
    root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    expect(threadAuditClockRuns()).toBe(true)
  }, 60_000)
})

describe('a run and its caller', () => {
  it('a run that outlasts its caller answers 202 running in time, and the pass goes on', async () => {
    // 2026-11-25, the first run in real use: one model call took 11 s, the route held its answer for
    // 90 s and the op gave up at its 10 s bound with hub_timeout. The hold stays under the op's bound.
    const opTimeout = getOp('thread_audit')!.timeoutMs
    const bound = typeof opTimeout === 'function' ? opTimeout({ run: true, task: 'x' }) : opTimeout ?? REQUEST_TIMEOUT_MS
    expect(RUN_HOLD_MS).toBeLessThanOrEqual(bound - 1_500)

    await setSwitch(true)
    const slow = await newLead()
    const a = (await fileThreadMessage(slow.id, { text: 'the plum orchard frost fan starts late', via: 'chat', at: ago(120) })).thread.id
    const b = (await fileThreadMessage(slow.id, { text: 'frost fan in the plum orchard starting late again', via: 'chat', at: ago(60) })).thread.id
    await setThread(slow.id, a, { title: 'Plum orchard frost fan starts late', titled: true, state: 'answered', reply: 'The frost fan starts twenty minutes late; its thermostat is being replaced on Monday.' })
    await setThread(slow.id, b, { title: 'Frost fan starting late in the plum orchard', titled: true, state: 'working', reply: 'Reading the frost fan controller log of the plum orchard.' })
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    setAuditJudgeOverride(async () => { await held; return '1 SAME: one frost fan, told twice' })
    try {
      // A caller that stops waiting in 1.3 s: the answer comes before that, the model call still out.
      const res = await fetch(`${root}/api/v1/thread-audit/run`, {
        method: 'POST', headers: { 'content-type': 'application/json', [ANSWER_BY_HEADER]: String(Date.now() + 1_300) }, body: JSON.stringify({ task: slow.id }),
      })
      expect(res.status).toBe(202)
      expect(await res.json()).toEqual({ running: true, task: slow.id })
      expect((await api('GET', `/api/v1/thread-audit?task=${slow.id}`)).json.totals.passes).toBe(0)
      release()
      await vi.waitFor(async () => {
        const c = await api('GET', `/api/v1/thread-audit?task=${slow.id}`)
        expect(c.json.totals).toMatchObject({ passes: 1, calls: 1 })
        expect(c.json.totals.found.repeat).toBe(1)
      }, { timeout: 10_000 })
    } finally {
      release()
      setAuditJudgeOverride(async (input) => { judged.push(input); return '1 SAME: one irrigation timer, told twice' })
    }
  })
})
