/**
 * What a host's copies never hold (core/replication/host-private.ts): a task Walnut keeps local
 * and its rows. The filter itself (which tasks, which rows, the manifest a host takes), a copy
 * round against the real row-set follower (a row already copied is removed at the next round,
 * the companion keeps it), the search docs, and the host's own refusal of a call about such a
 * task (replica/kept-local-calls.ts keptLocalRefusal).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-private', { CLOUD_MODE: false }))

import {
  hostManifest, hostPrivacyOf, keptFromHosts, keptVaultFolders, nothingKept, onHostPrivacyChange, refKept, searchKeyKeptFromHosts, taskFree, livingPlaces, type HostPrivacy,
} from '../../../src/core/replication/host-private.js'
import path from 'node:path'
import { WALNUT_HOME } from '../../../src/constants.js'
import { buildKindManifest } from '../../../src/core/replication/kind-leader.js'
import { sha12 } from '../../../src/core/replication/kind.js'
import { NOTHING_HELD, createRowSetFollower, serialChain, type RowSetState } from '../../../src/core/replication/kind-follower.js'
import { syncCopyKinds, type CopyKind, type CopyTarget } from '../../../src/core/replication/kinds/copy-kind.js'
import { _resetReplicaStatusForTesting } from '../../../src/core/replication/replica-status.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { OWN_TRIGGER_OPS, keptLocalRefusal, triggerIdOf } from '../../../src/replica/kept-local-calls.js'
import { namesKeptLocal } from '../../../src/core/replication/kinds/local-tasks.js'

const HOLD = { target: 'acme', state: 'chosen', at: '2026-11-21T00:00:00.000Z' }

interface Row { id: string; task: string; v: number }

const privacy = (kept: string[], sessions: Array<[string, string]> = []): HostPrivacy =>
  hostPrivacyOf([...kept.map((id) => ({ id, sync_hold: HOLD })), { id: 'open' }], sessions.map(([sid, taskId]) => ({ claudeSessionId: sid, taskId })))

describe('which tasks a host never holds', () => {
  it('every task with a hold, whatever its state; never one without', () => {
    for (const state of ['checking', 'private', 'unjudged', 'chosen']) expect(keptFromHosts({ sync_hold: { ...HOLD, state } })).toBe(true)
    expect(keptFromHosts({})).toBe(false)
    expect(keptFromHosts({ sync_hold: undefined })).toBe(false)
  })

  it('their sessions, the ones a newer session detached included; a signature that moves with either set', () => {
    const p = hostPrivacyOf(
      [{ id: 'kept', sync_hold: HOLD }, { id: 'open' }],
      [{ claudeSessionId: 's-1', taskId: 'kept' }, { claudeSessionId: 's-2', taskId: 'open', legacyTaskId: 'kept' }, { claudeSessionId: 's-3', taskId: 'open' }],
    )
    expect([...p.tasks]).toEqual(['kept'])
    expect([...p.sessions].sort()).toEqual(['s-1', 's-2'])
    expect(p.sig).not.toBe('')
    expect(privacy(['kept'], [['s-1', 'kept']]).sig).not.toBe(privacy(['kept']).sig)
    expect(hostPrivacyOf([{ id: 'open' }], [{ claudeSessionId: 's', taskId: 'open' }]).sig).toBe('')
  })

  it('a subtask is kept with a kept parent at any depth, its sessions too; ids resolved the shared way; a loop ends the walk', () => {
    const p = hostPrivacyOf(
      [
        { id: 'lead-0001', sync_hold: HOLD }, { id: 'child-01', parent_task_id: 'lead-0001' }, { id: 'grand-01', parent_task_id: 'child-01' },
        // A legacy prefix ref names its parent; one that names the child itself never does.
        { id: 'legacy-1', parent_task_id: 'lead-00' }, { id: 'lead-0001x', parent_task_id: 'lead-0001x' },
        { id: 'loop-a', parent_task_id: 'loop-b' }, { id: 'loop-b', parent_task_id: 'loop-a' }, { id: 'open', parent_task_id: 'gone' },
      ],
      [{ claudeSessionId: 's-grand', taskId: 'grand-01' }, { claudeSessionId: 's-open', taskId: 'open' }],
    )
    expect([...p.tasks].sort()).toEqual(['child-01', 'grand-01', 'lead-0001', 'legacy-1'])
    expect([...p.sessions]).toEqual(['s-grand'])
    expect(hostPrivacyOf([{ id: 'loop-a', parent_task_id: 'loop-b' }, { id: 'loop-b', parent_task_id: 'loop-a' }], []).tasks.size).toBe(0)
  })

  describe('one host: a held task goes where it runs, and nowhere else', () => {
    const on = (sid: string, taskId: string, host?: string, over: object = {}) => ({ claudeSessionId: sid, taskId, ...(host ? { host } : {}), ...over })
    const at = (p: HostPrivacy, ...names: string[]) => p.forHost!(names)

    it('the reported case: a lead held for an outside service alone and its workers, all run on devbox, are whole there', () => {
      const p = hostPrivacyOf(
        [{ id: 'lead', sync_hold: { ...HOLD, state: 'private' } }, { id: 'w-1', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'w-2', parent_task_id: 'lead' }, { id: 'unjudged', sync_hold: { ...HOLD, state: 'unjudged' } }],
        [on('s-l', 'lead', 'devbox'), on('s-1', 'w-1', 'devbox'), on('s-2', 'w-2', 'devbox'), on('s-u', 'unjudged', 'devbox')],
      )
      expect([[...at(p, 'devbox').tasks], [...at(p, 'devbox').sessions], at(p, 'devbox').sig]).toEqual([[], [], ''])
      // Another host has none of them, and neither has the machine they do not run on.
      expect([...at(p, 'otherbox').tasks].sort()).toEqual(['lead', 'unjudged', 'w-1', 'w-2'])
    })

    it('one that runs on the Mac stays off every host, whatever runs beside it', () => {
      const p = hostPrivacyOf(
        [{ id: 'lead', sync_hold: HOLD }, { id: 'mac-child', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'garden', sync_hold: HOLD }],
        [on('s-l', 'lead', 'devbox'), on('s-m', 'mac-child'), on('s-g', 'garden', '__local__')],
      )
      expect([...at(p, 'devbox').tasks].sort()).toEqual(['garden', 'mac-child'])
      expect([...at(p, 'devbox').sessions].sort()).toEqual(['s-g', 's-m'])
    })

    it('one with no session yet goes with the parent that runs there; one with no parent there stays off', () => {
      const tasks = [
        { id: 'lead', sync_hold: HOLD }, { id: 'new', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'newer', parent_task_id: 'new' },
        { id: 'open' }, { id: 'marked', parent_task_id: 'open', sync_hold: HOLD }, { id: 'alone', sync_hold: HOLD },
      ]
      const p = hostPrivacyOf(tasks, [on('s-l', 'lead', 'devbox'), on('s-o', 'open', '__local__')])
      expect([...at(p, 'devbox').tasks].sort()).toEqual(['alone', 'marked'])
    })

    it('one whose sessions were all on the Mac stays there with them archived, under a lead that runs here', () => {
      for (const over of [{ archived: true }, { provider: 'embedded' as const }, { provider: 'sdk' as const }]) {
        const p = hostPrivacyOf(
          [{ id: 'lead', sync_hold: HOLD }, { id: 'appletree', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'under', parent_task_id: 'appletree', sync_hold: HOLD }],
          [on('s-l', 'lead', 'devbox'), on('s-a', 'appletree', '__local__', over)],
        )
        expect([...at(p, 'devbox').tasks].sort(), JSON.stringify(over)).toEqual(['appletree', 'under'])
      }
      const detached = hostPrivacyOf([{ id: 'lead', sync_hold: HOLD }, { id: 'old', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'open' }], [on('s-l', 'lead', 'devbox'), on('s', 'open', '__local__', { legacyTaskId: 'old' })])
      expect([...at(detached, 'devbox').tasks]).toEqual(['old'])
    })

    it('a background run of Walnut\'s own about it (triage, a hook, a clock, a helper) is no place of it: it goes with its lead, before and after that record is dropped', () => {
      const tasks = [{ id: 'lead', sync_hold: HOLD }, { id: 'c', parent_task_id: 'lead', sync_hold: HOLD }]
      for (const over of [{ type: 'triage' as const }, { type: 'hook' as const }, { type: 'cron' as const }, { type: 'subagent' as const, provider: 'embedded' as const }]) {
        const p = hostPrivacyOf(tasks, [on('s-l', 'lead', 'devbox'), on('s-t', 'c', '__local__', over)])
        expect([...at(p, 'devbox').tasks], JSON.stringify(over)).toEqual([])
        expect([...at(p, 'devbox').sessions], 'its row stays on its machine').toEqual(['s-t'])
      }
      // A helper the user started from the command line is work on that machine.
      expect([...at(hostPrivacyOf(tasks, [on('s-l', 'lead', 'devbox'), on('s-t', 'c', '__local__', { type: 'subagent' })]), 'devbox').tasks]).toEqual(['c'])
    })

    it('one that runs nowhere goes with a parent of no hold that runs here, and so do the ones below it', () => {
      const tasks = [{ id: 'open' }, { id: 'a', parent_task_id: 'open', sync_hold: HOLD }, { id: 'b', parent_task_id: 'a', sync_hold: HOLD }]
      expect([...at(hostPrivacyOf(tasks, [on('s-o', 'open', 'devbox')]), 'devbox').tasks]).toEqual([])
      expect([...at(hostPrivacyOf(tasks, [on('s-o', 'open', '__local__')]), 'devbox').tasks].sort()).toEqual(['a', 'b'])
      // A loop in the parents names no place: no host takes them.
      const loop = [{ id: 'x', parent_task_id: 'y', sync_hold: HOLD }, { id: 'y', parent_task_id: 'x', sync_hold: HOLD }]
      expect([...at(hostPrivacyOf(loop, []), 'devbox').tasks].sort()).toEqual(['x', 'y'])
    })

    it('the signature moves with everything a host\'s part is worked out from: a hold, a parent, a session put away', () => {
      const lead = { id: 'lead', sync_hold: HOLD }
      const sig = (child: object, mac: object = {}) => hostPrivacyOf([lead, { id: 'mac-lead', sync_hold: HOLD }, { id: 'c', ...child }], [on('s-l', 'lead', 'devbox'), on('s-c', 'c', '__local__', mac)]).sig
      const sigs = [sig({ parent_task_id: 'lead' }), sig({ parent_task_id: 'lead', sync_hold: HOLD }), sig({ parent_task_id: 'mac-lead' }), sig({ parent_task_id: 'lead' }, { archived: true })]
      expect(new Set(sigs).size).toBe(sigs.length)
    })

    it('its session on another machine stays that machine\'s; an archived one, a detached one or one of no CLI places nothing', () => {
      const p = hostPrivacyOf([{ id: 'kept', sync_hold: HOLD }], [on('s-here', 'kept', 'devbox'), on('s-mac', 'kept')])
      expect([[...at(p, 'devbox').tasks], [...at(p, 'devbox').sessions]]).toEqual([[], ['s-mac']])
      for (const over of [{ archived: true }, { provider: 'embedded' as const }, { provider: 'sdk' as const }]) {
        expect([...at(hostPrivacyOf([{ id: 'kept', sync_hold: HOLD }], [on('s', 'kept', 'devbox', over)]), 'devbox').tasks]).toEqual(['kept'])
      }
      const detached = hostPrivacyOf([{ id: 'kept', sync_hold: HOLD }, { id: 'open' }], [on('s', 'open', 'devbox', { legacyTaskId: 'kept' })])
      expect([...at(detached, 'devbox').tasks]).toEqual(['kept'])
    })

    it('every name of the machine counts, and a session that moves away takes the task with it: the signature moves', () => {
      const tasks = [{ id: 'kept', sync_hold: HOLD }]
      const there = hostPrivacyOf(tasks, [on('s', 'kept', 'devbox-alias')])
      expect([...at(there, 'devbox', 'devbox-alias').tasks]).toEqual([])
      const gone = hostPrivacyOf(tasks, [on('s', 'kept', '__local__')])
      expect(gone.sig).not.toBe(there.sig)
      expect([...at(gone, 'devbox', 'devbox-alias').tasks]).toEqual(['kept'])
      // A newer session detached it: the same session at the same place, but it holds the task here no more.
      const detached = hostPrivacyOf(tasks, [on('s', '', 'devbox-alias', { legacyTaskId: 'kept' })])
      expect(detached.sig).not.toBe(there.sig)
      expect([...at(detached, 'devbox', 'devbox-alias').tasks]).toEqual(['kept'])
    })

    it('two hosts of one round take two manifests of the same rows; the list of what a host lacks names only its own', async () => {
      const p = hostPrivacyOf([{ id: 'a', sync_hold: HOLD }, { id: 'b', sync_hold: HOLD }], [on('s-a', 'a', 'one'), on('s-b', 'b', 'two')])
      const kind = rowKind()
      const m = await buildKindManifest(kind, [{ id: 'ra', task: 'a', v: 1 }, { id: 'rb', task: 'b', v: 1 }, { id: 'ro', task: 'open', v: 1 }])
      for (let round = 0; round < 2; round++) {
        expect((await hostManifest(kind, m, at(p, 'one'))).entries.map((e) => e.k)).toEqual(['ra', 'ro'])
        expect((await hostManifest(kind, m, at(p, 'two'))).entries.map((e) => e.k)).toEqual(['rb', 'ro'])
      }
      const list = rowKind({ owners: taskFree('ids of kept tasks only, in this test'), keptOnly: true })
      const lm = await buildKindManifest(list, [{ id: 'a', task: 'a', v: 1 }, { id: 'b', task: 'b', v: 1 }])
      const one = await hostManifest(list, lm, at(p, 'one'))
      expect(one.entries.map((e) => e.k)).toEqual(['b'])
      expect(one.leftOut, 'its removal never waits on the half rule').toEqual(['a'])
    })
  })

  it('a change of the kept set is told within seconds of the task change that made it, and only then', async () => {
    let kept: string[] = []
    let reads = 0
    const fired: number[] = []
    const stop = onHostPrivacyChange(() => fired.push(Date.now()), async () => { reads++; return privacy(kept) })
    try {
      const { bus } = await import('../../../src/core/event-bus.js')
      // The first read is the watch's baseline. Its bus subscription comes a moment later: a task
      // change told until a second read ran is one the watch heard, and that read found nothing new.
      await vi.waitFor(() => expect(reads).toBe(1))
      await vi.waitFor(() => {
        bus.emit('task:updated', { task: { id: 'open' } }, ['web-ui'])
        expect(reads).toBeGreaterThanOrEqual(2)
      }, { timeout: 5_000, interval: 100 })
      expect(fired, 'nothing kept changed').toEqual([])
      kept = ['kept']
      bus.emit('task:updated', { task: { id: 'kept' } }, ['web-ui'])
      await vi.waitFor(() => expect(fired.length).toBe(1), { timeout: 5_000 })
    } finally {
      stop()
    }
  }, 15_000)

  it('a read nobody awaits is held: a test\'s end waits out the one that runs and cancels the one still to come', async () => {
    const { endKeptWork, keptWorkIdle } = await import('../../helpers/end-kept-work.js')
    const { bus } = await import('../../../src/core/event-bus.js')
    let reads = 0
    let ended = 0
    const stop = onHostPrivacyChange(() => {}, async () => { reads++; await new Promise((r) => setTimeout(r, 20)); ended++; return privacy([]) })
    try {
      expect(keptWorkIdle(), 'the first read runs').toBe(false)
      await endKeptWork()
      expect({ reads, ended }).toEqual({ reads: 1, ended: 1 })
      // Its bus subscription comes a moment later: armed once a change is heard.
      await vi.waitFor(() => { bus.emit('task:updated', { task: { id: 'open' } }, ['web-ui']); expect(keptWorkIdle()).toBe(false) })
      expect(await endKeptWork(), 'the read still to come is cancelled').toBe(1)
      expect(reads).toBe(1)
      // And the watch hears the next change.
      bus.emit('task:updated', { task: { id: 'open' } }, ['web-ui'])
      await vi.waitFor(() => expect(ended).toBe(2), { timeout: 5_000 })
    } finally { stop() }
  }, 15_000)

  it('a session written with no task change is heard too: one that moved machine moves its task', async () => {
    let kept: string[] = []
    let reads = 0
    let fired = 0
    const stop = onHostPrivacyChange(() => { fired++ }, async () => { reads++; return privacy(kept) })
    try {
      await vi.waitFor(() => expect(reads).toBe(1))
      const { createSessionRecord } = await import('../../../src/core/session-tracker.js')
      kept = ['kept']
      let n = 0
      await vi.waitFor(async () => { await createSessionRecord(`00000000-0000-4000-8000-00000000000${n++}`, '', 'Work', '/srv/work'); expect(fired).toBe(1) }, { timeout: 10_000, interval: 1_000 })
    } finally { stop() }
  }, 15_000)

  it('a ref names a kept task, a kept session, or a row of another kind left out this round', () => {
    const p = privacy(['kept'], [['s-1', 'kept']])
    p.derived.set('inbox', new Set(['lt-a-1234']))
    expect(['task:kept', 'session:s-1', 'inbox:lt-a-1234'].map((r) => refKept(r, p))).toEqual([true, true, true])
    expect(['task:open', 'session:s-2', 'inbox:lt-b-1234', 'boards:kept', 'kept', 'task:'].map((r) => refKept(r, p))).toEqual([false, false, false, false, false, false])
  })
})

const rowKind = (over: Partial<CopyKind<Row>> = {}): CopyKind<Row> => ({
  kind: 'sessions', schemaVersion: 1, key: (r) => r.id, hash: (r) => sha12(JSON.stringify(r)), ordered: false, digest: false,
  owners: (r) => [`task:${r.task}`], rows: async () => [], watch: () => () => {}, ...over,
})

describe('the manifest a host takes', () => {
  const rows: Row[] = [{ id: 'a', task: 'open', v: 1 }, { id: 'b', task: 'kept', v: 1 }, { id: 'c', task: 'open', v: 2 }]

  it('nothing kept, or a kind of no one\'s rows: the very manifest every target takes', async () => {
    const kind = rowKind()
    const m = await buildKindManifest(kind, rows)
    expect(await hostManifest(kind, m, nothingKept())).toBe(m)
    expect(await hostManifest(rowKind({ owners: taskFree('test rows of no one') }), m, privacy(['kept']))).toBe(m)
    expect(await hostManifest(kind, m, privacy(['other']))).toBe(m)
  })

  it('without the kept task\'s rows, its hash its own; the same object for every host of the round', async () => {
    const kind = rowKind()
    const m = await buildKindManifest(kind, rows)
    const p = privacy(['kept'])
    const h = await hostManifest(kind, m, p)
    expect(h.entries.map((e) => e.k)).toEqual(['a', 'c'])
    expect([...h.byKey.keys()]).toEqual(['a', 'c'])
    expect(h.hash).not.toBe(m.hash)
    expect(h.hash).toBe((await buildKindManifest(kind, rows.filter((r) => r.task !== 'kept'))).hash)
    expect(await hostManifest(kind, m, p)).toBe(h)
    expect([...p.derived.get('sessions')!]).toEqual(['b'])
    // The leader's own manifest is untouched (the companion takes it).
    expect(m.entries.map((e) => e.k)).toEqual(['a', 'b', 'c'])
  })

  it('a key the leader could not read of a kept task is not kept for the host either', async () => {
    const kind = rowKind()
    const m = { ...(await buildKindManifest(kind, rows.slice(0, 1))), keep: ['kept', 'unread'] }
    const h = await hostManifest(kind, m, privacy(['kept']))
    expect(h.keep).toEqual(['unread'])
    expect(h.hash).not.toBe(m.hash)
  })

  it('a kind derived from another leaves out the rows of the rows it left out, read when no round of it ran first', async () => {
    const letters = rowKind({ kind: 'inbox', rows: async () => [{ id: 'lt-a', task: 'kept', v: 1 }, { id: 'lt-b', task: 'open', v: 1 }] })
    const bodies = rowKind({ kind: 'inbox-bodies', derivedFrom: 'inbox', owners: (r) => [`inbox:${r.task}`] })
    const m = await buildKindManifest(bodies, [{ id: 'lt-a.html', task: 'lt-a', v: 1 }, { id: 'lt-b.md', task: 'lt-b', v: 1 }])
    const resolve = vi.fn(async (name: string) => (name === 'inbox' ? letters : undefined))
    const p = privacy(['kept'])
    expect((await hostManifest(bodies, m, p, resolve)).entries.map((e) => e.k)).toEqual(['lt-b.md'])
    expect(resolve).toHaveBeenCalledOnce()
    // Once the letters' round ran, their answer is used as it is.
    const p2 = privacy(['kept'])
    await hostManifest(letters, await buildKindManifest(letters, await letters.rows()), p2, resolve)
    expect((await hostManifest(bodies, m, p2, resolve)).entries.map((e) => e.k)).toEqual(['lt-b.md'])
    expect(resolve).toHaveBeenCalledOnce()
  })
})

describe('a host\'s search copy', () => {
  it('leaves out a kept task\'s doc, its sessions\' docs and the files under its own folder', () => {
    const p = privacy(['kept'], [['s-1', 'kept']])
    expect(['task:kept', 'session:s-1', 'memory:~/artifacts/nodes/kept/MEMORY.md'].map((k) => searchKeyKeptFromHosts(k, p))).toEqual([true, true, true])
    expect(['task:open', 'session:s-2', 'note:~/notes/kept-notes.md', 'memory:~/artifacts/nodes/open/MEMORY.md'].map((k) => searchKeyKeptFromHosts(k, p))).toEqual([false, false, false, false])
    expect(searchKeyKeptFromHosts('task:kept', nothingKept())).toBe(false)
  })
})

describe('a host\'s notes copy (the daemon\'s file copy, host-replica.ts)', () => {
  it('leaves out a kept task\'s own folder where the vault holds it, never a project\'s shared one', async () => {
    const { artifactsDir, setArtifactsByProject } = await import('../../../src/core/artifacts/paths.js')
    const read = vi.fn(async () => privacy(['kept-a', 'kept-b']))
    expect(await keptVaultFolders(artifactsDir(), read)).toEqual(['nodes/kept-a', 'nodes/kept-b'])
    expect(await keptVaultFolders(WALNUT_HOME, read)).toEqual(['artifacts/nodes/kept-a', 'artifacts/nodes/kept-b'])
    expect(await keptVaultFolders(artifactsDir(), async () => nothingKept())).toEqual([])
    expect(read).toHaveBeenCalledTimes(2)
    // A vault that does not hold the task folders reads nothing.
    expect(await keptVaultFolders(path.join(WALNUT_HOME, 'notes'), read)).toEqual([])
    setArtifactsByProject(true)
    try { expect(await keptVaultFolders(artifactsDir(), read)).toEqual([]) } finally { setArtifactsByProject(false) }
    expect(read).toHaveBeenCalledTimes(2)
  })
})

describe('a copy round: what each target holds', () => {
  function memFollower(kind: string) {
    const store = new Map<string, Row>()
    const state: RowSetState = { asOf: 0, at: 0, order: [], hashes: {} }
    const f = createRowSetFollower<Row>({
      kind, schemaVersion: 1, label: kind, log: { info: () => {}, warn: () => {} }, removalFloor: 50, ordered: false,
      serial: serialChain(), load: async () => state, save: async () => {}, isRow: (v): v is Row => typeof (v as Row)?.id === 'string',
      key: (r) => r.id, localKeys: async () => [...store.keys()],
      apply: async ({ rows, removeIds }) => { for (const id of removeIds ?? []) store.delete(id); for (const r of rows ?? []) store.set(r.id, r); return { skipped: [] } },
      held: async () => NOTHING_HELD, changed: () => {},
    })
    return { store, f }
  }
  function target(id: string, kind: 'host' | 'companion', f: ReturnType<typeof memFollower>['f']): CopyTarget {
    return {
      id, kind, label: id, available: async () => true, program: () => 'replica',
      post: async (payload) => {
        const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
        const r = await f.step(body.op as 'sync', body)
        return r.ok ? { ok: true, reply: r } : { ok: false, outcome: 'failed', status: r.status, error: r.error }
      },
    }
  }

  beforeEach(() => {
    _resetServerRoleForTesting()
    _resetReplicaStatusForTesting()
  })

  it('a kept task\'s rows never reach a host; one already copied goes at the next round; the companion keeps every row', async () => {
    let leader: Row[] = [{ id: 'a', task: 'open', v: 1 }, { id: 'b', task: 'secret', v: 1 }, { id: 'c', task: 'later', v: 1 }]
    let kept = ['secret']
    const kind = rowKind({ rows: async () => leader })
    const host = memFollower('sessions')
    const companion = memFollower('sessions')
    const deps = { targets: () => [target('host:devbox', 'host', host.f), target('companion', 'companion', companion.f)], privacy: async () => privacy(kept) }
    await syncCopyKinds([kind], deps)
    expect([...host.store.keys()].sort()).toEqual(['a', 'c'])
    expect([...companion.store.keys()].sort()).toEqual(['a', 'b', 'c'])
    // `later` is made local: its row leaves the host's copy; the companion's stays.
    kept = ['secret', 'later']
    const r = await syncCopyKinds([kind], deps)
    expect(r.find((x) => x.target === 'host:devbox')).toMatchObject({ action: 'synced', removed: 1 })
    expect([...host.store.keys()]).toEqual(['a'])
    expect([...companion.store.keys()].sort()).toEqual(['a', 'b', 'c'])
    // Nothing changed: no step for the host.
    expect((await syncCopyKinds([kind], deps)).map((x) => x.action)).toEqual(['unchanged', 'unchanged'])
    // Its hold released (synced again): it comes back.
    kept = ['secret']
    leader = [...leader]
    await syncCopyKinds([kind], deps)
    expect([...host.store.keys()].sort()).toEqual(['a', 'c'])
  })

  it('a host whose privacy cannot be worked out takes nothing that round, never the whole manifest', async () => {
    const kind = rowKind({ rows: async () => [{ id: 'b', task: 'secret', v: 1 }] })
    const host = memFollower('sessions')
    const r = await syncCopyKinds([kind], { targets: () => [target('host:devbox', 'host', host.f)], privacy: async () => { throw new Error('store unreadable') } })
    expect(r).toEqual([{ target: 'host:devbox', kind: 'sessions', action: 'failed', error: 'store unreadable' }])
    expect(host.store.size).toBe(0)
  })
})

describe('the host\'s own answer to a call about a kept task', () => {
  const here = { tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']) }
  const relayed = (over: Record<string, unknown> = {}) => ({ relayId: 7, capability: 'tools.call', callerSid: 'open-session', payload: { name: 'task_get', args: { id: 'kept-task-0001' } }, ...over })

  it('a call naming it, by id, short id or path segment, at any depth, or by one of its sessions: needs_leader task_kept_local, final', () => {
    const want = { relayId: 7, errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } }
    expect(keptLocalRefusal(relayed(), here)).toMatchObject(want)
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_get', args: { id: 'kept-t' } } }), here)).toMatchObject(want)
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_update_bulk', args: { updates: [{ id: 'kept-task-0001' }] } } }), here)).toMatchObject(want)
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_history', args: { id: 'kept-session-0001' } } }), here)).toMatchObject(want)
    expect(keptLocalRefusal(relayed({ payload: { name: 'api', args: { method: 'GET', path: '/api/v1/tasks/kept-task-0001' } } }), here)).toMatchObject(want)
    // A kept session's own call naming its task explicitly is about it too.
    expect(keptLocalRefusal(relayed({ callerSid: 'kept-session-0001', payload: { name: 'board_get', args: { task: 'kept-task-0001' } } }), here)).toMatchObject(want)
  })

  it('a call of its own session that falls back on its own task: refused, final', () => {
    const own = (name: string, args: Record<string, unknown> = {}) => keptLocalRefusal(relayed({ callerSid: 'kept-session-0001', payload: { name, args } }), here)
    for (const name of ['agent_memory_read', 'brief_read', 'board_post', 'thread_list', 'open_items', 'task_dir', 'task_create']) {
      expect(own(name, name === 'task_create' ? { title: 'a subtask', project: 'Elsewhere' } : {}), name).toMatchObject({ errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } })
    }
    expect(String(own('agent_memory_read')!.error)).toMatch(/this session's task is kept local/)
    // It says the call left nothing behind and is to be run again.
    expect(String(own('board_post')!.error)).toMatch(/Nothing was done or saved; run it again once your Mac is back\.$/)
    expect(String(keptLocalRefusal(relayed(), here)!.error)).toMatch(/Nothing was done or saved; run it again once your Mac is back\.$/)
    // trigger_create aims at the caller's own task unless it names another ("this" is its own).
    for (const session of [undefined, 'this']) expect(own('trigger_create', { run: 'a', prompt: 'p', session }), String(session)).toMatchObject({ detail: { why: 'task_kept_local', final: true } })
    expect(own('trigger_create', { run: 'a', prompt: 'p', session: 'open-task' })).toBeNull()
  })

  it('a trigger call naming one of its triggers: its own session\'s runs, every op of the table; any other caller\'s is refused, final; another trigger runs', () => {
    const call = relayed({ payload: { name: 'trigger_pause', args: { id: 'trig-kept-1' } } })
    expect(triggerIdOf(call)).toBe('trig-kept-1')
    expect(triggerIdOf(relayed({ payload: { name: 'trigger_list', args: {} } }))).toBeNull()
    const final = { errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } }
    const r = keptLocalRefusal(call, here, false, { trigger: 'other' })
    expect(r).toMatchObject(final)
    // The words say whose it is not, and that nothing was left behind.
    expect(String(r!.error)).toMatch(/^that trigger is not this session's own: it belongs to a task kept local.*Nothing was done or saved; run it again once your Mac is back\.$/)
    expect(keptLocalRefusal(call, here, false, { trigger: 'no' })).toBeNull()
    expect(keptLocalRefusal(call, here)).toBeNull()
    expect(keptLocalRefusal(relayed({ payload: { name: 'trigger_list', args: {} } }), here, false, { trigger: 'other' })).toBeNull()
    expect(Object.keys(OWN_TRIGGER_OPS).sort()).toEqual(['trigger_delete', 'trigger_pause', 'trigger_resume', 'trigger_test', 'trigger_update'])
    for (const name of Object.keys(OWN_TRIGGER_OPS)) {
      const args = name === 'trigger_test' ? { id: 'trig-kept-1', run: 'bash check.sh' } : name === 'trigger_update' ? { id: 'trig-kept-1', every: '10m' } : { id: 'trig-kept-1' }
      const mine = relayed({ callerSid: 'kept-session-0001', payload: { name, args } })
      expect(triggerIdOf(mine), name).toBe('trig-kept-1')
      // The kept task's own session, its own trigger: the call runs.
      expect(keptLocalRefusal(mine, here, false, { trigger: 'own' }), name).toBeNull()
      // The same session naming another kept-local task's trigger, and a session of no kept task: refused.
      expect(keptLocalRefusal(mine, here, false, { trigger: 'other' }), name).toMatchObject(final)
      expect(keptLocalRefusal(relayed({ payload: { name, args } }), here, false, { trigger: 'other' }), name).toMatchObject(final)
      // "own" said of a caller that is no session of a kept task is never taken.
      expect(keptLocalRefusal(relayed({ payload: { name, args } }), here, false, { trigger: 'own' }), name).toMatchObject(final)
      // A same-host send is the only call taken while the Mac answers: nothing of this rule is asked there.
      expect(keptLocalRefusal(mine, here, true, { trigger: 'own' }), name).toMatchObject({ errorCode: 'needs_leader', detail: { why: 'task_kept_local' } })
    }
  })

  it('a message to it runs: the host holds it for the Mac (away-sends.ts), whoever sends it', () => {
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_send', args: { to: 'kept-task-0001', text: 'hi' } } }), here)).toBeNull()
    expect(keptLocalRefusal(relayed({ payload: { name: 'session_send', args: { to: 'kept-session-0001', text: 'x' } } }), here)).toBeNull()
    expect(keptLocalRefusal(relayed({ callerSid: 'kept-session-0001', payload: { name: 'task_send', args: { to: 'open-task', text: 'kept-task-0001' } } }), here)).toBeNull()
  })

  it('any other call of its own session runs: a search, a skill, a status, a trigger, a task it names that is not kept', () => {
    const own = (name: string, args: Record<string, unknown> = {}) => keptLocalRefusal(relayed({ callerSid: 'kept-session-0001', payload: { name, args } }), here)
    expect(own('search', { q: 'appletree' })).toBeNull()
    expect(own('skill_read', { name: 'walnut' })).toBeNull()
    expect(own('walnut_status')).toBeNull()
    expect(own('trigger_list')).toBeNull()
    expect(own('human_inbox_send', { subject: 'Done', type: 'report', text: 'ok' })).toBeNull()
    expect(own('board_get', { task: 'open-task' })).toBeNull()
    expect(own('agent_memory_read', { task: 'open-task' })).toBeNull()
  })

  it('anything else runs: another task, a short or spaced string, the tool list, an empty list', () => {
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_get', args: { id: 'open-task' } } }), here)).toBeNull()
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_send', args: { to: 'open-task', text: 'kept-task-0001 is mentioned in words' } } }), here)).toBeNull()
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_list', args: { q: 'kept' } } }), here)).toBeNull()
    expect(keptLocalRefusal(relayed({ capability: 'tools.list', callerSid: 'kept-session-0001', payload: {} }), here)).toBeNull()
    expect(keptLocalRefusal(relayed(), { tasks: new Set(), sessions: new Set() })).toBeNull()
    expect(namesKeptLocal('/api/v1/tasks/open-task', here)).toBe(false)
    expect(namesKeptLocal('kept', here)).toBe(false)
  })

  it('a same-host send while the Mac answers: not final, so the daemon relays it to the Mac, as before', () => {
    for (const r of [
      keptLocalRefusal(relayed({ payload: { name: 'task_send', args: { to: 'kept-task-0001', text: 'hi' } } }), here, true),
      keptLocalRefusal(relayed({ callerSid: 'kept-session-0001', payload: { name: 'task_send', args: { to: 'open-task', text: 'hi' } } }), here, true),
    ]) {
      expect(r).toMatchObject({ errorCode: 'needs_leader', detail: { why: 'task_kept_local' } })
      expect((r!.detail as Record<string, unknown>).final).toBeUndefined()
    }
    expect(keptLocalRefusal(relayed({ payload: { name: 'task_send', args: { to: 'open-task', text: 'hi' } } }), here, true)).toBeNull()
  })
})

describe('what lives on a host (the kinds a host takes only for its own tasks)', () => {
  const owned = { kind: 'acme-threads', key: (r: Row) => r.id, hash: (r: Row) => sha12(JSON.stringify(r)), schemaVersion: 1, owners: (r: Row) => [`task:${r.task}`], livesHereOnly: true as const }
  const on = (sid: string, taskId: string, host: string, more: object = {}) => ({ claudeSessionId: sid, taskId, host, ...more })

  it('a task whose own session runs there and every task under it, but none kept off it', async () => {
    const tasks = [
      { id: 'lead' }, { id: 'kid', parent_task_id: 'lead' }, { id: 'grandkid', parent_task_id: 'kid' },
      { id: 'held-away', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'under-held', parent_task_id: 'held-away' },
      { id: 'held-here', parent_task_id: 'lead', sync_hold: HOLD }, { id: 'elsewhere' }, { id: 'above' },
    ]
    const sessions = [on('s1', 'lead', 'devbox'), on('s2', 'held-away', 'otherbox'), on('s3', 'held-here', 'devbox'), on('s4', 'elsewhere', 'otherbox')]
    const off = hostPrivacyOf(tasks, sessions).forHost!(['devbox'])
    expect([...(await livingPlaces(tasks, sessions)).on(['devbox'], off)].sort()).toEqual(['grandkid', 'held-here', 'kid', 'lead'])
    expect([...(await livingPlaces(tasks, sessions)).on(['otherbox'], hostPrivacyOf(tasks, sessions).forHost!(['otherbox']))].sort()).toEqual(['elsewhere', 'held-away', 'under-held'])
    // By any of the names the leader reaches the machine by.
    expect((await livingPlaces(tasks, sessions)).on(['the-box', 'devbox'], off).has('lead')).toBe(true)
  })

  it('a session put away, or one that is no CLI\'s, places no task; one that moved takes its task with it', async () => {
    const tasks = [{ id: 't' }]
    const none = { tasks: new Set<string>() }
    expect((await livingPlaces(tasks, [on('s', 't', 'devbox', { archived: true })])).on(['devbox'], none).size).toBe(0)
    expect((await livingPlaces(tasks, [on('s', 't', 'devbox', { provider: 'embedded' })])).on(['devbox'], none).size).toBe(0)
    expect((await livingPlaces(tasks, [on('s', 't', 'otherbox')])).on(['devbox'], none).size).toBe(0)
  })

  it('a loop in the parent chain: it ends there, with a task of it that runs here and without', async () => {
    const loop = [{ id: 'a', parent_task_id: 'b' }, { id: 'b', parent_task_id: 'a' }, { id: 'c', parent_task_id: 'b' }]
    const none = { tasks: new Set<string>() }
    expect([...(await livingPlaces(loop, [{ claudeSessionId: 's', taskId: 'a', host: 'devbox' }] as never)).on(['devbox'], none)].sort()).toEqual(['a', 'b', 'c'])
    expect((await livingPlaces(loop, [{ claudeSessionId: 's', taskId: 'x', host: 'devbox' }] as never)).on(['devbox'], none).size).toBe(0)
  })

  it('a host takes those rows alone, with no other host\'s keys named; never the whole kind when they are not known', async () => {
    const rows: Row[] = [{ id: 'a', task: 'here', v: 1 }, { id: 'b', task: 'elsewhere', v: 1 }, { id: 'c', task: '', v: 1 }]
    const manifest = await buildKindManifest(owned, rows)
    const p: HostPrivacy = { ...nothingKept(), here: new Set(['here']), sig: 'one' }
    const out = await hostManifest(owned, manifest, p)
    expect(out.entries.map((e) => e.k)).toEqual(['a'])
    expect(out.leftOut).toBeUndefined()
    await expect(hostManifest(owned, manifest, nothingKept())).rejects.toThrow('not known')
  })
})
