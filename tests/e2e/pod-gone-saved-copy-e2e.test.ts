/**
 * A task's pod is deleted: its conversation and its files still open, from the copy this machine
 * kept of it (`pods-saved/<pod>`, src/core/pods/saved.ts), through the routes a page asks.
 *
 * What's real: the server with its routes (startServer), config.yaml, the copy on disk with its
 * manifest, and, for a pod that is still there, a session daemon of its own over a home of its own.
 * Nothing on the read path is stubbed. ssh is a refusing stand-in.
 *
 * Every session and file below is in BOTH places with different words, so an answer says where it
 * was read. While the pod has its row in config (awake, or asleep: the row off) the copy is never
 * the answer: a pod that was checked and kept, or opened again after a delete, has gone on since
 * the copy was made. Each case has its own session: a history read once is cached. The cases go in
 * the order a pod lives them after its copy was made: asleep, gone, opened again.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import type net from 'node:net'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { isolateFromRealSsh, type SshIsolation } from '../helpers/isolate-ssh.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { forgetLinkTarget } from '../../src/core/hosts/link.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { readSubagentContents } from '../../src/core/session-file-reader.js'
import { DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { startDaemonTwin, type DaemonTwin } from '../helpers/daemon-twin.js'

const POD = 'pod-demo-1'
const AGENT = 'abc123'
const sid = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`
const AWAKE = sid(1), ASLEEP = sid(2), GONE = sid(3), GONE_GZ = sid(4), GONE_NO_CWD = sid(5), GONE_UNKEPT = sid(6)
const BINARY = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x80, 0x00, 0x0a])

let server: HttpServer, port: number, isolation: SshIsolation, pod: DaemonTwin
let podHome: string, cwd: string
const kept: Array<{ path: string; bytes: number; sha256: string }> = []

const get = (p: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${p}`, { headers })
const json = async (p: string) => { const r = await get(p); return { status: r.status, body: await r.json() as Record<string, any> } }
const history = (id: string) => json(`/api/sessions/${id}/history?tail=400&turns=10`)
const subagent = (id: string) => json(`/api/sessions/${id}/subagent/${AGENT}/history`)
const fileUrl = (file: string, more = '') => `/api/file-content?${new URLSearchParams({ path: file, host: POD })}${more}`
const at = (rel: string) => path.join(podHome, rel)
const said = (body: Record<string, any>) => ((body.messages ?? []) as Array<{ text?: string }>).map((m) => m.text)

const transcript = (id: string, words: string) => [
  { type: 'user', uuid: `u-${id}`, parentUuid: null, sessionId: id, timestamp: '2030-05-01T10:00:00.000Z', message: { role: 'user', content: 'How is the garden plan?' } },
  { type: 'assistant', uuid: `a-${id}`, parentUuid: `u-${id}`, sessionId: id, timestamp: '2030-05-01T10:00:05.000Z', message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'text', text: words }] } },
].map((l) => `${JSON.stringify(l)}\n`).join('')

/** One file as the copy holds it, named in the manifest unless `listed` is false. */
async function keep(rel: string, data: string | Buffer, listed = true): Promise<void> {
  const to = path.join(WALNUT_HOME, 'pods-saved', POD, 'home', rel)
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.writeFile(to, data)
  if (listed) kept.push({ path: rel, bytes: Buffer.byteLength(data), sha256: crypto.createHash('sha256').update(data).digest('hex') })
}
async function onPod(rel: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true })
  await fs.writeFile(at(rel), data)
}
/** The pod's row, with the remembered link target forgotten, as pods/host.ts and a removed host's end do. */
async function setPodRow(row: Record<string, unknown> | null): Promise<void> {
  await updateConfig({ hosts: row ? { [POD]: row } : {} } as never)
  forgetLinkTarget(POD)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  isolation = isolateFromRealSsh(path.join(WALNUT_HOME, 'ssh-isolation'))
  podHome = path.join(WALNUT_HOME, 'pod-home')
  cwd = at('work/demo')
  await fs.mkdir(cwd, { recursive: true })
  const project = `.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}`

  for (const id of [AWAKE, ASLEEP, GONE, GONE_NO_CWD]) {
    await keep(`${project}/${id}.jsonl`, transcript(id, 'words of the copy'))
    await keep(`${project}/${id}/subagents/agent-${AGENT}.jsonl`, transcript(id, 'subagent of the copy'))
  }
  await keep(`${project}/${GONE_GZ}.jsonl.gz`, zlib.gzipSync(transcript(GONE_GZ, 'words of the packed copy')))
  await onPod(`${project}/${AWAKE}.jsonl`, transcript(AWAKE, 'words of the pod'))
  await onPod(`${project}/${AWAKE}/subagents/agent-${AGENT}.jsonl`, transcript(AWAKE, 'subagent of the pod'))

  await keep('out/report.md', '# Report of the copy\n')
  await keep('out/données 1.bin', BINARY)
  await keep('out/unlisted.txt', 'here, but not in the list', false)
  await keep('out/only-copy.txt', 'only the copy has it')
  await onPod('out/report.md', '# Report of the pod\n')
  await fs.writeFile(path.join(WALNUT_HOME, 'pods-saved', POD, 'manifest.json'),
    JSON.stringify({ version: 1, pod: POD, task: 'task-demo', home: podHome, at: '2030-05-02T00:00:00.000Z', files: kept }))

  server = await startServer({ port: 0, dev: true })
  port = (server.address() as net.AddressInfo).port
  for (const id of [AWAKE, ASLEEP, GONE, GONE_GZ, GONE_UNKEPT]) await createSessionRecord(id, `task-${id.slice(-1)}`, 'Example', cwd, { host: POD })
  await createSessionRecord(GONE_NO_CWD, 'task-5', 'Example', undefined, { host: POD })
  pod = await startDaemonTwin({ home: podHome, mockCli: path.join(podHome, 'no-cli.mjs') })
}, 90_000)

afterAll(async () => {
  setPooledConnectionForTest(POD, null)
  await stopServer()
  await pod?.stop()
  isolation?.restore()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('asleep (its row there, off): the copy is not the answer', () => {
  it('nothing older is shown as if it were the conversation or the file now', async () => {
    await setPodRow({ hostname: `${POD}.invalid`, enabled: false, pod: { backend: 'demo' } })
    expect(JSON.stringify((await history(ASLEEP)).body)).not.toContain('of the copy')
    expect(JSON.stringify((await subagent(ASLEEP)).body)).not.toContain('of the copy')
    const file = await json(fileUrl(at('out/report.md')))
    expect(file.body.content).toBeNull()
    expect(file.body.error).toBeTruthy()
    const raw = await get(fileUrl(at('out/report.md'), '&raw=1&download=1'))
    expect(raw.status).toBeGreaterThanOrEqual(500)
    expect(await raw.text()).not.toContain('of the copy')
  })
})

describe('once the pod is gone (no row in config), the copy answers', () => {
  beforeAll(() => setPodRow(null))

  it('the conversation, as a whole answer and not as a stale one', async () => {
    const { status, body } = await history(GONE)
    expect(status).toBe(200)
    expect(said(body)).toEqual(['How is the garden plan?', 'words of the copy'])
    expect(body.stale).toBeUndefined()
    expect(body.historyUnavailable).toBeUndefined()
  })

  it('a conversation the pod had packed (.jsonl.gz)', async () => {
    expect(said((await history(GONE_GZ)).body)).toContain('words of the packed copy')
  })

  it('a subagent\'s conversation, with the session\'s folder known or not', async () => {
    for (const id of [GONE, GONE_NO_CWD]) {
      const { status, body } = await subagent(id)
      expect(status, id).toBe(200)
      expect(said(body), id).toContain('subagent of the copy')
    }
  })

  it('all its subagents at once, with the session\'s folder known or not', async () => {
    expect([...(await readSubagentContents(GONE, cwd, POD)).keys()]).toEqual([AGENT])
    expect([...(await readSubagentContents(GONE_NO_CWD, undefined, POD)).keys()]).toEqual([AGENT])
  })

  it('a conversation it did not keep is said to be missing, never another one', async () => {
    const { body } = await history(GONE_UNKEPT)
    expect(said(body)).toEqual([])
    expect(body.staleReason ?? body.historyUnavailable ?? body.error).toBeTruthy()
  })

  it('a text file, by its whole path and from ~, on the page\'s route and the app\'s', async () => {
    for (const file of [at('out/report.md'), '~/out/report.md']) {
      const { status, body } = await json(fileUrl(file))
      expect(status, file).toBe(200)
      expect(body, file).toMatchObject({ content: '# Report of the copy\n', binary: false, truncated: false, extension: 'md' })
      expect((await json(fileUrl(file).replace('/api/', '/api/v1/'))).body.content, file).toBe('# Report of the copy\n')
    }
  })

  it('the original file as a download: its bytes, its name, and a part of it', async () => {
    const url = fileUrl(at('out/données 1.bin'), '&raw=1&download=1')
    const whole = await get(url)
    expect(whole.status).toBe(200)
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(BINARY)
    expect(whole.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('données 1.bin')}`)
    const part = await get(url, { Range: 'bytes=2-5' })
    expect(part.status).toBe(206)
    expect(Buffer.from(await part.arrayBuffer())).toEqual(BINARY.subarray(2, 6))
    expect((await json(fileUrl(at('out/données 1.bin')))).body).toMatchObject({ binary: true, content: null, size: BINARY.length })
  })

  it('a path the manifest does not list is not given, though its bytes are there', async () => {
    for (const file of [at('out/unlisted.txt'), '~/out/unlisted.txt', at('out'), path.join(WALNUT_HOME, 'config.yaml'), '/etc/hostname']) {
      const { body } = await json(fileUrl(file))
      expect(body.content, file).toBeNull()
      expect(body.error, file).toBeTruthy()
      const raw = await get(fileUrl(file, '&raw=1&download=1'))
      expect(raw.status, file).toBeGreaterThanOrEqual(400)
      expect(await raw.text(), file).not.toContain('not in the list')
    }
    expect((await json(fileUrl(`${podHome}/out/../out/report.md`))).status).toBe(400)
  })

  it('nothing tried to reach the pod that is gone', () => {
    expect(isolation.calls().filter((l) => l.includes(POD))).toEqual([])
  })
})

describe('opened again (its row there, connected): the pod answers, never the copy', () => {
  it('the conversation, a subagent and a file are the pod\'s own; what only the copy has is not found', async () => {
    const conn = new DaemonConnection(POD, { hostname: `${POD}.invalid` })
    conn.connect = () => conn.connectDirect(pod.url)
    setPooledConnectionForTest(POD, conn)
    await conn.connectDirect(pod.url)
    // Its row only once its link is up: the server dials a new host by ssh by itself.
    await setPodRow({ hostname: `${POD}.invalid`, enabled: true, pod: { backend: 'demo' } })
    try {
      expect(said((await history(AWAKE)).body)).toContain('words of the pod')
      expect(said((await subagent(AWAKE)).body)).toContain('subagent of the pod')
      expect((await json(fileUrl(at('out/report.md')))).body.content).toBe('# Report of the pod\n')
      expect(await (await get(fileUrl(at('out/report.md'), '&raw=1&download=1'))).text()).toBe('# Report of the pod\n')
      expect((await json(fileUrl(at('out/only-copy.txt')))).body).toMatchObject({ content: null, error: 'File not found' })
      expect((await get(fileUrl(at('out/only-copy.txt'), '&raw=1&download=1'))).status).toBe(404)
    } finally {
      conn.disconnect()
      setPooledConnectionForTest(POD, null)
    }
  })
})
