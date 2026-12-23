/**
 * The full history read of a chat's open, asked from this machine, is answered plain.
 *
 * Packing the answer (400 rows, over a megabyte) was most of its time, and over loopback it saves
 * nothing (src/web/middleware/response-compression.ts). Nothing here is timed: the answer either
 * went through compression or it did not. A read whose bytes cross a link (a port forward) still comes
 * packed, and unpacks to the same bytes. The task list is read the same way: the rule is every answer's.
 *
 * Real: the Walnut server with every middleware it mounts, the history route, the transcript parse.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-open-plain'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, SESSIONS_FILE, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'

const CWD = '/tmp/open-plain-project'
const SID = 'e2e-open-plain'
/** What the page sends for an open's full read (web/src/api/sessions.ts fetchSessionHistoryOnce). */
const OPEN_READ = `/api/sessions/${SID}/history?tail=400&turns=10&loadingOk=1`
let port: number

function transcript(turns: number): string {
  const lines: unknown[] = []
  for (let i = 0; i < turns; i++) {
    const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, i, s)).toISOString()
    lines.push({ type: 'user', uuid: `u${i}`, parentUuid: i ? `a${i - 1}` : null, sessionId: SID, timestamp: at(0), message: { role: 'user', content: `question ${i}` } })
    lines.push({ type: 'assistant', uuid: `a${i}`, parentUuid: `u${i}`, sessionId: SID, timestamp: at(30), message: { id: `msg_${i}`, role: 'assistant', content: [{ type: 'text', text: `answer ${i} \u00e9 ${'some words of a reply '.repeat(40)}` }] } })
  }
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
}

/** One read with the encodings Chrome offers on localhost, addressed to `host`. */
function read(host: string, route: string): Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers: { host, 'accept-encoding': 'gzip, deflate, br, zstd' } }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (d: Buffer) => parts.push(d))
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(parts) }))
      res.on('error', reject)
    }).on('error', reject)
  })
}

describe("an open's full history read", () => {
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(path.dirname(SESSIONS_FILE), { recursive: true })
    // Before the start: the server takes the records of this file into its store as it boots.
    await fs.writeFile(SESSIONS_FILE, JSON.stringify({ version: 2, sessions: [{
      claudeSessionId: SID, taskId: 'open-plain-task', project: 'test', process_status: 'stopped', mode: 'default',
      startedAt: '2026-01-01T00:00:00Z', lastActiveAt: '2026-01-01T01:00:00Z', messageCount: 1, cwd: CWD,
    }] }))
    const file = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, transcript(230))
    const server = await startServer({ port: 0, dev: true })
    port = (server.address() as { port: number }).port
    // A task list long enough to be packed (over the 1 KB under which no answer is).
    for (let i = 0; i < 5; i++) {
      const made = await fetch(`http://localhost:${port}/api/tasks`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: `Task ${i} of the list`, description: 'some words of a task '.repeat(20) }),
      })
      expect(made.ok, await made.text()).toBe(true)
    }
  })
  afterAll(async () => {
    await stopServer()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  it.each([['the open', OPEN_READ], ['the task list', '/api/tasks']])('goes out plain to a browser on this machine, and packed with the same bytes over a port forward (%s)', async (_what, route) => {
    const here = await read(`localhost:${port}`, route)
    expect(here.headers['content-encoding']).toBeUndefined()
    expect(Number(here.headers['content-length'])).toBe(here.body.length)

    // `ssh -L <other port>:localhost:<port>`: local by its address, but the bytes cross a link.
    const forwarded = await read(`localhost:${port === 65535 ? 1024 : port + 1}`, route)
    expect(forwarded.headers['content-encoding']).toBe('br')
    expect(forwarded.body.length).toBeLessThan(here.body.length / 2)
    expect(zlib.brotliDecompressSync(forwarded.body).equals(here.body)).toBe(true)
  })

  it('holds the 400 rows the page asked for', async () => {
    expect(JSON.parse((await read(`localhost:${port}`, OPEN_READ)).body.toString()).messages).toHaveLength(400)
  })
})
