/**
 * The binary write-part frame ('fs-write-part-raw-v1', src/providers/write-part-frame.ts): what
 * one part looks like on the link, and a decoder that trusts nothing. Every malformed frame is an
 * answer (with the header's id when one could be read), never a throw, and the size checks come
 * before the part's bytes are copied.
 */
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  decodeWritePartFrame, encodeWritePartFrame, isWritePartFrame, WRITE_PART_HEADER_MAX_BYTES, WRITE_PART_MAX_BYTES,
} from '../../src/providers/write-part-frame.js'
import { createTransferCore, type TransferCoreDeps } from '../../src/providers/transfer-core.js'

const head = { id: 7, cmd: 'fs.writePart', path: '/tmp/x/chunk', offset: 0, final: true, size: 5, sha256: 'a'.repeat(64), traceId: 't1' }

/** A frame from its parts as given: magic, a header length field, header bytes, tail. */
function frame(o: { magic?: string; hlen?: number; header?: string | Buffer; tail?: Buffer } = {}): Buffer {
  const header = typeof o.header === 'string' ? Buffer.from(o.header) : o.header ?? Buffer.from(JSON.stringify({ ...head, len: 5 }))
  const prefix = Buffer.alloc(8)
  prefix.write(o.magic ?? 'WP01', 0, 'latin1')
  prefix.writeUInt32BE(o.hlen ?? header.length, 4)
  return Buffer.concat([prefix, header, o.tail ?? Buffer.from('hello')])
}
const refused = (b: Uint8Array) => {
  const got = decodeWritePartFrame(b)
  expect('error' in got, JSON.stringify(got).slice(0, 200)).toBe(true)
  return got as { id: number | null; error: string }
}

describe('write-part frame', () => {
  it('round-trips a part: the same command, its bytes raw, no len left over', () => {
    const data = crypto.randomBytes(1024 * 1024)
    const b = encodeWritePartFrame(head, data)
    expect(isWritePartFrame(b)).toBe(true)
    // 8 bytes of prefix, the header, the part: no base64 anywhere.
    expect(b.length).toBeLessThan(data.length + 400)
    const got = decodeWritePartFrame(b)
    if ('error' in got) throw new Error(got.error)
    const { data: out, ...rest } = got.frame
    expect(rest).toEqual(head)
    expect(Buffer.isBuffer(out) && out.equals(data)).toBe(true)
    // A copy: changing the frame afterwards does not change the part.
    b[b.length - 1] ^= 0xff
    expect((out as Buffer).equals(data)).toBe(true)
  })

  it('an empty part and a part inside a larger buffer (an offset view) both decode', () => {
    const empty = decodeWritePartFrame(encodeWritePartFrame({ ...head, size: 0 }, Buffer.alloc(0)))
    expect('frame' in empty && (empty.frame.data as Buffer).length).toBe(0)
    const inner = encodeWritePartFrame(head, Buffer.from('hello'))
    const big = Buffer.concat([Buffer.from('xxxx'), inner, Buffer.from('yy')])
    const view = big.subarray(4, 4 + inner.length)
    const got = decodeWritePartFrame(view)
    expect('frame' in got && (got.frame.data as Buffer).toString()).toBe('hello')
  })

  it('the encoder refuses a header that carries the bytes', () => {
    expect(() => encodeWritePartFrame({ ...head, data: 'x' }, Buffer.from('x'))).toThrow(/no data field/)
  })

  it('refuses every malformed frame with an answer, the id when the header gave one', () => {
    // Not the magic, or too short for the header length.
    expect(isWritePartFrame(Buffer.from('{"id":1}'))).toBe(false)
    expect(refused(frame({ magic: 'XP01' })).error).toMatch(/not a write-part frame/)
    expect(refused(Buffer.from('WP01')).error).toMatch(/truncated before its header length/)
    expect(refused(Buffer.from('WP01\u0000\u0000')).error).toMatch(/truncated before its header length/)
    // The header length field out of range or past the frame.
    expect(refused(frame({ hlen: 0 })).error).toMatch(/header length 0 is out of range/)
    expect(refused(frame({ hlen: WRITE_PART_HEADER_MAX_BYTES + 1 })).error).toMatch(/out of range/)
    expect(refused(frame({ hlen: 0xffffffff })).error).toMatch(/out of range/)
    expect(refused(frame({ hlen: 4000 })).error).toMatch(/truncated inside its header/)
    // A header that is not JSON, or not an object.
    expect(refused(frame({ header: '{"id":7,' })).error).toMatch(/not valid JSON/)
    expect(refused(frame({ header: Buffer.from([0xff, 0xfe, 0x00]) })).error).toMatch(/not valid JSON/)
    for (const h of ['[1,2]', 'null', '42', '"x"']) expect(refused(frame({ header: h })).error).toMatch(/not a JSON object/)
    // No integer id: answered to no id.
    const noId = refused(frame({ header: JSON.stringify({ ...head, id: 'x', len: 5 }) }))
    expect(noId).toMatchObject({ id: null, error: expect.stringMatching(/no integer id/) })
    // From here the id is known and answered to.
    const others: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...head, cmd: 'fs.write', len: 5 }, /fs\.writePart only/],
      [{ ...head, private: true, len: 5 }, /private write goes as text/],
      [{ ...head, data: 'aGVsbG8=', len: 5 }, /carries a data field/],
      [{ ...head }, /len must be an integer/],
      [{ ...head, len: -1 }, /len must be an integer/],
      [{ ...head, len: 1.5 }, /len must be an integer/],
      [{ ...head, len: '5' }, /len must be an integer/],
      [{ ...head, len: WRITE_PART_MAX_BYTES + 1 }, /len must be an integer from 0 to 4194304/],
      [{ ...head, len: 6 }, /truncated: 5 of 6 part bytes/],
      [{ ...head, len: 4 }, /5 part bytes, the header says 4/],
    ]
    for (const [h, why] of others) expect(refused(frame({ header: JSON.stringify(h) }))).toMatchObject({ id: 7, error: expect.stringMatching(why) })
  })

  it('a header that claims a part over the cap is refused by the size, before any copy', () => {
    // The tail is 16 MiB but the header claims 16 MiB too: the cap refuses it, whatever the bytes.
    const tail = Buffer.alloc(16 * 1024 * 1024)
    const got = refused(frame({ header: JSON.stringify({ ...head, len: tail.length }), tail }))
    expect(got).toMatchObject({ id: 7, error: expect.stringMatching(/len must be/) })
  })

  it('never throws on random or cut frames', () => {
    const good = encodeWritePartFrame(head, crypto.randomBytes(300))
    for (let i = 0; i < 2000; i++) {
      const b = i % 2
        ? good.subarray(0, crypto.randomInt(0, good.length))
        : Buffer.concat([Buffer.from('WP01'), crypto.randomBytes(crypto.randomInt(0, 64))])
      expect(() => decodeWritePartFrame(b)).not.toThrow()
    }
    // Every cut of a good frame short of its end is refused, never taken as a shorter part.
    for (let n = 0; n < good.length; n += 7) expect('error' in decodeWritePartFrame(good.subarray(0, n))).toBe(true)
  })

  it('its part cap is the transfer core\'s: a raw part over it is refused there too', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpf-'))
    try {
      const core = createTransferCore({ fs, path, crypto, spawn: spawn as unknown as TransferCoreDeps['spawn'], env: {}, home: dir })
      const at = path.join(dir, 'f.bin')
      await expect(core.writePart({ path: at, offset: 0, data: Buffer.alloc(WRITE_PART_MAX_BYTES + 1) })).rejects.toMatchObject({ code: 'too_large' })
      await expect(core.writePart({ path: at, offset: 0, data: Buffer.alloc(WRITE_PART_MAX_BYTES), final: true })).resolves.toMatchObject({ staged: WRITE_PART_MAX_BYTES, done: true })
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
