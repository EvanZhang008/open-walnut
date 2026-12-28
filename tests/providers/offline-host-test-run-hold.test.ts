/**
 * A test run's write is never held on its host for the Mac (core/test-run.ts): the record has no label, so
 * the Mac's replay would make an ordinary one on the user's own Walnut (read 2026-12-28).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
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

  it('only the two guarded writers send follower.op, and a replayed task makes its project through asItsTestRun', () => {
    const files = execFileSync('git', ['ls-files', 'src'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.ts') && fs.existsSync(f))
    const code = (f: string): string[] => fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    const senders = files.filter((f) => f.startsWith('src/replica/') && code(f).some((l) => /\brun\('follower\.op'/.test(l)))
    expect(senders).toEqual(['src/replica/dispatch.ts', 'src/replica/ws-writes.ts'])
    const replay = files.filter((f) => f.startsWith('src/core/offline-merge/') || ['src/core/task-outbox.ts', 'src/core/offline-handover.ts'].includes(f))
    const bare = replay.flatMap((f) => code(f).filter((l) => /\bensureProject\(/.test(l) && !l.includes('asItsTestRun(')).map((l) => `${f}: ${l.trim()}`))
    expect(bare, 'a test task replayed here would bring an ordinary project: wrap it in asItsTestRun').toEqual([])
  })
})
