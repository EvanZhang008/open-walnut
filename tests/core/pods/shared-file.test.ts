/** A file many pods need: up once, fetched and checked by each, over a real little store and the real scripts. */
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ caps: ['save', 'files'] as string[], base: '' }))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({
    pods: { backends: [{ id: 'one', host: 'ctl' }] },
    hosts: { ...Object.fromEntries(['a', 'b', 'c'].map((n) => [`pod-${n}`, { pod: { backend: 'one', task: n } }])), 'pod-ctl': { pod: { backend: 'one', controller: true } }, desk: {} },
  }),
}))
vi.mock('../../../src/core/pods/status.js', () => ({ polledStatus: async () => ({ capabilities: w.caps }) }))
vi.mock('../../../src/core/pods/client.js', () => ({ podsClient: () => ({ fileUrl: async (sha: string) => ({ url: `${w.base}/files/${sha}`, expiresAt: '' }) }) }))
const { podDelivery } = await import('../../../src/core/pods/pod-delivery.js')
const { PART_BYTES, relayShared, sendShared, setSharedFileForTest, SHARED_MAX_BYTES, SHARED_MIN_BYTES } = await import('../../../src/core/pods/shared-file.js')

const store = new Map<string, Buffer>()
const seen: string[] = []
let refusePut = false
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
    seen.push(`${req.method}${req.headers.range ? ' look' : ''}`)
    const key = req.url!
    if (req.method === 'PUT') { if (refusePut) { res.writeHead(403).end('AccessDenied'); return } store.set(key, Buffer.concat(chunks)); res.writeHead(200).end(); return }
    const it = store.get(key)
    if (!it) { res.writeHead(403).end('AccessDenied'); return }
    if (req.headers.range) { res.writeHead(206, { 'content-range': `bytes 0-0/${it.length}` }).end(it.subarray(0, 1)); return }
    res.writeHead(200).end(it)
  })
})
let dir = ''
const run = (_host: string, script: string, args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
  const p = execFile('sh', ['-s', '--', ...args], (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }))
  p.stdin!.end(script)
})
const bytes = crypto.randomBytes(SHARED_MIN_BYTES + 7)
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
const source = { size: bytes.length, sha256, read: async (o: number, n: number) => bytes.subarray(o, o + n) }
const at = (n: string) => path.join(dir, n)

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-shared-file-'))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  w.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { setSharedFileForTest(null); server.close(); fs.rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { store.clear(); seen.length = 0; refusePut = false; w.caps = ['save', 'files']; setSharedFileForTest({ run, fetch }) })

describe('a file many pods need', () => {
  it('goes up once for pods that ask together, and each gets it whole', async () => {
    expect(await Promise.all(['a', 'b', 'c'].map((n) => sendShared(`pod-${n}`, at(`${n}/bin`), source)))).toEqual([true, true, true])
    expect(seen.filter((s) => s === 'PUT')).toHaveLength(1)
    for (const n of ['a', 'b', 'c']) expect(fs.readFileSync(at(`${n}/bin`)).equals(bytes)).toBe(true)
  })
  it('of an update is put together once for the pods that wait for it, not once for each', async () => {
    let reads = 0
    const held = { size: bytes.length, read: () => { reads++; return bytes } }
    expect(await Promise.all(['a', 'b', 'c'].map((n) => podDelivery(`pod-${n}`)!.bytes(at(`${n}/held`), sha256, held)))).toEqual([true, true, true])
    expect(await podDelivery('pod-a')!.bytes(at('later/held'), sha256, held)).toBe(true)
    expect(reads).toBe(1)
    expect(fs.readFileSync(at('c/held')).equals(bytes)).toBe(true)
  })
  it('is not sent again by a Walnut that restarted', async () => {
    await sendShared('pod-a', at('r1'), source)
    setSharedFileForTest({ run, fetch }); seen.length = 0
    expect(await sendShared('pod-b', at('r2'), source)).toBe(true)
    expect(seen).toEqual(['GET look', 'GET'])
  })
  it('damaged in the store lands nowhere, and the next pod has it sent again', async () => {
    await sendShared('pod-a', at('d1'), source)
    store.set(`/files/${sha256}`, Buffer.alloc(bytes.length))
    expect(await sendShared('pod-b', at('d2'), source)).toBe(false)
    expect(fs.existsSync(at('d2'))).toBe(false)
    expect(await sendShared('pod-c', at('d3'), source)).toBe(true)
  })
  it.each([
    ['the store refuses it', 'pod-a', () => { refusePut = true }], ['its controller has no bucket', 'pod-a', () => { w.caps = ['save'] }],
    ['the machine is no pod', 'desk', () => {}], ['it is the controller\'s own', 'pod-ctl', () => {}],
  ])('goes the usual way when %s', async (_n, host, arrange) => {
    arrange()
    expect(await sendShared(host, at('x'), source)).toBe(false)
  })
  it('too big to hold here at once goes the usual way', async () => {
    expect(await sendShared('pod-a', at('big'), { ...source, size: SHARED_MAX_BYTES + 1 })).toBe(false)
    expect(seen).toEqual([])
  })
  it('that this uplink is too slow for goes the usual way for the next pods too, not after another such wait', async () => {
    let puts = 0
    setSharedFileForTest({ run, partWaitMs: 1, fetch: async (url, o) => { if (o?.method === 'PUT') { puts++; throw new DOMException('timed out', 'TimeoutError') } return fetch(url, o) } })
    const held = { ...source, held: true }
    expect([await sendShared('pod-a', at('s1'), held), await sendShared('pod-b', at('s2'), held)]).toEqual([false, false])
    expect(puts).toBe(6)
  })
  describe('of more than one part', () => {
    const big = crypto.randomBytes(PART_BYTES * 4 + 11)
    const bigSource = { size: big.length, sha256: crypto.createHash('sha256').update(big).digest('hex'), held: true, read: async (o: number, n: number) => big.subarray(o, o + n) }
    /** A network that cuts every upload over one part, and the first try of each part. */
    const cutting = () => {
      const tried = new Set<string>(); const sizes: number[] = []
      const f: typeof fetch = async (url, o) => {
        if (o?.method === 'PUT') {
          const n = (o.body as Uint8Array).length; sizes.push(n)
          if (n > PART_BYTES || !tried.has(String(url))) { tried.add(String(url)); throw Object.assign(new Error('The socket connection was closed unexpectedly'), { code: 'ECONNRESET' }) }
        }
        return fetch(url, o)
      }
      return { f, sizes }
    }
    it('gets there whole over a network that cuts long uploads, once for pods that ask together', async () => {
      const net = cutting()
      setSharedFileForTest({ run, partWaitMs: 1, fetch: net.f })
      expect(await Promise.all(['a', 'b'].map((n) => sendShared(`pod-${n}`, at(`big-${n}`), bigSource)))).toEqual([true, true])
      for (const n of ['a', 'b']) expect(fs.readFileSync(at(`big-${n}`)).equals(big)).toBe(true)
      expect(Math.max(...net.sizes)).toBe(PART_BYTES)
      expect(seen.filter((s) => s === 'PUT')).toHaveLength(5)
    })
    it('is not sent again by a Walnut that restarted, and only a lost part goes up anew', async () => {
      await sendShared('pod-a', at('again-1'), bigSource)
      setSharedFileForTest({ run, fetch }); seen.length = 0
      expect(await sendShared('pod-b', at('again-2'), bigSource)).toBe(true)
      expect(seen.filter((s) => s === 'PUT')).toHaveLength(0)
      store.delete([...store.keys()][2])
      expect(await sendShared('pod-c', at('again-3'), bigSource)).toBe(false)
      expect(fs.readdirSync(dir).filter((n) => n.startsWith('again-3'))).toEqual([])
      expect(await sendShared('pod-c', at('again-3'), bigSource)).toBe(true)
      expect(seen.filter((s) => s === 'PUT')).toHaveLength(1)
      expect(fs.readFileSync(at('again-3')).equals(big)).toBe(true)
    })
    it('is relayed whole by another machine after its parts are gone from the store', async () => {
      await sendShared('pod-a', at('rel-1'), bigSource)
      store.clear()
      fs.writeFileSync(at('big.pack'), big)
      expect(await relayShared({ host: 'desk', path: at('big.pack') }, 'pod-b', at('rel-2'))).toBe(false)
      expect(await relayShared({ host: 'desk', path: at('big.pack') }, 'pod-b', at('rel-2'))).toBe(true)
      expect(fs.readFileSync(at('rel-2')).equals(big)).toBe(true)
    })
    it('has a part whose upload stalled sent again', async () => {
      let stalled = 0
      setSharedFileForTest({ run, partWaitMs: 1, fetch: async (url, o) => (o?.method === 'PUT' && stalled++ === 0 ? new Response('<Code>RequestTimeout</Code>', { status: 400 }) : fetch(url, o)) })
      expect(await sendShared('pod-a', at('stall'), bigSource)).toBe(true)
      expect(fs.readFileSync(at('stall')).equals(big)).toBe(true)
    })
    it('that the store refuses is not asked for again and again', async () => {
      refusePut = true
      expect(await sendShared('pod-a', at('no'), bigSource)).toBe(false)
      expect(seen.filter((s) => s === 'PUT').length).toBeLessThanOrEqual(3)
    })
  })
  it('on another machine is uploaded by that machine', async () => {
    fs.writeFileSync(at('base.pack'), bytes)
    expect(await relayShared({ host: 'desk', path: at('base.pack') }, 'pod-a', at('t/base.pack'))).toBe(true)
    expect(fs.readFileSync(at('t/base.pack')).equals(bytes)).toBe(true)
  })
})
