/**
 * Fold checkpoints (fold-checkpoint-core.ts): a checkpoint is only ever used
 * while it provably describes the stream file, so resuming from it equals a
 * fold from byte 0. Every way the file can stop matching must read as "no
 * checkpoint".
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createFoldCheckpoint, FOLD_CHECKPOINT_FORMAT } from '../../src/providers/fold-checkpoint-core.js'
import { foldLine, initialFoldState, type FoldState } from '../../src/providers/daemon-fold.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

let dir = ''
let jsonl = ''
const MIN = 1024

function line(obj: unknown): string { return JSON.stringify(obj) + '\n' }

/** Stream content well past MIN bytes: a turn with a CronCreate and a result. */
function content(turns: number): string {
  let out = ''
  for (let i = 0; i < turns; i++) {
    out += line({ type: 'user', message: { role: 'user', content: `question ${i}` } })
    for (let t = 0; t < 20; t++) out += line({ type: 'stream_event', event: { delta: { type: 'text_delta', text: `token ${t}` } } })
    out += line({ type: 'result', subtype: 'success', is_error: false, num_turns: i + 1 })
  }
  return out
}

function foldText(text: string, from = initialFoldState(0), base = 0): FoldState {
  let state = from
  let v = base
  for (const l of text.split('\n')) {
    if (!l) continue
    v += Buffer.byteLength(l) + 1
    state = foldLine(state, l, v)
  }
  return state
}

const task = (t: number) => ({
  tasks: { a: { status: 'running', v: 10, t } },
  resourceVersion: 10, updatedAt: t, derivedRunning: 1,
  recentTransitions: [{ taskId: 'a', status: 'completed', v: 9, t }],
})

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fold-ck-'))
  jsonl = path.join(dir, 'sid.jsonl')
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const make = (minBytes = MIN) => createFoldCheckpoint({ fs, createHash, pid: process.pid, minBytes })

describe('fold checkpoint', () => {
  it('round-trips, and resuming from it equals the fold from byte 0', () => {
    const first = content(20)
    fs.writeFileSync(jsonl, first)
    const ck = make()
    const fold = foldText(first)
    expect(fold.v).toBe(Buffer.byteLength(first))
    expect(ck.write(jsonl, fold, task(5))).toBe(true)

    const more = content(3)
    fs.appendFileSync(jsonl, more)
    const loaded = ck.load<FoldState, ReturnType<typeof task>>(jsonl)!
    expect(loaded.boundary).toBe(fold.v)
    expect(loaded.fold).toEqual(fold)
    expect(loaded.task).toEqual(task(5))
    const resumed = foldText(more, loaded.fold, loaded.boundary)
    expect(resumed).toEqual(foldText(first + more))
    // Written atomically: no temp file left beside it.
    expect(fs.readdirSync(dir).sort()).toEqual(['sid.jsonl', 'sid.jsonl.fold'])
  })

  it('skips small streams and an epoch that is not this file', () => {
    fs.writeFileSync(jsonl, content(20))
    const fold = foldText(fs.readFileSync(jsonl, 'utf8'))
    expect(make(fold.v + 1).write(jsonl, fold, null)).toBe(false)
    expect(make().write(jsonl, fold, null, 'not:this:file')).toBe(false)
    expect(fs.existsSync(jsonl + '.fold')).toBe(false)
  })

  it('keeps a checkpoint of the same file read on a remounted volume (a new st.dev after a reboot)', () => {
    fs.writeFileSync(jsonl, content(20))
    const fold = foldText(fs.readFileSync(jsonl, 'utf8'))
    const st = fs.statSync(jsonl)
    const otherDev = `${st.dev + 2}:${st.ino}:${Math.floor(st.birthtimeMs)}`
    // A disk that keeps no birth time (a temp directory in memory) names no file by its inode alone: compared whole, not kept.
    if (Math.floor(st.birthtimeMs) === 0) { expect(make().write(jsonl, fold, task(2), otherDev)).toBe(false); return }
    // The caller's epoch still carries the device number of the boot before.
    expect(make().write(jsonl, fold, task(2), otherDev)).toBe(true)
    // The checkpoint on disk was written before the reboot: another dev, same inode and birth.
    const written = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8'))
    fs.writeFileSync(jsonl + '.fold', JSON.stringify({ ...written, epoch: otherDev }))
    const loaded = make().load<FoldState, ReturnType<typeof task>>(jsonl)
    expect(loaded?.boundary).toBe(fold.v)
    expect(loaded?.task).toEqual(task(2))
  })

  it('refuses a fold that claims more bytes than the file holds', () => {
    fs.writeFileSync(jsonl, content(20))
    const fold = { ...foldText(fs.readFileSync(jsonl, 'utf8')) }
    fold.v += 100
    expect(make().write(jsonl, fold, null)).toBe(false)
  })

  describe('a checkpoint that no longer describes the file reads as none', () => {
    let ck: ReturnType<typeof make>
    let fold: FoldState
    beforeEach(() => {
      fs.writeFileSync(jsonl, content(20))
      ck = make()
      fold = foldText(fs.readFileSync(jsonl, 'utf8'))
      expect(ck.write(jsonl, fold, task(1))).toBe(true)
      expect(ck.load(jsonl)).not.toBeNull()
    })

    it('the file was recreated (new inode, same bytes)', () => {
      const bytes = fs.readFileSync(jsonl)
      // Keep the old inode allocated while the new file is made: ext4 hands a
      // freed inode number straight back, and a recreate inside the same
      // millisecond keeps the birth time too, so unlink + write was the SAME
      // epoch on a Linux runner now and then (CI 2026-10-02).
      fs.renameSync(jsonl, `${jsonl}.old`)
      fs.writeFileSync(jsonl, bytes)
      expect(fs.statSync(jsonl).ino).not.toBe(fs.statSync(`${jsonl}.old`).ino)
      expect(ck.load(jsonl)).toBeNull()
    })

    it('the file was truncated below the boundary', () => {
      fs.truncateSync(jsonl, fold.v - 10)
      expect(ck.load(jsonl)).toBeNull()
    })

    it('the bytes before the boundary changed in place', () => {
      const fd = fs.openSync(jsonl, 'r+')
      fs.writeSync(fd, 'X', fold.v - 5)
      fs.closeSync(fd)
      expect(ck.load(jsonl)).toBeNull()
    })

    it('the checkpoint is torn, foreign, or a different format', () => {
      const good = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8'))
      fs.writeFileSync(jsonl + '.fold', '{"v":1,"epo')
      expect(ck.load(jsonl)).toBeNull()
      fs.writeFileSync(jsonl + '.fold', JSON.stringify({ ...good, v: FOLD_CHECKPOINT_FORMAT - 1 }))
      expect(ck.load(jsonl)).toBeNull()
      fs.writeFileSync(jsonl + '.fold', JSON.stringify({ ...good, fold: { ...good.fold, v: good.boundary - 1 } }))
      expect(ck.load(jsonl)).toBeNull()
      fs.writeFileSync(jsonl + '.fold', JSON.stringify({ ...good, boundary: -1 }))
      expect(ck.load(jsonl)).toBeNull()
    })

    it('the stream file is gone', () => {
      fs.unlinkSync(jsonl)
      expect(ck.load(jsonl)).toBeNull()
    })

    it('discard removes it', () => {
      ck.discard(jsonl)
      expect(fs.existsSync(jsonl + '.fold')).toBe(false)
      expect(ck.load(jsonl)).toBeNull()
      ck.discard(jsonl) // absent: still fine
    })
  })

  // Incident 2026-10-26: a format change rejected every checkpoint and the new
  // daemon folded 8.8 GB before listening. The upgrade's new binary now writes
  // `.fold.next` while the old daemon serves; the old one only ever writes `.fold`.
  describe('the prepared checkpoint of an upgrade (.fold.next)', () => {
    const OLD_FORMAT = FOLD_CHECKPOINT_FORMAT - 1

    it('is written beside the canonical one and loads when the canonical one is another format', () => {
      const text = content(20)
      fs.writeFileSync(jsonl, text)
      const ck = make()
      const fold = foldText(text)
      expect(ck.write(jsonl, fold, task(2), null, { next: true })).toBe(true)
      expect(fs.readdirSync(dir).sort()).toEqual(['sid.jsonl', 'sid.jsonl.fold.next'])
      expect(ck.nextPathFor(jsonl)).toBe(jsonl + '.fold.next')
      // The old daemon's shutdown write: same name it always used, its own format.
      fs.writeFileSync(jsonl + '.fold', JSON.stringify({ v: OLD_FORMAT, epoch: 'x', boundary: fold.v, tail: 'y', fold, task: task(9) }))
      const loaded = ck.load<FoldState, ReturnType<typeof task>>(jsonl)!
      expect(loaded.boundary).toBe(fold.v)
      expect(loaded.task).toEqual(task(2))
    })

    it('of two valid checkpoints, the one that reaches further wins, whichever file holds it', () => {
      const first = content(20)
      const more = content(3)
      fs.writeFileSync(jsonl, first)
      const ck = make()
      const early = foldText(first)
      expect(ck.write(jsonl, early, task(1), null, { next: true })).toBe(true)
      fs.appendFileSync(jsonl, more)
      const late = foldText(first + more)
      expect(ck.write(jsonl, late, task(3))).toBe(true)
      expect(ck.load(jsonl)!.boundary).toBe(late.v)
      // And the other way round: the prepared one is the newer.
      expect(ck.write(jsonl, early, task(1))).toBe(true)
      expect(ck.write(jsonl, late, task(3), null, { next: true })).toBe(true)
      expect(ck.load(jsonl)!.boundary).toBe(late.v)
    })

    it('a prepared checkpoint that stopped matching the file reads as none, and the canonical one still counts', () => {
      const text = content(20)
      fs.writeFileSync(jsonl, text)
      const ck = make()
      const fold = foldText(text)
      expect(ck.write(jsonl, fold, task(4))).toBe(true)
      const next = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8'))
      fs.writeFileSync(jsonl + '.fold.next', JSON.stringify({ ...next, boundary: fold.v + 7, fold: { ...next.fold, v: fold.v + 7 } }))
      expect(ck.load(jsonl)!.boundary).toBe(fold.v)
      fs.unlinkSync(jsonl + '.fold')
      expect(ck.load(jsonl)).toBeNull()
    })

    it('discard removes both', () => {
      const text = content(20)
      fs.writeFileSync(jsonl, text)
      const ck = make()
      const fold = foldText(text)
      expect(ck.write(jsonl, fold, null)).toBe(true)
      expect(ck.write(jsonl, fold, null, null, { next: true })).toBe(true)
      ck.discard(jsonl)
      expect(fs.readdirSync(dir)).toEqual(['sid.jsonl'])
    })
  })

  it('a checkpoint within the first 4KB still hashes exactly the bytes before it', () => {
    const text = content(2)
    fs.writeFileSync(jsonl, text)
    const small = createFoldCheckpoint({ fs, createHash, pid: process.pid, minBytes: 1 })
    const fold = foldText(text)
    expect(fold.v).toBeLessThan(4096)
    expect(small.write(jsonl, fold, null)).toBe(true)
    expect(small.load(jsonl)?.boundary).toBe(fold.v)
  })

  it('restamps task state the way a rebuild at `now` would', () => {
    const ck = make()
    expect(ck.restampTaskState(task(5), 99)).toEqual({
      tasks: { a: { status: 'running', v: 10, t: 99 } },
      resourceVersion: 10, updatedAt: 99, derivedRunning: 1,
      recentTransitions: [{ taskId: 'a', status: 'completed', v: 9, t: 99 }],
    })
    const empty = { tasks: {}, resourceVersion: 0, updatedAt: 7, derivedRunning: 0, recentTransitions: [] }
    expect(ck.restampTaskState(empty, 99).updatedAt).toBe(0)
  })

  it('never throws on a write it cannot make', () => {
    fs.writeFileSync(jsonl, content(20))
    const fold = foldText(fs.readFileSync(jsonl, 'utf8'))
    const warnings: string[] = []
    const ck = createFoldCheckpoint({
      fs: { ...fs, renameSync: () => { throw new Error('EROFS') } } as typeof fs,
      createHash, pid: process.pid, minBytes: MIN, log: (_l, msg) => { warnings.push(msg) },
    })
    expect(ck.write(jsonl, fold, null)).toBe(false)
    expect(warnings).toEqual(['fold checkpoint write failed'])
    expect(fs.readdirSync(dir)).toEqual(['sid.jsonl'])

    // A stream retention already removed is quietly not checkpointed: every
    // shutdown forces a write for each session the daemon still remembers.
    fs.unlinkSync(jsonl)
    expect(ck.write(jsonl, fold, null)).toBe(false)
    expect(warnings).toEqual(['fold checkpoint write failed'])
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('the format names the fold logic that wrote the checkpoint (ratchet)', () => {
    // A checkpoint carries what the fold logic of ITS day computed for the
    // prefix. When foldLine / initialFoldState / applyTaskEvent change, a
    // resumed fold would keep the old logic's answer for every byte before the
    // boundary. So the logic's text is pinned to the format: when this fails,
    // decide whether the change alters any state a stream can produce. If it
    // does, bump FOLD_CHECKPOINT_FORMAT and the FORMAT inside the factory (old
    // checkpoints then stop loading); either way, update the pin.
    const root = path.resolve(__dirname, '../..')
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim()
    const body = (src: string, header: string) => {
      const start = src.indexOf(header)
      expect(start, header).toBeGreaterThan(-1)
      return strip(src.slice(start, src.indexOf('\n}', start) + 2))
    }
    const fold = read('src/providers/daemon-fold.ts')
    // The daemon's task-state logic, wherever the runtime keeps it (daemon-session-fold.ts now).
    const daemon = daemonRuntimeText()
    const logic = [
      body(fold, 'export function initialFoldState'),
      body(fold, 'export function foldLine'),
      body(fold, 'function bgInFlight'),
      // What foldLine reads from module scope: the end of a confirmed cron job.
      body(fold, 'function timeMsOf'),
      body(fold, 'export function lineTimeMs'),
      body(fold, 'export function cronJobFactsOf'),
      body(fold, 'export function cronJobUntil'),
      body(fold, 'export function cronJobMark'),
      body(fold, 'export function cronOneShotFireMs'),
      ...['CRON_JOB_LIFETIME_MS', 'CRON_FINAL_FIRE_GRACE_MS', 'CRON_ONE_SHOT_GRACE_MS', 'CRON_KNOWN_AGE_MIN_MS', 'CRON_AGE_UNKNOWN']
        .map((name) => strip(fold.match(new RegExp(`const ${name} = .*`))![0])),
      body(daemon, 'function applyTaskEvent'),
      body(daemon, 'function emptyTaskState'),
      body(daemon, 'function runningTaskCount'),
      strip(daemon.match(/const BG_TERMINAL_STATUSES = .*/)![0]),
      strip(daemon.match(/const BG_TRANSITION_CAP = .*/)![0]),
    ].join('\n')
    const logicHash = createHash('sha256').update(logic).digest('hex').slice(0, 16)
    // 2026-10-27: applyTaskEvent moves derivedRunning by the entry's own change
    // instead of a recount. Same state for every stream (pinned by
    // daemon-task-count-incremental.test.ts), so the format stays.
    // 2026-11-01, format 5: foldLine reads the walnut_fold_carry line a rotation
    // writes (the armed crons and wakeup). A daemon before it folds such a file
    // without them, so its checkpoint must not load under the new logic.
    // 2026-11-05, format 6: foldLine no longer starts a turn on the CLI's echo of a
    // local command (<local-command-stdout> and friends, bde530c6c). A checkpoint
    // folded before it may hold such a turn open, so it must not load.
    // 2026-11-05, format 7: foldLine opens the turn at the walnut_process line of a
    // start that carries its first line (walnutTurn), not at the CLI's init. A
    // checkpoint folded before it read such a booting start as idle.
    // 2026-11-19, format 8: foldLine and applyTaskEvent take the CLI's start of an ended
    // background call under its own id as the call running again (bg-task-resume.ts). A checkpoint
    // folded before it may hold such a subagent ended while it works.
    // 2026-11-21: foldLine takes an optional parseLine, the line's JSON as its tailer parsed it once
    // (session-tailer.ts parseOnce: JSON.parse of the same text, its throw kept). foldLine only reads
    // the parsed line, so every stream folds to the same state, and the format stays.
    // 2026-12-14: foldLine stores each confirmed cron job's end (cronIds values were all 1), from its
    // line's timestamp and the result's recurring and nextFireAt (for a one-shot with none, the fire its
    // create's cron expression names, kept on pendingCronCreates in place of 1), and reads a carry
    // line's cron_until. A checkpoint folded before it holds 1 for every job and pending create,
    // which the new logic reads as a job of unknown age and dates when the daemon first sees it
    // (settleCronAges): a format 8 checkpoint loads as it is, and the format stays, so an upgrade does
    // not fold every live stream from byte 0 again.
    // 2026-12-27: foldLine keeps untoldBg, the background tasks that ended after the model's turn with
    // no turn since. A format 8 checkpoint has none: it folds on from there and counts the ends still
    // to come, and an older daemon drops the field, so the format stays.
    // 2027-01-02: foldLine says of each result whether a Stop ended its turn (lastResult.aborted). A format 8
    // checkpoint says nothing of its last result: read as not known (follower-entry-core.ts sessions), and the
    // next result says it, so the format stays.
    expect({ format: FOLD_CHECKPOINT_FORMAT, logicHash }).toEqual({ format: 8, logicHash: 'c052662dd28a0642' })

    // The factory's own FORMAT is the one written.
    fs.writeFileSync(jsonl, content(20))
    expect(make().write(jsonl, foldText(fs.readFileSync(jsonl, 'utf8')), null)).toBe(true)
    expect(JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8')).v).toBe(FOLD_CHECKPOINT_FORMAT)
  })
})
