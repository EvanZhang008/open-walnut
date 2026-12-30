/**
 * A host network daemon update sends only the blocks of the new walnut file that differ
 * from the file the host's service runs now (daemon-service-update.ts planHostDelta,
 * walnut-file-delta.ts), and the host builds the new file from both, in a real /bin/sh
 * (tests/helpers/net-update-lab.ts). The walnut file is large and most of its blocks are
 * usually the same as the installed build's, so sending the whole file on every update is
 * too slow for a host on a slow link.
 *
 * Proven here: a delta goes up and builds the exact new file; a base that changed after it
 * was hashed builds wrong and the whole file goes up at once instead; no base, or most
 * blocks changed, sends the whole file; a delta whose file prints another version fails
 * without sending the whole file; a delta cut mid-upload resumes on the next try.
 *
 * MACHINE SAFETY: files only under a temp dir and the /tmp/open-walnut-update.* dirs this
 * file records and removes; the only processes are /bin/sh, dd, gzip, the hash tool and the
 * fake daemon script.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createNetUpdateIo, type NetUpdateIoOptions } from '../../src/providers/daemon-net-update-io.js'
import { updateRemoteDaemonService } from '../../src/providers/daemon-service-update.js'
import { DELTA_BLOCK_BYTES } from '../../src/providers/walnut-file-delta.js'
import { LAB_STAGING, labDaemon, labHost, notArithmetic } from '../helpers/net-update-lab.js'

// This file's own version: chunk dirs are named by it, so another file's cases never share them.
const LAB_VERSION = 'walnut-daemon-de17a0000001'
/** This file's own piece store (daemon-update-pieces.ts): another file's cases never share it. */
const PIECE_STORE = `/tmp/open-walnut-update.r${crypto.createHash('sha256').update(`${LAB_VERSION}\0pieces`).digest('hex').slice(0, 24)}`
const left = () => [...made].filter((d) => fs.existsSync(d))

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-update-delta-')))
const made = new Set<string>()
const removeMade = () => {
  for (const dir of made) if (LAB_STAGING.test(dir)) fs.rmSync(dir, { recursive: true, force: true })
  made.clear()
}
afterEach(removeMade)
afterAll(() => { removeMade(); fs.rmSync(root, { recursive: true, force: true }) })

let work: string, state: string, home: string
beforeEach(() => {
  work = fs.mkdtempSync(path.join(root, 'case-'))
  state = path.join(work, 'state')
  home = path.join(work, 'home')
  fs.mkdirSync(state)
  fs.mkdirSync(home)
})

const fast = (): NetUpdateIoOptions => ({ pauseSeconds: 0.2, settleSeconds: 0, pollMs: 100, waitMs: 30_000, holdWaitMs: 0, latestMarker: path.join(work, 'latest'), pieceStore: PIECE_STORE })
const calls = () => (fs.existsSync(path.join(state, 'calls')) ? fs.readFileSync(path.join(state, 'calls'), 'utf8').trim().split('\n') : [])
/** The executable the update ran, copied out by the fake daemon as it ran (`$0`). */
const BUILT = () => path.join(state, 'built')

/**
 * The installed build and a new one of the same length: the new one's version line and the
 * pad at `changeAt` (a share of it) differ, so only those blocks change.
 */
function pair(o: { changeAt?: number[]; version?: string; oldPad?: string } = {}): { base: string; fresh: Buffer; gz: Buffer } {
  const pad = crypto.randomBytes(1_600_000).toString('base64')
  const onUpdate = [`cat "$0" > '${BUILT()}'`]
  const base = labDaemon({ work, state }, { file: 'installed-daemon', version: 'walnut-daemon-0ld000000000', padText: o.oldPad ?? pad, onUpdate })
  let next = pad
  for (const at of o.changeAt ?? [0.5]) {
    const i = Math.floor(next.length * at)
    next = next.slice(0, i) + 'Z'.repeat(1000) + next.slice(i + 1000)
  }
  const fresh = fs.readFileSync(labDaemon({ work, state }, { version: o.version ?? LAB_VERSION, padText: next, onUpdate }))
  return { base, fresh, gz: zlib.gzipSync(fresh) }
}

const host = (o: Parameters<typeof labHost>[1] = {}) => labHost({ work, home, made }, o)
const chunkWrites = (h: { writes: string[] }) => h.writes.filter((p) => /\/chunk_\d{4}$/.test(p))
/** A delta over the host network goes as content pieces into the one piece store (daemon-update-pieces.ts). */
const pieceWrites = (h: { writes: string[] }) => h.writes.filter((p) => /\/p_[0-9a-f]{64}$/.test(p))
const deltaLines = (h: { lines: string[] }) => h.lines.filter((l) => l.includes("W_D='"))

describe('a daemon update sent as the blocks that differ from the installed file', () => {
  it('sends only the changed blocks and builds the exact new file from the installed one', async () => {
    const { base, fresh, gz } = pair()
    const h = host()
    await updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(h, fast()), 'user')
    expect(calls()).toHaveLength(1)
    expect(fs.readFileSync(BUILT()).equals(fresh)).toBe(true)
    // The version line's block and the changed pad's block or two, out of about nine.
    const [line] = deltaLines(h)
    const changed = /W_D=' ([\d ]+) '/.exec(line)![1].split(' ').map(Number)
    expect(changed[0]).toBe(0)
    expect(changed.length).toBeLessThanOrEqual(3)
    expect(Math.ceil(fresh.length / DELTA_BLOCK_BYTES)).toBeGreaterThan(6)
    expect(chunkWrites(h)).toEqual([])
    expect(pieceWrites(h).length).toBeGreaterThan(0)
    expect(new Set(pieceWrites(h).map((p) => path.dirname(p)))).toEqual(new Set([PIECE_STORE]))
    // Applied: nothing of it stays on the host.
    expect(left()).toEqual([])
  }, 60_000)

  it('a daemon binary (not a walnut file) goes up as a delta the same way', async () => {
    const { base, fresh } = pair()
    const binary = path.join(work, 'new-daemon')
    fs.writeFileSync(binary, fresh, { mode: 0o755 })
    const h = host()
    await updateRemoteDaemonService({ binary, base }, LAB_VERSION, createNetUpdateIo(h, fast()), 'user')
    expect(deltaLines(h)).toHaveLength(1)
    expect(fs.readFileSync(BUILT()).equals(fresh)).toBe(true)
    expect(left()).toEqual([])
  }, 60_000)

  it('a base that changed after it was hashed builds wrong, the whole file goes up at once, and the next update sends it whole', async () => {
    // A byte of a block no delta sends (block 1: the version line is block 0, the pad's change the middle),
    // or the base cut short (its size no longer the hashed one).
    for (const change of ['byte', 'size'] as const) {
      const made0 = pair()
      // A base path of its own: a base that built wrong is remembered by its path and version.
      const base = `${made0.base}-${change}`
      fs.renameSync(made0.base, base)
      const { fresh, gz } = made0
      const h = host({
        beforeRun: (line) => {
          if (!line.includes("W_D='")) return
          const b = fs.readFileSync(base)
          if (change === 'byte') b[DELTA_BLOCK_BYTES + 10] ^= 0xff
          fs.writeFileSync(base, change === 'byte' ? b : b.subarray(0, b.length - 5))
        },
      })
      await updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(h, fast()), 'user')
      expect(deltaLines(h)).toHaveLength(1)
      expect(calls()).toHaveLength(1)
      expect(fs.readFileSync(BUILT()).equals(fresh)).toBe(true)
      // Both chunk dirs are gone: the delta's proved wrong, the whole file's was applied.
      expect(left()).toEqual([])
      // This base built wrong for this version: the next try does not plan a delta from it.
      const again = host()
      await updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(again, fast()), 'user')
      expect(again.lines.some((l) => l.includes('delta=hashed'))).toBe(false)
      expect(chunkWrites(again)).toHaveLength(Math.ceil(gz.length / 262_144))
      for (const f of ['calls', 'count']) fs.rmSync(path.join(state, f), { force: true })
      removeMade()
    }
  }, 120_000)

  it('no installed file, or most blocks changed, sends the whole file', async () => {
    for (const shape of ['nobase', 'most'] as const) {
      const { base, fresh, gz } = pair(shape === 'most' ? { oldPad: crypto.randomBytes(1_600_000).toString('base64') } : {})
      if (shape === 'nobase') fs.rmSync(base)
      const h = host()
      await updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(h, fast()), 'user')
      expect(deltaLines(h)).toEqual([])
      expect(chunkWrites(h)).toHaveLength(Math.ceil(gz.length / 262_144))
      expect(fs.readFileSync(BUILT()).equals(fresh)).toBe(true)
      fs.rmSync(path.join(state, 'calls'), { force: true })
      fs.rmSync(path.join(state, 'count'), { force: true })
      removeMade()
    }
  }, 90_000)

  it('a delta whose file prints another version fails, and the whole file is not sent after it', async () => {
    const { base, gz } = pair({ version: 'walnut-daemon-000000000000' })
    const h = host()
    await expect(updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(h, fast()), 'user'))
      .rejects.toThrow('The uploaded Walnut build differs; the installed service was not changed')
    expect(deltaLines(h)).toHaveLength(1)
    expect(chunkWrites(h)).toEqual([])
    expect(new Set(pieceWrites(h).map((p) => path.dirname(p)))).toEqual(new Set([PIECE_STORE]))
    expect(calls()).toEqual([])
  }, 60_000)

  it('a delta cut mid-upload sends only its missing pieces on the next try', async () => {
    const { base, fresh, gz } = pair({ changeAt: [0.2, 0.5, 0.8] })
    // One piece cannot get through: the first try fails, the pieces that went stay in the store.
    let broken = ''
    const first = host({ corrupt: (p) => /\/p_[0-9a-f]{64}$/.test(p) && (broken ||= p) === p })
    await expect(updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(first, fast()), 'user'))
      .rejects.toThrow('the installed service was not changed')
    const landed = new Set(pieceWrites(first).filter((p) => p !== broken))
    expect(landed.size).toBeGreaterThan(0)
    for (const p of landed) expect(fs.existsSync(p)).toBe(true)
    const second = host()
    await updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(second, fast()), 'user')
    expect(deltaLines(second)).toHaveLength(1)
    // Only what the first try did not land goes again.
    expect(pieceWrites(second).length).toBeGreaterThan(0)
    for (const p of pieceWrites(second)) expect(landed.has(p)).toBe(false)
    expect(pieceWrites(second)).toContain(broken)
    expect(fs.readFileSync(BUILT()).equals(fresh)).toBe(true)
    expect(left()).toEqual([])
  }, 90_000)

  it('the next build after a cut sends only the pieces the host does not hold from the last one', async () => {
    // The Mac restarts with a new build mid-upload (2026-12-10: each deploy sent the whole 36 MB delta
    // again). Two builds of one daemon version whose changed region is the same text with a short insert.
    const pad = crypto.randomBytes(1_600_000).toString('base64')
    const onUpdate = [`cat "$0" > '${BUILT()}'`]
    const base = labDaemon({ work, state }, { file: 'installed-daemon', version: 'walnut-daemon-0ld000000000', padText: pad, onUpdate })
    const region = (insert: string) => {
      const at = Math.floor(pad.length * 0.3), end = Math.floor(pad.length * 0.7)
      const changed = pad.slice(at, end).split('').reverse().join('')
      const mid = Math.floor(changed.length / 2)
      return pad.slice(0, at) + changed.slice(0, mid) + insert + changed.slice(mid, changed.length - insert.length) + pad.slice(end)
    }
    const buildA = zlib.gzipSync(fs.readFileSync(labDaemon({ work, state }, { file: 'build-a', version: LAB_VERSION, padText: region(''), onUpdate })))
    const freshB = fs.readFileSync(labDaemon({ work, state }, { file: 'build-b', version: LAB_VERSION, padText: region('inserted by the next commit'), onUpdate }))
    // Build A is cut by the restart after its pieces went up (the build line is never reached).
    const cut = host({ beforeRun: (line) => { if (line.includes("W_D='")) throw new Error('DaemonConnection not connected to devbox') } })
    await expect(updateRemoteDaemonService({ binary: null, gz: buildA, base }, LAB_VERSION, createNetUpdateIo(cut, fast()), 'user')).rejects.toThrow()
    const heldFromA = new Set(pieceWrites(cut))
    expect(heldFromA.size).toBeGreaterThan(8)
    // Build B: most of its pieces are A's.
    const next = host()
    await updateRemoteDaemonService({ binary: null, gz: zlib.gzipSync(freshB), base }, LAB_VERSION, createNetUpdateIo(next, fast()), 'user')
    expect(fs.readFileSync(BUILT()).equals(freshB)).toBe(true)
    const sentB = pieceWrites(next)
    expect(sentB.length).toBeGreaterThan(0)
    expect(sentB.length).toBeLessThan(heldFromA.size / 2)
    for (const p of sentB) expect(heldFromA.has(p)).toBe(false)
    // Applied: B's pieces are gone; only A's pieces B did not share stay (minutes old: another upload may need them).
    const stays = fs.existsSync(PIECE_STORE) ? fs.readdirSync(PIECE_STORE).map((f) => path.join(PIECE_STORE, f)) : []
    for (const p of stays) expect(heldFromA.has(p)).toBe(true)
    expect(stays.length).toBeLessThan(heldFromA.size)
  }, 90_000)

  it('the join prunes old pieces no list names, and never what another upload is sending', async () => {
    const { base, gz } = pair({ changeAt: [0.3, 0.6] })
    fs.mkdirSync(PIECE_STORE, { recursive: true, mode: 0o700 })
    made.add(PIECE_STORE)
    // An older build's piece the new one does not share, an hour old: pruned.
    const stale = path.join(PIECE_STORE, `p_${'a'.repeat(64)}`)
    fs.writeFileSync(stale, 'an older build')
    const hourAgo = new Date(Date.now() - 3_600_000)
    fs.utimesSync(stale, hourAgo, hourAgo)
    // Another upload's piece just sent, and its part still staging (old too): both kept.
    const fresh = path.join(PIECE_STORE, `p_${'b'.repeat(64)}`)
    fs.writeFileSync(fresh, 'another upload, just now')
    const staging = path.join(PIECE_STORE, `p_${'c'.repeat(64)}.walnut-part`)
    fs.writeFileSync(staging, 'half of a piece')
    fs.utimesSync(staging, hourAgo, hourAgo)
    const h = host()
    // Held after the build: the store stays.
    await updateRemoteDaemonService({ binary: null, gz, base }, LAB_VERSION, createNetUpdateIo(h, fast()), 'user', { onStaged: () => false })
    expect(fs.existsSync(stale)).toBe(false)
    const kept = fs.readdirSync(PIECE_STORE).map((f) => path.join(PIECE_STORE, f)).sort()
    expect(kept).toEqual([...new Set([...pieceWrites(h), fresh, staging])].sort())
  }, 60_000)

  it('a delta whose blocks are all the installed ones still builds (one empty piece)', async () => {
    const { base } = pair()
    const same = fs.readFileSync(base)
    const h = host()
    await updateRemoteDaemonService({ binary: null, gz: zlib.gzipSync(same), base }, 'walnut-daemon-0ld000000000', createNetUpdateIo(h, fast()), 'user')
    expect(deltaLines(h)).toHaveLength(1)
    expect(pieceWrites(h)).toHaveLength(1)
  }, 60_000)

  // 2026-11-19: `$((sha256sum f || shasum f) | awk ..)` passed on a Mac (bash) and failed on CI's dash.
  it('the lab host refuses a `$((` that dash reads as arithmetic, and lets real arithmetic run', () => {
    const cases: Array<[string, boolean]> = [
      ['n=$((n+1))', false], ['x=$(( (a + 1) * 2 ))', false], ['W_I=$((W_I + 1))', false],
      ['[ "$( (sha256sum f || shasum -a 256 f) | awk \'{print $1}\' )" = y ]', false],
      ['[ "$((sha256sum f || shasum -a 256 f) 2>/dev/null | awk \'{print $1}\')" = y ]', true],
    ]
    for (const [line, bad] of cases) expect(notArithmetic(line) >= 0, line).toBe(bad)
  })
})
