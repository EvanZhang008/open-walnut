/**
 * A task_create whose start was refused by design is never counted as Walnut's own fault
 * (src/ops/task-execution.ts startFailureOf, startFailureKind; WalnutOp.resultErrorKind).
 *
 * 2026-12-19 03:02:10Z: a start that named its host found the Mac's 7 slots taken (hosts_full) and
 * was refused as designed, and the task_create watch uw-065f7668-a66 failed on it as "new error
 * code: start_failed": the op's failure kind was one fixed fault for every start that did not run
 * (rq-d500337ec5ea). Pinned, for every branch of task_create's failed start (a new branch fails the
 * source guard below until it has a row here):
 *   - no host with room, a start that needs the Mac (a host's own server, the cloud companion),
 *     the running-subtask cap and any refusal the start route answers (4xx, 501) are the caller's
 *     side, each under its own code, and read "did not start", never "not confirmed";
 *   - a server away (502, 503, 507) or none answering the start (a refused connection, review of
 *     99f274a009) is neither side's;
 *   - a 5xx, an answer lost, a 504 the start did not confirm in and an error thrown stay Walnut's own;
 *   - a failure kind that throws counts as a fault under its own code, never as a refusal;
 *   - the incident replayed: one hosts_full among real creates passes the watch; one 500 fails it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getOp } from '../../../src/ops/index.js'
import { RESULT_KIND_FAILED, resultErrorFields } from '../../../src/ops/executor.js'
import { OUTCOME_SIDE } from '../../../src/core/usage-watch/agg.js'
import { failureClass } from '../../../src/core/usage-watch/normalize.js'
import { _resetUsageRecorderForTesting, flushUsage, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { judgeWatch, newWatch } from '../../../src/core/usage-watch/watches.js'

const ROOT = path.resolve(__dirname, '../../..')
const TASK = { id: 't_5c11aa', title: 'Reproduce the flaky sync' }
const T0 = Date.parse('2026-12-19T00:00:00Z')
const H = 3_600_000

/** An error as the op's self-call throws it (executor.ts SelfCallError): its message, status, code, lost. */
function apiError(code: string | null, message: string, extra: { status?: number; lost?: boolean; unreachable?: boolean } = {}): Error {
  const opening = code ? `Walnut API error (${code}): ` : ''
  return Object.assign(new Error(`${opening}${message}`), { ...(code ? { code } : {}), ...extra })
}

type Side = 'caller' | 'own' | 'neither'
/** One way a start can fail: the branch of task_create that answers it, and whose it is. */
interface Case { branch: 'hosts_full' | 'needs_mac' | 'subtask_cap' | 'other'; what: string; err: () => unknown; created?: unknown; code: string; side: Side }

const CASES: Case[] = [
  { branch: 'hosts_full', what: 'no host that can run it has room', err: () => apiError('hosts_full', `Task ${TASK.id} did not start: your Mac has no room (all 7 slots taken).`, { status: 409 }), code: 'hosts_full', side: 'caller' },
  { branch: 'needs_mac', what: "a host's own server: the start needs the Mac", err: () => apiError('needs_leader', 'starting this task\'s session needs your Mac', { status: 409 }), created: { task: TASK, queued: true, offline: true }, code: 'needs_leader', side: 'caller' },
  { branch: 'needs_mac', what: 'the cloud companion runs no sessions', err: () => apiError('not_supported_cloud', 'this server runs no sessions', { status: 501 }), code: 'not_supported_cloud', side: 'caller' },
  { branch: 'subtask_cap', what: "an older server's running-subtask cap", err: () => apiError('too_many_running_subtasks', 'Your task already runs 5 subtasks. Running: a1, b2.', { status: 429 }), code: 'too_many_running_subtasks', side: 'caller' },
  { branch: 'other', what: 'a session already there', err: () => apiError('session_exists', 'the task already has a session', { status: 409 }), code: 'session_exists', side: 'caller' },
  { branch: 'other', what: 'a lead handed over', err: () => apiError('lead_handed_over', 'another lead leads it now', { status: 409 }), code: 'lead_handed_over', side: 'caller' },
  { branch: 'other', what: 'an engine the start route does not take', err: () => apiError('bad_request', 'engine must be one of: claude, codex', { status: 400 }), code: 'bad_request', side: 'caller' },
  { branch: 'other', what: 'a refusal that named no code', err: () => apiError(null, 'Walnut API error (404)', { status: 404 }), code: 'http_404', side: 'caller' },
  { branch: 'other', what: 'its host is reconnecting', err: () => apiError('host_reconnecting', 'clouddev is reconnecting', { status: 503 }), code: 'host_reconnecting', side: 'neither' },
  { branch: 'other', what: "the server's disk is full", err: () => apiError('disk_full', 'the data disk is full', { status: 507 }), code: 'disk_full', side: 'neither' },
  { branch: 'other', what: 'no server answered the start (it restarted after the create)', err: () => apiError(null, 'Walnut server not running at http://127.0.0.1:3456', { unreachable: true }), code: 'unreachable', side: 'neither' },
  { branch: 'other', what: 'a server error', err: () => apiError('internal', 'spawn failed', { status: 500 }), code: 'internal', side: 'own' },
  { branch: 'other', what: 'a start that did not confirm in time', err: () => apiError('start_unconfirmed', 'did not confirm it started', { status: 504 }), code: 'start_unconfirmed', side: 'own' },
  { branch: 'other', what: 'the answer was lost', err: () => apiError(null, 'socket hang up', { lost: true }), code: 'lost', side: 'own' },
  { branch: 'other', what: 'an incomplete start answer (thrown)', err: () => new Error(`Start response was incomplete. Read task_get for ${TASK.id} before retrying; do not create another task.`), code: 'start_failed', side: 'own' },
]

/** task_create's handler over a stub that makes the task, then fails its start with `err`. */
async function createFailing(c: Case): Promise<unknown> {
  const op = getOp('task_create')!
  const call = async (_method: string, p: string): Promise<unknown> => {
    if (p === '/tasks') return c.created ?? { task: TASK }
    if (p.endsWith('/start')) throw c.err()
    // Its board card line reads where the card sits: nothing to say here.
    return {}
  }
  return op.handler!({ title: TASK.title, message: 'Reproduce, then fix.' }, call as never)
}

/** How real use counts the call, as executor.ts answers it and gateway-record.ts records it. */
function counted(result: unknown): { cls: string; code: string; side: string } {
  const op = getOp('task_create')!
  const message = op.resultError?.(result)
  expect(message, 'a start that did not run is a failed call').toBeTruthy()
  const f = failureClass({ ...resultErrorFields(op, result), result })
  return { ...f, side: OUTCOME_SIDE[f.cls as keyof typeof OUTCOME_SIDE] }
}

describe('task_create: a start refused by design is not a fault', () => {
  for (const c of CASES) {
    it(`${c.what}: ${c.side === 'own' ? "Walnut's own fault" : "the caller's side"}, code ${c.code}`, async () => {
      const result = await createFailing(c) as { task?: { id?: string }; execution?: { state?: string }; outcome?: string }
      expect(result.task?.id).toBe(TASK.id)
      // A refusal is a definite "did not start"; only a start Walnut could not confirm says so.
      expect(result.execution?.state).toBe(c.side === 'caller' ? 'not_started' : 'unconfirmed')
      if (c.branch === 'other') expect(result.outcome).toContain(c.side === 'caller' ? 'but it did not start: ' : 'starting work was not confirmed')
      const k = counted(result)
      expect(k.code).toBe(c.code)
      expect(k.side).toBe(c.side)
    })
  }

  it('every branch of its failed start has a case here, and each says whose it is', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/ops/tasks.ts'), 'utf8')
    const from = src.indexOf('const failed = (state')
    const to = src.indexOf('resultErrorKind: startFailureKind')
    expect(from).toBeGreaterThan(0)
    expect(to).toBeGreaterThan(from)
    const body = src.slice(from, to)
    // Each branch builds its execution through failed(): its code and whether it was refused.
    expect(body).not.toMatch(/execution: \{ state:/)
    const branches = body.match(/\bfailed\(/g) ?? []
    expect(branches.length).toBe(new Set(CASES.map((c) => c.branch)).size)
  })

  it('a kind that throws counts the failure as a fault under its own code, never fails the call', () => {
    const op = { ...getOp('task_create')!, resultErrorKind: () => { throw new Error('bad kind') } }
    expect(resultErrorFields(op, {})).toEqual({ code: RESULT_KIND_FAILED, fault: true })
  })
})

describe('the incident replayed: a hosts_full start passes the task_create watch, a broken one fails it', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-refusals-'))
    setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true)
  })
  afterEach(() => {
    closeUsageWatchStore()
    setUsageWatchFile(null)
    _resetUsageRecorderForTesting(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  async function replay(failing: Case): Promise<ReturnType<typeof judgeWatch>> {
    for (let i = 0; i < 30; i++) recordOpCall({ op: 'task_create', client: 'mcp', cls: 'ok', size: 900, overLimit: false, ms: 3_000, now: T0 + H + i * 60_000 })
    const k = counted(await createFailing(failing))
    recordOpCall({ op: 'task_create', client: 'mcp', cls: k.cls as 'error', code: k.code, size: 700, overLimit: false, ms: 40, now: T0 + 3 * H + 130_000 })
    for (let m = 0; m <= 6 * 60; m++) flushUsage(T0 + m * 60_000)
    const w = newWatch({ taskId: 'task-4202aaaa', targets: ['op:task_create'], checks: { min_uses: 5 }, who: 'this task', checkAt: T0 + 6 * H, createdAt: T0 })
    return judgeWatch(w, T0 + 6 * H)
  }

  it('one start refused because every slot was taken: passed, its code said apart', async () => {
    const v = await replay(CASES[0]!)
    expect(v.state).toBe('passed')
    expect(v.summary).not.toContain('new error code')
  })

  it('one start the server broke on: failed, under its own code', async () => {
    const v = await replay(CASES.find((c) => c.code === 'internal')!)
    expect(v.state).toBe('failed')
    expect(v.summary).toContain('new error code: internal')
  })
})
