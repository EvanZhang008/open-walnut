/**
 * A person may put an older version back while a host holds the session of a start the companion gave it.
 * The older primary knows `session` records and not this one: its task is none the host made, so it would
 * refuse the record and END the session. So the host's journal (offline-journal-core.ts lineKindOf) writes such a
 * record, and what that session did, as kinds of their own (`given:session`), and hands them only to a
 * primary that says `start-given` beside its kinds.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { JHOME, SID_A, SID_B, TASK_A, cleanupJournalDirs, journalHost, journalLines, journalStore, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { APPLIED_V2_KINDS } from '../../src/core/offline-merge/apply-v2.js'

const JOB = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
const ALL = [...APPLIED_V2_KINDS, 'plugin-job-actor', 'task-start', 'device-actor', 'task-create-keyed']
const OLDER = ALL.filter((k) => k !== 'start-given')

afterEach(() => cleanupJournalDirs())

describe('the session of a start the companion gave this host', () => {
  it('is withheld from a primary that does not take it, with all it did; one that does gets everything, in order', () => {
    const dir = journalTmpDir()
    const clock = { now: Date.parse('2026-12-31T12:00:00Z') }
    const { host, drains } = journalHost(dir, clock, { drains: ALL.slice() })
    host.configure(jslice())
    const op = (name: string, args: Record<string, unknown>, actor: Record<string, unknown> = JOB) => {
      const r = host.handleFollower(JHOME, { op: name, args, actor, base: {} }) as { ok: boolean; result: { seq: number } }
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true })
      return r.result.seq
    }
    const before = op('task_update', { id: TASK_A, title: 'Before' })
    const saved = host.noteSession(JHOME, { kind: 'session', sid: SID_B, taskId: 'mtaskbed-0001', host: 'devbox', cwd: '/srv/garden', run: 'task', primaryTask: true, given: true, startedAt: 1 } as never, undefined, JOB) as { ok: boolean; result: { seq: number } }
    expect(saved).toMatchObject({ ok: true })
    const run = saved.result.seq
    const byIt = op('task_update', { id: TASK_A, summary: 'from the new session' }, { kind: 'session', sid: SID_B })
    const child = op('task_create', { id: 'mjschild-000001', title: 'A part of it', not_local: true }, { kind: 'session', sid: SID_B })
    const after = op('task_update', { id: TASK_A, title: 'After' }, { kind: 'session', sid: SID_A })

    const onDisk = Object.fromEntries(journalLines(dir).map((l) => JSON.parse(l) as { seq?: number; kind?: string }).filter((l) => l.kind).map((l) => [l.seq, l.kind]))
    expect(onDisk).toEqual({ [before]: 'task-fields', [run]: 'given:session', [byIt]: 'given:task-fields', [child]: 'given:task-create', [after]: 'task-fields' })
    const taken = (kinds: string[]) => host.drain(JHOME, kinds).records.map((r) => r.seq)
    expect(taken(OLDER)).toEqual([before, after])
    // Not one that older primary waits for: once it took the rest, calls go to it again.
    drains.kinds = OLDER.slice()
    host.ack(JHOME, { seqs: [before, after] })
    expect(host.pendingHandover(JHOME)).toBe(false)
    // The newer one put back reads the same file: all of it, as plain records that say what they are.
    const again = journalStore(dir, clock).drain(JHOME, { kinds: ALL }).records
    expect(again.map((r) => r.seq)).toEqual([run, byIt, child])
    expect(again[0]).toMatchObject({ kind: 'session', sid: SID_B, primaryTask: true, given: true })
    expect(again.some((r) => 'lineKind' in r)).toBe(false)
  })
})
