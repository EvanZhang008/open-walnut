/**
 * A host_exec_read long-poll in flight when the server restarts ends with the job's answer
 * (src/ops/restart-ride.ts), through a REAL server: started, stopped mid-read (the stop cuts the
 * host link under the read, as a deploy does), started again on the same port. 2026-12-01: 53
 * such reads that came over HTTP ended `server_restarting` at one day's deploys, each one the
 * next server would have answered seconds later.
 *
 * Real: the server (twice), the op executor and the client ride, the grants, the host core with
 * a real /bin/sh. Fake: only the transport to the target host, which runs the host core
 * in-process and survives the restart, as a host's daemon does.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { guardedPath } from '../setup/exec-guard.js'
import { testMatcherStart } from '../helpers/wait-matcher.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-exec-read-restart-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { executeOp, type OpOutcome } from '../../src/ops/index.js'
import { executeOpRidingRestart } from '../../src/ops/restart-ride.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import * as daemonConnections from '../../src/providers/daemon-connection.js'
import { createHostExec } from '../../src/providers/host-exec-core.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { resetHostExecForTest } from '../../src/core/hosts/host-exec.js'
import * as sendCore from '../../src/core/sessions/session-send-core.js'

const SID = 'host-exec-read-restart-session'
let server: HttpServer | null = null
let port = 0
let hostRoot = ''
let core: ReturnType<typeof createHostExec> | null = null
/** The host link is down (the stopping server closed it): every send fails as a closed socket does. */
let linkDown = false
/** Reads the host holds now; the stop's link close rejects each. */
const heldReads = new Set<(err: Error) => void>()

function apiBase(): string { return `http://127.0.0.1:${port}/api/v1` }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  hostRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-read-restart-')))
  await fs.mkdir(path.join(hostRoot, 'home'), { recursive: true })
  core = createHostExec({
    spawn: (await import('node:child_process')).spawn,
    killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home: path.join(hostRoot, 'home'), taskDirRoot: path.join(hostRoot, 'tasks'),
    stateDir: path.join(hostRoot, 'state'), env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: path.join(hostRoot, 'home') },
    promptProbe: null, matcher: testMatcherStart(),
  })
  const hostCore = core
  const jobbox = {
    connected: true, hostKey: 'jobbox', connect: async () => {}, taskDirRoot: path.join(hostRoot, 'tasks'),
    hasCapability: (c: string) => ['host-exec-v1', 'host-exec-v2', 'task-dir-v1', 'host-exec-wait-v1', 'host-exec-group-v1'].includes(c),
    send: async (cmd: string, params: Record<string, unknown> = {}) => {
      if (linkDown) throw new Error('socket closed')
      const op = cmd.slice('exec.'.length) as 'run' | 'read' | 'kill' | 'list'
      const fn = cmd.startsWith('exec.') ? hostCore[op] as ((p: unknown) => Promise<Record<string, unknown>>) | undefined : undefined
      if (!fn) return { ok: false, error: `${cmd} failed: not in this fake` }
      const run = fn(params).then((r) => ({ ok: true, ...r }), (err: Error & { code?: string }) => ({ ok: false, error: `${cmd} failed: ${err.message}`, code: err.code }))
      if (op !== 'read') return run
      // A read the host holds: a link that closes under it fails it, as a closed socket does.
      let cut: (err: Error) => void = () => {}
      const closed = new Promise<never>((_, reject) => { cut = reject })
      heldReads.add(cut)
      try { return await Promise.race([run, closed]) } finally { heldReads.delete(cut) }
    },
  }
  // The caller's own host answers nothing.
  const devbox = { connected: true, hostKey: 'devbox', connect: async () => {}, hasCapability: () => false, send: async () => ({ ok: false, error: 'unknown command' }) }
  const fakes: Record<string, unknown> = { jobbox, devbox }
  const real = daemonConnections.getDaemonConnection
  vi.spyOn(daemonConnections, 'getDaemonConnection').mockImplementation(async (key, target) =>
    Object.hasOwn(fakes, key) ? fakes[key] as daemonConnections.DaemonConnection : real(key, target))
  vi.spyOn(sendCore, 'deliverToSession').mockImplementation((async () => ({ ok: true })) as never)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  await updateConfig({ hosts: { devbox: { hostname: 'devbox.example' }, jobbox: { hostname: 'jobbox.example' } } } as never)
  const created = await fetch(`${apiBase()}/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Run the long build' }) })
  expect(created.ok).toBe(true)
  const task = await created.json() as { task?: { id: string }; id?: string }
  // A task's session on a registered host: it runs on another registered host with no letter.
  await createSessionRecord(SID, task.task?.id ?? task.id!, '', '/home/me/build', { host: 'devbox', title: 'build', initialProcessStatus: 'stopped' } as never)
}, 120_000)

afterAll(async () => {
  linkDown = false
  core?.close()
  if (server) await stopServer()
  vi.restoreAllMocks()
  resetHostExecForTest()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (hostRoot) await fs.rm(hostRoot, { recursive: true, force: true }).catch(() => {})
})

describe('a host_exec_read in flight across a server restart', () => {
  it('ends with the job\'s answer from the next server, not server_restarting', async () => {
    const callerOf = { apiBase: apiBase(), origin: LOCAL_ORIGIN, callerSid: SID }
    const started = await executeOp('host_exec', { host: 'jobbox', command: 'sleep 3; echo ride-answer', background: true }, { ...callerOf, callId: 'oc-read-restart-start' })
    expect(started).toMatchObject({ ok: true })
    const jobId = String((started as { result: { jobId?: unknown } }).result.jobId)
    expect(jobId).toMatch(/^hx-/)

    // Each try the ride makes, and what it got.
    const tries: OpOutcome[] = []
    const execute = (async (...a: Parameters<typeof executeOp>) => {
      const r = await executeOp(...a)
      tries.push(r)
      return r
    }) as typeof executeOp
    const reading = executeOpRidingRestart('host_exec_read', { host: 'jobbox', job_id: jobId, offset: 0, wait_ms: 20_000 }, { ...callerOf, callId: 'oc-read-restart-read' }, { execute, say: () => {}, env: {} })

    // The host holds the read; then the deploy's stop begins and closes the host link under it.
    await vi.waitFor(() => expect(heldReads.size).toBe(1), { timeout: 10_000, interval: 50 })
    const stopping = stopServer()
    linkDown = true
    for (const cut of [...heldReads]) cut(new Error('socket closed'))
    await stopping
    server = null
    // The stopping server answered the read it cut short: the server restarts, the host is fine.
    await vi.waitFor(() => expect(tries[0]).toMatchObject({ ok: false, status: 503, code: 'server_restarting' }), { timeout: 10_000, interval: 50 })

    // The next server, on the same port, with the host link back.
    linkDown = false
    server = await startServer({ port, dev: true })

    const r = await reading
    expect(r).toMatchObject({ ok: true })
    const answer = JSON.stringify((r as { result: unknown }).result)
    expect(answer).toContain('ride-answer')
    expect((r as { result: { running?: unknown } }).result.running).toBe(false)
    // One read cut short, then the next server's answer; every try in between found no server yet.
    expect(tries.length).toBeGreaterThanOrEqual(2)
    expect(tries.at(-1)).toBe(r)
  }, 120_000)
})
