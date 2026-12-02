/**
 * fs.writePart as ONE binary frame ('fs-write-part-raw-v1', src/providers/write-part-frame.ts) on
 * the daemon (daemon-standalone.ts under bun) booted for real: the door hands the frame to the
 * runtime as bytes, the part goes through the same gates and transfer core as a text frame, the
 * reply is the usual JSON by id, and the text frame is unchanged. A frame that does not read is
 * answered, and the daemon goes on. No part's bytes reach a log line or a reply, whether the
 * write succeeds or fails (the daemon logs at debug here, so every receive line is written too).
 *
 * MACHINE SAFETY: HOME, the daemon dir and the streams dir are temp paths, nothing here makes a
 * network call, and the daemon is SIGKILLed after each case.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { guardedPath } from '../setup/exec-guard.js'
import { bunRuntime } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { encodeWritePartFrame, WRITE_PART_RAW_CAPABILITY } from '../../src/providers/write-part-frame.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-write-part-raw-')))
afterAll(() => { if (root.includes('walnut-write-part-raw-')) fs.rmSync(root, { recursive: true, force: true }) })
const BUN = bunRuntime()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const MB = 1024 * 1024
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const walnutIdOf = (home: string) => `w${crypto.createHash('sha1').update(home).digest('hex').slice(0, 12)}`

let proc: ChildProcess | null = null
const sockets: WebSocket[] = []
let rpcId = 1
afterEach(async () => {
  for (const s of sockets.splice(0)) { try { s.terminate() } catch { /* closed */ } }
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise<void>((r) => { const t = setTimeout(r, 10_000); proc!.once('exit', () => { clearTimeout(t); r() }) })
    proc.kill('SIGKILL')
    await exited
  }
  proc = null
})

interface Booted { home: string; daemonDir: string; port: number }

async function boot(name: string): Promise<Booted> {
  const dir = path.join(root, name)
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  const daemonDir = path.join(dir, 'daemon')
  const env: Record<string, string | undefined> = {
    ...process.env, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, WALNUT_HOME_OVERRIDE: home,
    WALNUT_DAEMON_DIR: daemonDir, WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(dir, 'no-legacy'), WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_TASK_DIR_ROOT: path.join(dir, 'state', 'tasks'),
    // Every line, the per-command receive line included: none may carry a part's bytes.
    WALNUT_DAEMON_DEBUG: '1',
  }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'WALNUT_SESSION_ID']) delete env[k]
  proc = spawn(BUN, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc!.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    onDaemonEarlyExit(proc!, { daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })
  return { home, daemonDir, port }
}

async function open(port: number): Promise<WebSocket> {
  const s = await new Promise<WebSocket>((resolve, reject) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 64 * MB })
    w.on('open', () => resolve(w))
    w.on('error', reject)
  })
  sockets.push(s)
  return s
}

/** The reply to `id` on `ws`, and its raw text (to read what it carries). */
function replyTo(ws: WebSocket, id: number | null, timeoutMs = 30_000): Promise<{ msg: Record<string, unknown>; text: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', on); reject(new Error(`no reply to ${id}`)) }, timeoutMs)
    const on = (data: Buffer, isBinary: boolean) => {
      expect(isBinary, 'every reply is a text frame').toBe(false)
      const text = data.toString()
      let msg: Record<string, unknown>
      try { msg = JSON.parse(text) } catch { return }
      if (msg.id === id) { clearTimeout(timer); ws.off('message', on); resolve({ msg, text }) }
    }
    ws.on('message', on)
  })
}

async function rpc(ws: WebSocket, cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = rpcId++
  const r = replyTo(ws, id)
  ws.send(JSON.stringify({ id, ...cmd }))
  return (await r).msg
}

/** One part as a binary frame; its reply and the reply's text. */
async function binaryPart(ws: WebSocket, head: Record<string, unknown>, data: Buffer): Promise<{ msg: Record<string, unknown>; text: string }> {
  const id = rpcId++
  const r = replyTo(ws, id)
  ws.send(encodeWritePartFrame({ id, cmd: 'fs.writePart', ...head }, data))
  return r
}

/** A raw binary frame of the caller's making, answered to `id` (null: no id could be read). */
async function rawFrame(ws: WebSocket, bytes: Buffer, id: number | null): Promise<Record<string, unknown>> {
  const r = replyTo(ws, id)
  ws.send(bytes)
  return (await r).msg
}

/** Every file the daemon wrote under its dir (its logs), as text. */
function daemonText(b: Booted): string {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) out.push(fs.readFileSync(p).toString('latin1'))
    }
  }
  if (fs.existsSync(b.daemonDir)) walk(b.daemonDir)
  return out.join('\n')
}

describe.skipIf(!BUN)('fs.writePart as a binary frame on the real daemon', () => {
  it('advertises it; a binary part lands; a file takes text and binary parts alike; retry and gap answer as text parts do', async () => {
    const b = await boot('basic')
    const ws = await open(b.port)
    const hello = await rpc(ws, { cmd: 'hello' })
    expect(hello.capabilities as string[]).toContain(WRITE_PART_RAW_CAPABILITY)

    const one = crypto.randomBytes(MB)
    const target1 = path.join(b.home, 'chunks', 'ab', 'one')
    const r1 = await binaryPart(ws, { path: target1, offset: 0, final: true, size: one.length, sha256: sha(one) }, one)
    expect(r1.msg).toEqual({ ok: true, staged: MB, done: true, sha256: sha(one), id: r1.msg.id })
    expect(fs.readFileSync(target1).equals(one)).toBe(true)

    // Part 0 as base64 text, part 1 binary, part 2 text again: one file.
    const body = crypto.randomBytes(2 * MB + 333)
    const parts = [body.subarray(0, MB), body.subarray(MB, 2 * MB), body.subarray(2 * MB)]
    const target2 = path.join(b.home, 'mixed.bin')
    expect(await rpc(ws, { cmd: 'fs.writePart', path: target2, offset: 0, data: parts[0].toString('base64') })).toMatchObject({ ok: true, staged: MB })
    expect((await binaryPart(ws, { path: target2, offset: MB }, parts[1])).msg).toMatchObject({ ok: true, staged: 2 * MB })
    // The same binary part again (a lost reply): acknowledged, nothing written.
    const mtime = fs.statSync(target2 + '.walnut-part').mtimeMs
    expect((await binaryPart(ws, { path: target2, offset: MB }, parts[1])).msg).toMatchObject({ ok: true, staged: 2 * MB })
    expect(fs.statSync(target2 + '.walnut-part').mtimeMs).toBe(mtime)
    // Past the end: gap, with have.
    expect((await binaryPart(ws, { path: target2, offset: 2 * MB + 10 }, parts[2])).msg)
      .toMatchObject({ ok: false, code: 'gap', have: 2 * MB, error: expect.stringMatching(/^fs\.writePart failed: /) })
    expect(await rpc(ws, { cmd: 'fs.writePart', path: target2, offset: 2 * MB, data: parts[2].toString('base64'), final: true, size: body.length, sha256: sha(body) }))
      .toMatchObject({ ok: true, done: true, sha256: sha(body) })
    expect(fs.readFileSync(target2).equals(body)).toBe(true)

    // Eight parts in flight at once on one socket, each its own file: all land.
    const many = Array.from({ length: 8 }, () => crypto.randomBytes(MB))
    const replies = await Promise.all(many.map((d, i) => binaryPart(ws, { path: path.join(b.home, 'many', String(i)), offset: 0, final: true, size: d.length, sha256: sha(d) }, d)))
    for (const [i, r] of replies.entries()) {
      expect(r.msg).toMatchObject({ ok: true, done: true })
      expect(fs.readFileSync(path.join(b.home, 'many', String(i))).equals(many[i])).toBe(true)
    }
  }, 120_000)

  it('a frame that does not read is answered (by its id when it has one), never thrown, and the daemon goes on', async () => {
    const b = await boot('bad')
    const ws = await open(b.port)
    const prefix = (hlen: number) => { const p = Buffer.alloc(8); p.write('WP01', 0, 'latin1'); p.writeUInt32BE(hlen, 4); return p }
    const json = (h: Record<string, unknown>) => Buffer.from(JSON.stringify(h))
    const cases: Array<[Buffer, number | null, RegExp]> = [
      [Buffer.concat([prefix(9), Buffer.from('{"id":1,'), Buffer.from('xx')]), null, /not valid JSON/],
      [Buffer.concat([prefix(0x7fffffff), Buffer.from('{}')]), null, /out of range/],
      [Buffer.from('WP01\u0000'), null, /truncated before its header length/],
      [(() => { const h = json({ id: 9001, cmd: 'fs.writePart', path: path.join(b.home, 'x'), offset: 0, len: 10 }); return Buffer.concat([prefix(h.length), h, Buffer.from('12345')]) })(), 9001, /truncated: 5 of 10/],
      [(() => { const h = json({ id: 9002, cmd: 'fs.write', path: path.join(b.home, 'x'), len: 1 }); return Buffer.concat([prefix(h.length), h, Buffer.from('1')]) })(), 9002, /fs\.writePart only/],
      [(() => { const h = json({ id: 9003, cmd: 'fs.writePart', path: path.join(b.home, 'x'), offset: 0, len: 5 * MB }); return Buffer.concat([prefix(h.length), h, Buffer.alloc(5 * MB)]) })(), 9003, /len must be an integer from 0 to 4194304/],
    ]
    for (const [bytes, id, why] of cases) {
      const msg = await rawFrame(ws, bytes, id)
      expect(msg).toMatchObject({ ok: false, code: 'bad_request', error: expect.stringMatching(why) })
      expect(JSON.stringify(msg).length).toBeLessThan(600)
    }
    // Nothing was written, and the same socket still serves text and binary parts.
    expect(fs.existsSync(path.join(b.home, 'x'))).toBe(false)
    expect(fs.existsSync(path.join(b.home, 'x.walnut-part'))).toBe(false)
    expect((await rpc(ws, { cmd: 'ping' })).ok).toBe(true)
    const d = Buffer.from('still here')
    expect((await binaryPart(ws, { path: path.join(b.home, 'y'), offset: 0, final: true, size: d.length, sha256: sha(d) }, d)).msg).toMatchObject({ ok: true, done: true })
    // A binary frame that is not a write-part frame is read as text, as before (here: not JSON).
    expect(await rawFrame(ws, Buffer.from('not json'), null)).toMatchObject({ ok: false, error: 'invalid JSON' })
  }, 60_000)

  it('the socket gates hold for a binary part: a lane takes no fs.writePart', async () => {
    const b = await boot('gates')
    const leader = await open(b.port)
    expect((await rpc(leader, { cmd: 'leader.configure', home: b.home, walnutId: walnutIdOf(b.home), backup: false })).ok).toBe(true)
    const lane = await open(b.port)
    expect((await rpc(lane, { cmd: 'stream.lane', home: b.home, walnutId: walnutIdOf(b.home) })).ok).toBe(true)
    const d = Buffer.from('from a lane')
    const r = await binaryPart(lane, { path: path.join(b.home, 'lane'), offset: 0, final: true, size: d.length }, d)
    expect(r.msg).toMatchObject({ ok: false })
    expect(fs.existsSync(path.join(b.home, 'lane'))).toBe(false)
    expect(fs.existsSync(path.join(b.home, 'lane.walnut-part'))).toBe(false)
  }, 60_000)

  it('no part\'s bytes reach a log line or a reply, whether the write succeeds or fails', async () => {
    const b = await boot('nolog')
    const ws = await open(b.port)
    // A part whose bytes are easy to find, as they are, as base64, or as a JSON-serialized Buffer.
    const NEEDLE = 'PARTBYTES-0123456789-'
    const part = Buffer.from(NEEDLE.repeat(Math.ceil(MB / NEEDLE.length)).slice(0, MB))
    const marks = [NEEDLE, part.subarray(0, 300).toString('base64').slice(0, 40), Buffer.from(NEEDLE).toString('hex'), '"type":"Buffer"', '80,65,82,84']
    const blocker = path.join(b.home, 'a-file')
    fs.writeFileSync(blocker, 'x')
    const answers = [
      // Succeeds.
      await binaryPart(ws, { path: path.join(b.home, 'ok.bin'), offset: 0, final: true, size: part.length, sha256: sha(part) }, part),
      // Its write throws there: a parent that is a file (ENOTDIR from the transfer core).
      await binaryPart(ws, { path: path.join(blocker, 'under', 'f.bin'), offset: 0, final: true, size: part.length }, part),
      // Refused inside writePart (a bad offset), and refused by its checksum.
      await binaryPart(ws, { path: path.join(b.home, 'bad.bin'), offset: -1 }, part),
      await binaryPart(ws, { path: path.join(b.home, 'sum.bin'), offset: 0, final: true, size: part.length, sha256: 'f'.repeat(64) }, part),
    ]
    expect(answers[0].msg).toMatchObject({ ok: true, done: true })
    expect(answers[1].msg).toMatchObject({ ok: false, error: expect.stringMatching(/^fs\.writePart failed: /) })
    expect(answers[2].msg).toMatchObject({ ok: false, code: 'bad_request' })
    expect(answers[3].msg).toMatchObject({ ok: false, code: 'checksum_mismatch' })
    for (const a of answers) {
      expect(a.text.length, a.text.slice(0, 300)).toBeLessThan(1_000)
      expect('data' in a.msg).toBe(false)
      for (const m of marks) expect(a.text.includes(m), `reply carries ${m}`).toBe(false)
    }
    // The daemon's own files: its log has the receive lines and the errors, and none of the bytes.
    // The last failure's error line is written by now or soon: wait on it, not on a clock.
    await vi.waitFor(() => expect(daemonText(b)).toMatch(/checksum_mismatch|sha256 of the staged file/), { timeout: 10_000, interval: 100 })
    const logs = daemonText(b)
    expect(logs).toMatch(/cmd_recv/)
    expect(logs).toMatch(/fs\.writePart/)
    for (const m of marks) expect(logs.includes(m), `a daemon file carries ${m}`).toBe(false)
    expect(logs.length).toBeLessThan(256 * 1024)
  }, 60_000)
})
