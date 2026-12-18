/**
 * A string's UTF-8 size is counted, never read off a Blob made for it (web/src/utils/utf8-bytes.ts).
 *
 * The WS client measured every RPC frame against its cap with `new Blob([body]).size`. Making a
 * Blob is not free in a browser: Chromium registers each one with the browser process by a
 * synchronous call, so the main thread waited on another process once per RPC (a send, a chat
 * opening, each key typed into a terminal, the logger's flush) only to learn a length it almost
 * never needed. Now the frame's length settles it, and the bytes are counted only near the cap.
 *
 * The count stays the number a Blob gives, so the cap means what it meant: checked here on the
 * edges of UTF-8 (one to four bytes, a surrogate with no partner) and on made strings. Then the
 * real WS client over a stand-in WebSocket: an RPC makes no Blob, and the cap still refuses by
 * bytes, not by characters.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitsUtf8Bytes, utf8ByteLength } from '@/utils/utf8-bytes'

/** The number the old measure gave. */
const blobSize = (s: string): number => new Blob([s]).size

/** Named strings and the bytes each must count (test data: every non-ASCII unit is an escape). */
const CASES: Array<[name: string, s: string, bytes: number]> = [
  ['empty', '', 0],
  ['ASCII', 'abc {"type":"req"}', 18],
  ['the last one-byte unit', '\u007f', 1],
  ['the first two-byte unit', '\u0080', 2],
  ['a Latin letter with an accent', 'caf\u00e9', 5],
  ['the last two-byte unit', '\u07ff', 2],
  ['the first three-byte unit', '\u0800', 3],
  ['two CJK characters', '\u4e2d\u6587', 6],
  ['the last unit of the basic plane', '\uffff', 3],
  ['a surrogate pair', '\ud83d\ude00', 4],
  ['a pair between ASCII', 'a\ud83d\ude00b', 6],
  ['a high surrogate alone', '\ud83d', 3],
  ['a low surrogate alone', '\ude00', 3],
  ['a high surrogate at the end', 'a\ud83d', 4],
  ['a high surrogate before ASCII', '\ud83da', 4],
  ['a pair the wrong way round', '\ude00\ud83d', 6],
  ['a high surrogate before a pair', '\ud83d\ud83d\ude00', 7],
  ['two low surrogates', '\ude00\ude00', 6],
]

/** A small seeded generator, so a failure names the same string every run. */
function made(seed: number, count: number): string[] {
  let x = seed >>> 0
  const next = (): number => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x }
  // Units from every UTF-8 width, with surrogates common enough to meet alone and in pairs.
  const pick = (): number => {
    const kind = next() % 6
    if (kind === 0) return next() % 0x80
    if (kind === 1) return 0x80 + (next() % 0x780)
    if (kind === 2) return 0x800 + (next() % 0xd000)
    if (kind === 3) return 0xd800 + (next() % 0x400)
    if (kind === 4) return 0xdc00 + (next() % 0x400)
    return 0xe000 + (next() % 0x2000)
  }
  return Array.from({ length: count }, () => String.fromCharCode(...Array.from({ length: next() % 48 }, pick)))
}

describe('the UTF-8 byte length of a string', () => {
  it.each(CASES)('%s: the bytes a Blob would hold', (_name, s, bytes) => {
    expect(utf8ByteLength(s)).toBe(bytes)
    expect(blobSize(s)).toBe(bytes)
    expect(new TextEncoder().encode(s).length).toBe(bytes)
  })

  it('made strings of every width, surrogates alone and paired: the same as a Blob', () => {
    for (const s of made(20261218, 400)) {
      const units = Array.from(s, (_c, i) => s.charCodeAt(i).toString(16)).join(' ')
      expect(utf8ByteLength(s), `units ${units}`).toBe(blobSize(s))
    }
  })

  it('fits a limit exactly when a Blob of it would', () => {
    const strings = [...CASES.map(([, s]) => s), ...made(7, 60), 'a'.repeat(100), '\u4e2d'.repeat(100), '\ud83d\ude00'.repeat(50)]
    for (const s of strings) {
      const bytes = blobSize(s)
      // Around the size itself, and where the length alone settles it either way.
      for (const max of [0, bytes - 1, bytes, bytes + 1, s.length - 1, s.length, s.length * 3 - 1, s.length * 3, s.length * 3 + 1]) {
        if (max < 0) continue
        expect(fitsUtf8Bytes(s, max), `${s.length} units, ${bytes} bytes, limit ${max}`).toBe(bytes <= max)
      }
    }
  })
})

interface FakeSocket {
  readyState: number
  sent: string[]
  send(b: string): void
  close(): void
  onopen: (() => void) | null
  onclose: ((ev: { code: number; reason: string }) => void) | null
  onerror: (() => void) | null
  onmessage: ((ev: { data: string }) => void) | null
}

describe('the WS client measures an RPC frame without a Blob', () => {
  let sockets: FakeSocket[]
  let blobsMade: number

  beforeEach(() => {
    vi.resetModules()
    sockets = []
    blobsMade = 0
    const Fake = function (this: unknown) {
      const s: FakeSocket = {
        readyState: 0, sent: [], send(b: string) { s.sent.push(b) }, close: () => {},
        onopen: null, onclose: null, onerror: null, onmessage: null,
      }
      sockets.push(s)
      return s
    } as unknown as typeof WebSocket
    ;(Fake as unknown as { OPEN: number }).OPEN = 1
    vi.stubGlobal('WebSocket', Fake)
    vi.stubGlobal('window', { location: { protocol: 'http:', host: '127.0.0.1:3999', href: 'http://127.0.0.1:3999/', origin: 'http://127.0.0.1:3999', reload: vi.fn() } })
    const Real = Blob
    vi.stubGlobal('Blob', class extends Real {
      constructor(parts?: BlobPart[], options?: BlobPropertyBag) { super(parts, options); blobsMade++ }
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function open() {
    const { wsClient } = await import('@/api/ws')
    wsClient.connect()
    sockets[0]!.readyState = 1
    sockets[0]!.onopen?.()
    return wsClient
  }
  const sentMethods = (): string[] => sockets[0]!.sent.map((b) => (JSON.parse(b) as { method: string }).method)

  it('an RPC goes out and no Blob was made for it', async () => {
    const ws = await open()
    const before = sockets[0]!.sent.length
    blobsMade = 0
    void ws.sendRpc('session:send', { sessionId: 's1', message: 'hello \u4e2d\u6587 \ud83d\ude00' }).catch(() => {})
    expect(sockets[0]!.sent).toHaveLength(before + 1)
    expect(sentMethods().at(-1)).toBe('session:send')
    expect(blobsMade).toBe(0)
  })

  it('a long frame of one-byte characters, under the cap in bytes, goes out', async () => {
    const ws = await open()
    const before = sockets[0]!.sent.length
    // 1.3 million units: three bytes each would pass the 3.5 MB cap, so the bytes are counted.
    void ws.sendRpc('session:send', { message: 'a'.repeat(1_300_000) }).catch(() => {})
    expect(sockets[0]!.sent).toHaveLength(before + 1)
  })

  it('the same number of three-byte characters is over the cap and is refused with its size', async () => {
    const ws = await open()
    const before = sockets[0]!.sent.length
    blobsMade = 0
    // 1.3 million CJK characters: 3.9 MB of bytes in a string shorter than the cap.
    await expect(ws.sendRpc('session:send', { message: '\u4e2d'.repeat(1_300_000) }))
      .rejects.toThrow('Message too large for the live connection (3.7MB)')
    expect(sockets[0]!.sent).toHaveLength(before)
    expect(blobsMade).toBe(0)
  })

  it('a frame longer than the cap in characters is refused', async () => {
    const ws = await open()
    const before = sockets[0]!.sent.length
    await expect(ws.sendRpc('session:send', { message: 'a'.repeat(4 * 1024 * 1024) }))
      .rejects.toThrow('Message too large for the live connection (4MB)')
    expect(sockets[0]!.sent).toHaveLength(before)
  })
})
