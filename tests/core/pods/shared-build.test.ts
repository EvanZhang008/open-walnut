/** A pod's Walnut server from a machine that runs the build already, by way of the bucket: over a real little store and the real scripts. */
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ caps: ['save', 'files'] as string[], base: '' }))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({
    pods: { backends: [{ id: 'one', host: 'ctl' }, { id: 'two', host: 'ctl2' }] },
    hosts: Object.fromEntries([['a', 'one'], ['b', 'one'], ['c', 'one'], ['z', 'two']].map(([n, b]) => [`pod-${n}`, { pod: { backend: b, task: n } }])),
  }),
}))
vi.mock('../../../src/core/pods/status.js', () => ({ polledStatus: async () => ({ capabilities: w.caps }) }))
vi.mock('../../../src/core/pods/client.js', () => ({ podsClient: (b: { id: string }) => ({ fileUrl: async (name: string) => ({ url: `${w.base}/${b.id}/${name}`, expiresAt: '' }) }) }))
const { setSharedFileForTest } = await import('../../../src/core/pods/shared-file.js')
const { packedName, setBuildGiversForTest, takeSharedBuild } = await import('../../../src/core/pods/shared-build.js')

const store = new Map<string, Buffer>()
let puts = 0
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
    if (req.method === 'PUT') { puts++; store.set(req.url!, Buffer.concat(chunks)); res.writeHead(200).end(); return }
    const it = store.get(req.url!)
    if (!it) { res.writeHead(403).end('AccessDenied'); return }
    if (req.headers.range) { res.writeHead(206, { 'content-range': `bytes 0-0/${it.length}` }).end(it.subarray(0, 1)); return }
    res.writeHead(200).end(it)
  })
})
const ran: string[] = []
const run = (host: string, script: string, args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
  ran.push(host)
  const p = execFile('sh', ['-s', '--', ...args], (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }))
  p.stdin!.end(script)
})
const build = crypto.randomBytes(300_000)
const sha256 = crypto.createHash('sha256').update(build).digest('hex')
let dir = ''
const at = (n: string) => path.join(dir, n)
let givers: Array<{ host: string; path: string }> = []

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-shared-build-'))
  fs.writeFileSync(at('runs'), build)
  fs.writeFileSync(at('other'), crypto.randomBytes(10))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  w.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { setSharedFileForTest(null); setBuildGiversForTest(null); server.close(); fs.rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => {
  store.clear(); puts = 0; ran.length = 0; w.caps = ['save', 'files']; givers = [{ host: 'box', path: at('runs') }]
  setSharedFileForTest({ run, fetch }); setBuildGiversForTest(async () => givers)
})

describe('a build many pods need', () => {
  it('is packed once by a machine that runs it, and each pod has it whole; the other cluster gets its own copy', async () => {
    expect(await Promise.all(['a', 'b', 'c'].map((n) => takeSharedBuild(`pod-${n}`, at(`${n}/daemon`), sha256)))).toEqual([true, true, true])
    expect(puts).toBe(1)
    for (const n of ['a', 'b', 'c']) expect(fs.readFileSync(at(`${n}/daemon`)).equals(build)).toBe(true)
    expect(await takeSharedBuild('pod-z', at('z'), sha256)).toBe(true)
    expect(puts).toBe(2)
    // A Walnut that restarted finds it there, with no machine left to give it.
    setSharedFileForTest({ run, fetch }); givers = []; ran.length = 0
    expect(await takeSharedBuild('pod-a', at('again'), sha256)).toBe(true)
    expect(ran).toEqual(['pod-a'])
  })
  it('one machine that runs another file by now is passed over for the next', async () => {
    givers = [{ host: 'moved-on', path: at('other') }, { host: 'gone', path: at('nowhere') }, { host: 'box', path: at('runs') }]
    expect(await takeSharedBuild('pod-a', at('passed'), sha256)).toBe(true)
    expect(ran).toEqual(['moved-on', 'gone', 'box', 'pod-a'])
  })
  it('with no machine that runs it, or no bucket, it is sent from here; the next pod asks again', async () => {
    givers = []
    expect(await takeSharedBuild('pod-a', at('n1'), sha256)).toBe(false)
    givers = [{ host: 'box', path: at('runs') }]
    expect(await takeSharedBuild('pod-b', at('n2'), sha256)).toBe(true)
    w.caps = ['save']
    expect(await takeSharedBuild('pod-b', at('n3'), sha256)).toBe(false)
    expect(await takeSharedBuild('desk', at('n4'), sha256)).toBe(false)
  })
  it('another file under its name lands on no pod, and is replaced for the next', async () => {
    store.set(`/one/${packedName(sha256)}`, zlib.gzipSync(crypto.randomBytes(5_000)))
    expect(await takeSharedBuild('pod-a', at('bad'), sha256)).toBe(false)
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('bad'))).toEqual([])
    expect(await takeSharedBuild('pod-b', at('good'), sha256)).toBe(true)
    expect(puts).toBe(1)
  })
})
