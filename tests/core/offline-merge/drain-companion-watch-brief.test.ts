/**
 * The Mac's side of a watch or a Brief the cloud companion set while the Mac was away
 * (src/core/offline-merge/companion-task-fields.ts), on the real task store of a temp home:
 *   - the Mac names the word in its drain of the companion's journal, and to no host;
 *   - a `task-fields` record with the watch or the Brief lands once, at its own time, and a second
 *     drain of it changes nothing;
 *   - a change the Mac made to the field after the companion's write wins; one made before it
 *     (a stale base) loses to it; the Mac's own clock note on a watch (`polled_at`) is no change;
 *   - the same record from a host's journal is refused whole (a host never writes these fields);
 *   - the online routes' refusals: a complete task takes neither, a Brief is Main's or a lead's;
 *   - the companion's live op (task-queue.ts, applyCompanionFields) and its journal record with the
 *     same op id land once between them.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-companion-watch-brief'))
vi.mock('../../../src/core/sessions/session-send-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/session-send-core.js')>()),
  deliverToSession: vi.fn(async () => ({ delivery: 'queued' })),
}))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { closeDb } from '../../../src/core/task-db.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { applyCompanionFields, closeCompanionDrains, _setCompanionClockForTesting } from '../../../src/core/offline-merge/companion-op.js'
import { COMPANION_FIELDS_KIND } from '../../../src/core/offline-merge/companion-task-fields.js'
import type { TaskOp } from '../../../src/core/task-outbox.js'

let seqN = 900
let opN = 0
const op = (): string => `op-cwb-${(++opN).toString(16).padStart(12, '0')}`

/** A fake journal for one source (`companion`, or a host): keeps every record until it is acked; notes each drain's kinds. */
function journal(hostKey: string, records: Array<Record<string, unknown>>) {
  const pending = [...records]
  const kinds: unknown[] = []
  return {
    pending, kinds,
    conn: {
      hostKey, journalV2: true,
      send: async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'offline.ack') {
          for (const s of (p?.seqs as number[]) ?? []) {
            const i = pending.findIndex((r) => r.seq === s)
            if (i !== -1) pending.splice(i, 1)
          }
          return { ok: true }
        }
        if (cmd === 'offline.drain') { kinds.push(p?.kinds); return { ok: true, records: pending.slice(), now: Date.now() } }
        return { ok: true }
      },
    },
  }
}

async function drain(j: ReturnType<typeof journal>): Promise<void> {
  for (let i = 0; i < 6 && j.pending.length; i++) {
    await runOfflineHandover(j.conn as never).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** A companion record of one field (the companion's records carry no actor). */
const rec = (taskId: string, field: string, base: unknown, value: unknown, at = Date.now(), opId = op()) => ({
  v: 2, seq: ++seqN, at, kind: 'task-fields', opId, rev: 1, op: 'task_update', taskId, fields: { [field]: { base, value, at } },
})

const watch = (by: string, everyMs = 3_600_000, setAt = new Date().toISOString()) => ({ by, by_name: 'The lead', every_ms: everyMs, set_at: setAt })
const brief = (text: string) => ({ text, at: new Date().toISOString(), added: [], lang: 'en' as const })

async function pair(): Promise<{ lead: string; worker: string }> {
  const lead = (await addTask({ title: 'Docs lead', project: 'Acme' } as never)).task.id
  await updateTaskRaw(lead, { org_role: 'lead' } as never)
  const worker = (await addTask({ title: 'Write the setup guide', project: 'Acme', parent_task_id: lead } as never)).task.id
  return { lead, worker }
}
/** Until the clock reads later than `t`: a write after it is stamped after it (waits on the clock's state, not a fixed time). */
const clockPast = (t: number) => vi.waitFor(() => expect(Date.now()).toBeGreaterThan(t), { interval: 1 })

beforeEach(() => { _resetOfflineHandoverForTesting(); _resetHostClocksForTesting(); _setHandoverBackoffForTesting([1, 1]) })
afterAll(async () => { _setHandoverBackoffForTesting(null); await closeCompanionDrains(); closeDb() })

describe('the Mac merges a watch and a Brief the companion set while it was away', () => {
  it('names the word in its drain of the companion\'s journal only', async () => {
    const c = journal('companion', [])
    const h = journal('marina', [])
    await runOfflineHandover(c.conn as never)
    await runOfflineHandover(h.conn as never)
    expect(c.kinds[0]).toContain(COMPANION_FIELDS_KIND)
    expect(c.kinds[0]).toContain('task-fields')
    expect(h.kinds[0]).not.toContain(COMPANION_FIELDS_KIND)
  })

  it('a watch lands once, at its own time; a second drain of the same record changes nothing', async () => {
    const { lead, worker } = await pair()
    const at = Date.now() - 60_000
    const w = watch(lead)
    const r = rec(worker, 'watch', null, w, at)
    const c = journal('companion', [r])
    await drain(c)
    expect(c.pending).toHaveLength(0)
    const t = await getTask(worker)
    expect(t.watch).toEqual(w)
    expect(Date.parse(t.field_at!.watch!)).toBe(at)
    const before = JSON.stringify(await getTask(worker))
    await drain(journal('companion', [r]))
    expect(JSON.stringify(await getTask(worker))).toBe(before)
  })

  it('a watch the Mac set after the companion\'s write wins; one it set before (a stale base) loses', async () => {
    const { lead, worker } = await pair()
    const companionAt = Date.now() - 60_000
    const macWatch = watch(lead, 7_200_000)
    await updateTaskRaw(worker, { watch: macWatch })
    await drain(journal('companion', [rec(worker, 'watch', null, watch(lead), companionAt)]))
    expect((await getTask(worker)).watch).toEqual(macWatch)

    const second = await pair()
    await updateTaskRaw(second.worker, { watch: watch(second.lead, 7_200_000) })
    await clockPast(Date.parse((await getTask(second.worker)).field_at!.watch!))
    const newer = watch(second.lead, 1_800_000)
    await drain(journal('companion', [rec(second.worker, 'watch', null, newer, Date.now())]))
    expect((await getTask(second.worker)).watch).toEqual(newer)
  })

  it('the Mac\'s own clock note on a watch is no change of it: the companion\'s newer watch still lands', async () => {
    const { lead, worker } = await pair()
    const old = watch(lead, 3_600_000, '2026-12-19T08:00:00.000Z')
    await updateTaskRaw(worker, { watch: old })
    const stamped = (await getTask(worker)).field_at!.watch
    const companionAt = Date.now()
    await clockPast(companionAt)
    // The Mac's watch pass (sessions/task-watch.ts) notes when it last looked, after the companion's write.
    await updateTaskRaw(worker, (cur) => ({ watch: { ...cur.watch!, polled_at: new Date().toISOString() } }))
    expect((await getTask(worker)).field_at!.watch).toBe(stamped)
    const next = watch(lead, 1_800_000)
    await drain(journal('companion', [rec(worker, 'watch', old, next, companionAt)]))
    expect((await getTask(worker)).watch).toEqual(next)
  })

  it('a Brief lands on a lead once; on a task that is not Main or a lead it is refused whole', async () => {
    const { lead, worker } = await pair()
    const b = brief('## Needs you\nNone\n## Working\n- the setup guide\n## Next\nNone')
    const c = journal('companion', [rec(lead, 'brief', null, b), rec(worker, 'brief', null, brief('## Needs you\nNone'))])
    await drain(c)
    expect(c.pending).toHaveLength(0)
    expect((await getTask(lead)).brief).toEqual(b)
    expect((await getTask(worker)).brief).toBeUndefined()
  })

  it('a complete task takes neither: refused, nothing written', async () => {
    const { lead, worker } = await pair()
    await updateTaskRaw(worker, { phase: 'COMPLETE', status: 'done' } as never)
    await updateTaskRaw(lead, { phase: 'COMPLETE', status: 'done' } as never)
    const c = journal('companion', [rec(worker, 'watch', null, watch(lead)), rec(lead, 'brief', null, brief('## Done\nAll of it'))])
    await drain(c)
    expect(c.pending).toHaveLength(0)
    expect((await getTask(worker)).watch ?? null).toBeNull()
    expect((await getTask(lead)).brief).toBeUndefined()
  })

  it('a watch without its stored shape (no watcher, or the task itself) is refused', async () => {
    const { worker } = await pair()
    await drain(journal('companion', [rec(worker, 'watch', null, { every_ms: 60_000, set_at: new Date().toISOString() }), rec(worker, 'watch', null, watch(worker))]))
    expect((await getTask(worker)).watch ?? null).toBeNull()
  })

  it('the same record from a host\'s journal is refused whole: a host never writes these fields', async () => {
    const { lead, worker } = await pair()
    const h = journal('marina', [{ ...rec(worker, 'watch', null, watch(lead)), actor: { kind: 'session', sid: 'dddddddd-4444-4444-8444-444444444444' } }])
    await drain(h)
    expect(h.pending).toHaveLength(0)
    expect((await getTask(worker)).watch ?? null).toBeNull()
  })

  it('the companion\'s live op and its journal record with the same op id land once between them', async () => {
    _setCompanionClockForTesting(0)
    const { lead, worker } = await pair()
    const opId = op()
    const w = watch(lead)
    const at = Date.now() - 1_000
    const live: Extract<TaskOp, { type: 'update' }> = { opId, type: 'update', at: new Date(at).toISOString(), task: { id: worker } as never, fields: { watch: { base: null, value: w, at } } }
    expect(await applyCompanionFields(live, live.fields!)).toMatchObject({ applied: true, reason: 'updated' })
    expect((await getTask(worker)).watch).toEqual(w)
    // The Mac moved on meanwhile; the late journal copy of that op must not set the watch back.
    const mac = watch(lead, 7_200_000)
    await updateTaskRaw(worker, { watch: mac })
    await drain(journal('companion', [rec(worker, 'watch', null, w, at, opId)]))
    expect((await getTask(worker)).watch).toEqual(mac)
    _setCompanionClockForTesting(null)
  })
})
