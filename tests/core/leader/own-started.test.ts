/**
 * What the companion says of the sessions it started on its own machine (src/core/leader/own-started.ts),
 * against a stand-in process manager and a clock of the test's own; the mark on disk is the real one:
 *   - nothing was ever started there, the switch off: nobody is asked. Started once: asked until it lists none,
 *     whatever the switch says and however often the companion restarts;
 *   - "not known" lasts no longer than the bound, and a machine that hosts nothing is a plain "none";
 *   - a start with no clear answer is marked until a list asked after it names it nowhere; each call takes back
 *     its own mark alone, and one the process manager lists as under way is marked for whoever reads the list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => ({ ...createMockConstants('walnut-own-started'), CLOUD_MODE: true }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { NOT_REACHED_MS, _resetOwnStartedForTesting, createOwnStarted, markStart, startMarked, startedByPrimary } from '../../../src/core/leader/own-started.js'
import { forgetStartsMade, keepStarts, noteStartsMade, startsKept, startsMade } from '../../../src/core/leader/starts-mark.js'

const TASK = 'mtaskrope-0001'
const pm = { copiedAt: null as number | null, copied: [] as string[], since: undefined as unknown, asked: 0, linked: true as boolean | null, on: false, hosts: true, now: 1_000_000, sessions: [] as Array<Record<string, unknown>>, starting: [] as Array<Record<string, unknown>> | undefined, during: null as null | (() => void) }
const reader = () => createOwnStarted({
  starts: async () => pm.on, hosts: async () => pm.hosts, lists: async () => pm.linked,
  lead: async () => ({ walnutId: 'w', epoch: 1 }),
  made: startsMade, forget: forgetStartsMade, kept: startsKept, keep: keepStarts,
  titleOf: async (taskId) => (taskId === TASK ? 'Count the ropes' : null),
  copiedAt: async () => pm.copiedAt, copied: async () => new Set(pm.copied),
  request: async (_cmd, params) => {
    pm.asked++
    pm.since = params.since
    const said = { ok: true, sessions: pm.sessions, starting: pm.starting, modes: {} }
    pm.during?.()
    return said
  },
  now: () => pm.now,
})

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  _resetOwnStartedForTesting()
  Object.assign(pm, { copiedAt: null, copied: [], since: undefined, asked: 0, linked: true, on: false, hosts: true, sessions: [], starting: [], during: null })
})

describe('a session the primary started itself right before it fell silent', () => {
  it('is one of the machine\'s as any run, with its task\'s title, and only when its task is known here', async () => {
    pm.on = true
    pm.sessions = [
      { sid: 'own-1', taskId: TASK, state: 'idle', cwd: '/srv/dock', primary: true },
      { sid: 'own-2', taskId: 'mtaskrope-0002', state: 'idle', primary: true },
      { sid: 'run-1', taskId: 'mtaskrope-0003', state: 'idle', title: 'Tie the rope' },
    ]
    const rows = await reader().rows(() => false)
    expect(rows.map((r) => [r.claudeSessionId, r.title, r.cwd])).toEqual([['own-1', 'Count the ropes', '/srv/dock'], ['run-1', 'Tie the rope', undefined]])
    // The primary knows of its own, and of no run: what waits in its session may be in its queue.
    expect(['own-1', 'run-1'].map(startedByPrimary)).toEqual([true, false])
  })

  it('is asked for from before the copy held here on, and is not named again where the copy has it, archived or not', async () => {
    pm.on = true
    pm.sessions = [{ sid: 'own-1', taskId: TASK, state: 'stopped', primary: true }, { sid: 'own-2', taskId: TASK, state: 'idle', primary: true }]
    await reader().now()
    expect(pm.since).toBeUndefined()
    _resetOwnStartedForTesting()
    Object.assign(pm, { copiedAt: 5_000_000, copied: ['own-1'] })
    expect((await reader().rows(() => false)).map((r) => r.claudeSessionId)).toEqual(['own-2'])
    // The two machines' clocks may be minutes apart.
    expect(pm.since).toBe(5_000_000 - 10 * 60_000)
  })
})

describe('a session stopped once the primary leads that machine again', () => {
  it('reads stopped at once: nobody here asks that machine any more', async () => {
    pm.on = true
    pm.sessions = [{ sid: 'run-1', taskId: 'mtaskrope-0003', state: 'working' }]
    const r = reader()
    expect((await r.rows(() => false)).map((x) => x.process_status)).toEqual(['running'])
    pm.linked = null
    r.ended('run-1')
    r.ended('never-listed')
    expect((await r.rows(() => false)).map((x) => [x.claudeSessionId, x.process_status])).toEqual([['run-1', 'stopped']])
  })
})

describe('whether anybody is asked', () => {
  it('never started one, the switch off: nobody, whatever the machine is', async () => {
    for (const linked of [true, false, null]) {
      pm.linked = linked
      expect(await reader().now()).toEqual({ rows: [], modes: {} })
    }
    expect(pm.asked).toBe(0)
  })

  it('started one, then the switch off and a restart: asked until the list is empty, and no more after that', async () => {
    await noteStartsMade()
    pm.sessions = [{ sid: 's-1', taskId: TASK, state: 'idle' }]
    for (let boot = 1; boot <= 2; boot++) {
      _resetOwnStartedForTesting()
      expect((await reader().now())!.rows.map((r) => r.claudeSessionId)).toEqual(['s-1'])
      expect(pm.asked).toBe(boot)
    }
    pm.sessions = []
    pm.starting = [{ sid: 's-2', taskId: 'mtaskrope-0002' }]
    _resetOwnStartedForTesting()
    await reader().now()
    _resetOwnStartedForTesting()
    expect(await startsMade()).toBe(true)
    pm.starting = []
    await reader().now()
    _resetOwnStartedForTesting()
    pm.asked = 0
    await reader().now()
    expect([await startsMade(), pm.asked]).toEqual([false, 0])
  })

  it('a restarted companion lists what it started before that machine answers it again', async () => {
    await noteStartsMade()
    pm.sessions = [{ sid: 's-1', taskId: TASK, state: 'working', title: 'Tie the rope' }, { sid: 's-2', taskId: 'mtaskrope-0002', state: 'stopped' }]
    await reader().now()
    _resetOwnStartedForTesting()
    pm.linked = null
    const r = reader()
    // As it was listed last: kept as idle, a turn that goes on read "its turn ended" until the first answer.
    expect((await r.rows(() => false)).map((x) => [x.claudeSessionId, x.taskId, x.title, x.process_status])).toEqual([
      ['s-1', TASK, 'Tie the rope', 'running'], ['s-2', 'mtaskrope-0002', undefined, 'stopped'],
    ])
    expect(await r.now()).toBeNull()
    expect(r.seen(TASK)).toHaveLength(1)
    // None there any more: nothing is told from the file after that.
    pm.linked = true
    pm.sessions = []
    _resetOwnStartedForTesting()
    await reader().now()
    _resetOwnStartedForTesting()
    expect(await reader().rows(() => false)).toEqual([])
  })

  it('a start that goes out while an empty list is on its way keeps the mark', async () => {
    await noteStartsMade()
    pm.during = () => { markStart(TASK) }
    await reader().now()
    expect([await startsMade(), startMarked(TASK)]).toEqual([true, true])
    // One that went out and came back in that time: an ask made after it says so.
    _resetOwnStartedForTesting()
    pm.during = () => { markStart(TASK).drop() }
    await reader().now()
    expect(await startsMade()).toBe(true)
    pm.during = null
    await reader().now()
    expect(await startsMade()).toBe(false)
  })

  it('an older process manager started none, but where a newer one may have', async () => {
    pm.on = true
    pm.linked = false
    expect(await reader().now()).not.toBeNull()
    await noteStartsMade()
    expect(await reader().now()).toBeNull()
  })
})

describe('"not known" ends', () => {
  it('no link: not known, and past the bound from the first ask with no answer nobody waits for it', async () => {
    pm.on = true
    pm.linked = null
    const r = reader()
    expect([await r.now(), r.outOfReach()]).toEqual([null, false])
    pm.now += NOT_REACHED_MS - 1
    expect([await r.now(), r.outOfReach()]).toEqual([null, false])
    pm.now += 1
    expect([await r.now(), r.outOfReach()]).toEqual([null, true])
    // Reached again: its word counts, and the bound starts anew.
    pm.linked = true
    expect([await r.now(), r.outOfReach()]).toEqual([{ rows: [], modes: {} }, false])
    pm.linked = null
    expect([await r.now(), r.outOfReach()]).toEqual([null, false])
  })

  it('a machine that hosts none of the primary\'s sessions: a plain "none", but where one was started there', async () => {
    pm.on = true
    pm.linked = null
    pm.hosts = false
    const r = reader()
    expect([await r.now(), r.outOfReach()]).toEqual([{ rows: [], modes: {} }, true])
    await noteStartsMade()
    expect([await r.now(), r.outOfReach()]).toEqual([null, false])
  })
})

describe('a start that may have started', () => {
  it('each call takes back its own mark alone', () => {
    const first = markStart(TASK)
    const second = markStart(TASK)
    second.drop()
    expect(startMarked(TASK)).toBe(true)
    second.drop()
    expect(startMarked(TASK)).toBe(true)
    first.drop()
    expect(startMarked(TASK)).toBe(false)
  })

  it('stays while its call is out, while no list was read, and while it is under way there; in neither list it goes', async () => {
    pm.on = true
    const r = reader()
    const mark = markStart(TASK)
    await r.now()
    expect(startMarked(TASK)).toBe(true)
    // A list asked before the call ended says nothing of it.
    pm.during = () => { mark.end() }
    await r.now()
    expect(startMarked(TASK)).toBe(true)
    pm.during = null
    pm.linked = null
    await r.now()
    expect(startMarked(TASK)).toBe(true)
    pm.linked = true
    pm.starting = [{ sid: 's-1', taskId: TASK }]
    await r.now()
    expect(startMarked(TASK)).toBe(true)
    pm.starting = undefined
    await r.now()
    expect(startMarked(TASK)).toBe(true)
    pm.starting = []
    await r.now()
    expect(startMarked(TASK)).toBe(false)
  })

  it('one under way there is marked by a companion that never sent it, and goes with it', async () => {
    pm.on = true
    pm.starting = [{ sid: 's-1', taskId: TASK }]
    const r = reader()
    await r.now()
    expect(startMarked(TASK)).toBe(true)
    pm.starting = []
    await r.now()
    expect(startMarked(TASK)).toBe(false)
  })
})
