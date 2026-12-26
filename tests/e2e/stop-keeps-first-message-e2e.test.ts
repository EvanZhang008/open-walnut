/**
 * E2E: a session stopped before its CLI read its first message keeps that message.
 *
 * A fresh start carries its first message inside the start itself, so no queue row held it, and a stop
 * in the first seconds left it in no queue and no history: a person's words, gone (2026-12-26, a
 * session on a host and one on this machine alike). Now it waits in the chat with Retry, and Retry
 * runs it once, in the same session. A message the CLI had read stays in the conversation alone.
 *
 * Real: the server (HTTP, WebSocket, queue, SessionRunner, ClaudeCodeSession), the MockDaemon and
 * mock-claude.mjs as the CLI, behind a wrapper that boots for as long as a gate file exists.
 *
 * MACHINE SAFETY: WALNUT_HOME is a temp dir (createMockConstants), the CLI is a node script under the
 * MockDaemon, no ssh host is configured.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-stop-first-message'))

import { WALNUT_HOME } from '../../src/constants.js'
import { STOP_PARKED_REASON } from '../../src/core/relay-fates.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { launchPromptFor, launchPromptId } from '../../src/core/sessions/launch-prompts.js'
import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { getDirectDaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const gate = () => path.join(WALNUT_HOME, 'boot-gate')

let server: HttpServer
let port: number
let daemon: MockDaemon

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = <T>(read: () => T | Promise<T>, timeout = 20_000) => vi.waitFor(async () => {
  const value = await read()
  expect(value).toBeTruthy()
  return value
}, { timeout, interval: 25 })

async function post(route: string, body: unknown = {}): Promise<number> {
  const res = await fetch(`http://localhost:${port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await res.text()
  return res.status
}

/** Every turn's answer the server announced, as the mock CLI echoes the words it was given. */
const answers: { sessionId: string; result: string }[] = []

async function request(method: string, payload: unknown): Promise<void> {
  const ws = new WebSocket(`ws://localhost:${port}/ws`)
  try {
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
    const answered = new Promise<{ error?: string }>((resolve) => ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { id?: string; error?: string }
      if (msg.id === 'one') resolve(msg)
    }))
    ws.send(JSON.stringify({ type: 'req', id: 'one', method, payload }))
    expect((await answered).error).toBeUndefined()
  } finally {
    ws.close()
  }
}

/** What the chat's Retry sends: the parked row's words again, naming the row. */
const retry = (sid: string, words: string, rowId: string) => request('session:send', { sessionId: sid, message: words, retryOf: rowId })

const started = (sid: string) => daemon.getStartHistory().filter((s) => s.sid === sid)

async function start(words: string): Promise<string> {
  const sid = randomUUID()
  const cwd = path.join(WALNUT_HOME, 'work', sid)
  await fs.mkdir(cwd, { recursive: true })
  void post('/api/sessions/quick-start', { cwd, message: words, sessionId: sid }).catch(() => {})
  return sid
}

async function parkedFirstLine(sid: string, words: string) {
  const row = await until(async () => (await getQueue(sid)).find((m) => m.status === 'parked'))
  expect(row).toMatchObject({ id: launchPromptId(sid), parkedReason: STOP_PARKED_REASON })
  expect(row!.message.startsWith(words)).toBe(true)
  // One place shows it: the queue's row, the launch bubble gone.
  expect(launchPromptFor(sid)).toBeUndefined()
  // Nothing sends it by itself: a stop is a person's.
  await pause(1500)
  expect(await getQueue(sid)).toEqual([expect.objectContaining({ id: row!.id, status: 'parked' })])
  return row!
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const cli = path.join(WALNUT_HOME, 'booting-cli.mjs')
  await fs.writeFile(cli, [
    '#!/usr/bin/env node',
    "import fs from 'node:fs'",
    `while (fs.existsSync(${JSON.stringify(gate())})) await new Promise((r) => setTimeout(r, 20))`,
    `await import(${JSON.stringify(MOCK_CLI)})`,
    '',
  ].join('\n'), { mode: 0o755 })
  daemon = await createMockDaemon()
  daemon.setCliCommand(cli)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  // A stop goes over this machine's own link: the daemon that runs these sessions.
  setPooledConnectionForTest('__local__', await getDirectDaemonConnection('__local__', `ws://127.0.0.1:${daemon.port}`))
  bus.subscribe('stop-first-message-test', (event) => {
    if (event.name === EventNames.SESSION_RESULT) answers.push(event.data as { sessionId: string; result: string })
  }, { global: true })
}, 60_000)

afterEach(() => fs.rm(gate(), { force: true }))

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  setPooledConnectionForTest('__local__', null)
  bus.unsubscribe('stop-first-message-test')
  await stopServer()
  await daemon.stop()
})

describe.each(['interrupt', 'terminate'] as const)('a session stopped by %s before its CLI read the first message', (how) => {
  it('keeps the message while the CLI boots, and Retry runs it once in the same session', async () => {
    const words = `first words, ${how} while booting`
    await fs.writeFile(gate(), '1')
    const sid = await start(words)
    await until(() => started(sid).length)
    await pause(300)
    await post(`/api/sessions/${sid}/${how}`)
    const row = await parkedFirstLine(sid, words)

    await fs.rm(gate(), { force: true })
    await retry(sid, words, row.id)
    await until(() => answers.some((a) => a.sessionId === sid))
    await until(async () => (await getQueue(sid)).length === 0)
    await pause(1000)
    expect(answers.filter((a) => a.sessionId === sid)).toEqual([expect.objectContaining({ result: expect.stringContaining(words) })])
  }, 60_000)

  it('keeps the message when the stop comes before the CLI is spawned', async () => {
    const words = `first words, ${how} before the spawn`
    await fs.writeFile(gate(), '1')
    // The last step before the spawn waits, so the stop lands between the start's own look at the
    // session's stops and its CLI.
    const proto = ClaudeCodeSession.prototype as unknown as { applySpawnWalnutMount: (...args: unknown[]) => Promise<void> }
    const real = proto.applySpawnWalnutMount
    let reached = false
    let go = () => {}
    const gone = new Promise<void>((resolve) => { go = resolve })
    const spy = vi.spyOn(proto, 'applySpawnWalnutMount').mockImplementation(async function (this: unknown, ...args) {
      reached = true
      await gone
      return real.apply(this, args)
    })
    try {
      const sid = await start(words)
      await until(() => reached)
      const stopping = post(`/api/sessions/${sid}/${how}`)
      await pause(500)
      go()
      await stopping
      await parkedFirstLine(sid, words)
    } finally {
      go()
      spy.mockRestore()
    }
  }, 60_000)

  it('keeps the message a stopped resume carried, too', async () => {
    const sid = await start(`opening words, ${how}`)
    await until(() => answers.some((a) => a.sessionId === sid))
    await until(async () => (await getSessionByClaudeId(sid))?.process_status !== 'running')
    // Its CLI exits, so the next message starts another one, which boots.
    await post(`/api/sessions/${sid}/terminate`)
    await fs.writeFile(gate(), '1')
    const words = `later words, ${how} while resuming`
    const before = started(sid).length
    await request('session:send', { sessionId: sid, message: words })
    await until(() => started(sid).length > before)
    await pause(300)
    await post(`/api/sessions/${sid}/${how}`)
    const row = await until(async () => (await getQueue(sid)).find((m) => m.status === 'parked'))
    expect(row!.message.startsWith(words)).toBe(true)
    await pause(1500)
    expect(await getQueue(sid)).toEqual([expect.objectContaining({ id: row!.id, status: 'parked' })])
  }, 60_000)

  it('leaves a message the CLI had read in the conversation alone', async () => {
    const words = `slow:8000 read words, ${how} while running`
    const sid = await start(words)
    await until(async () => (await getSessionByClaudeId(sid))?.process_status === 'running')
    await pause(1500)
    await post(`/api/sessions/${sid}/${how}`)
    await pause(2000)
    expect(await getQueue(sid)).toEqual([])
  }, 60_000)
})
