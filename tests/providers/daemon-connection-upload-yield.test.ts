/**
 * An SSH upload never starves the host's link (2026-12-09): its bytes leave only as its pace lets
 * them (src/providers/upload-yield.ts), on the one stream and on the chunks alike, and a host whose
 * single stream failed gets chunks from the start (src/providers/ssh-upload-route.ts).
 *
 * The real uploadFile, pipeSingleStream and pipeChunked, against the stand-in `ssh` of
 * tests/providers/fixtures/fake-ssh-upload.sh (each remote command runs here with `sh -c`; see
 * daemon-connection-upload-fake-ssh.test.ts). The pace is a gate the test holds: nothing is timed.
 *
 * MACHINE SAFETY: no real ssh, no network; everything lives in a temp dir.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { noteSingleStreamFailed, resetSingleStreamMemoryForTest, singleStreamFailure } from '../../src/providers/ssh-upload-route.js'
import type { UploadPacer } from '../../src/lib/upload-pacer.js'
import type { UploadYield } from '../../src/providers/upload-yield.js'
import { guardedPath } from '../setup/exec-guard.js'

const FAKE_SSH = path.resolve(__dirname, 'fixtures/fake-ssh-upload.sh')

let root = ''
let state = ''
let remote = ''
let savedPath: string | undefined
let savedState: string | undefined

const flag = (name: string, value = '') => fs.writeFileSync(path.join(state, name), value ? `${value}\n` : '')
const readLog = (): string[] => {
  try { return fs.readFileSync(path.join(state, 'log'), 'utf8').split('\n').filter(Boolean) } catch { return [] }
}
const clearLog = () => fs.rmSync(path.join(state, 'log'), { force: true })
const bytesOnHost = (): number => {
  let n = 0
  const dir = path.dirname(remote)
  if (!fs.existsSync(dir)) return 0
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isFile()) n += st.size
    else for (const c of fs.readdirSync(p)) n += fs.statSync(path.join(p, c)).size
  }
  return n
}

/** A pace the test holds: no byte goes until it opens (its rate is not known, so the one stream is chosen as before). */
function gate(): { flow: UploadYield; pacer: UploadPacer; open(): void; stopped: () => boolean } {
  let opened = false
  let stopped = false
  let queued = 0
  const waiters: Array<{ n: number; go: () => void; fail: (e: Error) => void }> = []
  const pacer: UploadPacer = {
    take(n) {
      if (opened) return Promise.resolve()
      queued += n
      return new Promise<void>((go, fail) => { waiters.push({ n, go, fail }) })
    },
    get queuedBytes() { return queued },
    get sentBytes() { return 0 },
    get lastSentAt() { return null },
    get limits() { return null },
    recentBytesPerSec: () => 0,
    setLimits: () => {},
    drop(reason) { for (const w of waiters.splice(0)) w.fail(new Error(reason)); queued = 0 },
  }
  const flow: UploadYield = { pacer, rate: null, forLink: () => ({ pacer, rate: null }), firstLook: Promise.resolve(), stop: () => { stopped = true; pacer.drop('the upload ended') } }
  const open = () => { opened = true; for (const w of waiters.splice(0)) { queued -= w.n; w.go() } }
  return { flow, pacer, open, stopped: () => stopped }
}

function connection(flow: () => UploadYield | null = () => null): DaemonConnection {
  const conn = new DaemonConnection('devbox', { hostname: 'devbox.example.test', user: 'me' })
  const priv = conn as unknown as Record<string, unknown>
  priv.chunkPacing = { backoffMs: [1, 1, 1, 1, 1], gapMs: 0, parallel: 3 }
  priv.uploadYieldFactory = flow
  return conn
}

beforeEach(() => {
  resetSingleStreamMemoryForTest()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-upload-yield-'))
  state = path.join(root, 'state')
  remote = path.join(root, 'host', 'incoming', 'walnut-1.gz')
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.mkdirSync(path.join(state, 'hide'), { recursive: true })
  fs.copyFileSync(FAKE_SSH, path.join(bin, 'ssh'))
  fs.chmodSync(path.join(bin, 'ssh'), 0o755)
  savedPath = process.env.PATH
  savedState = process.env.FAKE_SSH_STATE
  process.env.PATH = guardedPath([bin])
  process.env.FAKE_SSH_STATE = state
})

afterEach(() => {
  process.env.PATH = savedPath
  if (savedState === undefined) delete process.env.FAKE_SSH_STATE
  else process.env.FAKE_SSH_STATE = savedState
  fs.rmSync(root, { recursive: true, force: true })
})

describe('an SSH upload leaves the uplink to the host link', () => {
  const DATA = crypto.randomBytes(1_000_000)

  it('the one stream sends only what its pace lets through, and all of it once the pace opens', async () => {
    const g = gate()
    const up = connection(() => g.flow).uploadFile(remote, DATA)
    // The stream waits on its pace: the upload is held there, not handed to ssh at once.
    await vi.waitFor(() => expect(g.pacer.queuedBytes).toBeGreaterThan(0), { timeout: 20_000 })
    expect(bytesOnHost()).toBeLessThan(DATA.length)
    g.open()
    await expect(up).resolves.toEqual({ skipped: false })
    expect(fs.readFileSync(remote).equals(DATA)).toBe(true)
    expect(readLog()).toEqual(['exec ok', 'stream ok'])
    // The pace ends with the upload.
    expect(g.stopped()).toBe(true)
  }, 30_000)

  it('the chunks share the upload\'s one pace', async () => {
    // A host whose stream failed before: its upload goes as chunks, each waiting on the same pace.
    noteSingleStreamFailed('devbox', 'cut after 1000000 bytes')
    const g = gate()
    const up = connection(() => g.flow).uploadFile(remote, DATA)
    await vi.waitFor(() => expect(g.pacer.queuedBytes).toBeGreaterThan(0), { timeout: 20_000 })
    // No chunk got through while the pace held them.
    expect(readLog().filter((l) => /^chunk_\d+ ok$/.test(l))).toEqual([])
    g.open()
    await expect(up).resolves.toEqual({ skipped: false })
    expect(readLog().filter((l) => l.startsWith('stream'))).toEqual([])
    expect(fs.readFileSync(remote).equals(DATA)).toBe(true)
  }, 30_000)
})

describe('a host whose single stream failed gets chunks from the start', () => {
  const DATA = crypto.randomBytes(1_000_000)

  it('the next upload, on another connection to the same host, sends no single stream', async () => {
    flag('max-bytes', '300000')
    await expect(connection().uploadFile(remote, DATA)).resolves.toEqual({ skipped: false })
    expect(readLog()).toContain('stream cut')
    expect(await singleStreamFailure('devbox')).toMatchObject({ why: expect.stringContaining('cut') })

    clearLog()
    const other = crypto.randomBytes(900_000)
    await expect(connection().uploadFile(remote, other)).resolves.toEqual({ skipped: false })
    expect(readLog().filter((l) => l.startsWith('stream'))).toEqual([])
    expect(readLog().some((l) => /^chunk_\d+ ok$/.test(l))).toBe(true)
    expect(fs.readFileSync(remote).equals(other)).toBe(true)
  }, 30_000)

  it('another host still tries its single stream', async () => {
    flag('max-bytes', '300000')
    await connection().uploadFile(remote, DATA)
    fs.rmSync(path.join(state, 'max-bytes'))
    clearLog()
    const conn = new DaemonConnection('otherbox', { hostname: 'otherbox.example.test', user: 'me' })
    ;(conn as unknown as Record<string, unknown>).uploadYieldFactory = () => null
    await expect(conn.uploadFile(`${remote}.2`, DATA)).resolves.toEqual({ skipped: false })
    expect(readLog()).toEqual(['exec ok', 'stream ok'])
  }, 30_000)
})
