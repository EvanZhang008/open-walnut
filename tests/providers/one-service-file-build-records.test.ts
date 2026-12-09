/**
 * A one-service host's walnut file update (one-service-file-build.ts) keeps its records by its own
 * key from the launch on: the record a late answer leaves, its read back, the failure it shows and
 * the build's day off. Review of 52278abb03: both paths kept the plain daemon version there, which a
 * file build update leaves the same, so a file build the host rolled back never read as failed and
 * its day off went under the daemon version, and the next check sent it again.
 *
 * MACHINE SAFETY: no process, socket or host is touched; SSH is answered at sshExec, the host
 * network link and the host's runner are played, and every store is a temp file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { managedUpdate } = vi.hoisted(() => ({ managedUpdate: vi.fn() }))
vi.mock('../../src/providers/daemon-service-update.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), updateRemoteDaemonService: managedUpdate,
}))

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { NetDaemonUpdater, type NetUpdateLink, type NetUpdaterDeps } from '../../src/providers/daemon-net-update.js'
import type { RemoteDaemonUpdateIo } from '../../src/providers/daemon-service-update.js'
import { buildBackoffSettled } from '../../src/providers/daemon-build-backoff.js'
import { resetDaemonUpdateClaims } from '../../src/providers/daemon-update-claim.js'
import { _resetFileBuildSentForTest, _setLeaderFileBuildForTest, fileBuildDue, fileBuildSentTo, updateKeyOf, type FileBuildDue } from '../../src/providers/one-service-file-build.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { EXPECTED, MANAGED, RUNNING, TARGET, priv, state } from '../helpers/daemon-connection-update-stubs.js'

const LEADER = '0.9.4-1a2b3c4d'
const OTHER = '0.9.4-9f8e7d6c'
const GAP = { host: OTHER, leader: LEADER }
const SERVICE = { serves: 'walnut-serve' as const, serviceHome: WALNUT_HOME }
/** What a runner leaves when the new build stopped the daemon and never answered: the old one is back. */
const NOT_SERVING = {
  done: 'rc=1 tries=1 tail=serving\n',
  out: `${JSON.stringify({ ok: false, failure: { code: 'notReady', stopped: true, message: 'the new daemon never answered as ready', rollback: 'the previous service config was put back' } })}\n`,
  tail: 'outcome=serving\na daemon answers\n',
}

let stores: string[] = []
beforeEach(async () => {
  _setLeaderFileBuildForTest(LEADER)
  _resetFileBuildSentForTest()
  resetDaemonUpdateClaims()
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  stores = [path.join(os.tmpdir(), `walnut-fb-backoff-${stamp}.json`), path.join(os.tmpdir(), `walnut-fb-unread-${stamp}.json`)]
  process.env.WALNUT_BUILD_BACKOFF_FILE = stores[0]
  process.env.WALNUT_UPDATE_UNREAD_FILE = stores[1]
  vi.spyOn(log.session, 'info').mockImplementation(() => {})
  vi.spyOn(log.session, 'warn').mockImplementation(() => {})
  vi.spyOn(log.session, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  _setLeaderFileBuildForTest(undefined)
  _resetFileBuildSentForTest()
  resetDaemonUpdateClaims()
  delete process.env.WALNUT_BUILD_BACKOFF_FILE
  delete process.env.WALNUT_UPDATE_UNREAD_FILE
  for (const f of stores) await fs.rm(f, { force: true })
  managedUpdate.mockReset()
  vi.restoreAllMocks()
})

async function keptBackoff(): Promise<Array<{ expected: string; reason: string }>> {
  await buildBackoffSettled()
  return Object.values(JSON.parse(await fs.readFile(stores[0]!, 'utf8')) as Record<string, { expected: string; reason: string }>)
}

describe('SSH: a walnut file update whose answer came late', () => {
  const DIR = '/tmp/open-walnut-update.FileSsh12ab'
  const DAEMON_FILE = '/tmp/open-walnut/daemon-linux-x64'
  const KEY = updateKeyOf(EXPECTED, { leader: LEADER })

  function serviceHost(record: Map<string, string>) {
    const c = new DaemonConnection('fb-records-ssh', TARGET)
    vi.spyOn(priv(c), 'getExpectedDaemonVersion').mockReturnValue(EXPECTED)
    vi.spyOn(priv(c), 'getLocalBinaryPath').mockResolvedValue('/fixture/daemon')
    vi.spyOn(priv(c), 'deployDaemon').mockResolvedValue('node')
    vi.spyOn(priv(c), 'sshExec').mockImplementation(async (...args: unknown[]) => {
      const cmd = String(args[0])
      const read = /^if \[ -f '(\/tmp\/open-walnut-update\.[^']+)' \]/.exec(cmd)
      if (read) return record.get(read[1]!) ?? '__walnut_no_file__'
      if (cmd.includes('walnut-service-probe-done')) return MANAGED
      // The version probe as a real shell prints it: this daemon version, the serves mark, its age past the gap.
      if (cmd.includes('__WALNUT_DAEMON_AGE__')) return `${EXPECTED}\n\n__WALNUT_DAEMON_SERVES__\n\n__WALNUT_DAEMON_AGE__\n02:05:00\n`
      if (cmd.includes('uname -m')) return 'x86_64'
      if (cmd.includes('--status')) return RUNNING
      return ''
    })
    Object.assign(state(c), { _servesAs: SERVICE, _helloFileBuild: OTHER, _daemonVersion: EXPECTED, _runtime: 'node' })
    vi.spyOn(priv(c), 'serviceModeNow').mockResolvedValue({ due: false, serve: { home: WALNUT_HOME, on: true } })
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/walnut' })
    const postpone = vi.spyOn(priv(c), 'postponeUpgrade').mockImplementation(() => {})
    return { c, postpone }
  }

  it('is kept, read back, shown failed and held its day by the file build\'s key, never the daemon version alone', async () => {
    const record = new Map<string, string>([[`${DIR}/update.sh`, '#!/bin/sh\n']])
    const { c, postpone } = serviceHost(record)
    try {
      managedUpdate.mockRejectedValue(Object.assign(new Error('the update on the host did not report back within 900 s; it may still finish there'), { keepStaging: true, directory: DIR }))
      await priv(c).shouldUpgradeDaemon(DAEMON_FILE).catch(() => null)
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(state(c)._unreadUpdate).toMatchObject({ directory: DIR, expected: KEY })

      // The runner finished there: the new walnut file stopped the service and never answered; the old one is back.
      record.set(`${DIR}/update.done`, NOT_SERVING.done)
      record.set(`${DIR}/update.out`, NOT_SERVING.out)
      record.set(`${DIR}/update.tail`, NOT_SERVING.tail)
      resetDaemonUpdateClaims()
      await expect(priv(c).readBackUnreadUpdate()).resolves.toBe('read')
      expect(state(c)._realDirFail).toMatchObject({ expected: KEY, reason: expect.stringContaining('never answered as ready') })
      expect(await keptBackoff()).toEqual([expect.objectContaining({ expected: KEY })])
      // The host still runs this daemon version from the other walnut file: the update failed.
      state(c)._connected = true
      expect(c.daemonUpdateView).toMatchObject({ state: 'failed', message: expect.stringContaining('never answered as ready') })

      // The next decision past the cooldown: held its day, nothing sent.
      state(c)._lastUpgradeAttempt = null
      await priv(c).shouldUpgradeDaemon(DAEMON_FILE).catch(() => null)
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(String(postpone.mock.calls.at(-1)?.[0])).toMatch(/did not stay serving/)
      expect(postpone.mock.calls.at(-1)?.[1]).toBe(KEY)
    } finally {
      state(c)._connected = false
      c.disconnect()
    }
  })
})

describe('the host network: a walnut file update read back once the host returned', () => {
  const NEW = 'walnut-daemon-288f4bee1ea6'
  const KEY = updateKeyOf(NEW, { leader: LEADER })
  const DIR = '/tmp/open-walnut-update.FileNet12ab'
  const EXE = '/home/u/.local/share/open-walnut/daemon/versions/a/walnut'
  const CAPS = new Set(['host-exec-v1', 'host-exec-v2', 'fs-write-part-v1', 'service-update-v1', 'host-facts-v1', 'net-v1'])

  /** A one-service host on NEW from the other walnut file: it drops the link at the launch, and answers fs.read from `files` once back. */
  function awayLink(files: Map<string, string>): NetUpdateLink {
    const conn: NetUpdateLink = {
      host: 'fb-records-net', connected: true, daemonVersion: NEW, daemonStartup: 'service', serviceExecutable: EXE, fileBuildGap: GAP,
      hasCapability: (cap) => CAPS.has(cap),
      async send(cmd, params) {
        if (cmd === 'exec.list') return { ok: true, jobs: [] }
        if (cmd === 'fs.writePart') return { ok: true, done: true, sha256: params?.sha256 }
        if (cmd === 'fs.read') {
          if (!conn.connected) throw new Error('DaemonConnection not connected to fb-records-net')
          const data = files.get(String(params?.path))
          return data === undefined ? { ok: false, error: 'ENOENT' } : { ok: true, data }
        }
        if (cmd === 'exec.run') {
          const line = Array.isArray(params?.argv) ? String((params.argv as string[])[2]) : String(params?.command)
          if (line.includes('walnut daemon status')) return { ok: true, exitCode: 0, output: JSON.stringify({ installed: true, foreign: false, scope: 'user' }) }
          if (line.includes('update.go')) {
            (conn as { connected: boolean }).connected = false
            return { ok: true, exitCode: 0, output: 'walnut-update-started pid=4242 group=4242 own=4100' }
          }
          if (line.includes('rm -rf')) return { ok: true, exitCode: 0, output: '' }
        }
        return { ok: false, error: `unexpected ${cmd}` }
      },
    }
    return conn
  }

  it('fails, and holds its day, by the file build\'s key while the host still runs the other walnut file', async () => {
    const files = new Map<string, string>()
    const conn = awayLink(files)
    const update = vi.fn(async (_s: unknown, _v: unknown, io: RemoteDaemonUpdateIo) => {
      await io.serviceUpdate!({ command: `${DIR}/walnut walnut daemon update --yes --scope user --executable ${DIR}/walnut --serve`, directory: DIR, executable: `${DIR}/walnut`, scope: 'user' })
      return 'applied' as const
    })
    const fileBuild = async (requested: boolean): Promise<FileBuildDue> => fileBuildDue({
      serves: SERVICE, home: WALNUT_HOME, host: OTHER, leader: LEADER, hostKey: conn.host, sent: fileBuildSentTo([conn.host]), requested,
    })
    const deps: NetUpdaterDeps = {
      conn, kind: () => 'net', testServer: () => false, follower: () => false, expectedVersion: () => NEW, hold: () => null, cooldownMs: 60 * 60_000,
      busy: async () => null, autofixOff: async () => null, target: async () => 'linux-x64',
      source: (async (_t: string, _e: string, _say: unknown, o: { walnutFile: boolean }) => (o.walnutFile ? { gz: Buffer.from('gz'), id: LEADER } : { file: '/srv/daemon-linux-x64' })) as never,
      update: update as unknown as NetUpdaterDeps['update'], settleMs: 0, recheckMs: 20, env: {}, io: { pollMs: 5, waitMs: 60 },
      mode: { read: async () => ({ due: false, serve: { home: WALNUT_HOME, on: true } }), asked: vi.fn(), unfit: vi.fn() },
      fileBuild,
    }
    const u = new NetDaemonUpdater(deps)
    try {
      u.schedule(0)
      await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
      expect(update).toHaveBeenCalledTimes(1)
      expect(u.view).toMatchObject({ state: 'updating' })

      files.set(`${DIR}/update.done`, NOT_SERVING.done)
      files.set(`${DIR}/update.out`, NOT_SERVING.out)
      files.set(`${DIR}/update.tail`, NOT_SERVING.tail)
      ;(conn as { connected: boolean }).connected = true
      u.schedule(0)
      await vi.waitFor(() => expect(u.view).toMatchObject({ state: 'failed' }))
      expect(await keptBackoff()).toEqual([expect.objectContaining({ expected: KEY, reason: expect.stringContaining('never answered as ready') })])
      // A server restarted since (a deploy) reads the day off from disk: held, nothing goes up.
      u.stop()
      const next = new NetDaemonUpdater(deps)
      try {
        next.schedule(0)
        await vi.waitFor(() => expect(next.state.message).toMatch(/did not stay serving/))
        expect(update).toHaveBeenCalledTimes(1)
      } finally {
        next.stop()
      }
    } finally {
      u.stop()
    }
  })
})
