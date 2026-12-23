/**
 * The full history read of a chat's open, asked from this machine, is answered plain.
 *
 * Packing the answer (400 rows, over a megabyte) was most of its time, and over loopback it saves
 * nothing (src/web/middleware/response-compression.ts). Nothing here is timed: the answer either
 * went through gzip or it did not. A read whose bytes cross a link (a port forward) still comes
 * packed, and unpacks to the same bytes.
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

/** One read as a browser sends it (it takes gzip), addressed to `host`. */
function read(host: string): Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: OPEN_READ, headers: { host, 'accept-encoding': 'gzip, deflate' } }, (res) => {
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
  })
  afterAll(async () => {
    await stopServer()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  it('goes out plain to a browser on this machine, and packed with the same bytes over a port forward', async () => {
    const here = await read(`localhost:${port}`)
    expect(here.headers['content-encoding']).toBeUndefined()
    expect(Number(here.headers['content-length'])).toBe(here.body.length)
    expect(JSON.parse(here.body.toString()).messages).toHaveLength(400)

    // `ssh -L <other port>:localhost:<port>`: local by its address, but the bytes cross a link.
    const forwarded = await read(`localhost:${port === 65535 ? 1024 : port + 1}`)
    expect(forwarded.headers['content-encoding']).toBe('gzip')
    expect(forwarded.body.length).toBeLessThan(here.body.length / 2)
    expect(zlib.gunzipSync(forwarded.body).equals(here.body)).toBe(true)
  })
})
