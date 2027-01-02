/**
 * A person may put an older version back while a host holds what it wrote away. The older one takes the kind
 * `task-create` and knows neither `private` nor `createdByKey`: it would make a plain task of a private one.
 * The host's journal (offline-journal-core.ts lineKindOf) writes such a create, and all that names its task or
 * a session of it, as kinds of their own (`keyed:task-create`), so an older process manager keeps them too,
 * and hands them only to a primary that says `task-create-keyed` beside its kinds; the rest goes. Against the
 * published release itself: scripts/release-rehearsal/keyed-create-downgrade.mjs.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { JHOME, SID_A, SID_B, TASK_A, cleanupJournalDirs, journalHost, journalLines, journalStore, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { APPLIED_V2_KINDS } from '../../src/core/offline-merge/apply-v2.js'
import { createdByKey, taskIdForKey } from '../../src/core/task-create-key.js'

const JOB = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
const KEY = 'garden:bed-1'
const BED = taskIdForKey(KEY)
const MARK = createdByKey(KEY, { title: 'Water bed 1' }, { title: 'Water bed 1' })
const DRAINS = [...APPLIED_V2_KINDS, 'plugin-job-actor', 'task-start', 'device-actor', 'task-create-keyed']
const OLDER = [...APPLIED_V2_KINDS]

afterEach(() => cleanupJournalDirs())

function rig() {
  const dir = journalTmpDir()
  const clock = { now: Date.parse('2026-12-31T12:00:00Z') }
  const { host, journal, drains } = journalHost(dir, clock, { drains: DRAINS.slice() })
  host.configure(jslice())
  const op = (name: string, args: Record<string, unknown>, actor: Record<string, unknown> = JOB) => {
    const r = host.handleFollower(JHOME, { op: name, args, actor, base: {} })
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true })
    return (r as { result: { seq: number } }).result.seq
  }
  const taken = (kinds: string[]) => host.drain(JHOME, kinds).records.map((r) => r.seq)
  /** The kind of every record in the file, by seq. */
  const onDisk = () => Object.fromEntries(journalLines(dir).map((l) => JSON.parse(l) as { seq?: number; kind?: string }).filter((l) => l.kind).map((l) => [l.seq, l.kind]))
  return { host, journal, drains, op, taken, onDisk, dir, clock }
}

describe('a primary that does not know a private or keyed create', () => {
  it('is handed neither it nor what follows from it, and everything else; one that knows them gets all, in order', () => {
    const r = rig()
    const before = r.op('task_update', { id: TASK_A, title: 'Before' })
    const bed = r.op('task_create', { id: BED, title: 'Water bed 1', project: 'Garden beds', private: true, created_by_key: MARK, create_key: KEY })
    const priv = r.op('task_create', { id: 'mjsprivate-0001', title: 'Water bed 2', private: true })
    const plain = r.op('task_create', { id: 'mjsplain-000001', title: 'Water bed 3', not_local: true })
    const session = r.host.noteSession(JHOME, { kind: 'session', sid: SID_B, taskId: BED, host: 'devbox', cwd: '/srv/garden', run: 'task', startedAt: 1 } as never, undefined, JOB)
    expect(session).toMatchObject({ ok: true })
    const run = (session as { result: { seq: number } }).result.seq
    const fields = r.op('task_update', { id: BED, title: 'Water bed 1 twice' })
    const byIt = r.op('task_update', { id: TASK_A, summary: 'from the new session' }, { kind: 'session', sid: SID_B })
    const child = r.op('task_create', { id: 'mjschild-000001', title: 'A part of it', parent_task_id: BED })
    const ofChild = r.op('task_update', { id: 'mjschild-000001', title: 'A part of it, more' })
    const after = r.op('task_update', { id: TASK_A, title: 'After' }, { kind: 'session', sid: SID_A })
    // The file itself says so: no kind of theirs is one an older process manager hands out or acks.
    const kinds = { [bed]: 'keyed:task-create', [priv]: 'keyed:task-create', [run]: 'keyed:session', [fields]: 'keyed:task-fields', [byIt]: 'keyed:task-fields', [child]: 'keyed:task-create', [ofChild]: 'keyed:task-fields' }
    expect(r.onDisk()).toEqual({ [before]: 'task-fields', ...kinds, [plain]: 'task-create', [after]: 'task-fields' })
    expect(r.taken(OLDER)).toEqual([before, plain, after])
    // It is not one the older primary has to wait for either: the host's calls go to it again once the rest is taken.
    r.drains.kinds = OLDER.concat('plugin-job-actor')
    r.host.ack(JHOME, { seqs: [before, plain, after] })
    expect(r.host.hasRecords(JHOME)).toBe(false)
    expect(r.taken(OLDER)).toEqual([])
    // A server that names no kinds at all is given none either, and a rewrite of the file keeps them as they are.
    expect(r.host.drain(JHOME, null as never).records).toEqual([])
    expect(r.journal.compact(JHOME)).toBe(true)
    expect(r.onDisk()).toEqual(kinds)
    // Updated again: all that waited, the marks and the key with it.
    r.drains.kinds = DRAINS.slice()
    expect(r.host.hasRecords(JHOME)).toBe(true)
    expect(r.taken([...OLDER, 'task-create-keyed'])).toEqual([bed, priv, run, fields, byIt, child, ofChild])
    // Read again from the file by another process, too, and handed out as the plain kinds they are.
    const again = journalStore(r.dir, r.clock).drain(JHOME, { kinds: [...OLDER, 'task-create-keyed'] }).records
    expect(again.map((x) => x.kind)).toEqual(['task-create', 'task-create', 'session', 'task-fields', 'task-fields', 'task-create', 'task-fields'])
    expect(again.some((x) => 'keyed' in x)).toBe(false)
    expect(again[0]).toMatchObject({ kind: 'task-create', taskId: BED, private: true, localOnly: true, createdByKey: MARK, createKey: KEY })
  })

  it('a plain task that names a held one in any field waits with it, and so does what then changes the same again', () => {
    const r = rig()
    const bed = r.op('task_create', { id: BED, title: 'Water bed 1', private: true, created_by_key: MARK, create_key: KEY })
    const held = {
      'moved under it': r.op('task_update', { id: TASK_A, parent_task_id: BED }),
      'waits for it': r.op('task_update', { id: 'mjsplain-000001', depends_on: ['mjsplain-000002', BED] }),
      'placed after it': r.op('task_move', { id: 'mjsplain-000002', anchor: { after: BED } }),
      'made next to it': r.op('task_create', { id: 'mjsplain-000003', title: 'Rake', order: { before: BED } }),
    }
    for (const [how, seq] of Object.entries(held)) expect(r.onDisk()[seq], how).toMatch(/^keyed:/)
    // What changes the same again would else be applied before it, and lose to it after the update.
    const back = r.op('task_update', { id: TASK_A, parent_task_id: '' }, { kind: 'session', sid: SID_A })
    const placed = r.op('task_move', { id: 'mjsplain-000002', anchor: null })
    expect(r.onDisk()).toMatchObject({ [back]: 'keyed:task-fields', [placed]: 'keyed:task-move' })
    // Anything else of those tasks goes: only the change that names it waits.
    const title = r.op('task_update', { id: 'mjsplain-000004', title: 'Rake the path', summary: `after ${BED}` })
    const other = r.op('task_update', { id: 'mjsplain-000002', title: 'Weed' })
    expect(r.taken(OLDER)).toEqual([title, other])
    r.host.ack(JHOME, { seqs: [title, other] })
    expect(r.taken([...OLDER, 'task-create-keyed'])).toEqual([bed, ...Object.values(held), back, placed])
  })
})
