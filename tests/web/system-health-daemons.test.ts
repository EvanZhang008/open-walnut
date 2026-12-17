/**
 * Every system:health answer lists the hosts in Settings NOW (src/web/system-health-daemons.ts).
 *
 * The web app takes each system:health push whole (web/src/hooks/useSystemHealth.ts), and the
 * bell's problem rows walk its host list (NotificationProblems.tsx useProblemHosts). A push used
 * to carry the list the last daemon connect edge stored, while GET read it afresh, so any push
 * after Settings changed with no connect edge (a host that fails to connect; the browser
 * specs' host fixture) emptied the bell's Remote hosts block until a reload, and one after a
 * host left Settings put it back (2026-12-16: host-problems-settings.spec.ts C7 in main CI, the
 * bell empty after a draft's re-check of this machine's Claude Code pushed the server's
 * start-up list).
 *
 *   ratchet   every system:health push leaves through server.ts broadcastSystemHealth, which
 *             reads the list first; a new direct broadcast fails here
 *   rows      the list is read from the config at each call, the pool's link state beside it
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const config = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
const pool = vi.hoisted(() => ({ current: [] as Array<{ host: string; connected: boolean; bridgeConnected?: boolean | null }> }))

vi.mock('../../src/core/config-manager.js', () => ({ getConfig: vi.fn(async () => config.current) }))
vi.mock('../../src/providers/daemon-connection.js', () => ({ getDaemonPoolStatus: vi.fn(() => pool.current) }))

import { daemonHealthRows } from '../../src/web/system-health-daemons.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...tsFiles(p))
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/** Every place in src/ that sends system:health, as `file:enclosing function`. */
function healthPushSites(): string[] {
  const push = /(?:broadcastEvent|\.emit)\(\s*(?:EventNames\.SYSTEM_HEALTH|['"`]system:health['"`])/g
  const sites: string[] = []
  for (const file of tsFiles(path.join(ROOT, 'src'))) {
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(push)) {
      const before = src.slice(0, m.index)
      const fn = [...before.matchAll(/(?:function\s+(\w+)|const\s+(\w+)\s*=\s*(?:async\s*)?\()/g)].pop()
      sites.push(`${path.relative(ROOT, file)}:${fn?.[1] ?? fn?.[2] ?? '?'}`)
    }
  }
  return sites
}

describe('system:health pushes', () => {
  it('leave only through broadcastSystemHealth, which reads the host list first', () => {
    expect(healthPushSites()).toEqual(['src/web/server.ts:broadcastSystemHealth'])
    const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    const body = server.slice(server.indexOf('export async function broadcastSystemHealth'))
    const end = body.indexOf('\n}\n')
    expect(body.slice(0, end)).toMatch(/systemHealth\.daemons = await daemonHealthRows\(\)[\s\S]*broadcastEvent\('system:health'/)
  })

  it('follow every config change that carries the hosts, whichever subscriber its emitter named', () => {
    // A discovered host's yes, a host server's settings and the test fixture emit their change to
    // web-ui only, and an edit of config.yaml outside Walnut carries only its key: a global follower
    // pushes the health for each, so the bell lists a host the moment it is in the config.
    const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    const at = server.indexOf("bus.subscribe('health-hosts-follow'")
    expect(at).toBeGreaterThan(-1)
    const body = server.slice(at, server.indexOf('\n  }, {', at) + 80)
    expect(body).toMatch(/Object\.hasOwn\(data\?\.config \?\? \{\}, 'hosts'\) \|\| data\?\.key === 'config\.yaml'/)
    expect(body).toMatch(/broadcastSystemHealth\(\)/)
    expect(body).toMatch(/global: true, interest: \[EventNames\.CONFIG_CHANGED\]/)
  })

  it('GET /api/system/health reads the same rows, never the shared copy', () => {
    const route = fs.readFileSync(path.join(ROOT, 'src/web/routes/system.ts'), 'utf8')
    expect(route).toMatch(/const daemons = await daemonHealthRows\(\)/)
    expect(route).toMatch(/else delete response\.daemons/)
  })
})

describe('daemonHealthRows', () => {
  beforeEach(() => {
    config.current = {}
    pool.current = []
  })

  it('lists the hosts of the config as it is at each call, with their link state', async () => {
    config.current = { hosts: { devbox: { hostname: 'dev.example.test' } } }
    pool.current = [{ host: 'devbox', connected: true, bridgeConnected: false }]
    expect(await daemonHealthRows()).toEqual([{ host: 'devbox', label: 'dev.example.test', connected: true, bridgeConnected: false }])

    // A host added in Settings that never connects (no connect edge) is in the next answer.
    config.current = { hosts: { devbox: { hostname: 'dev.example.test' }, keybox: { hostname: 'key.example.test', label: 'Key box' } } }
    expect((await daemonHealthRows()).map((r) => [r.host, r.label, r.connected, r.bridgeConnected])).toEqual([
      ['devbox', 'dev.example.test', true, false],
      ['keybox', 'Key box', false, null],
    ])

    // And one removed is gone from it.
    config.current = { hosts: { keybox: { hostname: 'key.example.test', label: 'Key box' } } }
    expect((await daemonHealthRows()).map((r) => r.host)).toEqual(['keybox'])
    config.current = {}
    expect(await daemonHealthRows()).toEqual([])
  })
})
