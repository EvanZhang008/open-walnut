/**
 * A test run's write is never held on its host for the Mac (core/test-run.ts): the record has no label, so
 * the Mac's replay would make an ordinary, unlabeled record in the production Walnut.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-offline-host-test-run-hold'))

import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { listOps } from '../../src/ops/index.js'
import { linkWrite } from '../../src/replica/ws-writes.js'
import { withTestRun } from '../../src/core/test-run.js'
import { ANY_SAMPLES, ASK_SAMPLES, heldPayload } from '../helpers/held-samples.js'
import { JHOME, SID_A, TASK_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

describe("a test run's write on a host whose Mac is away", () => {
  it.each(Object.entries({ ...ANY_SAMPLES, ...ASK_SAMPLES, task_complete: { id: TASK_A } }))('%s is held for a session, and not for a test run', (name, args) => {
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-28T19:00:00Z') }, { drains: [...MAC_DRAINS] })
    h.host.configure(jslice())
    const hold = (extra: Record<string, unknown>) => h.host.holdWrite(JHOME, SID_A, 'tools.call', { ...heldPayload(name, args, 'oc-testrunhold_0001'), ...extra })
    expect(hold({ testRun: 'production:gulls' })).toBeNull()
    expect(h.host.holdOwnClose(JHOME, SID_A, 'tools.call', { ...heldPayload(name, args, 'oc-testrunhold_0001'), testRun: 'gulls' })).toBeNull()
    expect(h.journal.records(JHOME)).toEqual([])
    expect(hold({})).toMatchObject({ ok: true, result: { held: true } })
  })
  it('no op that writes is answered or journaled here for a test run, whichever op it is', async () => {
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-28T19:00:00Z') }, { drains: [...MAC_DRAINS] })
    h.host.configure(jslice())
    const writes = listOps().filter((o) => !o.tags.readonly).map((o) => o.name)
    expect(writes.length).toBeGreaterThan(50)
    const taken: string[] = []
    for (const name of writes) {
      const payload = { name, args: { id: TASK_A, title: 'Gulls', text: 'Gulls', content: 'Gulls' }, testRun: 'production:gulls' }
      if (!h.host.testRunWrite(payload, JHOME)) taken.push(name)
      const r = await h.host.handle(JHOME, SID_A, 'tools.call', payload)
      if (r.ok) taken.push(name)
    }
    expect(taken).toEqual([])
    expect(h.journal.records(JHOME)).toEqual([])
    // A value the command never sends is no label, here as on every server (lib/test-run-label.ts).
    expect(h.host.testRunWrite({ name: 'task_create', testRun: '0' }, JHOME)).toBe(false)
  })

  it('a write over /ws of a test run is refused before the link', async () => {
    const sent: string[] = []
    const w = linkWrite({ request: async (cmd) => { sent.push(cmd); return { ok: true } }, linked: () => true, log: () => {} })
    expect(await withTestRun('production:gulls', () => w.submit('task_update', { id: TASK_A }))).toMatchObject({ kind: 'refused', code: 'needs_leader' })
    expect(sent).toEqual([])
    expect(await w.submit('task_update', { id: TASK_A })).toMatchObject({ kind: 'applied' })
  })

  it('the real process manager gives its host every rule the test factory fills in', () => {
    // A default that exists in createOfflineHost alone (such as testRunLabel) lets these tests pass while a real host reads the label another way.
    const core = fs.readFileSync('src/providers/offline-host-core.ts', 'utf8')
    const filled = [...core.slice(core.indexOf('export function createOfflineHost(')).matchAll(/^ {4}(\w+): deps\.\1 \?\?/gm)].map((m) => m[1]!).filter((k) => k !== 'journal')
    expect(filled).toEqual(expect.arrayContaining(['hostActs', 'testRunLabel']))
    const daemon = fs.readFileSync('src/providers/daemon-standalone.ts', 'utf8')
    const from = daemon.indexOf('= createHostJournal({')
    const wiring = daemon.slice(from, daemon.indexOf('\nconst offlineHost = ', from))
    expect(filled.filter((k) => !new RegExp(`^ {4}${k}: `, 'm').test(wiring)), 'pass it in the host block of createHostJournal (daemon-standalone.ts)').toEqual([])
  })

  it('only the listed callers ask the process manager to take a write, and a replayed task makes its project through asItsTestRun', () => {
    // Read from the disk, so a file not yet in git counts too.
    const files = (fs.readdirSync('src', { recursive: true }) as string[]).map((f) => `src/${f}`).filter((f) => f.endsWith('.ts')).sort()
    const code = (f: string): string[] => fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    // The process manager and the in-process link receive these; everyone else sends them, whatever the call is named.
    const senders = Object.fromEntries(files.filter((f) => !f.startsWith('src/providers/') && !f.startsWith('src/core/link/'))
      .map((f) => [f, code(f).filter((l) => /['"`]follower\.(op|send)['"`]/.test(l)).length] as const).filter(([, n]) => n > 0))
    expect(senders, 'a new sender must refuse a test run first: the record it makes has no label (core/test-run.ts)').toEqual({
      'src/host-server/alone-api.ts': 1, // after its own label check
      'src/replica/dispatch.ts': 2, // guarded in run()
      'src/replica/front.ts': 1, // the link dispatch.ts asks through
      'src/replica/start-core.ts': 1, // with `check`: the start check's question, no record is made
      'src/replica/write-port.ts': 1, // through the guarded ReplicaWrite
      'src/replica/ws-writes.ts': 1, // guarded in run()
    })
    const replay = files.filter((f) => f.startsWith('src/core/offline-merge/') || ['src/core/task-outbox.ts', 'src/core/offline-handover.ts', 'src/core/companion-journal-drain.ts'].includes(f))
    expect(replay).toContain('src/core/companion-journal-drain.ts')
    const bare = replay.flatMap((f) => code(f).filter((l) => /\bensureProject\(/.test(l) && !l.includes('asItsTestRun(')).map((l) => `${f}: ${l.trim()}`))
    expect(bare, 'a test task replayed here would bring an ordinary project: wrap it in asItsTestRun').toEqual([])
  })
})
