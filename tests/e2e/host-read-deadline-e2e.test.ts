/**
 * Session history and Changes answer within a deadline while the session's
 * host never answers (core/hosts/remote-read-bound.ts).
 *
 * Two silent hosts, the shape a hung companion or a half-open SSH path has:
 *  - Cloud: the paired companion is a TCP listener that accepts and never
 *    replies, so the tunnel upgrade hangs until its own 30s timeout;
 *  - devbox, an SSH host: `ssh` on PATH is a stand-in that never answers and
 *    exits by itself after 15s (no real ssh runs, nothing leaves this machine).
 * The gate measured 44.5s (history) and 60.4s (Changes) behind such a host.
 * Now: the request that starts a dial waits at most 5s, and every request
 * while that dial runs answers at once, from cache or degraded. The Files
 * listing and the folder picker (list-dirs without `pending`) are held to the
 * same bound; they took 15 to 30s and named the Cloud host by its internal alias.
 * So are file content, the slash palette, images, the plan and subagent reads,
 * the service preview and the code-server embed. Quick-start's "create the
 * folder" is a user action and waits for the dial (15s at most), then names the
 * host by its label. A companion that was connected and then went silent is
 * host-read-silent-link-e2e.test.ts.
 *
 * No real ssh is reachable: HOME is a throwaway home (no real ~/.ssh/config, so
 * none of its hosts is discovered) and the only ssh on PATH are stand-ins
 * (tests/helpers/isolate-ssh.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-read-deadline'))

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { CLOUD_BOX_HOST_ALIAS, getCloudBoxState } from '../../src/core/hosts/cloud-box-host.js'
import { watchHostReadsForTest, type HostReadStep } from '../../src/core/hosts/remote-read-bound.js'
import { log } from '../../src/logging/index.js'

let base = ''
let primaryPort = 0
let silent: net.Server
const held = new Set<net.Socket>()
let silentPort = 0
const pidFile = () => path.join(base, 'fake-ssh.pids')
const savedPath = process.env.PATH
let isolation: SshIsolation | null = null

const CLOUD_SID = '11111111-2222-4333-8444-555555555555'
const SSH_SID = '66666666-7777-4888-9999-000000000000'

const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${primaryPort}${p}`, init)

/** Every step a bound host read took (remote-read-bound.ts watchHostReadsForTest), in order. */
const steps: Array<{ host: string; step: HostReadStep }> = []

/**
 * `p` read on `host`, with the steps its bound reads took on that host. No time is held to a
 * number: a busy machine is slow. Which path a read took is what tells waiting from not.
 */
async function timed(p: string, host: string, init?: RequestInit): Promise<{ status: number; text: string; body: Record<string, unknown>; found: HostReadStep[] }> {
  const from = steps.length
  const r = await api(p, init)
  const text = await r.text()
  const body = (() => { try { return JSON.parse(text) as Record<string, unknown> } catch { return {} } })()
  return { status: r.status, text, body, found: steps.slice(from).filter((x) => x.host === host).map((x) => x.step) }
}

/**
 * The read never waited on the host: it went through the bound, and every bound read found the
 * host dialling or failing fast. 'cold' is the one state in which a read waits on the dial (at
 * most the cap); a read that waited out a whole dial first finds it failed: 'fails-fast' with
 * "Can't reach", or 'cold' again.
 */
function answeredAtOnce(r: { found: HostReadStep[] }, what: string): void {
  expect(r.found.length, `${what}: no bound read on the host`).toBeGreaterThan(0)
  expect(r.found, what).not.toContain('cold')
}

beforeAll(async () => {
  watchHostReadsForTest((host, step) => steps.push({ host, step }))
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-host-read-deadline-'))
  isolation = isolateFromRealSsh(base)
  silent = net.createServer((s) => { held.add(s); s.on('close', () => held.delete(s)); s.on('error', () => {}) })
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
  silentPort = (silent.address() as net.AddressInfo).port

  // `ssh` for this process: never answers, gone by itself after 15s.
  const bin = path.join(base, 'bin')
  await fsp.mkdir(bin, { recursive: true })
  // Its own sleep ends with it (TERM from an execFile timeout) or on its own.
  const pids = JSON.stringify(pidFile())
  await fsp.writeFile(path.join(bin, 'ssh'), [
    '#!/bin/sh',
    `echo $$ >> ${pids}`,
    'sleep 14 &',
    'child=$!',
    `echo $child >> ${pids}`,
    "trap 'kill $child 2>/dev/null; exit 255' TERM INT HUP",
    'wait $child',
    'exit 255',
    '',
  ].join('\n'), { mode: 0o755 })
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`

  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), [
    'version: 1', 'user:', '  name: Tester', 'defaults:', '  priority: none',
    'hosts:', '  devbox:', '    hostname: 127.0.0.1', `    port: ${silentPort}`, '    label: Dev box', '',
  ].join('\n'))
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${silentPort}`, { mac: 'mac-device-token', primaryMachine: 'machine-token' })

  const server = await startServer({ port: 0, dev: true })
  primaryPort = (server.address() as net.AddressInfo).port
  await createSessionRecord(CLOUD_SID, 'task-cloud', 'Tests', '/srv/projects/alpha', { host: CLOUD_BOX_HOST_ALIAS })
  await createSessionRecord(SSH_SID, 'task-ssh', 'Tests', '/home/dev/projects/beta', { host: 'devbox' })
}, 180_000)

afterAll(async () => {
  watchHostReadsForTest(null)
  try { await stopServer() } catch { /* already down */ }
  for (const s of held) s.destroy()
  await new Promise<void>((r) => silent.close(() => r()))
  // The stand-in ssh processes end by themselves; wait for every one (never signal
  // them), the ones a dial still in flight starts after the stop included: the
  // ControlMaster's ends at 14s and its fallback `ssh ... sh -s` follows at once.
  // Only then may `ssh` stop meaning the stand-in, or that fallback would run the
  // next ssh on PATH (the real one, before tests/setup/exec-guard.ts).
  const pids = () => fs.existsSync(pidFile()) ? fs.readFileSync(pidFile(), 'utf-8').split('\n').map(Number).filter((n) => n > 1) : []
  const alive = (p: number) => { try { process.kill(p, 0); return true } catch { return false } }
  const end = Date.now() + 60_000
  let quietSince = 0
  while (Date.now() < end) {
    if (pids().some(alive)) quietSince = 0
    else if (!quietSince) quietSince = Date.now()
    else if (Date.now() - quietSince >= 2_000) break
    await new Promise((r) => setTimeout(r, 250))
  }
  process.env.PATH = savedPath
  isolation?.restore()
  expect(pids().filter(alive)).toEqual([])
}, 90_000)

describe.each([
  ['Cloud (a companion that accepts TCP and never answers)', CLOUD_SID, 'Cloud', CLOUD_BOX_HOST_ALIAS],
  ['an SSH host that never answers', SSH_SID, 'Dev box', 'devbox'],
])('%s', (_label, sid, hostLabel, host) => {
  it('history: the request that starts the dial waits at most the cap, then answers stale; the next ones at once', async () => {
    if (sid === CLOUD_SID) expect(getCloudBoxState()).not.toBeNull()
    const first = await timed(`/api/sessions/${sid}/history?tail=400`, host)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ messages: [], total: 0, stale: true, staleReason: `Reconnecting to ${hostLabel}` })
    // The dial outlasts the cap (14s and more, 30s for Cloud): each read that found the host cold
    // was answered by the cap, not by the dial's end.
    expect(first.found.length).toBeGreaterThan(0)
    expect(first.found.filter((x) => x === 'answered-at-cap')).toHaveLength(first.found.filter((x) => x === 'cold').length)

    const second = await timed(`/api/sessions/${sid}/history?tail=400`, host)
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({ stale: true, staleReason: `Reconnecting to ${hostLabel}` })
    answeredAtOnce(second, 'second history')

    // A delta never gets a stale total: it fails in place, fast, as the reconnecting
    // 503 every other read answers while the dial runs (gate links F9: it was 502).
    const delta = await timed(`/api/sessions/${sid}/history?since=3`, host)
    expect(delta.status).toBe(503)
    expect(delta.body).toMatchObject({ code: 'host_reconnecting' })
    answeredAtOnce(delta, 'history delta')
  }, 60_000)

  it('Changes and the v1 reads answer 503 host_reconnecting at once while the dial runs', async () => {
    const changes = await timed(`/api/sessions/${sid}/changes?light=1&swr=1`, host)
    expect(changes.status).toBe(503)
    expect(changes.body).toEqual({ error: `Reconnecting to ${hostLabel}`, code: 'host_reconnecting' })
    answeredAtOnce(changes, 'changes')

    const file = await timed(`/api/sessions/${sid}/changes/file?path=${encodeURIComponent('/srv/projects/alpha/README.md')}`, host)
    expect(file.status).toBe(503)
    answeredAtOnce(file, 'changes file')

    for (const p of [`/api/v1/sessions/${sid}/history?tail=100`, `/api/v1/sessions/${sid}/changes?light=1`]) {
      const r = await timed(p, host)
      expect(r.status, p).toBe(503)
      expect((r.body.error as { code?: string } | undefined)?.code, p).toBe('host_reconnecting')
      answeredAtOnce(r, p)
    }
  }, 60_000)

  it('the Files listing and the folder picker answer within the bound, in the host\'s own name', async () => {
    const dir = sid === CLOUD_SID ? '/srv/projects/alpha' : '/home/dev/projects/beta'
    for (const p of [
      `/api/files/list?host=${host}&path=${encodeURIComponent(dir)}`,
      `/api/files/list?host=${host}&path=${encodeURIComponent(dir)}&sessionId=${sid}&cwd=${encodeURIComponent(dir)}`,
      `/api/sessions/list-dirs?host=${host}&prefix=${encodeURIComponent(`${dir}/`)}`,
    ]) {
      const r = await timed(p, host)
      expect(r.status, p).toBe(503)
      expect(r.body, p).toEqual({ error: `Reconnecting to ${hostLabel}`, code: 'host_reconnecting' })
      answeredAtOnce(r, p)
      expect(JSON.stringify(r.body), p).not.toContain(CLOUD_BOX_HOST_ALIAS)
    }
    const v1 = await timed(`/api/v1/sessions/list-dirs?host=${host}&prefix=${encodeURIComponent(`${dir}/`)}`, host)
    expect(v1.status).toBe(503)
    expect(v1.body).toEqual({ error: { code: 'host_reconnecting', message: `Reconnecting to ${hostLabel}` } })
    answeredAtOnce(v1, 'v1 list-dirs')
  }, 60_000)
})

// After every case above, so their timing (the first dial, then "Reconnecting")
// is the one they were written for; by now each host is dialling or its
// failure is cached.
describe.each([
  ['Cloud', CLOUD_SID, 'Cloud', CLOUD_BOX_HOST_ALIAS],
  ['the SSH host', SSH_SID, 'Dev box', 'devbox'],
])('%s, the rest of its reads', (_label, sid, hostLabel, host) => {
  // While the dial runs, or once it failed and the failure is cached: either way
  // the host cannot be reached now, and no read waits for it.
  it('every other read on the host answers at once while it cannot be reached, in its own name', async () => {
    const dir = sid === CLOUD_SID ? '/srv/projects/alpha' : '/home/dev/projects/beta'
    const e = encodeURIComponent
    const alias = new RegExp(`\\b${host}\\b`)
    const post = (body?: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const v1Code = (b: Record<string, unknown>) => (b.error as { code?: string } | undefined)?.code
    const rows: Array<[string, string, RequestInit | undefined, (s: number, b: Record<string, unknown>) => void]> = [
      // The viewer's payload carries its failure in `error`, as it always has.
      ['file-content', `/api/file-content?path=${e(`${dir}/README.md`)}&host=${host}`, undefined, (s, b) => { expect(s).toBe(200); expect(b.content ?? null).toBeNull(); expect(String(b.error)).toContain(hostLabel) }],
      ['slash palette', `/api/slash-commands?host=${host}&cwd=${e(dir)}&fresh=1`, undefined, (s, b) => { expect(s).toBe(200); expect(b.degraded).toBe(true) }],
      ['session slash palette', `/api/sessions/${sid}/slash-commands?fresh=1`, undefined, (s, b) => { expect(s).toBe(200); expect(b.degraded).toBe(true) }],
      ['v1 media', `/api/v1/media?path=${e(`${dir}/pic.png`)}&session=${sid}`, undefined, (s) => expect(s).toBe(404)],
      // (A host that cannot be reached has not said whether it has the file: the chat asks again.)
      ['local-image', `/api/local-image?path=${e(`${dir}/shot.png`)}&host=${host}`, undefined, (s, b) => { expect(s).toBe(503); expect(b.code).toBe('host_reconnecting') }],
      ['v1 plan', `/api/v1/sessions/${sid}/plan`, undefined, (s, b) => { expect(s).toBe(503); expect(v1Code(b)).toBe('host_reconnecting') }],
      // A lane the session never had: empty, or the degraded answer.
      ['v1 subagent history', `/api/v1/sessions/${sid}/subagent/abc123/history`, undefined, (s, b) => { expect([200, 503]).toContain(s); if (s === 503) expect(v1Code(b)).toBe('host_reconnecting') }],
      ['service preview', `/api/sessions/${sid}/service-preview`, post({ url: 'http://localhost:8080/' }), (s, b) => { expect(s).toBe(503); expect(b.code).toBe('host_reconnecting') }],
      ['vscode embed', `/api/sessions/${sid}/vscode-embed?install=false`, post(), (s, b) => { expect(s).toBe(503); expect(b.code).toBe('host_reconnecting') }],
    ]
    for (const [name, p, init, check] of rows) {
      const r = await timed(p, host, init)
      check(r.status, r.body)
      answeredAtOnce(r, name)
      expect(r.text, name).not.toMatch(alias)
    }
  }, 60_000)

  it('quick-start\'s "create the folder" waits for the dial as a send does, then says so in the host\'s name', async () => {
    const dir = sid === CLOUD_SID ? '/srv/projects/alpha' : '/home/dev/projects/beta'
    // The timers armed while it runs, and what it logged: which limit held its wait, and what ended it.
    const armed: number[] = []
    const realSetTimeout = globalThis.setTimeout
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      armed.push(Number(ms ?? 0))
      return realSetTimeout(fn, ms, ...rest)
    }) as typeof setTimeout)
    const said = vi.spyOn(log.web, 'info')
    let r: Response
    try {
      r = await api('/api/sessions/quick-start', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd: `${dir}/fresh-dir`, host, createCwd: true, message: 'never sent', overrideReadiness: true }),
      })
    } finally {
      timers.mockRestore()
    }
    const lines = said.mock.calls.filter(([msg]) => msg === 'quick-start createCwd answered reconnecting').map(([, data]) => data as Record<string, unknown>)
    said.mockRestore()
    const body = await r.json() as { error?: string; code?: string }
    expect(body.error).not.toMatch(new RegExp(`\\b${host}\\b`))
    if (r.status === 409) {
      // The pool had just learned the link does not answer (it fails fast): the
      // Start gate says so at once instead of redialling into the same silence.
      // It never reached the folder step, so it never waited for the dial.
      expect(body.code).toBe('host_unreachable')
      expect(body.error).toContain(hostLabel)
      expect(lines).toEqual([])
      return
    }
    // The link, not the folder: the reconnecting category (gate links F10).
    expect(r.status).toBe(503)
    expect(body.code).toBe('host_reconnecting')
    expect(body.error).toBe(`Reconnecting to ${hostLabel}, so the folder was not created. Try again in a moment.`)
    // A user action, not a background read: its wait for the dial is held to the 15s it always
    // waited (ensure-cwd.ts), and the answer came before the mkdir was asked of the host.
    expect(armed).toContain(15_000)
    expect(lines).toEqual([expect.objectContaining({ host, sent: false })])
  }, 60_000)
})
