/**
 * A kept-local task's session stops, restarts and changes its OWN trigger while the leader is away,
 * end to end in one process. The host must accept these calls itself: a final refusal would leave the
 * trigger firing into the session until the leader is back.
 *
 * Real on the host: the gate local-calls.ts asks (kept-local-calls.ts keptLocalRefusal with
 * away-triggers.ts keptTrigger), the trigger routes (away-triggers.ts, away-trigger-update.ts) and
 * the process manager's own core over a real journal (offline-host-core.ts: followerTriggers,
 * handleFollower, the holds that arm its set). Real on the leader: the drain that replays the
 * journal (offline-handover.ts runOfflineHandover) and acks it. The leader's op executor is a small
 * routine store, the only stand-in: tests/unit/ops/trigger-ops.test.ts runs the ops themselves.
 *
 * A trigger a kept-local task's session creates while the leader is away is not armed on the host
 * and has no id until the leader is back (the process manager holds the create whole), so the
 * triggers here are the ones the leader armed on this host before it went away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request, Response } from 'express'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-kept-own-trigger'))
const executeOp = vi.hoisted(() => vi.fn())
vi.mock('../../src/ops/index.js', async (actual) => ({ ...(await actual<Record<string, unknown>>()), executeOp }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask: async () => { throw new Error('a trigger write never reads a task') } }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => null }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession: vi.fn() }))

import { JHOME, SID_A, TASK_A, journalTmpDir, cleanupJournalDirs, journalStore, jslice, keyOf } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type OfflineTrigger } from '../../src/providers/offline-host-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'
import { createLetterCheck } from '../../src/core/human-inbox/letter-check.js'
import { validateTriggerDef, type TriggerDef } from '../../src/providers/trigger-check-core.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { awayTriggers, hostTriggers } from '../../src/replica/away-triggers.js'
import { keptLocalRefusal } from '../../src/replica/kept-local-calls.js'
import { buildTriggerUpdatePatch } from '../../src/core/routines/trigger-update-patch.js'
import { OFFLINE_HEADER, type ReplicaWrite, type ReplicaWriteResult } from '../../src/replica/dispatch.js'
import type { WriteActor } from '../../src/replica/write-port.js'
import { runOfflineHandover } from '../../src/core/offline-handover.js'

const T0 = Date.parse('2026-12-12T04:00:00Z')
const KEPT_TASK = 'mkept-task-0001'
const KEPT_SID = 'cccccccc-3333-4333-8333-333333333333'
const OTHER_KEPT_TASK = 'mkept-task-0002'
const OTHER_KEPT_SID = 'dddddddd-4444-4444-8444-444444444444'
const WATCH = 'mkept-watch-01'
const OPEN = 'mopen-watch-01'
/** This host's list of what the leader keeps local: ids only, each session under its task. */
const LIST = {
  tasks: new Set([KEPT_TASK, OTHER_KEPT_TASK]), sessions: new Set([KEPT_SID, OTHER_KEPT_SID]),
  taskOf: new Map([[KEPT_SID, KEPT_TASK], [OTHER_KEPT_SID, OTHER_KEPT_TASK]]),
}

/** A routine as the leader keeps it. */
interface Routine { id: string; name: string; enabled: boolean; everyMs: number; run: string; target: string; prompt: string; cap?: number }
const defOf = (r: Routine): TriggerDef => ({
  id: r.id, name: r.name, everyMs: r.everyMs, check: { run: r.run, cwd: '/work', timeoutSeconds: 30 },
  ...(r.cap ? { limits: { maxFiresPerDay: r.cap } } : {}), deliver: { home: JHOME, taskId: r.target, prompt: r.prompt },
})

afterEach(() => cleanupJournalDirs())
beforeEach(() => { executeOp.mockReset() })

type Answer = { status: number; body: any } | 'next'
let seq = 0

/** One host (its process manager and its own server's trigger routes) and the leader it follows. */
function world() {
  // The leader: its routines, and the op executor the drain replays through.
  const leader = new Map<string, Routine>([
    [WATCH, { id: WATCH, name: 'Seed list watch', enabled: true, everyMs: 300_000, run: 'bash k.sh', target: KEPT_TASK, prompt: 'private words', cap: 12 }],
    [OPEN, { id: OPEN, name: 'Oven timer watch', enabled: true, everyMs: 300_000, run: 'bash p.sh', target: TASK_A, prompt: 'Look at the oven timer.' }],
  ])
  const replayed: Array<[string, Record<string, unknown>, string, string]> = []
  /** Any other op the leader's drain ran: none is expected. */
  const others: unknown[][] = []
  executeOp.mockImplementation(async (name: string, args: Record<string, unknown>, ctx: { callerSid: string; callerHost: string }) => {
    if (!name.startsWith('trigger_')) { others.push([name, args]); return { ok: true, result: {} } }
    replayed.push([name, args, ctx.callerSid, ctx.callerHost])
    const r = leader.get(String(args.id))
    if (!r) return { ok: false, message: `Walnut API error (not_found): no trigger ${String(args.id)}` }
    if (name === 'trigger_delete') leader.delete(r.id)
    else if (name === 'trigger_pause') r.enabled = false
    else if (name === 'trigger_resume') r.enabled = true
    else if (name === 'trigger_update' && typeof args.every === 'number') r.everyMs = args.every
    else return { ok: false, message: `Walnut API error (bad_request): ${name} is not replayed here` }
    return { ok: true, result: {} }
  })
  /** The set the leader pushes to this host: its enabled routines (trigger-push.ts). */
  const pushed = (): TriggerDef[] => [...leader.values()].filter((r) => r.enabled).map(defOf)

  // The host's process manager, arming the leader's set with its own holds over it, as the twins do.
  const dir = journalTmpDir('kept-own-trigger-')
  const journal = journalStore(dir, { now: T0 })
  const table = { configured: pushed(), armed: [] as TriggerDef[] }
  const parse = (raw: unknown) => validateTriggerDef(raw) as { ok: true; def: TriggerDef } | { ok: false }
  const tests: Array<Record<string, unknown>> = []
  const h = createOfflineHost({
    fs, path, dir, now: () => T0, randomHex: (b) => '0'.repeat(b * 2), keyOf,
    kit: createEnvelopeKit(), rules: createSendRules(), log: () => {}, isLive: () => true, turnActive: () => false, streamOffset: () => undefined,
    deliver: async () => ({ ok: true }), journal, drainsOf: () => [...MAC_DRAINS], letters: createLetterCheck(),
    triggers: {
      armed: () => table.armed.map((def) => ({ home: JHOME, def: def as OfflineTrigger, status: {} })),
      test: async () => ({}),
      changed: () => { rearm() },
      validate: (def) => { const r = validateTriggerDef(def); return r.ok ? { ok: true as const } : { ok: false as const, error: r.error } },
    },
  })
  const rearm = () => { table.armed = h.applyTriggerHolds(h.triggerHoldsByHome().get(JHOME) ?? new Map(), table.configured, parse) }
  h.configure(jslice())
  rearm()

  // The host's own server: the link to its process manager, and its copies (the kept task's trigger is in none).
  const request = async (cmd: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (cmd === 'follower.triggers') return { ok: true, ...h.followerTriggers(JHOME, params.triggerId) }
    if (cmd === 'follower.trigger.test') { tests.push(params); return { ok: true, result: { parsed: { fire: false }, wouldFire: false }, offline: true } }
    throw new Error(`unexpected command ${cmd}`)
  }
  const copyJobs = async () => [...leader.values()].filter((r) => r.target !== KEPT_TASK).map((r) => ({
    id: r.id, name: r.name, enabled: r.enabled, schedule: { kind: 'every', everyMs: r.everyMs },
    check: { run: r.run, cwd: '/work', host: 'devbox', timeoutSeconds: 30 }, executor: { type: 'session', config: { target: r.target, prompt: r.prompt } },
  }))
  const routes = awayTriggers({
    actorOf: (req) => (req as unknown as { actor: WriteActor }).actor, ownCall: () => true, hostKey: 'devbox', capabilities: () => ['follower-triggers-v1'],
    request, findTask: async () => null, session: async () => null, copyJobs, label: (i) => String(i.name ?? i.description), now: () => T0, log: () => {},
    localTasks: async () => LIST,
  })
  const whose = hostTriggers({ request, copyJobs, localTasks: async () => LIST, log: () => {} })
  const route = (sid: string, method: string, p: string, body?: unknown): Promise<Answer> => new Promise((resolve) => {
    // One id per write, across every world of this file: the leader keeps the op ids it applied.
    const opId = `oc-KeptOwn_${String(++seq).padStart(5, '0')}-0a0b0c0d-0`
    const submit: ReplicaWrite['submit'] = async (op, args, base, actor): Promise<ReplicaWriteResult> => {
      const r = h.handleFollower(JHOME, { op, args, actor, opId, ...(base === undefined ? {} : { base }) })
      return r.ok ? { kind: 'applied', reply: r.result } : { kind: 'refused', code: r.error.code, message: r.error.message, detail: r.error.detail }
    }
    const headers: Record<string, string> = { [OFFLINE_HEADER]: '1' }
    let status = 0
    const res = {
      headersSent: false, getHeader: (k: string) => headers[k], setHeader: (k: string, v: string) => { headers[k] = v },
      status(s: number) { status = s; return this }, json(b: unknown) { resolve({ status, body: b }); return this },
    } as unknown as Response
    const write: ReplicaWrite = { opId, away: 'host-write', raw: Buffer.from(''), submit, call: async () => ({ kind: 'refused', code: 'internal', message: 'not used' }) }
    routes({ headers: {}, query: {}, method, path: p, body, actor: { kind: 'session', sid }, ...(method === 'GET' ? {} : { replicaWrite: write }) } as unknown as Request, res, () => resolve('next'))
  })

  /**
   * A session's trigger call on this host while the leader is away: the gate first, then the routes
   * its op calls (src/ops/triggers.ts: a switch reads the trigger, then patches `enabled`).
   */
  async function call(sid: string, name: string, args: Record<string, unknown>): Promise<{ refused: Record<string, unknown> } | Answer> {
    const id = String(args.id)
    const refused = keptLocalRefusal({ relayId: ++seq, capability: 'tools.call', callerSid: sid, payload: { name, args } }, LIST, false, { trigger: await whose.keptTrigger(id, sid) })
    if (refused) return { refused }
    const at = `/v1/routines/${id}`
    if (name === 'trigger_delete') return route(sid, 'DELETE', at, {})
    if (name === 'trigger_test') return route(sid, 'POST', '/v1/routines/check-test', { check: { run: args.run }, id })
    const read = await route(sid, 'GET', at)
    if (read === 'next' || read.status !== 200) return read
    if (name === 'trigger_update') return route(sid, 'PATCH', at, buildTriggerUpdatePatch(read.body.job, args).patch)
    const enabled = name === 'trigger_resume'
    return read.body.job.enabled === enabled ? { status: 200, body: { changed: false } } : route(sid, 'PATCH', at, { enabled })
  }

  /** The leader is back: it drains this host's journal, replays it, acks it, and pushes its set again. */
  async function leaderReturns() {
    const result = await runOfflineHandover({
      hostKey: 'devbox',
      send: async (cmd, params) => {
        if (cmd === 'offline.drain') return { ok: true, ...h.drain(JHOME, null) }
        if (cmd === 'offline.ack') { const r = h.ack(JHOME, params as { upTo?: unknown; seqs?: unknown }); table.configured = pushed(); rearm(); return { ok: true, ...r } }
        return { ok: true }
      },
    })
    table.configured = pushed()
    rearm()
    return result
  }

  const armedIds = () => table.armed.map((d) => d.id).sort()
  const records = () => journal.records(JHOME) as Array<Record<string, unknown>>
  return { leader, replayed, others, table, rearm, call, leaderReturns, armedIds, records, tests, h }
}

const done = (a: unknown): { status: number; body: any } => a as { status: number; body: any }

describe('a kept-local task\'s session and its own trigger while the leader is away', () => {
  it('deletes it: the host stops running it at once, a second delete is no error, and the leader holds no such trigger once it is back', async () => {
    const w = world()
    expect(w.armedIds()).toEqual([WATCH, OPEN])
    const r = done(await w.call(KEPT_SID, 'trigger_delete', { id: WATCH }))
    expect(r).toMatchObject({ status: 200, body: { id: WATCH, state: 'deleted', changed: true, queued: true, offline: true } })
    expect(String(r.body.outcome)).toMatch(/^Deleted "Seed list watch" on this host: nothing checks it any more/)
    expect(w.armedIds()).toEqual([OPEN])
    // Asked again: answered as done, nothing more written.
    expect(done(await w.call(KEPT_SID, 'trigger_delete', { id: WATCH }))).toMatchObject({ status: 200, body: { state: 'deleted', changed: false } })
    expect(w.records().map((x) => [x.kind, x.op, x.callerSid, (x.args as { id: string }).id])).toEqual([['op', 'trigger_delete', KEPT_SID, WATCH]])
    // A set of the leader's that still carries it (pushed while the journal drains) does not bring it back to life.
    w.rearm()
    expect(w.armedIds()).toEqual([OPEN])

    const result = await w.leaderReturns()
    expect(result).toMatchObject({ records: 1, replayed: 1, failed: 0 })
    // Replayed once, as the session that made it, on its host.
    expect(w.replayed).toEqual([['trigger_delete', { id: WATCH }, KEPT_SID, 'devbox']])
    expect(w.others).toEqual([])
    expect([...w.leader.keys()]).toEqual([OPEN])
    expect(w.records()).toEqual([])
    expect(w.armedIds()).toEqual([OPEN])
  })

  it('pauses it and resumes it: the check stops, then runs again, and the leader\'s record follows in that order', async () => {
    const w = world()
    expect(done(await w.call(KEPT_SID, 'trigger_pause', { id: WATCH }))).toMatchObject({ status: 200, body: { id: WATCH, state: 'paused', changed: true, queued: true } })
    expect(w.armedIds()).toEqual([OPEN])
    // Read back paused by its own session, so a second pause changes nothing.
    expect(done(await w.call(KEPT_SID, 'trigger_pause', { id: WATCH }))).toEqual({ status: 200, body: { changed: false } })
    expect(done(await w.call(KEPT_SID, 'trigger_resume', { id: WATCH }))).toMatchObject({ status: 200, body: { id: WATCH, state: 'armed', changed: true } })
    expect(w.armedIds()).toEqual([WATCH, OPEN])
    // It runs as the leader armed it: its target, prompt and fire budget.
    expect(w.table.armed.find((d) => d.id === WATCH)).toMatchObject({ everyMs: 300_000, limits: { maxFiresPerDay: 12 }, deliver: { taskId: KEPT_TASK, prompt: 'private words' } })

    await w.leaderReturns()
    expect(w.replayed.map((x) => x[0])).toEqual(['trigger_pause', 'trigger_resume'])
    expect(w.leader.get(WATCH)).toMatchObject({ enabled: true })
    expect(w.records()).toEqual([])
    expect(w.armedIds()).toEqual([WATCH, OPEN])
  })

  it('a pause alone stays a pause through the leader\'s return', async () => {
    const w = world()
    await w.call(KEPT_SID, 'trigger_pause', { id: WATCH })
    await w.leaderReturns()
    expect(w.replayed).toEqual([['trigger_pause', { id: WATCH }, KEPT_SID, 'devbox']])
    expect(w.leader.get(WATCH)).toMatchObject({ enabled: false })
    expect(w.armedIds()).toEqual([OPEN])
  })

  it('changes it: the new interval runs here at once with its target, prompt and fire budget kept, and the leader makes the same change', async () => {
    const w = world()
    const r = done(await w.call(KEPT_SID, 'trigger_update', { id: WATCH, every: '10m' }))
    expect(r).toMatchObject({ status: 200, body: { id: WATCH, state: 'armed', changed: true, queued: true, offline: true } })
    expect(w.armedIds()).toEqual([WATCH, OPEN])
    expect(w.table.armed.find((d) => d.id === WATCH)).toMatchObject({
      everyMs: 600_000, check: { run: 'bash k.sh', cwd: '/work', timeoutSeconds: 30 }, limits: { maxFiresPerDay: 12 }, deliver: { home: JHOME, taskId: KEPT_TASK, prompt: 'private words' },
    })
    // Only the field changed is kept for the leader.
    expect(w.records().map((x) => [x.op, x.args, x.callerSid])).toEqual([['trigger_update', { id: WATCH, every: 600_000 }, KEPT_SID]])

    await w.leaderReturns()
    expect(w.replayed).toEqual([['trigger_update', { id: WATCH, every: 600_000 }, KEPT_SID, 'devbox']])
    expect(w.leader.get(WATCH)).toMatchObject({ enabled: true, everyMs: 600_000, cap: 12 })
    expect(w.records()).toEqual([])
    expect(w.table.armed.find((d) => d.id === WATCH)).toMatchObject({ everyMs: 600_000, limits: { maxFiresPerDay: 12 } })
  })

  it('tests it: the check runs once on this host against that trigger, and nothing is written for the leader', async () => {
    const w = world()
    expect(done(await w.call(KEPT_SID, 'trigger_test', { id: WATCH, run: 'bash k.sh' }))).toMatchObject({ status: 200, body: { offline: true, result: { wouldFire: false } } })
    expect(w.tests).toEqual([{ actor: { kind: 'session', sid: KEPT_SID }, args: { run: 'bash k.sh', id: WATCH } }])
    expect(w.records()).toEqual([])
    expect(w.armedIds()).toEqual([WATCH, OPEN])
  })

  it('a session that is not that task\'s is refused each of them, final, with words that say so; nothing stops, nothing is written', async () => {
    const w = world()
    const calls: Array<[string, Record<string, unknown>]> = [
      ['trigger_pause', { id: WATCH }], ['trigger_resume', { id: WATCH }], ['trigger_delete', { id: WATCH }],
      ['trigger_update', { id: WATCH, every: '10m' }], ['trigger_test', { id: WATCH, run: 'bash k.sh' }],
    ]
    for (const sid of [SID_A, OTHER_KEPT_SID]) {
      for (const [name, args] of calls) {
        const r = await w.call(sid, name, args) as { refused?: Record<string, unknown> }
        expect(r.refused, `${sid} ${name}`).toMatchObject({ errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } })
        expect(String(r.refused!.error), `${sid} ${name}`).toBe('that trigger is not this session\'s own: it belongs to a task kept local on your Mac, so this host does not show or change it. Nothing was done or saved; run it again once your Mac is back.')
      }
    }
    expect(w.records()).toEqual([])
    expect(w.tests).toEqual([])
    expect(w.armedIds()).toEqual([WATCH, OPEN])
    // A trigger of a task this host holds goes as before, whoever names it.
    expect(done(await w.call(KEPT_SID, 'trigger_pause', { id: OPEN }))).toMatchObject({ status: 200, body: { id: OPEN, state: 'paused', changed: true } })
    expect(done(await w.call(SID_A, 'trigger_resume', { id: OPEN }))).toMatchObject({ status: 200, body: { id: OPEN, state: 'armed', changed: true } })
    expect(w.armedIds()).toEqual([WATCH, OPEN])
  })
})
