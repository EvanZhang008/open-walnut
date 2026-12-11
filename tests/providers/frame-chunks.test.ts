/**
 * Chunk frames ('frame-chunks-v1', src/providers/frame-chunks.ts) and the daemon's door that puts
 * them back together (daemon-door.ts takeFrame): a big message cut into small binary frames comes
 * back as the same message, text or binary, only once its last chunk came; every chunk before it
 * counts as heard; anything out of order, too big or too many at once is refused by the message's
 * command id and dropped; a door without the handler reads a chunk as text, as an older daemon does.
 */
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import {
  abortChunkFrame, encodeFrameChunks, FRAME_CHUNK_HEADER_BYTES, FRAME_CHUNKS_MAX_MESSAGE_BYTES, FRAME_CHUNKS_MAX_OPEN,
  FrameChunkAssembler, frameChunks, isChunkFrame,
} from '../../src/providers/frame-chunks.js'
import { takeFrame, type DoorHandlers } from '../../src/providers/daemon-door.js'
import { DAEMON_FRAME_MAX_BYTES } from '../../src/providers/daemon-frame-cap.js'
import { encodeWritePartFrame } from '../../src/providers/write-part-frame.js'

const KB = 1024

function feed(a: FrameChunkAssembler, frames: Buffer[]) {
  return frames.map((f) => a.take(f))
}

describe('chunk frames', () => {
  it('a text message comes back whole and the same, only at its last chunk', () => {
    const text = JSON.stringify({ id: 41, cmd: 'attachments.sync', entries: Array.from({ length: 900 }, (_, i) => ({ k: `pictures/p-${i}.png`, h: crypto.randomBytes(32).toString('hex'), n: i })) })
    const frames = encodeFrameChunks(text, 41, 16 * KB)
    expect(frames.length).toBe(Math.ceil(Buffer.byteLength(text) / (16 * KB)))
    expect(frames.length).toBeGreaterThan(3)
    for (const f of frames) {
      expect(isChunkFrame(f)).toBe(true)
      expect(f.length).toBeLessThanOrEqual(16 * KB + FRAME_CHUNK_HEADER_BYTES)
    }
    const got = feed(new FrameChunkAssembler(), frames)
    expect(got.slice(0, -1).every((g) => g.kind === 'partial')).toBe(true)
    const last = got[got.length - 1]!
    expect(last).toMatchObject({ kind: 'message', key: 41, binary: false })
    expect(last.kind === 'message' && last.bytes.toString('utf8')).toBe(text)
  })

  it('a binary message (a write-part frame) comes back as bytes, and a non-ASCII text by its bytes', () => {
    const part = encodeWritePartFrame({ id: 7, cmd: 'fs.writePart', path: '/tmp/x', offset: 0 }, crypto.randomBytes(100 * KB))
    const got = feed(new FrameChunkAssembler(), encodeFrameChunks(part, 7, 30 * KB)).pop()!
    expect(got.kind === 'message' && got.binary && got.bytes.equals(part)).toBe(true)
    // Three bytes a character: a cut inside one goes back together.
    const cjk = JSON.stringify({ id: 8, cmd: 'fs.write', content: '\u4f60\u597d'.repeat(20_000) })
    const back = feed(new FrameChunkAssembler(), encodeFrameChunks(cjk, 8, 16 * KB + 1)).pop()!
    expect(back.kind === 'message' && back.bytes.toString('utf8')).toBe(cjk)
  })

  it('builds one chunk at a time, the same bytes as all at once', () => {
    const text = 'x'.repeat(50 * KB)
    const lazy = frameChunks(text, 3, 16 * KB)
    const all = encodeFrameChunks(text, 3, 16 * KB)
    expect(lazy.count).toBe(all.length)
    for (let i = 0; i < lazy.count; i++) expect(lazy.at(i).equals(all[i]!)).toBe(true)
  })

  it('two messages interleaved on one socket each come back whole', () => {
    const a = encodeFrameChunks('a'.repeat(40 * KB), 1, 16 * KB)
    const b = encodeFrameChunks('b'.repeat(40 * KB), 2, 16 * KB)
    const asm = new FrameChunkAssembler()
    const out = [a[0]!, b[0]!, a[1]!, b[1]!, b[2]!, a[2]!].map((f) => asm.take(f)).filter((g) => g.kind === 'message')
    expect(out.map((g) => g.kind === 'message' && [g.key, g.bytes.length])).toEqual([[2, 40 * KB], [1, 40 * KB]])
    expect(asm.pending).toBe(0)
  })

  it('refuses what does not go back together, by key, and drops it', () => {
    const frames = encodeFrameChunks('z'.repeat(64 * KB), 9, 16 * KB)
    // A chunk with no first chunk before it.
    expect(new FrameChunkAssembler().take(frames[1]!)).toMatchObject({ kind: 'refused', key: 9, error: expect.stringMatching(/first chunk never came/) })
    // Out of order: refused, and the message is gone (its next chunk is refused too).
    const asm = new FrameChunkAssembler()
    asm.take(frames[0]!)
    expect(asm.take(frames[2]!)).toMatchObject({ kind: 'refused', key: 9, error: expect.stringMatching(/chunk 2 came where 1 was next/) })
    expect(asm.pending).toBe(0)
    // Its later chunks are dropped quietly: one answer per message.
    expect(asm.take(frames[3]!).kind).toBe('dropped')
    // A count that changes.
    const other = encodeFrameChunks('z'.repeat(80 * KB), 9, 16 * KB)
    const asm2 = new FrameChunkAssembler()
    asm2.take(frames[0]!)
    expect(asm2.take(other[1]!)).toMatchObject({ kind: 'refused', key: 9, error: expect.stringMatching(/count or kind/) })
    // Truncated header, unknown flags, zero count.
    expect(new FrameChunkAssembler().take(Buffer.from('FC01\u0000\u0000'))).toMatchObject({ kind: 'refused', key: null })
    const flagged = Buffer.from(frames[0]!); flagged[16] = 6
    expect(new FrameChunkAssembler().take(flagged)).toMatchObject({ kind: 'refused', key: 9, error: expect.stringMatching(/unknown flags/) })
    const zero = Buffer.from(frames[0]!); zero.writeUInt32BE(0, 12)
    expect(new FrameChunkAssembler().take(zero)).toMatchObject({ kind: 'refused', key: 9, error: expect.stringMatching(/count 0/) })
  })

  it('an abort drops what came of a message, answering nothing; a refused message answers once, its later chunks dropped quietly', () => {
    const frames = encodeFrameChunks('w'.repeat(64 * KB), 21, 16 * KB)
    const asm = new FrameChunkAssembler()
    expect(asm.take(frames[0]!).kind).toBe('partial')
    expect(asm.take(abortChunkFrame(21))).toEqual({ kind: 'dropped' })
    expect(asm.pending).toBe(0)
    const asm2 = new FrameChunkAssembler()
    asm2.take(frames[0]!)
    expect(asm2.take(frames[2]!).kind).toBe('refused')
    expect(asm2.take(frames[3]!)).toEqual({ kind: 'dropped' })
    // The same key starting over is taken again.
    expect(feed(asm2, frames).pop()!.kind).toBe('message')
  })

  it('a message over the frame cap is refused as it passes it; the cap is the daemon frame cap', () => {
    expect(FRAME_CHUNKS_MAX_MESSAGE_BYTES).toBe(DAEMON_FRAME_MAX_BYTES)
    const asm = new FrameChunkAssembler(40 * KB)
    const got = feed(asm, encodeFrameChunks('q'.repeat(64 * KB), 5, 16 * KB))
    expect(got[2]).toMatchObject({ kind: 'refused', key: 5, error: expect.stringMatching(/passed the 40960 bytes/) })
    expect(asm.pending).toBe(0)
  })

  it('more open messages than a socket may hold push out the oldest, named for an answer', () => {
    const asm = new FrameChunkAssembler()
    for (let k = 1; k <= FRAME_CHUNKS_MAX_OPEN + 2; k++) asm.take(encodeFrameChunks('m'.repeat(40 * KB), k, 16 * KB)[0]!)
    expect(asm.pending).toBe(FRAME_CHUNKS_MAX_OPEN)
    expect(asm.evicted).toEqual([1, 2])
    // Answered once, by evicted: a later chunk of an evicted message is dropped quietly.
    expect(asm.take(encodeFrameChunks('m'.repeat(40 * KB), 1, 16 * KB)[1]!)).toEqual({ kind: 'dropped' })
  })
})

describe('the door puts chunks back together before the runtime sees them', () => {
  function door(o: { chunks?: boolean } = {}) {
    const seen: string[] = []
    const handlers: DoorHandlers<object> = {
      open: () => {},
      message: (_ws, text) => { seen.push(`message:${text.length}:${text.slice(0, 12)}`) },
      binary: (_ws, bytes) => { seen.push(`binary:${bytes.length}`) },
      heard: () => { seen.push('heard') },
      drain: () => {},
      close: () => {},
      ...(o.chunks === false ? {} : { chunkRefused: (_ws: object, id: number | null, error: string) => { seen.push(`refused:${id}:${error.slice(0, 40)}`) } }),
    }
    const map = new WeakMap()
    const ws = {}
    return { seen, take: (m: string | Uint8Array) => takeFrame(handlers, map, ws, m) }
  }

  it('a chunked text command reaches message whole; each chunk before is heard', () => {
    const d = door()
    const text = JSON.stringify({ id: 12, cmd: 'replica.sync', blob: 'b'.repeat(40 * KB) })
    for (const f of encodeFrameChunks(text, 12, 16 * KB)) d.take(f)
    expect(d.seen).toEqual(['heard', 'heard', `message:${text.length}:{"id":12,"cm`])
  })

  it('a chunked write-part frame reaches binary as the frame it was', () => {
    const d = door()
    const part = encodeWritePartFrame({ id: 13, cmd: 'fs.writePart', path: '/tmp/y', offset: 0 }, crypto.randomBytes(50 * KB))
    for (const f of encodeFrameChunks(part, 13, 16 * KB)) d.take(f)
    expect(d.seen.filter((s) => s !== 'heard')).toEqual([`binary:${part.length}`])
  })

  it('a chunk that does not fit is answered by its id; a door without the handler reads it as text, as before', () => {
    const d = door()
    d.take(encodeFrameChunks('c'.repeat(40 * KB), 14, 16 * KB)[1]!)
    expect(d.seen).toEqual([expect.stringMatching(/^refused:14:chunk refused: chunk 1 of a message/)])
    const old = door({ chunks: false })
    old.take(encodeFrameChunks('c'.repeat(40 * KB), 15, 16 * KB)[0]!)
    expect(old.seen).toHaveLength(1)
    expect(old.seen[0]).toMatch(/^message:/)
    // Plain frames pass as before.
    const plain = door()
    plain.take('{"id":1,"cmd":"ping"}')
    expect(plain.seen).toEqual(['message:21:{"id":1,"cmd'])
  })
})
