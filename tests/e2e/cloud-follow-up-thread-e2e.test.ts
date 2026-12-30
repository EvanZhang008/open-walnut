/**
 * A phone Follow up on a lead's thread, through the cloud companion, lands in that thread on every
 * way the send takes (core/org/thread-follow-up-intent.ts), end to end:
 *
 *   phone (fetch, phone token)
 *     └─▶ companion (real child process, WALNUT_CLOUD_MODE=1)
 *           ├─ /bridge ◀── __local__ : the Mac's own daemon (real)
 *           └─ /bridge ◀── devbox    : the host's daemon (real standalone daemon)
 *   Mac (this process, startServer) ──DaemonConnection──▶ link proxy ──▶ host daemon
 *
 * The lead's session runs on the host. Every Follow up below names a thread the lead marked
 * `answered`, and NONE is announced first (the phone's `PUT .../follow-ups/:messageId`): the thread
 * must ride the send itself.
 *
 *   relayed at once        everything up: the companion's frame names the thread (a': the announce
 *                          never arrived)
 *   held, then replayed    the host off the companion's bridge: the send is banked with its thread,
 *                          and the sweep's relay names it when the host is back (b). The Mac's
 *                          memory of announces is cleared in between: a restart of the Mac loses
 *                          exactly that memory, and nothing else on this path lives in it (b')
 *   a held thing           words typed in the box of a thing a close left him name it and no thread
 *                          (sessions/hold-box.ts): each way above ends that thing alone on the Mac
 *   a retry                the phone's resend of the same id is one message, one turn
 *   delivered directly     the Mac's link to the host severed, the host on the companion's bridge:
 *                          the host's direct path takes it at once (c), the companion journals it,
 *                          and the Mac files it when it drains the companion; a send with no thread
 *                          is filed by Walnut's pick; the link's return delivers nothing again
 *
 * Each case checks the lead's Threads on the Mac: the message is in the pressed thread as a
 * follow-up, that thread no longer reads `answered` (his view drops it), and no other thread got it.
 *
 * Load-bearing, all real: the companion's routes, bank, sweep and bridge registry, both daemons'
 * bridge sockets and the host daemon's relay, the Mac's relay handler, its queue and its Threads.
 * Mocked: the claude CLI only (tests/providers/mock-claude.mjs behind a shim on the host's own PATH).
 * Stand-in: the Mac's link to the host is a direct WebSocket through a proxy instead of ssh; the
 * Mac's restart (b') is the reset of the one in-memory store it would lose.
 *
 * Isolation: one temp base; every server and daemon has its own HOME, data dir and daemon dir;
 * nothing is copied from the user's data; the garden data is invented.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { startSilentLinkProxy, type SilentLinkProxy } from '../helpers/silent-link-proxy.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-cloud-follow-up-thread'))

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { testBun } from '../helpers/bun-runtime.js'
import { guardedPath } from '../setup/exec-guard.js'
import { accountInfo } from '../../src/lib/account.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BUN = testBun()
const MOCK_CLI = path.join(REPO_ROOT, 'tests/providers/mock-claude.mjs')
const HOST = 'devbox'
const HOST_LABEL = 'Garden box'

let base = ''
let replica: CloudBoxReplica
let primaryPort = 0
let proxy: SilentLinkProxy
let hostDaemon: { proc: ChildProcess; dir: string; port: number } | null = null
const hostDirs = { home: '', daemon: '', streams: '', cwd: '' }
let guardDir = ''
let leadId = ''
/**
 * The Mac's link to the host: `up` false holds its redial until it is set again, as a dead ssh does.
 * A test's end lets the redials it held fail, as a dead dial's own timeout does, and dials fail at
 * once until the next test: a read a test set off (a Threads page's answer read joins the redial)
 * ends with that test (tests/setup/kept-work-end.ts), never in the next one when the link is back.
 */
const link = { up: true, hang: true, back: null as null | (() => void), whenUp: Promise.resolve() }
function setLink(up: boolean): void {
  link.up = up
  if (up) { link.back?.(); link.back = null; link.whenUp = Promise.resolve() }
  else link.whenUp = new Promise((r) => { link.back = r })
}
beforeEach(() => { link.hang = true })
afterEach(() => {
  link.hang = false
  link.back?.()
  if (!link.up) link.whenUp = new Promise((r) => { link.back = r })
})
/**
 * The host daemon's beat (WALNUT_TRUSTED_CLIENT_BEAT_MS) and the Mac's ping, short here: the host
 * calls the Mac quiet three beats after its last frame (daemon-standalone.ts TRUSTED_CLIENT_QUIET_MS),
 * so the direct case waits seconds for that, not the 45 s of the defaults.
 */
const HOST_BEAT_MS = 2_000
const MAC_PING_MS = 1_000
let severedAt = 0
/** The Garden lead's session, on the host. */
const SID = crypto.randomUUID()
/** The session, on the host too, of a task whose close left him a thing for each way a send takes. */
const BED_SID = crypto.randomUUID()
let bedId = ''
const LEFT = ['order the netting', 'oil the hinge', 'pick the paint', 'sweep the path']

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(250)
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}`)
}

interface Answer { status: number; json: Record<string, unknown> | null; body: string }

/** One phone request to the companion. Never throws: a transport failure is status 0. */
async function phone(p: string, init: { method?: string; body?: unknown } = {}): Promise<Answer> {
  try {
    const res = await fetch(`http://127.0.0.1:${replica.port}/api/v1${p}`, {
      method: init.method ?? 'GET',
      headers: { Authorization: `Bearer ${replica.tokens.phone}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(70_000),
    })
    const body = await res.text()
    let json: Record<string, unknown> | null = null
    try { json = JSON.parse(body) as Record<string, unknown> } catch { /* not json */ }
    return { status: res.status, json, body: body.slice(0, 700) }
  } catch (e) {
    return { status: 0, json: null, body: `FETCH ERROR ${String(e)}` }
  }
}

/** The phone's Follow up (WalnutAPIThreads.swift sendThreadFollowUp), with no announce before it. */
const followUp = (tag: string, messageId: string, threadId?: string) =>
  phone(`/sessions/${SID}/messages`, { method: 'POST', body: { text: `snapshot-clean-turn:${tag}`, messageId, ...(threadId ? { threadId } : {}) } })

const mac = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${primaryPort}${p}`, { ...init, signal: AbortSignal.timeout(60_000) })

/** The lead's threads on the Mac. */
async function threads(): Promise<Array<OrgThread & { shown?: boolean }>> {
  const res = await mac(`/api/v1/tasks/${leadId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Array<OrgThread & { shown?: boolean }> }).threads
}

/** A thread of the lead that it answered, as his view shows it before his Follow up. */
async function answeredThread(text: string): Promise<OrgThread> {
  const made = await mac(`/api/v1/tasks/${leadId}/threads`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  })
  expect(made.status, await made.clone().text()).toBe(201)
  const t = ((await made.json()) as { thread: OrgThread }).thread
  const done = await mac(`/api/v1/tasks/${leadId}/threads/${t.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: 'answered', reply: `Done: ${text}.` }),
  })
  expect(done.status, await done.clone().text()).toBe(200)
  return t
}

/** The things the bed's close left him that still wait, and the box of one of them. */
async function bedOwes(): Promise<{ items: string[]; boxOf: (about: string) => string }> {
  const { getTask } = await import('../../src/core/task-manager.js')
  const { openOwed } = await import('../../src/core/peers/structured-reply.js')
  const owed = openOwed((await getTask(bedId)).result_report)
  return {
    items: (owed?.items ?? []).map((i) => LEFT.find((l) => i.includes(l)) ?? i),
    boxOf: (about) => owed!.item_ids![owed!.items.find((i) => i.includes(about))!]!,
  }
}
/** The phone's words in the box of that thing: its id, and no thread. */
const inBoxOf = async (about: string, tag: string, messageId: string) =>
  phone(`/sessions/${BED_SID}/messages`, { method: 'POST', body: { text: `snapshot-clean-turn:${tag}`, messageId, threadAsk: (await bedOwes()).boxOf(about) } })
/** Those words ended that thing alone, and reached the session once. */
async function expectOver(about: string, tag: string): Promise<void> {
  const left = (await bedOwes()).items.filter((i) => i !== about)
  await waitFor(async () => !(await bedOwes()).items.includes(about), 90_000, `"${about}" over on the Mac`)
  expect((await bedOwes()).items).toEqual(left)
  await waitFor(() => answers(tag, BED_SID) === 1, 90_000, `the host to answer ${tag}`)
}

/** The pressed thread holds the Follow up once; no other thread holds it. */
async function expectFiledIn(threadId: string, tag: string): Promise<void> {
  const words = `snapshot-clean-turn:${tag}`
  const list = await waitFor(async () => {
    const l = await threads()
    return l.find((t) => t.id === threadId)?.messages.some((m) => m.text === words) ? l : null
  }, 90_000, `the Follow up ${tag} filed on the Mac`)
  const pressed = list.find((t) => t.id === threadId)!
  expect(pressed.messages.filter((m) => m.text === words)).toEqual([expect.objectContaining({ via: 'follow-up' })])
  expect(pressed.state, 'his Follow up reopened the work').toBe('working')
  expect(pressed.shown, 'it leaves his view until the lead answers again').toBe(false)
  expect(list.filter((t) => t.id !== threadId && t.messages.some((m) => m.text === words)), 'no other thread got it').toEqual([])
}

// ── The host: a real daemon, its own HOME, the mock CLI on its own PATH ─────

async function startHostDaemon(): Promise<{ proc: ChildProcess; dir: string; port: number }> {
  const env: NodeJS.ProcessEnv = {
    HOME: hostDirs.home,
    USER: accountInfo().username,
    SHELL: '/bin/sh',
    PATH: guardedPath([guardDir, path.join(hostDirs.home, '.toolbox', 'bin')], '/usr/bin:/bin:/usr/sbin:/sbin'),
    TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
    WALNUT_DAEMON_DIR: hostDirs.daemon,
    WALNUT_STREAMS_DIR: hostDirs.streams,
    WALNUT_SPAWN_JOURNAL: path.join(hostDirs.daemon, 'spawn-journal.jsonl'),
    MOCK_CLAUDE_TRANSCRIPT_DIR: path.join(hostDirs.home, '.claude', 'projects'),
    MOCK_CLAUDE_QUEUE_MIDTURN: '1',
    WALNUT_TRUSTED_CLIENT_BEAT_MS: String(HOST_BEAT_MS),
  }
  const proc = spawn(BUN!, [path.join(REPO_ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: REPO_ROOT })
  let err = ''
  proc.stderr?.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-4000) })
  const portFile = path.join(hostDirs.daemon, 'daemon.port')
  await waitFor(() => (proc.exitCode !== null ? Promise.reject(new Error(`host daemon exited: ${err}`)) : fs.existsSync(portFile)), 30_000, 'the host daemon')
  return { proc, dir: hostDirs.daemon, port: parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10) }
}

async function hostRpc(cmd: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const ws = new WebSocket(`ws://127.0.0.1:${hostDaemon!.port}`)
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
  try {
    return await new Promise((resolve, reject) => {
      const id = 900_000 + Math.floor(Math.random() * 1e5)
      const t = setTimeout(() => reject(new Error(`host rpc timeout: ${cmd}`)), 15_000)
      ws.on('message', (d) => {
        try {
          const m = JSON.parse(d.toString()) as Record<string, unknown>
          if (m.id === id) { clearTimeout(t); resolve(m) }
        } catch { /* an event frame */ }
      })
      ws.send(JSON.stringify({ id, cmd, ...params }))
    })
  } finally {
    ws.terminate()
  }
}

/** The Mac's bridge link as the host's daemon keeps it (one per Walnut). */
function savedBridge(): { url: string; token: string; hostAlias: string; home: string } {
  const dir = path.join(hostDaemon!.dir, 'walnuts')
  const files = fs.readdirSync(dir).map((k) => path.join(dir, k, 'bridge.json')).filter((f) => fs.existsSync(f))
  expect(files).toHaveLength(1)
  return JSON.parse(fs.readFileSync(files[0]!, 'utf-8'))
}

/** How many times the CLI on the host answered `tag` (one answer per delivery). */
const answers = (tag: string, sid = SID) => {
  let out = ''
  try { out = fs.readFileSync(path.join(hostDirs.streams, `${sid}.jsonl`), 'utf-8') } catch { /* none yet */ }
  return out.split('\n').filter((l) => l.includes('"type":"result"') && l.includes(`"result":"${tag}"`)).length
}

async function bridgeHosts(): Promise<string[]> {
  const s = await phone('/status')
  return ((s.json?.bridgeHosts ?? []) as Array<{ hostAlias: string }>).map((h) => h.hostAlias)
}

/** The Mac's link to the host, through the proxy (a direct WebSocket standing in for ssh). */
async function connectLink(): Promise<void> {
  const { DaemonConnection, setPooledConnectionForTest } = await import('../../src/providers/daemon-connection.js')
  // Pinged faster than the host's beat, so the host hears the live Mac in every beat.
  ;(DaemonConnection as unknown as { PING_INTERVAL_MS: number }).PING_INTERVAL_MS = MAC_PING_MS
  const conn = new DaemonConnection(HOST, { hostname: `${HOST}.invalid` })
  const url = `ws://127.0.0.1:${proxy.port}`
  type Internals = { reconnect: () => Promise<void>; connectWebSocket: (u: string) => Promise<void>; verifyCapabilities: () => Promise<boolean>; setConnected: (v: boolean) => void; startPing: () => void }
  const internals = conn as unknown as Internals
  internals.reconnect = async () => {
    // A redial while the link is down hangs until it is back, as a dial into a dead tunnel does, then
    // fails: the connection's own retry dials again (one socket, never one per hung redial).
    if (!link.up) { if (link.hang) await link.whenUp; throw new Error(`the link to ${HOST} was down`) }
    await internals.connectWebSocket(url)
    await internals.verifyCapabilities()
    internals.setConnected(true)
    internals.startPing()
  }
  conn.connect = internals.reconnect
  setPooledConnectionForTest(HOST, conn)
  await conn.connectDirect(url)
}

// ── Setup ──────────────────────────────────────────────────────────────────

beforeAll(async () => {
  const sshConfig = path.join(os.homedir(), '.ssh', 'config')
  if (fs.existsSync(sshConfig) && fs.readFileSync(sshConfig, 'utf8').split('\n').some((l) => l.trim() !== '' && !l.trim().startsWith('#'))) {
    throw new Error(`refusing to run with a HOME that has an ssh config (${os.homedir()}): set HOME to a throwaway dir`)
  }
  // Each Follow up below would join the thread of the message before it inside these windows.
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  base = await fsp.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'walnut-cloud-fu-thread-'))
  replica = await startCloudBoxReplica(base, undefined, { machineOwner: 'mac-primary' })

  hostDirs.home = path.join(base, 'host', 'home')
  hostDirs.daemon = path.join(base, 'host', 'daemon')
  hostDirs.streams = path.join(base, 'host', 'streams')
  hostDirs.cwd = path.join(hostDirs.home, 'projects', 'garden')
  guardDir = path.join(base, 'host', 'guard-bin')
  for (const d of [hostDirs.daemon, hostDirs.streams, hostDirs.cwd, guardDir, path.join(hostDirs.home, '.toolbox', 'bin')]) await fsp.mkdir(d, { recursive: true })
  for (const tool of ['ssh', 'scp']) {
    await fsp.writeFile(path.join(guardDir, tool), `#!/bin/sh\necho "${tool} disabled in tests" >&2\nexit 255\n`, { mode: 0o755 })
  }
  const shim = path.join(hostDirs.home, '.toolbox', 'bin', 'claude')
  await fsp.writeFile(shim,
    `#!/bin/sh\n[ "$1" = "--version" ] && { echo "9.9.9 (Claude Code)"; exit 0; }\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MOCK_CLI)} "$@"\n`, { mode: 0o755 })
  // The daemon's proof that the session lived on this host (a resume refuses without it).
  for (const sid of [SID, BED_SID]) {
    fs.writeFileSync(path.join(hostDirs.streams, `${sid}.jsonl`), [
      { type: 'system', subtype: 'init', session_id: sid, cwd: hostDirs.cwd, model: 'mock-model' },
      { type: 'result', subtype: 'success', is_error: false, result: 'an earlier answer', session_id: sid },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  hostDaemon = await startHostDaemon()
  proxy = await startSilentLinkProxy(hostDaemon.port)

  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), [
    'version: 1', 'user:', '  name: Tester', 'defaults:', '  priority: none',
    'hosts:', `  ${HOST}:`, `    hostname: ${HOST}.invalid`, `    label: ${HOST_LABEL}`, '    server:', '      enabled: false', '',
  ].join('\n'))
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${replica.port}`, replica.tokens)
  await fsp.writeFile(path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json'),
    JSON.stringify({ 'bridge-local': replica.tokens.primaryMachine, [`bridge-${HOST}`]: replica.tokens.otherMachine }), { mode: 0o600 })
  const server = await startServer({ port: 0, dev: true })
  primaryPort = (server.address() as net.AddressInfo).port
  const { sessionRunner } = await import('../../src/providers/claude-code-session.js')
  sessionRunner.setCliCommand(shim)

  const { ensureProjectLead } = await import('../../src/core/org/org-store.js')
  const { createSessionRecord } = await import('../../src/core/session-tracker.js')
  leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, leadId, 'Garden', hostDirs.cwd, { host: HOST, cliModel: 'sonnet', title: 'Garden lead', initialProcessStatus: 'stopped' })
  // The Mac refuses the bed's close over the steps of his in its note, and leaves him each of them.
  // In a project of its own: under the Garden lead, what he writes there is news in the lead's next message.
  const { addTask, updateTaskRaw } = await import('../../src/core/task-manager.js')
  bedId = (await addTask({ title: 'Herb bed', project: 'Yard' })).task.id
  await createSessionRecord(BED_SID, bedId, 'Yard', hostDirs.cwd, { host: HOST, cliModel: 'sonnet', title: 'Herb bed', initialProcessStatus: 'stopped' })
  await updateTaskRaw(bedId, { note: `## Progress\n${LEFT.map((s) => `- [WAIT] You: ${s}\n`).join('')}` } as never, { source: 'test' })
  const closed = await mac(`/api/v1/tasks/${bedId}/complete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': BED_SID }, body: '{}' })
  expect(closed.status, await closed.clone().text()).toBe(409)
  expect((await bedOwes()).items).toEqual(LEFT)

  const { getDaemonConnection } = await import('../../src/providers/daemon-connection.js')
  await getDaemonConnection('__local__', { hostname: '__local__' })
  await connectLink()
  await waitFor(async () => {
    const hosts = await bridgeHosts()
    return hosts.includes('__local__') && hosts.includes(HOST)
  }, 120_000, 'both daemons on the companion bridge')
  // The companion must know the session's host before the phone sends to it.
  await waitFor(async () => (await phone(`/sessions/${SID}`)).status === 200, 120_000, 'the companion to list the lead\'s session')
  await waitFor(async () => (await phone(`/sessions/${BED_SID}`)).status === 200, 120_000, 'the companion to list the bed\'s session')
}, 420_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  try { await stopServer() } catch { /* already down */ }
  await proxy?.close()
  if (hostDaemon && hostDaemon.proc.exitCode === null) {
    hostDaemon.proc.kill('SIGTERM')
    await waitFor(() => hostDaemon!.proc.exitCode !== null || hostDaemon!.proc.signalCode !== null, 5_000, 'the host daemon to exit').catch(() => {})
    if (hostDaemon.proc.exitCode === null && hostDaemon.proc.signalCode === null) hostDaemon.proc.kill('SIGKILL')
  }
  for (const f of fs.existsSync(hostDirs.streams) ? fs.readdirSync(hostDirs.streams) : []) {
    if (!f.endsWith('.pgid')) continue
    const pgid = Number(fs.readFileSync(path.join(hostDirs.streams, f), 'utf-8').trim())
    if (Number.isInteger(pgid) && pgid > 1) { try { process.kill(-pgid, 'SIGTERM') } catch { /* gone */ } }
  }
  await replica?.stop()
  if (process.env.DEBUG_BOX) process.stderr.write(replica?.log().slice(-8000) ?? '')
}, 120_000)

// ── The cases ──────────────────────────────────────────────────────────────

describe.skipIf(!BUN)('a phone Follow up through the companion lands in its thread', () => {
  it('relayed at once with no announce: filed in the pressed thread on the Mac, one turn on the host', async () => {
    const beans = await answeredThread('Plant the beans by the fence')
    const before = (await threads()).length
    const sent = await followUp('fu-relayed', 'qm-mobile-futhrd00001', beans.id)
    expect(sent.status, sent.body).toBe(202)
    expect(sent.json?.queued, sent.body).toBeUndefined()
    await expectFiledIn(beans.id, 'fu-relayed')
    expect((await threads()).length, 'no new thread').toBe(before)
    await waitFor(() => answers('fu-relayed') === 1, 90_000, 'the host to answer fu-relayed')
  }, 240_000)

  it('words in the box of a thing a close left him, relayed at once: that thing alone is over on the Mac', async () => {
    const sent = await inBoxOf('order the netting', 'hold-relayed', 'qm-mobile-futhrd00011')
    expect(sent.status, sent.body).toBe(202)
    expect(sent.json?.queued, sent.body).toBeUndefined()
    await expectOver('order the netting', 'hold-relayed')
  }, 240_000)

  it('held while the host is off the companion, the Mac\'s memory lost meanwhile: the sweep\'s relay files it in its thread', async () => {
    const mulch = await answeredThread('Order more mulch for the beds')
    const saved = savedBridge()
    await hostRpc('bridge.configure', { enabled: false, home: saved.home })
    await waitFor(async () => !(await bridgeHosts()).includes(HOST), 30_000, 'the host off the companion')
    const held = await followUp('fu-held', 'qm-mobile-futhrd00002', mulch.id)
    expect(held.status, held.body).toBe(202)
    expect(held.json?.queued, held.body).toBe(true)
    const inBox = await inBoxOf('oil the hinge', 'hold-held', 'qm-mobile-futhrd00012')
    expect(inBox.status, inBox.body).toBe(202)
    expect(inBox.json?.queued, inBox.body).toBe(true)
    expect((await bedOwes()).items, 'held, it waits for him still').toContain('oil the hinge')
    // What a restart of the Mac loses on this path (b'): its memory of announced Follow ups.
    const { _resetFollowUpIntents } = await import('../../src/core/org/thread-follow-up-intent.js')
    _resetFollowUpIntents()
    await hostRpc('bridge.configure', { enabled: true, url: saved.url, token: saved.token, hostAlias: saved.hostAlias, home: saved.home })
    await waitFor(async () => (await bridgeHosts()).includes(HOST), 60_000, 'the host back on the companion')
    await expectFiledIn(mulch.id, 'fu-held')
    await waitFor(() => answers('fu-held') === 1, 90_000, 'the host to answer fu-held')
    await expectOver('oil the hinge', 'hold-held')
    const status = await phone(`/sessions/${SID}/messages/qm-mobile-futhrd00002`)
    expect(status.json?.state, status.body).toBe('delivered')
  }, 300_000)

  it('the phone\'s resend of a Follow up already filed is one message and one turn', async () => {
    const mulch = (await threads()).find((t) => t.messages.some((m) => m.text === 'snapshot-clean-turn:fu-held'))!
    // Its outcome is known (delivered), so the resend is answered from it and sent nowhere (cloud-session-send.ts).
    expect((await phone(`/sessions/${SID}/messages/qm-mobile-futhrd00002`)).json?.state).toBe('delivered')
    const again = await followUp('fu-held', 'qm-mobile-futhrd00002', mulch.id)
    expect(again.status, again.body).toBe(202)
    expect(again.json?.queued, 'answered from its outcome, not held to send').toBeUndefined()
    await expectFiledIn(mulch.id, 'fu-held')
    expect(answers('fu-held'), 'exactly once').toBe(1)
  }, 120_000)

  it('the Mac cannot reach the host: delivered directly at once, and filed in its thread when the Mac drains the companion', async () => {
    const roses = await answeredThread('Prune the roses')
    // The Mac's queue has handed everything over before its link dies.
    const { getQueue } = await import('../../src/core/session-message-queue.js')
    await waitFor(async () => (await getQueue(SID)).length === 0, 60_000, 'the Mac\'s queue empty')
    proxy.setMode('severed')
    setLink(false)
    severedAt = Date.now()
    const { isDaemonConnected } = await import('../../src/providers/daemon-connection.js')
    await waitFor(() => !isDaemonConnected(HOST), 120_000, 'the Mac to notice the dead link')
    // The host gives up on the Mac's dead socket three beats after its last frame (the rig's own wait:
    // the daemon shows no state for it). With the beat set short above, seconds.
    await waitFor(() => Date.now() - severedAt > 3 * HOST_BEAT_MS + MAC_PING_MS + 500, 30_000, 'the host to call the Mac quiet')
    const before = (await threads()).length
    const sent = await followUp('fu-direct', 'qm-mobile-futhrd00003', roses.id)
    expect(sent.status, sent.body).toBe(202)
    expect(sent.json?.queued, `delivered directly, not held: ${sent.body}`).toBeUndefined()
    await waitFor(() => answers('fu-direct') === 1, 60_000, 'the host to answer fu-direct')
    await expectFiledIn(roses.id, 'fu-direct')
    const inBox = await inBoxOf('pick the paint', 'hold-direct', 'qm-mobile-futhrd00013')
    expect(inBox.status, inBox.body).toBe(202)
    expect(inBox.json?.queued, inBox.body).toBeUndefined()
    await expectOver('pick the paint', 'hold-direct')
    expect((await bedOwes()).items).toEqual(['sweep the path'])
    // A send with no thread: filed by Walnut's pick, as the Mac's route would have filed it.
    const plain = await followUp('fu-direct-plain', 'qm-mobile-futhrd00004')
    expect(plain.status, plain.body).toBe(202)
    await waitFor(() => answers('fu-direct-plain') === 1, 60_000, 'the host to answer fu-direct-plain')
    const filed = await waitFor(async () => (await threads()).find((t) => t.messages.some((m) => m.text === 'snapshot-clean-turn:fu-direct-plain')), 90_000, 'the plain send filed')
    expect(filed.messages.find((m) => m.text === 'snapshot-clean-turn:fu-direct-plain')!.via).toBe('chat')
    expect((await threads()).length).toBe(before + 1)
  }, 300_000)

  it('the link comes back: nothing delivered directly arrives again, and each is filed once', async () => {
    proxy.setMode('pass')
    setLink(true)
    const { isDaemonConnected } = await import('../../src/providers/daemon-connection.js')
    await waitFor(() => isDaemonConnected(HOST), 120_000, 'the Mac back on the host')
    // What the reconnect would replay has run: the host's journal handed over, the Mac's queue for the session empty.
    const { waitForOfflineHandovers } = await import('../../src/core/offline-handover.js')
    await waitForOfflineHandovers()
    const { getQueue } = await import('../../src/core/session-message-queue.js')
    await waitFor(async () => (await getQueue(SID)).length === 0, 60_000, 'the Mac\'s queue empty')
    expect(answers('fu-direct'), 'exactly once').toBe(1)
    expect(answers('fu-direct-plain'), 'exactly once').toBe(1)
    const list = await threads()
    expect(list.flatMap((t) => t.messages).filter((m) => m.text === 'snapshot-clean-turn:fu-direct')).toHaveLength(1)
    expect(list.flatMap((t) => t.messages).filter((m) => m.text === 'snapshot-clean-turn:fu-direct-plain')).toHaveLength(1)
  }, 240_000)
})
