/**
 * Guard: a reply that waits for a trigger's writes (a configure) also waits for the removal of the
 * older copy its move left behind, so what it answers has one copy of the trigger's memory.
 *
 * 2026-12-16 (tests/providers/daemon-trigger-state-reboot.test.ts:159, red 1 run in 3 on main): the
 * older file in the runtime dir is removed only once its new copy landed, and triggerWritesLanded
 * took only the writes queued at the moment it was called, so a configure could answer before that
 * removal was even asked for. Here the disk holds every unlink under the old dir at a gate: on the
 * code before the fix the wait resolved while the old file was still there.
 */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as triggerCheck from '../../src/providers/trigger-check-core.js'
import * as triggerEnvelope from '../../src/providers/trigger-envelope-core.js'
import * as triggerClock from '../../src/providers/trigger-clock-core.js'
import * as clockSchedule from '../../src/providers/clock-schedule-core.js'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { createDaemonTriggerStore, type TriggerSocket } from '../../src/providers/daemon-trigger-store.js'
import type { HostTriggerJudge } from '../../src/providers/daemon-module-deps.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-trigger-move-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
afterEach(() => { vi.restoreAllMocks() })
let n = 0

const judge = { ...triggerCheck, ...triggerEnvelope, ...triggerClock, ...clockSchedule } as unknown as HostTriggerJudge

/** A store whose older dir holds one trigger's file, and a disk that holds unlinks there until released. */
function rig(id: string) {
  const dir = path.join(root, `case-${++n}`)
  const legacyDir = path.join(dir, 'trigger-state')
  fs.mkdirSync(legacyDir, { recursive: true })
  const legacy = path.join(legacyDir, triggerCheck.triggerStateFileName(id))
  fs.writeFileSync(legacy, JSON.stringify(judge.emptyHostState(Date.now())))
  let open: () => void = () => {}
  const gate = new Promise<void>((r) => { open = r })
  const held: string[] = []
  const realUnlink = fs.promises.unlink.bind(fs.promises)
  vi.spyOn(fs.promises, 'unlink').mockImplementation(async (p) => {
    if (String(p).startsWith(legacyDir)) { held.push(String(p)); await gate }
    return realUnlink(p)
  })
  const ws: TriggerSocket = { data: { triggerScope: '' } }
  const store = createDaemonTriggerStore<TriggerSocket>({
    judge,
    daemonEnv: { WALNUT_TRIGGER_STATE_DIR: path.join(dir, 'state') } as never,
    DAEMON_DIR: dir, HOME_DIR: dir, SERVICE_MODE: false, DAEMON_STATE_DIR: undefined, IS_PROD_DAEMON_DIR: false,
    walnutScope: createWalnutScope({ path, keyOf: (h) => Buffer.from(h).toString('hex').slice(0, 16) }),
    gatewayClientHomes: new WeakMap(), wsClients: new Set([ws]), isServerClient: () => true,
    sendEvent: () => {},
    logMsg: () => {},
  })
  return { store, legacy, held, release: () => open() }
}

describe('a trigger state move is one step for the replies that wait on it', () => {
  for (const scope of ['this trigger', 'every trigger'] as const) {
    it(`waiting for ${scope}'s writes waits for the older copy's removal`, async () => {
      const id = `moved-${n + 1}`
      const { store, legacy, held, release } = rig(id)
      store.readTriggerState('', id, Date.now())
      let settled = false
      const landed = store.triggerWritesLanded(scope === 'this trigger' ? { id } : {}).then((ok) => { settled = true; return ok })
      // The new copy is on disk and the removal of the old one waits at the disk.
      await vi.waitFor(() => expect(held).toEqual([legacy]))
      await vi.waitFor(() => expect(fs.existsSync(store.triggerStatePath('', id))).toBe(true))
      await new Promise((r) => setImmediate(r))
      expect(settled, 'answered while the old copy was still there').toBe(false)
      release()
      expect(await landed).toBe(true)
      expect(fs.existsSync(legacy)).toBe(false)
    })
  }

  it('a move for another trigger does not hold a wait for this one', async () => {
    const id = `moved-${n + 1}`
    const { store, held, release } = rig(id)
    store.readTriggerState('', id, Date.now())
    await vi.waitFor(() => expect(held).toHaveLength(1))
    expect(await store.triggerWritesLanded({ id: 'another' })).toBe(true)
    release()
    expect(await store.triggerWritesLanded({ id })).toBe(true)
  })
})
