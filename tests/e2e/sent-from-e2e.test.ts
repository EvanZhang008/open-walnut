/**
 * Which app a person's message came from, through a REAL server (src/core/sessions/sent-from.ts):
 * the web app in a browser and in the Mac app over the socket, the iPhone app over /api/v1, each
 * voice, dictated and typed. What each send queues carries the `sent-from` block, and once the CLI
 * writes the line, the transcript and task_history name it on his row (`sentFrom`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-sent-from-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { executeOp } from '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { sentFromOfText, type SentFrom } from '../../src/core/sessions/sent-from.js'
import { noteDictation } from '../../src/core/stt/learn-from-sends.js'

const SID = '77777777-6666-4777-8888-999999999999'
const IPHONE_UA = 'Walnut/412 CFNetwork/3826.500.111.2.2 Darwin/24.4.0'
let port = 0
let taskId = ''

function connectWs(client?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${client ? `?client=${client}` : ''}`)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
}

function rpc(ws: WebSocket, method: string, payload: unknown): Promise<{ ok?: boolean; error?: unknown }> {
  return new Promise((resolve, reject) => {
    const id = `rpc-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 15000)
    const handler = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: unknown }
      if (frame.type === 'res' && frame.id === id) { clearTimeout(timer); ws.off('message', handler); resolve(frame) }
    }
    ws.on('message', handler)
    ws.send(JSON.stringify({ type: 'req', id, method, payload }))
  })
}

async function phoneSend(text: string, body: Record<string, unknown> = {}): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${SID}/messages`, {
    // Off the Mac's own loopback, so the phone names itself as the companion's forward does (v1-forward/policy.ts).
    method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': IPHONE_UA, 'x-walnut-client': 'iphone' }, body: JSON.stringify({ text, ...body }),
  })
  expect(res.status, await res.clone().text()).toBe(202)
}

/** The queued line that holds `words`, as the model will receive it. */
async function queued(words: string): Promise<string> {
  const row = (await getQueue(SID)).find((r) => r.message.includes(words))
  expect(row, `a queued row holds "${words}"`).toBeTruthy()
  return row!.message
}

const CASES: Array<{ words: string; send: () => Promise<void>; from: SentFrom }> = [
  { words: 'typed in a browser', from: { client: 'web', input: 'typed' }, send: async () => {
    const ws = await connectWs('web'); try { expect((await rpc(ws, 'session:send', { sessionId: SID, message: 'typed in a browser' })).ok).toBe(true) } finally { ws.close() }
  } },
  { words: 'dictated in the Mac app', from: { client: 'mac', input: 'dictated' }, send: async () => {
    const ws = await connectWs('mac'); try { expect((await rpc(ws, 'session:send', { sessionId: SID, message: 'dictated in the Mac app', dictationIds: ['rec-1234'], dictationText: 'dictated in the Mac app' })).ok).toBe(true) } finally { ws.close() }
  } },
  { words: 'spoken in the Mac app voice mode', from: { client: 'mac', input: 'voice' }, send: async () => {
    const ws = await connectWs('mac'); try { expect((await rpc(ws, 'session:send', { sessionId: SID, message: 'spoken in the Mac app voice mode', hints: { 'voice-reply': {} } })).ok).toBe(true) } finally { ws.close() }
  } },
  { words: 'spoken in voice mode on the phone', from: { client: 'iphone', input: 'voice' }, send: () => phoneSend('spoken in voice mode on the phone', { voice: true }) },
  { words: 'typed on the phone keyboard', from: { client: 'iphone', input: 'typed' }, send: () => phoneSend('typed on the phone keyboard', { input: 'typed' }) },
  // An app that does not say how, and no take of this server's matches: only the app is named.
  { words: 'dictated on the phone and fixed by hand', from: { client: 'iphone', input: 'dictated' }, send: () => phoneSend('dictated on the phone and fixed by hand', { dictationIds: ['take-1'] }) },
  { words: 'an older phone build says nothing of how', from: { client: 'iphone' }, send: () => phoneSend('an older phone build says nothing of how') },
  { words: 'why does voice mode stop after the first answer on my phone', from: { client: 'iphone', input: 'dictated' }, send: async () => {
    // The phone's voice input: the server transcribed this take a moment ago (stt/learn-from-sends.ts).
    noteDictation('why does voice mode stop after the first answer on my phone')
    await phoneSend('why does voice mode stop after the first answer on my phone')
  } },
]

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  // Nothing is delivered: each send stays queued, read as the model would get it.
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  taskId = (await addTask({ title: 'Voice mode questions', project: 'Orchard' })).task.id
  await createSessionRecord(SID, taskId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await updateTaskRaw(taskId, { session_id: SID, session_ids: [SID] } as never, { source: 'test' } as never)
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a person\'s message names the app it came from', () => {
  it.each(CASES.map((c) => [`${c.from.client} ${c.from.input}`, c] as const))('%s: the queued line carries it', async (_name, c) => {
    await c.send()
    expect(sentFromOfText(await queued(c.words))).toEqual(c.from)
  })

  it('task_history names it on each of his rows once the CLI wrote them', async () => {
    // The chat as the CLI writes it: each queued line as it reached the model.
    const lines = await Promise.all(CASES.map((c) => queued(c.words)))
    const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, `${SID}.jsonl`), lines.map((text, i) => JSON.stringify({
      type: 'user', uuid: `77777777-0000-4000-8000-00000000000${i}`, timestamp: new Date(Date.now() + i).toISOString(),
      message: { role: 'user', content: [{ type: 'text', text }] },
    })).join('\n') + '\n')
    const out = await executeOp('task_history', { id: taskId, fresh: true }, { apiBase: `http://127.0.0.1:${port}/api/v1`, origin: LOCAL_ORIGIN })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    const rows = ((out as { result: { messages: Array<{ role: string; text: string; sentBy?: string; sentFrom?: SentFrom }> } }).result.messages).filter((r) => r.role === 'user')
    for (const c of CASES) {
      const row = rows.find((r) => r.text.includes(c.words))
      expect(row, `${c.words} in ${JSON.stringify(out).slice(0, 3000)}`).toMatchObject({ sentBy: 'person', sentFrom: c.from })
      // The hint is never part of his words.
      expect(row!.text).not.toContain('sent-from')
    }
  })
})
