/**
 * A stop of a session of another engine, by its id, ends what ran when it was asked, once, as a Claude
 * session's does (daemon-stop-once.test.ts). The companion stops it through leader.control (engine-direct.ts
 * stop); the server that was away sends the same stop with the plain `stop` command (daemon-session-stop.ts
 * cmdStop), by the session's record id: the worker started since is left alone, one a failed first try left
 * is ended, and none is answered as done while it works on.
 *
 * Both commands over the real resume records and gate; only the workers are made up.
 */
import nodeFs from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DaemonSessionGate } from '../../src/providers/daemon-cron-controller.js'
import { createDaemonSessionStop } from '../../src/providers/daemon-session-stop.js'
import { createEngineDirect } from '../../src/providers/engine-direct.js'
import { createHostResume } from '../../src/providers/host-resume-core.js'

const HOME = '/fixture/home'
const ROW = { home: HOME, sid: '40000000-0000-4000-8000-0000000000c4', runtimeId: 'acp-painter' }
const STOP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const LATER_STOP = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-engine-stop-')) })
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })

type Worker = { pid: number | null; start?: string } | null
/** A machine whose Walnut server just started: the worker there, and what stopping it does. */
function machine(first: Worker) {
  const m = { worker: first, stops: 0, fails: false }
  let now = 1_000
  const gate = new DaemonSessionGate()
  const hostResume = createHostResume({ fs: nodeFs, path, dir, now: () => now, log: () => {}, modeCli: {}, live: () => true })
  const engines = createEngineDirect({
    engineOf: (sid: string) => (sid === ROW.sid ? ROW : null), heldBy: () => (m.worker ? { pid: m.worker.pid } : null), startOf: () => m.worker?.start ?? null, bootId: () => undefined, marks: hostResume,
    stopWorker: async () => { m.stops++; if (m.fails) throw new Error('still pending'); m.worker = null },
    gate: (id: string, run: () => Promise<unknown>) => gate.run(id, run), sleep: async () => { now += 1_000 }, now: () => now, log: () => {}, lastStop: () => undefined,
  } as never)
  let answer: Record<string, unknown> = {}
  const session = createDaemonSessionStop({
    sessions: new Map(), cronRuntime: () => null, hostResume, sessionStopVersions: new Map(), sessionStartGate: gate, daemonBootId: () => undefined,
    acp: { heldBy: () => null }, acpRuntimeOwner: () => undefined, engines, servedStopRefusal: () => null, walnutOfHome: (home: string) => home, journaledHome: () => undefined, journaledIds: () => new Set(), logMsg: () => {},
    sendOk: (_ws: unknown, _id: unknown, data: object) => { answer = { ok: true, ...data } }, sendError: (_ws: unknown, _id: unknown, error: string, data: object) => { answer = { ok: false, error, ...data } },
  } as never)
  return Object.assign(m, {
    /** The companion's, on its way through leader.control. */
    byCompanion: (id: string) => engines.stop(ROW, id),
    /** The same one, from the server that is back. */
    byServer: async (id: string, home = HOME) => { await session.cmdStop({} as never, 1, { sid: ROW.sid, reason: 'user', stopRequestId: id, home, initiator: 'human' }); return answer },
  })
}
const DONE = { stopped: true, noop: true, reason: 'stop_already_done' }

it('a worker started after the companion\'s stop works on when the server sends that stop again, over a restart too', async () => {
  const m = machine({ pid: 11, start: '100' })
  expect(await m.byCompanion(STOP)).toEqual({ ok: true, fields: { stopped: true } })
  expect(await m.byServer(STOP)).toEqual({ ok: true, ...DONE, running: false })
  m.worker = { pid: 22 }
  expect(await m.byServer(STOP)).toMatchObject({ ok: true, ...DONE, running: true })
  const later = machine({ pid: 22, start: '200' })
  expect(await later.byServer(STOP)).toMatchObject({ ok: true, ...DONE, running: true })
  // Since when it runs is told where its start can be read (here ps's own text).
  later.worker = { pid: 33, start: new Date(Date.now() - 3_600_000).toString().replace(/^(\w{3} \w{3}) (\d\d) (\d{4}) ([\d:]{8}).*/, '$1 $2 $4 $3') }
  expect(Math.round(((await later.byServer(STOP)).startedMsAgo as number) / 60_000)).toBe(60)
  // A pid given again.
  later.worker = { pid: 11, start: '300' }
  expect(await later.byServer(STOP)).toMatchObject({ running: true })
  expect([m.stops, later.stops]).toEqual([1, 0])
  expect(await later.byServer(LATER_STOP)).toEqual({ ok: true, stopped: true })
  expect(later.worker).toBeNull()
})

it.each([['with its start read', '100'], ['with its start unread', undefined]])('a worker the first try did not end (%s) is ended by the server\'s, never answered as done', async (_name, start) => {
  const m = machine({ pid: 11, start })
  m.fails = true
  expect(await m.byCompanion(STOP)).toMatchObject({ ok: false, errorKind: 'not_confirmed' })
  expect(await m.byServer(STOP)).toMatchObject({ ok: false, error: 'stop: still pending' })
  const later = machine({ pid: 11, start: '100' })
  expect(await later.byServer(STOP)).toEqual({ ok: true, stopped: true })
  expect(later.stops).toBe(1)
})

it('a worker still being taken over is neither ended nor called done', async () => {
  const m = machine({ pid: 11, start: '100' })
  await m.byCompanion(STOP)
  const later = machine({ pid: null })
  expect(await later.byServer(STOP)).toMatchObject({ ok: false, errorKind: 'not_confirmed' })
  expect(later.stops).toBe(0)
})

it('a stop this machine never carried out ends the worker; one of another Walnut does not reach it', async () => {
  const m = machine({ pid: 11, start: '100' })
  expect(await m.byServer(STOP, '/fixture/other-home')).toEqual({ ok: true, stopped: false, reason: 'not_owned', detail: 'other_walnut' })
  expect(m.worker).not.toBeNull()
  expect(await m.byServer(STOP)).toEqual({ ok: true, stopped: true })
  expect(m.worker).toBeNull()
})
