/**
 * A large answer of a host's session routes crosses its link gzipped.
 *
 * 2026-12-22, production: a stream sends 256 KiB before its far end acknowledged (lib/link-window.ts).
 * A read's answer is a transcript's text: one over that window waited for acknowledgements to cross
 * the link before the rest went, one more round trip or two. No answer of 200,000 characters or
 * more crossed in under 227 ms on a link whose small answers took 68 (45 of the 116 reads that
 * took over 0.3 s in six hours).
 *
 * The class: an answer whose plain text is over a stream window. The leader says it takes gzip
 * (leader-links.ts requestOverStream), the host packs an answer of 16 KiB of characters or more
 * (host-json-answer.ts sendJson), and either end alone talks as before. The window test moves the
 * frames by hand (tests/helpers/stream-rig.ts): it counts link crossings, never time.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Duplex } from 'node:stream'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { GZIP_ANSWER_MIN_CHARS, takesGzip } from '../../../src/core/session-channel/host-json-answer.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { HOST_SESSIONS_PATH } from '../../../src/core/session-channel/host-api.js'
import { requestOverStream } from '../../../src/core/session-channel/leader-links.js'
import { requestOver } from '../../../src/core/host-server/request-over.js'
import { STREAM_WINDOW } from '../../../src/lib/link-window.js'
import { streamRig } from '../../helpers/stream-rig.js'

const CALL = `${HOST_SESSIONS_PATH}/call`
const READ = { sid: 's1', target: 'history', member: 'readSessionHistoryTail', args: [] }

/** Made-up transcript rows as a read's wire text: `chars` of JSON lines, with text outside ASCII (a check mark, an accented e, two CJK characters). */
function transcript(chars: number): string {
  const rows: string[] = []
  let n = 0
  for (let i = 0; n < chars; i++) {
    const row = JSON.stringify({ type: i % 2 ? 'assistant' : 'user', uuid: `row-${i}`, message: { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `step ${i}: checked the build of module ${i % 37} \u2713 caf\u00e9 \u4f60\u597d, ${(i * 2654435761 % 1e9).toString(36)}` }] } })
    rows.push(row)
    n += row.length + 1
  }
  return rows.join('\n')
}

/** A host's real session routes whose history read answers `wire`. */
function hostRoutes(wire: () => string) {
  return createHostSessionRoutes({
    enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
    emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-call-gzip-prompts'),
    history: { answerHistoryRead: async () => ({ ok: true, value: { k: 'full', wire: wire() } }) },
  })
}

const cleanups: Array<() => unknown> = []
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c() })

/** The routes behind an HTTP server on loopback; `seen`: each request's accept-encoding and its answer's headers. */
async function served(wire: () => string) {
  const routes = hostRoutes(wire)
  const seen: Array<{ accepts: string | undefined; encoding: unknown; length: unknown }> = []
  const server = http.createServer((req, res) => {
    const writeHead = res.writeHead.bind(res) as (status: number, headers: Record<string, unknown>) => http.ServerResponse
    res.writeHead = ((status: number, headers: Record<string, unknown>) => {
      seen.push({ accepts: req.headers['accept-encoding'] as string | undefined, encoding: headers['content-encoding'], length: headers['content-length'] })
      return writeHead(status, headers)
    }) as typeof res.writeHead
    if (!routes.handle(req, res)) { res.statusCode = 404; res.end() }
  })
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)))
  cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
  const open = async (): Promise<Duplex> => net.connect(port, '127.0.0.1')
  return { seen, open }
}

describe('a large answer of a host session route', () => {
  it('is packed for a leader that takes gzip, and read back whole', async () => {
    const wire = transcript(600_000)
    const h = await served(() => wire)
    const a = await requestOverStream(h.open, 'devbox', CALL, READ, 10_000)
    expect(a).toEqual({ ok: true, value: { k: 'full', wire } })
    expect(h.seen).toHaveLength(1)
    expect(h.seen[0]!.accepts).toBe('gzip')
    expect(h.seen[0]!.encoding).toBe('gzip')
    // Text of this kind packs to well under a third; what crossed fits a stream's window.
    expect(Number(h.seen[0]!.length)).toBeLessThan(Buffer.byteLength(wire) / 3)
    expect(Number(h.seen[0]!.length)).toBeLessThan(STREAM_WINDOW)
  })

  it('a small answer goes as it is', async () => {
    const wire = transcript(GZIP_ANSWER_MIN_CHARS / 4)
    const h = await served(() => wire)
    expect(await requestOverStream(h.open, 'devbox', CALL, READ, 10_000)).toEqual({ ok: true, value: { k: 'full', wire } })
    expect(h.seen[0]).toMatchObject({ accepts: 'gzip', encoding: undefined })
  })

  it('a leader that does not say it takes gzip (an older one) gets the plain text', async () => {
    const wire = transcript(120_000)
    const h = await served(() => wire)
    const res = await requestOver(await h.open(), 'POST', CALL, Buffer.from(JSON.stringify(READ)), 10_000)
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(await res.json()).toEqual({ ok: true, value: { k: 'full', wire } })
    expect(h.seen[0]).toMatchObject({ accepts: undefined, encoding: undefined })
  })

  /** A server that is not the routes: what it answers and with which headers is the test's. */
  async function standIn(answer: (accepts: string | undefined) => { body: Buffer; headers: Record<string, string> }) {
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => { const a = answer(req.headers['accept-encoding'] as string | undefined); res.writeHead(200, { 'content-length': a.body.length, ...a.headers }); res.end(a.body) })
    })
    const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)))
    cleanups.push(() => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) }))
    return async (): Promise<Duplex> => net.connect(port, '127.0.0.1')
  }

  it('a host that does not pack (an older one) is read as before', async () => {
    const wire = transcript(120_000)
    const open = await standIn(() => ({ body: Buffer.from(JSON.stringify({ ok: true, value: wire })), headers: { 'content-type': 'application/json' } }))
    expect(await requestOverStream(open, 'devbox', CALL, READ, 10_000)).toEqual({ ok: true, value: wire })
  })

  it('an answer that says gzip and is not fails the call, as a request that was sent', async () => {
    const open = await standIn(() => ({ body: Buffer.from('not gzip at all'), headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } }))
    const err = await requestOverStream(open, 'devbox', CALL, READ, 10_000).then(() => null, (e: Error) => e)
    expect(err?.message).toMatch(/^the host's answer could not be unpacked: /)
    expect(err?.name).not.toBe('HostRequestNotSent')
  })

  it('gzip is taken only when the request names it, and not with q=0', () => {
    const asks = (v?: string) => takesGzip({ headers: v === undefined ? {} : { 'accept-encoding': v } } as never)
    expect(['gzip', 'GZIP', 'br, gzip', 'gzip;q=0.5, identity', 'deflate , gzip ; q=1'].map(asks)).toEqual([true, true, true, true, true])
    expect([undefined, '', 'identity', 'x-gzip', 'gzip;q=0', 'gzip; q=0.0', 'br'].map(asks)).toEqual([false, false, false, false, false, false, false])
  })

  it('an error answer keeps its status and words whether packed or not', async () => {
    const big = 'x'.repeat(GZIP_ANSWER_MIN_CHARS * 2)
    const open = await standIn(() => ({ body: zlib.gzipSync(JSON.stringify({ ok: false, error: big })), headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } }))
    expect(await requestOverStream(open, 'devbox', CALL, READ, 10_000)).toEqual({ ok: false, error: big })
  })
})

describe('an answer over a stream window', () => {
  // The frames of a leader's link and of the host server's, moved by hand: the leader's link is
  // crossed once out and once back, and none of the leader's acknowledgements is delivered.
  const oneRoundTrip = async (h: ReturnType<typeof streamRig>) => {
    await vi.waitFor(() => expect(h.q['leader>daemon'].map((f) => f.cmd)).toContain('stream.data'), { timeout: 10_000 })
    // Out: the open and the request cross the leader's link once.
    h.deliver('leader>daemon')
    // On the host, between its daemon and its server (no link of the leader's): the accept, the
    // request handed on, the answer read and sent as far as the stream's window lets it.
    const hostSide = () => h.deliver('daemon>server') + h.deliver('server>daemon')
    await vi.waitFor(async () => {
      await h.settle()
      hostSide()
      expect(h.q['daemon>leader'].map((f) => f.ev)).toContain('stream-data')
    }, { timeout: 10_000 })
    for (let quiet = 0; quiet < 3;) { await h.settle(); quiet = hostSide() === 0 ? quiet + 1 : 0 }
    // Back: what the host sent crosses the leader's link once.
    h.deliver('daemon>leader')
    await h.settle()
  }
  const rigFor = (wire: string) => {
    const routes = hostRoutes(() => wire)
    const server = http.createServer((req, res) => { routes.handle(req, res) })
    const h = streamRig({ early: true, accept: () => (stream) => { server.emit('connection', stream) } })
    return { h, open: (_host: string, purpose: string) => h.leader.ep!.open('follower', { purpose }) }
  }
  // Three windows of plain text.
  const wire = transcript(STREAM_WINDOW * 3)

  it('is whole at the leader after one round trip of its link', async () => {
    const { h, open } = rigFor(wire)
    let answer: unknown = null
    const read = requestOverStream(open, 'devbox', CALL, READ, 30_000).then((a) => { answer = a })
    await oneRoundTrip(h)
    // Unpacked off the loop: its result comes with no further frame moved.
    await vi.waitFor(() => expect(answer).toEqual({ ok: true, value: { k: 'full', wire } }), { timeout: 10_000 })
    await read
  })

  it('unpacked, the same answer waits for acknowledgements to cross (what the packing saves)', async () => {
    const { h, open } = rigFor(wire)
    let done = false
    const read = open('devbox', 'session-read')
      .then((stream) => requestOver(stream, 'POST', CALL, Buffer.from(JSON.stringify(READ)), 30_000))
      .then(async (res) => { const a = await res.json(); done = true; return a })
    await oneRoundTrip(h)
    // The rest of the answer waits at the host for the leader's acknowledgements to cross.
    expect(done).toBe(false)
    expect(await h.run(read)).toEqual({ ok: true, value: { k: 'full', wire } })
  })
})
