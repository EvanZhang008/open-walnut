/**
 * A check that says it is one, sent through the cloud companion, is never the user on his own Walnut
 * (src/core/sessions/relayed-asker.ts). Real servers: a companion, the Mac paired with it, a session of
 * the Mac on the companion's machine, a stand-in CLI.
 *
 * 2026-12-31: a check's messages, labelled a test run and sent through the companion, were stored on the
 * Mac as the user's own words, and the session it opened stood in his Focus.
 *
 * Pinned: a labelled session is a test object there, off his board; a labelled send and a script's send
 * read as an agent's and are no words of his to quote, with the Mac there and with it away; the phone's
 * own send, the same way, is his.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-asker'))

import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { refreshCloudBoxHost } from '../../src/core/hosts/cloud-box-probe.js'
import { getTask, listTasks } from '../../src/core/task-manager.js'
import { isTestRunTask } from '../../src/core/test-run.js'
import { verifyUsersWords } from '../../src/core/sessions/user-spoke.js'

const LABEL = { 'x-walnut-test-run': 'production:garden-check' }
const SCRIPT = { 'x-walnut-caller-kind': 'automation' }

let base = ''
let isolation: SshIsolation | null = null
let replica: CloudBoxReplica
let primaryPort = 0
const sockets = new Set<net.Socket>()
let proxy: net.Server | null = null
let macAway = false
const macLeaves = (): void => { macAway = true; for (const s of sockets) s.destroy(); sockets.clear() }

const phone = (p: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${replica.port}${p}`, {
  headers: { authorization: `Bearer ${replica.tokens.phone}`, 'content-type': 'application/json', ...headers },
  ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
})
const mac = async <T>(p: string): Promise<T> => (await fetch(`http://127.0.0.1:${primaryPort}${p}`)).json() as Promise<T>

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}\n${replica?.diagnostics() ?? ''}`)
}

interface Opened { sid: string; taskId: string }
/** A session on the companion's machine, opened from the phone. */
async function open(words: string, headers: Record<string, string> = {}): Promise<Opened> {
  const b = await waitFor(async () => {
    const r = await phone('/api/v1/sessions', { host: CLOUD_BOX_HOST_ALIAS, cwd: path.join(replica.box.projects, 'alpha'), message: `snapshot-clean-turn:${words}` }, headers)
    if (r.status !== 201) throw new Error(`${r.status} ${await r.text()}`)
    return await r.json() as { sessionId: string; taskId: string }
  }, 120_000, `the session "${words}"`)
  await waitFor(() => fs.readFileSync(replica.streamFile(b.sessionId), 'utf-8').includes(`"result":"${words}"`), 60_000, `its first turn "${words}"`)
  return { sid: b.sessionId, taskId: b.taskId }
}

const send = async (o: Opened, words: string, headers: Record<string, string> = {}): Promise<void> => {
  const r = await phone(`/api/v1/sessions/${o.sid}/messages`, { text: `snapshot-clean-turn:${words}`, messageId: `qm-mobile-${words}` }, headers)
  expect(r.status).toBe(202)
  await waitFor(() => fs.readFileSync(replica.streamFile(o.sid), 'utf-8').includes(`"result":"${words}"`), 90_000, `the answer to "${words}"`)
}
/** Who the Mac says wrote these words, as task_history reads it. */
const writer = (o: Opened, words: string) => waitFor(async () => {
  const h = await mac<{ messages?: Array<{ role: string; text: string; sentBy?: string }> }>(`/api/v1/sessions/${o.sid}/transcript?fresh=1`)
  return h.messages?.find((m) => m.role === 'user' && m.text.includes(`snapshot-clean-turn:${words}`))?.sentBy
}, 60_000, `"${words}" in the transcript`)
/** Whether an agent could answer in his place by quoting them (sessions/user-spoke.ts). */
async function quotable(o: Opened, words: string): Promise<boolean> {
  const task = await getTask(o.taskId)
  return (await verifyUsersWords(task, o.taskId, `snapshot-clean-turn:${words}`, await listTasks({}), 'decision', new Date(Date.now() - 3_600_000).toISOString())).ok
}

beforeAll(async () => {
  // Both servers treat a labelled request as the user's own install does.
  vi.stubEnv('WALNUT_TEST_RUN_MARK', '1')
  base = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-companion-asker-'))
  replica = await startCloudBoxReplica(base, undefined, { env: { WALNUT_IN_PROCESS_DAEMON: '1', MOCK_CLAUDE_QUEUE_MIDTURN: '1', MOCK_CLAUDE_PERSIST_SENT: '1', WALNUT_TEST_RUN_MARK: '1' } })
  proxy = net.createServer((client) => {
    client.on('error', () => client.destroy())
    client.once('data', (opening) => {
      client.pause()
      const ofMac = [replica.tokens.mac, replica.tokens.primaryMachine].some((t) => opening.includes(t))
      if (ofMac && macAway) { client.destroy(); return }
      const up = net.connect(replica.port, '127.0.0.1')
      if (ofMac) { sockets.add(client); sockets.add(up) }
      up.write(opening)
      client.pipe(up); up.pipe(client)
      const end = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r))
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fsp.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: [] }))
  await fsp.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\n')
  await seedPrimaryPairing(WALNUT_HOME, `127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, replica.tokens)
  isolation = isolateFromRealSsh(base)
  primaryPort = ((await startServer({ port: 0, dev: true })).address() as net.AddressInfo).port
  await refreshCloudBoxHost()
  // The Mac links to the companion's machine for its first session there.
  await waitFor(async () => (await fetch(`http://127.0.0.1:${primaryPort}/api/sessions/quick-start`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd: path.join(replica.box.projects, 'alpha'), host: CLOUD_BOX_HOST_ALIAS, message: 'snapshot-clean-turn:first', overrideReadiness: true }),
  })).status === 200, 120_000, 'a session on Cloud')
  await waitFor(async () => {
    const { hosts } = await mac<{ hosts?: Array<{ host?: string; connected?: boolean }> }>('/api/hosts/status')
    return hosts?.find((h) => h.host === CLOUD_BOX_HOST_ALIAS)?.connected
  }, 120_000, 'the Mac connected to Cloud')
}, 420_000)

afterAll(async () => {
  try { await stopServer() } catch { /* already down */ }
  macLeaves()
  proxy?.close()
  await replica?.stop()
  isolation?.restore()
  vi.unstubAllEnvs()
}, 60_000)

describe('a check through the companion is not the user', () => {
  let check: Opened
  let his: Opened

  it('a labelled session is a test object on the Mac, off his board; one from his phone is his', async () => {
    ;[check, his] = [await open('check-opens', LABEL), await open('he-opens')]
    expect(isTestRunTask(await getTask(check.taskId))).toBe(true)
    expect(isTestRunTask(await getTask(his.taskId))).toBe(false)
    const board = JSON.stringify(await mac('/api/tasks'))
    expect(board).toContain(his.taskId)
    expect(board).not.toContain(check.taskId)
    expect(await writer(check, 'check-opens')).toBe('agent')
    expect(await writer(his, 'he-opens')).toBe('person')
  }, 300_000)

  it('the Mac there: a labelled send and a script\'s are an agent\'s, the phone\'s own is his', async () => {
    await send(his, 'check-says', LABEL)
    await send(his, 'script-says', SCRIPT)
    await send(his, 'he-says')
    expect(await writer(his, 'check-says')).toBe('agent')
    expect(await writer(his, 'script-says')).toBe('agent')
    expect(await writer(his, 'he-says')).toBe('person')
    expect(await quotable(his, 'he-says')).toBe(true)
    expect(await quotable(his, 'check-says')).toBe(false)
    expect(await quotable(his, 'script-says')).toBe(false)
  }, 300_000)

  it('the Mac away: the same, once it is back', async () => {
    macLeaves()
    await waitFor(async () => (await (await phone('/api/v1/status')).json() as { leader?: { answers?: boolean } }).leader?.answers === false, 60_000, 'the companion to see the Mac away')
    await send(his, 'check-says-away', LABEL)
    await send(his, 'he-says-away')
    macAway = false
    expect(await writer(his, 'check-says-away')).toBe('agent')
    expect(await writer(his, 'he-says-away')).toBe('person')
    expect(await quotable(his, 'check-says-away')).toBe(false)
  }, 300_000)
})
