/**
 * The person at the old leader's window (src/web/middleware/this-machine.ts isPersonAtLeaderConsole): after a leader
 * switch the old leader's console reaches the new leader as the device the handover minted for it, marked so in its
 * record (DeviceRecord.console, leader/switch/console-credential.ts; auth.ts carries the mark as `deviceConsole`). The
 * leader switch's own keys take that device as the person at a machine of the leader set: only a marked record whose
 * name matches, of a machine of `leader_switch.machines` other than this server's own, with no session and no
 * automation mark, with the experiment on, never on a follower. A device merely named `console-...` (one an older
 * version let a pairing make), a phone, and every caller with the experiment off stay out. The routes that use it are
 * in tests/web/routes/leader-hosts-*.test.ts, config.test.ts and switch-host-guard.test.ts; the guard listing them is
 * tests/web/leader-console-callers-ratchet.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-this-machine-console'))

const role = vi.hoisted(() => ({ follower: false, machine: 'machine-b' as string | null }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/server-role.js')>(),
  isFollower: () => role.follower,
}))
vi.mock('../../../src/core/machine-id.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/machine-id.js')>(),
  permitHolderId: () => role.machine,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { freshRecord, updateAuth } from '../../../src/core/device-store.js'
import { authMiddleware } from '../../../src/web/middleware/auth.js'
import { _resetAuthRateLimitForTesting } from '../../../src/web/middleware/auth-rate-limit.js'
import { isOnLeaderMachine, isPersonAtLeaderConsole, isPersonAtLeaderMachine } from '../../../src/web/middleware/this-machine.js'

/** A request on the new leader's tunnel port (never local to it), from device `device` marked as `console`'s. */
const remote = (device?: string, console?: string, headers: Record<string, string> = {}) => ({
  socket: { remoteAddress: '127.0.0.1', localPort: 1 },
  headers: { 'x-walnut-origin': 'remote-http', ...headers },
  ...(device ? { deviceName: device } : {}),
  ...(console ? { deviceConsole: console } : {}),
})

beforeEach(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  role.follower = false
  role.machine = 'machine-b'
  await updateConfig({
    experimental: { switchable_leader: true },
    leader_switch: {
      witnesses: [{ id: 'w1', dir: '/w/1' }],
      machines: [{ id: 'machine-a', home: '/a/home', standby_dir: '/a/standby', port: 4950 }, { id: 'machine-b', home: '/b/home', standby_dir: '/b/standby', port: 4951 }],
    },
  } as never)
})
afterEach(() => { fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

describe('isPersonAtLeaderConsole', () => {
  it('the minted console of another machine of the leader set is the person at that machine', async () => {
    expect(await isPersonAtLeaderConsole(remote('console-machine-a', 'machine-a'))).toBe(true)
    expect(await isPersonAtLeaderMachine(remote('console-machine-a', 'machine-a'))).toBe(true)
    expect(await isOnLeaderMachine(remote('console-machine-a', 'machine-a'))).toBe(true)
  })

  it('a name alone, a mark of another name, this server\'s own machine, a session or a script stays out', async () => {
    for (const req of [
      // Only the name: a record an older version let a pairing make.
      remote('console-machine-a'),
      // The mark of one machine on a device named for another.
      remote('console-machine-b', 'machine-a'),
      // This server's own machine: its window is local here, it needs no console.
      remote('console-machine-b', 'machine-b'),
      // A machine outside the leader set.
      remote('console-machine-c', 'machine-c'),
      remote('alice-phone'),
      remote(),
      remote('console-machine-a', 'machine-a', { 'x-walnut-caller-sid': 'sess-1' }),
      remote('console-machine-a', 'machine-a', { 'x-walnut-caller-kind': 'automation' }),
    ]) {
      expect(await isPersonAtLeaderConsole(req), JSON.stringify(req)).toBe(false)
      expect(await isPersonAtLeaderMachine(req), JSON.stringify(req)).toBe(false)
      expect(await isOnLeaderMachine(req), JSON.stringify(req)).toBe(false)
    }
  })

  it('with the experiment off, with no leader_switch section, or on a follower, the console is a device like any other', async () => {
    const c = () => remote('console-machine-a', 'machine-a')
    await updateConfig({ experimental: { switchable_leader: false } } as never)
    expect(await isPersonAtLeaderConsole(c())).toBe(false)
    await updateConfig({ experimental: { switchable_leader: true }, leader_switch: null } as never)
    expect(await isPersonAtLeaderConsole(c())).toBe(false)
    await updateConfig({ leader_switch: { witnesses: [], machines: [{ id: 'machine-a', home: '/a/home', standby_dir: '/a/s', port: 1 }] } } as never)
    expect(await isPersonAtLeaderConsole(c())).toBe(true)
    role.follower = true
    expect(await isPersonAtLeaderConsole(c())).toBe(false)
  })

  it('the person at this machine stays in, and a session on it is on this machine but not the person', async () => {
    const local = { socket: { remoteAddress: '127.0.0.1', localPort: 1 }, headers: {} }
    expect(await isPersonAtLeaderMachine(local)).toBe(true)
    const session = { socket: { remoteAddress: '127.0.0.1', localPort: 1 }, headers: { 'x-walnut-caller-sid': 'sess-1' } }
    expect(await isPersonAtLeaderMachine(session)).toBe(false)
    expect(await isOnLeaderMachine(session)).toBe(true)
  })
})

describe('through the real auth middleware', () => {
  beforeEach(() => _resetAuthRateLimitForTesting())

  /** A device record put in auth.json as the console mint does (marked) or as an older pairing could (name only). */
  async function device(name: string, mark: boolean): Promise<string> {
    return updateAuth((auth) => {
      const fresh = freshRecord(name)
      if (mark) fresh.record.console = { machine: 'machine-a' }
      auth.devices.push(fresh.record)
      return { persist: true, result: fresh.token }
    })
  }

  it('the minted console token is the person at machine A; the same name without the mark is not', async () => {
    const app = express()
    app.use('/api', authMiddleware)
    app.get('/api/probe', async (req, res) => {
      res.json({ console: await isPersonAtLeaderConsole(req), mark: (req as { deviceConsole?: string }).deviceConsole ?? null })
    })
    const minted = await device('console-machine-a', true)
    expect((await request(app).get('/api/probe').set('authorization', `Bearer ${minted}`)).body).toEqual({ console: true, mark: 'machine-a' })
    // Only the name: an older version let a pairing make one.
    fs.rmSync(`${WALNUT_HOME}/auth.json`, { force: true })
    const named = await device('console-machine-a', false)
    expect((await request(app).get('/api/probe').set('authorization', `Bearer ${named}`)).body).toEqual({ console: false, mark: null })
  })
})
