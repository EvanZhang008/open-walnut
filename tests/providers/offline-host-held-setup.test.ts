/**
 * Set-up calls held for the leader while it is away (offline-host-core.ts holdWrite, MAC_DRAINS
 * `held-setup`): a `usage_watch` write, and a `trigger_create` this host's own server refused as
 * kept local. 2026-12-08: both came back needs_leader while the Mac slept and had to be run again.
 *
 *   - every usage_watch action is judged: a write (set, exempt, drop, ship) is held, a read never
 *     (a new action of the op fails here until it is put on one side)
 *   - a trigger_create is held only when the gateway names the refusal kept local, and is not
 *     armed on this host meanwhile
 *   - a leader that does not drain `held-setup` (an older one) is handed none: today's refusal
 *   - a retry of the same call (its call id) answers the first record, never a second
 */
import { describe, it, expect, afterEach } from 'vitest'
import { z } from 'zod'
import { JHOME, SID_A, TASK_A, journalTmpDir, cleanupJournalDirs, journalHost, jslice } from '../helpers/offline-journal-harness.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { getOp } from '../../src/ops/index.js'

const T0 = Date.parse('2026-12-08T02:22:51Z')
const OLDER = [...JOURNAL_V2_DRAINS, 'held-op']
/** The usage_watch actions that write (held), and those that read (answered as before). */
const WRITES = ['set', 'exempt', 'drop', 'ship']
const READS = ['get', 'list', 'report', 'errors', 'help', 'probe']
const watch = (action: string, callId?: string, more: Record<string, unknown> = {}) =>
  ({ name: 'usage_watch', args: { action, ...more }, ...(callId ? { callId } : {}) })
const trigger = (callId?: string) => ({
  name: 'trigger_create', args: { run: 'test -f /tmp/marina-ready', prompt: 'marina is ready', description: 'wait for marina', every: '5m' }, ...(callId ? { callId } : {}),
})

function host(drains: string[] = [...MAC_DRAINS]) {
  const h = journalHost(journalTmpDir(), { now: T0 }, { drains })
  h.host.configure(jslice())
  return h
}
const ops = (h: ReturnType<typeof host>) => h.journal.records(JHOME).filter((r) => r.kind === 'op') as unknown as Array<Record<string, unknown>>

afterEach(() => cleanupJournalDirs())

describe('offline host: set-up calls held for the leader', () => {
  it('names every usage_watch action as a write or a read', () => {
    const action = (getOp('usage_watch')!.input as Record<string, z.ZodTypeAny>).action as z.ZodEnum
    expect([...action.options].sort()).toEqual([...WRITES, ...READS].sort())
  })

  it('a usage_watch write is held under its call id and says nothing is to be redone; a read is never held', () => {
    const h = host()
    for (const [i, action] of WRITES.entries()) {
      const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', watch(action, `oc-watch${i}aaa_000${i}`))
      expect(r, action).toMatchObject({ ok: true, result: { queued: true, offline: true, held: true, op: 'usage_watch' } })
      const res = (r as { result: Record<string, unknown> }).result
      expect(res.messageId, action).toBeUndefined()
      expect(String(res.outcome)).toMatch(/Nothing to redo/)
      expect(String(res.outcome)).toMatch(/runs it once/)
      expect(String(res.outcome)).toMatch(/tells this session if it refuses it/)
      expect(String(res.outcome)).toContain('Do NOT resend')
    }
    for (const action of READS) expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', watch(action, 'oc-readwatch_0001')), action).toBeNull()
    expect(ops(h).map((r) => [r.op, (r.args as Record<string, unknown>).action, r.callerSid, r.callId])).toEqual(
      WRITES.map((a, i) => ['usage_watch', a, SID_A, `oc-watch${i}aaa_000${i}`]),
    )
    // The caller's own task, pinned now, for a write about a task (a drop names its watch).
    const exempt = ops(h).find((r) => (r.args as Record<string, unknown>).action === 'exempt')!
    expect((exempt.args as Record<string, unknown>).task).toBe(TASK_A)
    const drop = ops(h).find((r) => (r.args as Record<string, unknown>).action === 'drop')!
    expect((drop.args as Record<string, unknown>).task).toBeUndefined()
  })

  it('a trigger_create is held only as a kept-local refusal, and is not armed here meanwhile', () => {
    const h = host()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', trigger('oc-trigger1_0001'))).toBeNull()
    const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', trigger('oc-trigger1_0001'), undefined, { keptLocal: true })
    expect(r).toMatchObject({ ok: true, result: { queued: true, held: true, op: 'trigger_create' } })
    const res = (r as { result: Record<string, unknown> }).result
    expect(String(res.outcome)).toMatch(/not armed on this host/)
    expect(String(res.outcome)).toMatch(/arms it when it is back/)
    expect(ops(h)).toHaveLength(1)
    expect(ops(h)[0]).toMatchObject({ op: 'trigger_create', callerSid: SID_A, callId: 'oc-trigger1_0001', opId: 'held-trigger1-0001' })
    expect((ops(h)[0]!.args as Record<string, unknown>).id).toBeUndefined()
    expect(h.host.triggerHolds().size).toBe(0)
  })

  it('a held trigger_create keeps no id of the caller\'s and no park, and its session as the caller gave it; its words fit any kept task', () => {
    const h = host()
    const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', {
      name: 'trigger_create', args: { ...trigger().args, id: 'caller-given-id', session: 'this', wait: true, wait_until: '2h' }, callId: 'oc-trigpark_0001',
    }, undefined, { keptLocal: true })
    const res = (r as { ok: true; result: Record<string, unknown> }).result
    expect(r).toMatchObject({ ok: true, result: { held: true, op: 'trigger_create' } })
    const args = ops(h)[0]!.args as Record<string, unknown>
    // "this" stays: the leader resolves the caller's task, host and cwd from its session record, as
    // online (round 2 review: a task id as session gives the route no host, and its check-host policy
    // refuses a host's session a check on the Mac: tests/e2e/held-trigger-replay-e2e.test.ts).
    expect(args).toMatchObject({ session: 'this', run: 'test -f /tmp/marina-ready' })
    for (const k of ['id', 'wait', 'wait_until']) expect(args[k], k).toBeUndefined()
    // A park applied when the Mac is back, hours later, would park a task that is working: said, not done.
    expect(String(res.outcome)).toContain('wait was not applied: the task is not parked')
    // The kept task may be another than the caller's own (its call named one): words for both.
    expect(String(res.outcome)).toContain('the task this trigger is for is kept local on your Mac')
    expect(String(res.outcome)).not.toContain('this session\'s task')
    // A session named by the call is kept as named, and one named by none stays unnamed; with no park asked, nothing is said of one.
    const named = h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'trigger_create', args: { ...trigger().args, session: 'mkeptaa-0001' }, callId: 'oc-trignamd_0001' }, undefined, { keptLocal: true })
    expect((ops(h)[1]!.args as Record<string, unknown>).session).toBe('mkeptaa-0001')
    expect(String((named as { result: Record<string, unknown> }).result.outcome)).not.toContain('wait was not applied')
    h.host.holdWrite(JHOME, SID_A, 'tools.call', trigger('oc-trignone_0001'), undefined, { keptLocal: true })
    expect((ops(h)[2]!.args as Record<string, unknown>).session).toBeUndefined()
  })

  it('a call held only as a set-up call (setUpOnly: nobody leads, or kept local) is never a message or a memory write', () => {
    const h = host()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'hi' } }, undefined, { setUpOnly: true })).toBeNull()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'agent_memory_write', args: { mode: 'replace', content: '# x' } }, undefined, { setUpOnly: true, keptLocal: true })).toBeNull()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', watch('exempt', 'oc-setuponl_0001'), undefined, { setUpOnly: true })).toMatchObject({ ok: true })
    expect(ops(h).map((r) => r.op)).toEqual(['usage_watch'])
  })

  it('a retry of the same call answers the first record (duplicate), never a second one', () => {
    const h = host()
    const first = h.host.holdWrite(JHOME, SID_A, 'tools.call', watch('exempt', 'oc-sameid12_3456', { kind: 'docs', reason: 'a docs-only change, nothing to watch' }))
    const again = h.host.holdWrite(JHOME, SID_A, 'tools.call', watch('exempt', 'oc-sameid12_3456', { kind: 'docs', reason: 'a docs-only change, nothing to watch' }))
    expect(first).toMatchObject({ ok: true, result: { held: true } })
    expect(again).toMatchObject({ ok: true, result: { held: true, duplicate: true, seq: (first as { result: { seq: number } }).result.seq } })
    const t1 = h.host.holdWrite(JHOME, SID_A, 'tools.call', trigger('oc-trigsame_0001'), undefined, { keptLocal: true })
    const t2 = h.host.holdWrite(JHOME, SID_A, 'tools.call', trigger('oc-trigsame_0001'), undefined, { keptLocal: true })
    expect(t2).toMatchObject({ ok: true, result: { duplicate: true, seq: (t1 as { result: { seq: number } }).result.seq } })
    expect(ops(h)).toHaveLength(2)
  })

  it('a leader that does not drain held-setup gets none: today\'s refusal stands, a message is still held', () => {
    const h = host(OLDER)
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', watch('exempt', 'oc-olderm12_0001'))).toBeNull()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', trigger('oc-olderm12_0002'), undefined, { keptLocal: true })).toBeNull()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'hi' } })).toMatchObject({ ok: true })
    expect(ops(h).map((r) => r.op)).toEqual(['task_send'])
  })

  it('a caller outside the copy, or arguments in a file, are never held', () => {
    const h = host()
    expect(h.host.holdWrite(JHOME, 'ffffffff-9999-4999-8999-999999999999', 'tools.call', watch('exempt'))).toBeNull()
    expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', { name: 'usage_watch', argsFile: '/tmp/args.json' })).toBeNull()
    expect(ops(h)).toEqual([])
  })
})
