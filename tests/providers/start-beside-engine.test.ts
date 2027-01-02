/**
 * A start made on a host beside a session of another engine the leader started there (offline-host-core.ts
 * taskStarted, one-start-core.ts engineStarted), on the two real cores; on real processes:
 * tests/e2e/keyed-create-cut-engine-e2e.test.ts.
 *   - while that engine's worker is here the task has its session: no start of any call makes a second one;
 *   - its worker gone, or the session taken off the task since, a new start runs as if it had never been;
 *   - the leader's own start of it, asked again, is refused either way.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { createOfflineHost } from '../../src/providers/offline-host-core.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { createLeaderHad } from '../../src/providers/leader-had-core.js'
import { createOneStart } from '../../src/providers/one-start-core.js'
import { writeOpId } from '../../src/lib/op-call-id.js'

const BED = '11111111-1111-5111-8111-111111111111'
const WORKER = 'acp-rake-0001'
const KEY = 'garden:bed-1'
const startOp = (call: string) => writeOpId(call, 'POST', `/v1/tasks/${BED}/start`, 0)

afterEach(() => cleanupJournalDirs())

/** The leader starts bed 1 on another engine here; `came`: its worker came up. */
function world(o: { came?: boolean } = {}) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-20T12:00:00Z') }, { drains: [...JOURNAL_V2_DRAINS, 'plugin-job-actor', 'task-create-keyed', 'one-start'] })
  const had = createLeaderHad()
  const here = new Set<string>()
  const host = createOfflineHost({ ...h.deps, leaderHad: had, startedForTask: () => [] })
  const one = createOneStart({
    walnutOf: (home) => home, startedHere: () => undefined, takes: () => true, ran: () => false, workerHere: (sid) => here.has(sid),
    sleep: () => new Promise(() => {}), log: () => {},
  })
  host.configure(jslice())
  const start = one.leaderStarts(JHOME, BED, WORKER) as { over(up?: 'engine'): void }
  if (o.came !== false) here.add(WORKER)
  start.over(o.came === false ? undefined : 'engine')
  return {
    here, had,
    /** The create asked again of this host, under a call of its own: this journal holds the task now. */
    madeHere: (call: string) => h.journal.append(JHOME, { kind: 'task-create', taskId: BED, fields: { title: 'Water bed 1' }, placement: {}, createKey: KEY } as never, { opId: writeOpId(call, 'POST', '/v1/tasks', 0) } as never),
    copy: (sessions: Array<Record<string, unknown>>) => host.configure({ ...jslice(), asOf: Date.parse('2026-12-20T13:00:00Z'), sessions: [...jslice().sessions, ...sessions] } as never),
    ask: (call: string) => host.taskStarted(JHOME, BED, startOp(call), 'Water bed 1', { placed: true, engine: one.engineStarted(JHOME, BED) }),
  }
}
const REFUSED = { ok: false, error: { code: 'start_unconfirmed', message: expect.stringContaining('on another engine'), detail: { taskId: BED } } }

describe('a start beside a session of another engine the leader started here', () => {
  it('the create cut before its copy came: neither the create asked again nor a new start of the task makes a second session', () => {
    const w = world()
    w.had.sent(1, 'tools.call', { name: 'task_create', callId: 'oc-first000001', args: { title: 'Water bed 1', idempotency_key: KEY } })
    w.madeHere('oc-again000001')
    expect(w.ask('oc-again000001')).toMatchObject(REFUSED)
    expect(w.ask('oc-other000001')).toMatchObject(REFUSED)
  })

  it('a task of the leader\'s own whose start it could not confirm: a new start makes no second session, whatever copy came since', () => {
    const w = world()
    expect(w.ask('oc-other000001')).toMatchObject(REFUSED)
    // The copy made since names no session of it either: the leader never heard that it came up.
    w.copy([])
    expect(w.ask('oc-other000001')).toMatchObject(REFUSED)
    w.copy([{ sid: 'sid-rake', runtimeId: WORKER, taskId: BED, acp: true }])
    expect(w.ask('oc-other000001')).toMatchObject(REFUSED)
  })

  it('one that never came up, or has ended, stands in no new start\'s way', () => {
    expect(world({ came: false }).ask('oc-other000001')).toBeNull()
    const w = world()
    w.here.delete(WORKER)
    expect(w.ask('oc-other000001')).toBeNull()
    // The leader's own start of it asked again is that one: still told, as before.
    w.had.sent(1, 'tools.call', { name: 'task_start', callId: 'oc-first000001' })
    expect(w.ask('oc-first000001')).toMatchObject(REFUSED)
  })

  it('a second session asked for on purpose starts: the leader took the first one off the task, its worker at rest here', () => {
    const w = world()
    w.copy([{ sid: 'sid-rake', runtimeId: WORKER, acp: true }])
    expect(w.ask('oc-other000001')).toBeNull()
  })
})
