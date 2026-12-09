/**
 * A session's close of its OWN task while the leader is away is held whole on its host for the
 * leader (offline-host-core.ts holdOwnClose; MAC_DRAINS `held-close`). 2026-12-08: a session's
 * `task_complete` with a result reached the cloud companion while the Mac slept and completed the
 * task at once, on data with no ships and no watches, ten seconds after the session's own
 * `usage_watch` was held on its host; nothing checked it when the Mac came back.
 *
 *   held      task_complete (bare, or with any field), task_update to COMPLETE, the own rows of
 *             task_complete_bulk / task_update_bulk, an `api` call to a close route (in any letter
 *             case), each under any name the op executor reads (`task_id`, `taskId`, `Phase`:
 *             ops/close-call.ts) and by any unique start of its id: one `op` record marked held,
 *             naming the task (`closes`) and when the Mac last confirmed this host's copy (`since`),
 *             in the host's journal, never a task-fields record; the task reads open here
 *   not held  a close of another task (a lead's of its worker), a write that does not close (a
 *             task_update `status`, which the executor refuses), a leader that does not drain
 *             `held-close`: as before
 *   once      a second close of the task while one is held is not recorded, and its answer says so:
 *             which fields the held one carries and that this call's were not kept
 *   apart     once the leader's drain took a held close it no longer holds the host away (the leader
 *             may keep it waiting apart): still one record here; a write held after it still does
 */
import { afterEach, describe, expect, it } from 'vitest'
import { APPLIED_V2_KINDS, MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { JHOME, SID_A, TASK_A, TASK_B, cleanupJournalDirs, gatewayCall, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

function host(drains: string[] = [...MAC_DRAINS]) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T03:10:00Z') }, { drains })
  h.host.configure(jslice())
  return h
}
let n = 0
const callId = () => `oc-heldclose${String(++n).padStart(3, '0')}_01`
type H = ReturnType<typeof host>
const own = (h: H, name: string, args: Record<string, unknown>, id = callId()) =>
  h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name, args: JSON.parse(JSON.stringify(args)), callId: id })
const records = (h: H) => h.journal.records(JHOME) as unknown as Array<Record<string, any>>
const heldOps = (h: H) => records(h).filter((r) => r.kind === 'op' && r.held === true)
const phaseHere = async (h: H, id = TASK_A) => ((await gatewayCall(h.host, SID_A, 'task_get', { id })) as { result: { task: { phase: string } } }).result.task.phase

const FULL = {
  id: TASK_A, result: 'Shipped the docs page', evidence: ['docs/page.md'], not_done: ['the screenshot'],
  score: { function: 8, ux: 7, ui: 9 }, force: true, reason: 'the user said the screenshot can wait', user_words: 'ship it',
}

describe('offline host: a session\'s close of its own task is held whole for the leader', () => {
  it('S5: a bare close through this daemon\'s own away answer is held, never journaled as task-fields, and the task reads open', async () => {
    const h = host()
    const r = await gatewayCall(h.host, SID_A, 'task_complete', { id: TASK_A })
    expect(r).toMatchObject({ ok: true, result: { held: true, queued: true, op: 'task_complete', closes: TASK_A, completed: false } })
    expect(records(h).filter((x) => x.kind === 'task-fields')).toEqual([])
    expect(heldOps(h)).toMatchObject([{ op: 'task_complete', args: { id: TASK_A }, callerSid: SID_A, closes: TASK_A }])
    expect(await phaseHere(h)).toBe('IN_PROGRESS')
  })

  // Round 2 review, N1: a close the leader could not check yet kept the whole host reading as away
  // (every session's sends journaled, its closes held) for as long as it waited there.
  it('once the leader took the held close in a drain it holds the host away no more, and is still one record; a write held after it still does', () => {
    const h = host()
    own(h, 'task_complete', { id: TASK_A, result: 'Shipped' })
    expect(h.host.pendingHandover(JHOME)).toBe(true)
    // The leader's drain hands it over; it waits there apart (offline-handover.ts waitApart), unacked here.
    expect(h.host.drain(JHOME, [...APPLIED_V2_KINDS]).records.map((r) => [r.kind, (r as { op?: string }).op])).toEqual([['op', 'task_complete']])
    expect(h.host.pendingHandover(JHOME)).toBe(false)
    expect(heldOps(h).map((r) => r.op)).toEqual(['task_complete'])
    expect(own(h, 'task_complete', { id: TASK_A })).toMatchObject({ held: { ok: true, result: { recorded: false } } })
    const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'usage_watch', args: { action: 'set', targets: ['op:thread_update'], check_after: '24h' }, callId: callId() }, undefined, holdOptionsOf('nobody_leads'))
    expect(r).toMatchObject({ ok: true, result: { held: true } })
    expect(h.host.pendingHandover(JHOME)).toBe(true)
  })

  it('a close that says more (result, evidence, not_done, score, force, reason, user_words) is held whole with every field', async () => {
    const h = host()
    const r = await gatewayCall(h.host, SID_A, 'task_complete', FULL)
    expect(r).toMatchObject({ ok: true, result: { held: true, closes: TASK_A } })
    expect(heldOps(h)[0]!.args).toEqual(FULL)
  })

  it('the answer says the task is not complete yet, that the leader runs it with its checks and tells a refusal, and not to close again', () => {
    const h = host()
    const r = own(h, 'task_complete', { id: TASK_A })!.held as { ok: true; result: Record<string, unknown> }
    const words = `${String(r.result.outcome)} ${String(r.result.next)}`
    expect(words).toContain('NOT complete yet')
    expect(words).toContain('with every check it makes online')
    expect(words).toContain('tells this session if it refuses')
    expect(words).toMatch(/Do not complete it again and do not redo the work/)
    expect(words).not.toContain('Task marked complete')
  })

  it('a unique start of its own id is its own task, of any length, as the server resolves it; a start two tasks share is not', () => {
    const h = host()
    expect(own(h, 'task_complete', { id: TASK_A.slice(0, 8) })).toMatchObject({ taskId: TASK_A, held: { ok: true } })
    cleanupJournalDirs()
    // Ids that differ from their first letter: one letter names the task on the server (src/lib/id-ref.ts).
    const short = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T03:10:00Z') }, { drains: [...MAC_DRAINS] })
    short.host.configure(jslice({
      sessions: [{ sid: SID_A, taskId: 'q7ownlead-0001', title: 'Leader work' }],
      tasks: [{ id: 'q7ownlead-0001', title: 'Leader work', phase: 'IN_PROGRESS', project: 'Acme' }, { id: 'zz9worker-0002', title: 'Worker', phase: 'IN_PROGRESS', project: 'Acme' }],
    }))
    for (const ref of ['q', 'q7', 'q7o']) {
      expect(short.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: { id: ref }, callId: callId() }), ref).toMatchObject({ taskId: 'q7ownlead-0001', held: { ok: true } })
    }
    expect(short.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: { id: 'z' } })).toBeNull()
    // A start two tasks of this copy share names neither: the server refuses it as ambiguous.
    expect(own(host(), 'task_complete', { id: 'mtask' })).toBeNull()
  })

  it('a close under another name the executor reads (task_id, taskId, task, ID, Phase, summary) is held whole as given', async () => {
    for (const [name, args] of [
      ['task_complete', { task_id: TASK_A, result: 'Shipped the docs page' }],
      ['task_complete', { taskId: TASK_A }],
      ['task_complete', { task: TASK_A, summary: 'Shipped' }],
      ['task_complete', { ID: TASK_A }],
      ['task_update', { task_id: TASK_A, Phase: 'COMPLETE' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const h = host()
      expect(await gatewayCall(h.host, SID_A, name, args), JSON.stringify(args)).toMatchObject({ ok: true, result: { held: true, op: name, closes: TASK_A, completed: false } })
      expect(heldOps(h).map((r) => r.args), JSON.stringify(args)).toEqual([args])
      expect(records(h).filter((x) => x.kind === 'task-fields')).toEqual([])
      cleanupJournalDirs()
    }
  })

  it('the held record carries when the Mac last confirmed this host\'s copy, the start of what the Mac reads for ships', () => {
    const h = host()
    own(h, 'task_complete', { id: TASK_A })
    expect(heldOps(h)[0]!.since).toBe(jslice().asOf)
  })

  it('S7: task_update to COMPLETE of its own task is held whole; `status` (no key of task_update) closes nothing; another field is journaled as before', async () => {
    const h = host()
    expect(own(h, 'task_update', { id: TASK_A, phase: 'COMPLETE' })).toMatchObject({ taskId: TASK_A, held: { ok: true, result: { op: 'task_update' } } })
    cleanupJournalDirs()
    const h2 = host()
    expect(await gatewayCall(h2.host, SID_A, 'task_update', { id: TASK_A, phase: 'COMPLETE' })).toMatchObject({ ok: true, result: { held: true, op: 'task_update', closes: TASK_A } })
    expect(records(h2).filter((x) => x.kind === 'task-fields')).toEqual([])
    // The executor refuses `status` on task_update: no close to hold, and nothing is saved for it.
    expect(own(h2, 'task_update', { id: TASK_A, status: 'done' })).toBeNull()
    cleanupJournalDirs()
    const h3 = host()
    expect(own(h3, 'task_update', { id: TASK_A, phase: 'IN_PROGRESS' })).toBeNull()
    expect(await gatewayCall(h3.host, SID_A, 'task_update', { id: TASK_A, title: 'Renamed' })).toMatchObject({ ok: true, result: { queued: true } })
    expect(heldOps(h3)).toEqual([])
  })

  it('S7: a bulk call\'s own row is held as its single op and the rest goes on as before; the answers are one', () => {
    const h = host()
    const c = own(h, 'task_complete_bulk', { ids: [TASK_B, TASK_A] })!
    expect(c).toMatchObject({ taskId: TASK_A, held: { ok: true }, rest: { name: 'task_complete_bulk', args: { ids: [TASK_B] } } })
    expect(heldOps(h)).toMatchObject([{ op: 'task_complete', args: { id: TASK_A }, closes: TASK_A }])
    const merged = h.host.withHeldClose(c, { ok: true, result: { changed: 1, failed: 0, outcome: '1 of 1 task marked complete.' } })
    expect(merged).toMatchObject({ ok: true, result: { changed: 1, held: [{ id: TASK_A }] } })
    expect(String((merged as { result: { outcome: string } }).result.outcome)).toMatch(/^1 of 1 task marked complete\. Your own task .* is not in this count: Held on this host/)
    const failed = h.host.withHeldClose(c, { ok: false, error: { code: 'throttled', message: 'slow down', retryAfterMs: 5_000 } })
    expect(failed).toMatchObject({ ok: false, error: { code: 'throttled', retryAfterMs: 5_000 } })
    expect(String((failed as { error: { message: string } }).error.message)).toContain(`Your own task ${TASK_A} is not in this count`)
    cleanupJournalDirs()
    const h2 = host()
    const u = own(h2, 'task_update_bulk', { updates: [{ id: TASK_A, phase: 'COMPLETE' }, { id: TASK_B, title: 'Worker renamed' }] })!
    expect(u).toMatchObject({ taskId: TASK_A, rest: { args: { updates: [{ id: TASK_B, title: 'Worker renamed' }] } } })
    expect(heldOps(h2)).toMatchObject([{ op: 'task_update', args: { id: TASK_A, phase: 'COMPLETE' } }])
    // Only its own row: nothing held, nothing left out.
    const alone = own(h2, 'task_complete_bulk', { ids: [TASK_A] })!
    expect(alone.rest).toBeUndefined()
    expect(own(h2, 'task_update_bulk', { updates: [{ id: TASK_A, title: 'x' }, { id: TASK_B, phase: 'COMPLETE' }] })).toBeNull()
  })

  it('an `api` call to a close route of its own task is held whole; a read, another route or another task is not', () => {
    const h = host()
    expect(own(h, 'api', { method: 'POST', path: `/api/v1/tasks/${TASK_A}/complete`, body: { result: 'done' } })).toMatchObject({ taskId: TASK_A, held: { ok: true, result: { op: 'api' } } })
    expect(heldOps(h)).toMatchObject([{ op: 'api', args: { method: 'POST', path: `/api/v1/tasks/${TASK_A}/complete`, body: { result: 'done' } }, closes: TASK_A }])
    // Each on a host of its own: a second close of the task would answer as the first.
    for (const args of [
      { method: 'PATCH', path: `/api/tasks/${TASK_A}`, body: { phase: 'COMPLETE' } },
      { method: 'PATCH', path: `/api/v1/tasks/${TASK_A}?x=1`, body: { status: 'done' } },
      { method: 'POST', path: `/api/tasks/${TASK_A}/toggle-complete` },
      // The server's routers take a path in any letter case (Express 5's default).
      { method: 'POST', path: `/api/V1/Tasks/${TASK_A}/Complete` },
      { method: 'PATCH', path: `/api/TASKS/${TASK_A}`, body: { phase: 'COMPLETE' } },
    ]) expect(own(host(), 'api', args), JSON.stringify(args)).toMatchObject({ taskId: TASK_A, held: { ok: true } })
    // A toggle of a task this host shows complete reopens it: no close.
    const done = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T03:10:00Z') }, { drains: [...MAC_DRAINS] })
    done.host.configure(jslice({ tasks: [{ id: TASK_A, title: 'Leader work', phase: 'COMPLETE', project: 'Acme' }] }))
    expect(done.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'api', args: { method: 'POST', path: `/api/tasks/${TASK_A}/toggle-complete` } })).toBeNull()
    const h2 = host()
    for (const args of [
      { method: 'GET', path: `/api/v1/tasks/${TASK_A}` },
      { method: 'PATCH', path: `/api/v1/tasks/${TASK_A}`, body: { title: 'x' } },
      { method: 'POST', path: `/api/v1/tasks/${TASK_B}/complete` },
      { method: 'PUT', path: `/api/v1/tasks/${TASK_A}/note`, body: { note: 'COMPLETE' } },
    ]) expect(own(h2, 'api', args), JSON.stringify(args)).toBeNull()
  })

  it('S8: a close of another task (a lead closing its worker) is not held, and goes as before', async () => {
    const h = host()
    expect(own(h, 'task_complete', { id: TASK_B })).toBeNull()
    expect(own(h, 'task_update', { id: TASK_B, phase: 'COMPLETE' })).toBeNull()
    expect(await gatewayCall(h.host, SID_A, 'task_complete', { id: TASK_B })).toMatchObject({ ok: true, result: { queued: true } })
    expect(records(h).filter((x) => x.kind === 'task-fields')).toHaveLength(1)
    // With force and a reason: needs the leader, so the gateway asks the companion as before.
    expect(await gatewayCall(h.host, SID_A, 'task_complete', { id: TASK_B, force: true, reason: 'the user asked for this close' })).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    expect(heldOps(h)).toEqual([])
  })

  it('S9: a retry of the held call answers as its first; a second close is not recorded, and its answer says so', () => {
    const h = host()
    const first = own(h, 'task_complete', { id: TASK_A, result: 'first', not_done: ['the screenshot'] }, 'oc-heldclosefirst_01')!.held as { ok: true; result: Record<string, unknown> }
    const retry = own(h, 'task_complete', { id: TASK_A, result: 'first', not_done: ['the screenshot'] }, 'oc-heldclosefirst_01')!.held as { ok: true; result: Record<string, unknown> }
    expect(retry.result).toMatchObject({ held: true, duplicate: true, seq: first.result.seq, outcome: first.result.outcome })
    const again = own(h, 'task_complete', { id: TASK_A, result: 'second', evidence: ['docs/page.md'] })!.held as { ok: true; result: Record<string, unknown> }
    expect(again.result).toMatchObject({ held: true, recorded: false, duplicate: true, completed: false, closes: TASK_A, seq: first.result.seq })
    const words = String(again.result.outcome)
    expect(words).toContain(`A close of task ${TASK_A} is already held on this host`)
    expect(words).toContain('it carries result, not_done')
    expect(words).toContain('This call was NOT recorded: its result, evidence are not kept')
    expect(words).toContain('NOT complete yet')
    expect(words).not.toBe(first.result.outcome)
    expect(String(again.result.next)).toContain('complete the task again once the Walnut server answers')
    // The same close again under another call id loses nothing, and says so.
    const same = own(h, 'task_complete', { task_id: TASK_A, result: 'first', not_done: ['the screenshot'] })!.held as { ok: true; result: Record<string, unknown> }
    expect(String(same.result.outcome)).toContain('This call is the same close, so nothing of it is lost.')
    // A close that says nothing more: not recorded either.
    const viaUpdate = own(h, 'task_update', { id: TASK_A, phase: 'COMPLETE' })!.held as { ok: true; result: Record<string, unknown> }
    expect(viaUpdate.result).toMatchObject({ recorded: false, duplicate: true })
    expect(String(viaUpdate.result.outcome)).toContain('This call was NOT recorded.')
    expect(heldOps(h)).toHaveLength(1)
    expect(heldOps(h)[0]!.args).toEqual({ id: TASK_A, result: 'first', not_done: ['the screenshot'] })
  })

  it('a bulk call with two rows of its own task holds one, and says the other was not recorded', () => {
    const h = host()
    const c = own(h, 'task_update_bulk', { updates: [{ id: TASK_A, phase: 'COMPLETE' }, { id: TASK_B, title: 'x' }, { id: TASK_A, phase: 'COMPLETE', title: 'y' }] })!
    expect(c).toMatchObject({ taskId: TASK_A, dropped: 1, rest: { args: { updates: [{ id: TASK_B, title: 'x' }] } } })
    expect(heldOps(h)).toHaveLength(1)
    const merged = h.host.withHeldClose(c, { ok: true, result: { changed: 1, failed: 0, outcome: '1 of 1 task updated.' } })
    expect(String((merged as { result: { outcome: string } }).result.outcome)).toContain('1 more row closing your own task was NOT recorded')
    // Every entry of its own id is taken out of a bulk complete: none reaches the companion.
    const b = own(host(), 'task_complete_bulk', { ids: [TASK_A, TASK_B, ` ${TASK_A} `] })!
    expect(b).toMatchObject({ taskId: TASK_A, rest: { args: { ids: [TASK_B] } } })
  })

  it('S6: a kept-local task\'s own close, refused by this host\'s server, is held when that refusal reaches the hold', () => {
    const h = host()
    const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: { id: TASK_A, result: 'Done' }, callId: callId() }, undefined, holdOptionsOf('kept_local'))
    expect(r).toMatchObject({ ok: true, result: { held: true, op: 'task_complete', closes: TASK_A } })
    // However the hold is asked: the companion took nothing, nobody leads.
    for (const about of [undefined, 'nobody_leads'] as const) {
      expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: { id: TASK_A }, callId: callId() }, undefined, holdOptionsOf(about)), String(about)).toMatchObject({ ok: true, result: { duplicate: true } })
    }
    // Another task's close is no hold however it is asked.
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'task_complete', args: { id: TASK_B }, callId: callId() }, undefined, holdOptionsOf('kept_local'))).toBeNull()
  })

  it('a leader that does not drain held-close is sent none: every close goes as before', async () => {
    const h = host(MAC_DRAINS.filter((k) => k !== 'held-close'))
    expect(h.host.holdsOwnCloses(JHOME)).toBe(false)
    expect(own(h, 'task_complete', { id: TASK_A })).toBeNull()
    expect(await gatewayCall(h.host, SID_A, 'task_complete', { id: TASK_A })).toMatchObject({ ok: true, result: { queued: true } })
    expect(records(h).filter((x) => x.kind === 'task-fields')).toHaveLength(1)
    expect(heldOps(h)).toEqual([])
    expect(host().host.holdsOwnCloses(JHOME)).toBe(true)
  })

  it('a session this host does not know, or a call whose arguments ride in a file, is not held', () => {
    const h = host()
    expect(h.host.holdOwnClose(JHOME, 'cccccccc-3333-4333-8333-333333333333', 'tools.call', { name: 'task_complete', args: { id: TASK_A } })).toBeNull()
    expect(h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { name: 'task_complete', argsFile: '/tmp/args.json' })).toBeNull()
    expect(heldOps(h)).toEqual([])
  })
})
