/**
 * A session's stream file rewritten under a live runner (a compaction or rotation, then a resume on
 * the smaller file): every position measured in the old file must go, or the host's told line sticks
 * past the new file's end and the next restart of the host's service reads whole turns again, which
 * the leader hears as duplicate tool calls (2026-12-01: a 281 MB stream compacted to 179 MB, the told
 * line stuck at 281M with the new file's epoch, 94 "appendToolUse DUPLICATE" lines in a minute).
 *
 *   - the runner's read positions past the new file's end drop (spawn, snapshot epoch reset), so the
 *     furthest line read moves on with the new file's lines
 *   - the fact log forgets a told line an attach proved past its file's end, the next facts place it
 *     again, and a reopen never folds the stale position back in
 *   - the attach detects that told line (same epoch, past the end) and nothing else
 *   - ratchet: every read position field of ClaudeCodeSession is dropped together, or named here as
 *     not a position of the old file
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { removeTempTree } from '../helpers/temp-home.js'

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { toldPastItsFile, judgedReplayFloor } from '../../src/providers/attach-evidence.js'
import { FactLog } from '../../src/core/session-channel/fact-log.js'
import { bus } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const text = (sid: string, t: string) => JSON.stringify({ type: 'assistant', session_id: sid, message: { id: `msg-${t}`, role: 'assistant', content: [{ type: 'text', text: t }], usage: { input_tokens: 1, output_tokens: 1 } } })

function running(taskId: string): ClaudeCodeSession {
  const session = new ClaudeCodeSession(taskId, 'test-project')
  const transport = {
    isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0,
    imageCache: new Map(), lastEventAt: 0, tailOffset: 0, writeMessage: async () => true,
    processInbound: (t: string) => t, renameForSession: () => {},
  }
  Object.assign(session as unknown as Record<string, unknown>, { _transport: transport, _active: true, _processStatus: 'running' })
  return session
}

const feed = (session: ClaudeCodeSession, sid: string, vs: number[]): void => {
  const s = session as unknown as { handleStreamLine(line: string, v: number): void }
  for (const v of vs) s.handleStreamLine(text(sid, `t${v}`), v)
}

beforeEach(async () => {
  bus.clear()
  await removeTempTree(WALNUT_HOME)
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
})
afterEach(async () => {
  bus.clear()
  await new Promise((r) => setImmediate(r))
  await removeTempTree(WALNUT_HOME).catch(() => {})
})

describe('the runner\'s read positions after its stream file was rewritten', () => {
  it('a resume on the smaller file drops the old file\'s furthest line, so the new lines move it again', () => {
    const sid = 'replaced-spawn'
    const session = running('task-replaced-spawn')
    feed(session, sid, [281_000_000, 281_753_414])
    expect(session.readOffset).toBe(281_753_414)
    // The spawn path's guard (claude-code-session.ts, after the daemon's start answered with the file's size).
    ;(session as unknown as { _forgetStreamPositionsPast(size: number, why: string): void })._forgetStreamPositionsPast(179_436_688, 'spawn')
    feed(session, sid, [179_500_000, 180_000_000])
    expect(session.readOffset, 'a line of the new file is the furthest line read').toBe(180_000_000)
  })

  it('a line the new process wrote before its start answered is the new file\'s, and stays', () => {
    const sid = 'race-spawn'
    const session = running('task-race-spawn')
    feed(session, sid, [1000])
    const s = session as unknown as { _streamPositions(): unknown; _forgetStreamPositionsPast(size: number, why: string, since?: unknown): void }
    const before = s._streamPositions()
    feed(session, sid, [1500])
    // The start saw a file of 1200 bytes; the line at 1500 came after it, from the new process.
    s._forgetStreamPositionsPast(1200, 'spawn', before)
    expect(session.readOffset).toBe(1500)
  })

  it('a withheld result\'s start of the old file stops the stamp while its outcome is still held', () => {
    const session = running('task-held-old')
    Object.assign(session as unknown as Record<string, unknown>, { _readOffset: 300_000, _heldFrom: 290_000, _deferredOutcome: { isError: false } })
    expect(session.readOffset).toBe(290_000)
    ;(session as unknown as { _forgetStreamPositionsPast(size: number, why: string): void })._forgetStreamPositionsPast(100_000, 'snapshot-epoch')
    expect(session.readOffset, 'no line is stamped, so the told line stays below the held result').toBe(-1)
  })

  it('a resume on the same file keeps the furthest line read', () => {
    const sid = 'same-file'
    const session = running('task-same-file')
    feed(session, sid, [1000, 2000])
    ;(session as unknown as { _forgetStreamPositionsPast(size: number, why: string): void })._forgetStreamPositionsPast(2000, 'spawn')
    expect(session.readOffset).toBe(2000)
  })

  it('a snapshot\'s epoch reset drops a read position past where the new file ends, and keeps one inside it', () => {
    const sid = 'replaced-snapshot'
    const old = running('task-replaced-snapshot')
    feed(old, sid, [500_000])
    old.resetConsumedOffsetFromSnapshot(0, 100_000)
    feed(old, sid, [100_100])
    expect(old.readOffset).toBe(100_100)

    const fresh = running('task-snapshot-inside')
    feed(fresh, `${sid}-2`, [50_000])
    fresh.resetConsumedOffsetFromSnapshot(0, 100_000)
    expect(fresh.readOffset, 'a line the new file holds stays').toBe(50_000)
  })
})

describe('the fact log forgets a told line past its file\'s end', () => {
  let dir = ''
  beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fact-log-forget-')) })
  afterEach(async () => { await endKeptWork(); await fsp.rm(dir, { recursive: true, force: true }) })
  const open = () => FactLog.open({ dir, walnutId: 'w1', flushMs: 1 })

  it('the next facts place it again, and a reopen never folds the stale records back in', async () => {
    let log = await open()
    const epoch = 'new-epoch'
    // The stale stamp: the old file's end with the new file's epoch.
    log.append('s1', 'session:tool-use', { toolUseId: 't1' }, { line: { epoch, v: 281_753_414 } })
    await log.flush()
    expect(log.toldLine('s1')).toEqual({ epoch, v: 281_753_414 })
    log.append('s1', 'session:tool-use', { toolUseId: 't2' }, { line: { epoch, v: 180_000_000 } })
    await log.flush()
    expect(log.toldLine('s1')?.v, 'the furthest line of an epoch never goes back by itself').toBe(281_753_414)

    await log.forgetLines('s1')
    expect(log.toldLine('s1')).toBeUndefined()
    expect(log.saidLine('s1')).toBeUndefined()
    log.append('s1', 'session:tool-use', { toolUseId: 't3' }, { line: { epoch, v: 181_000_000 } })
    await log.flush()
    expect(log.toldLine('s1')).toEqual({ epoch, v: 181_000_000 })
    await log.close()

    // The stale records are still in the file (the leader has not confirmed them): a reopen skips them.
    log = await open()
    expect(log.toldLine('s1')).toEqual({ epoch, v: 181_000_000 })
    expect(log.saidLine('s1')).toEqual({ epoch, v: 181_000_000 })
    await log.close()
  })

  it('another session\'s lines stay, and a state an older build wrote (no cut) still opens', async () => {
    let log = await open()
    log.append('s1', 'session:tool-use', {}, { line: { epoch: 'e', v: 10 } })
    log.append('s2', 'session:tool-use', {}, { line: { epoch: 'e', v: 20 } })
    await log.flush()
    await log.forgetLines('s1')
    expect(log.toldLine('s2')).toEqual({ epoch: 'e', v: 20 })
    await log.close()
    const stateFile = fs.readdirSync(dir).find((f) => f.endsWith('.state.json'))!
    const raw = JSON.parse(fs.readFileSync(path.join(dir, stateFile), 'utf8'))
    delete raw.cut
    fs.writeFileSync(path.join(dir, stateFile), JSON.stringify(raw))
    log = await open()
    expect(log.toldLine('s2')).toEqual({ epoch: 'e', v: 20 })
    await log.close()
  })

  it('a cut whose records are gone (confirmed and compacted, or a lost file) is dropped at open', async () => {
    let log = await open()
    log.append('s1', 'session:tool-use', {}, { line: { epoch: 'e', v: 10 } })
    await log.flush()
    await log.forgetLines('s1')
    await log.close()
    // The records file lost while its state stayed: the seqs taken again are new facts.
    fs.writeFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.ndjson'))!), '')
    log = await open()
    const stateFile = fs.readdirSync(dir).find((f) => f.endsWith('.state.json'))!
    expect(JSON.parse(fs.readFileSync(path.join(dir, stateFile), 'utf8')).cut).toBeUndefined()
    log.append('s1', 'session:tool-use', {}, { line: { epoch: 'e', v: 30 } })
    await log.flush()
    expect(log.toldLine('s1')).toEqual({ epoch: 'e', v: 30 })
    await log.close()
  })
})

describe('the attach detects a told line past its own file\'s end', () => {
  const evidence = (fileSize: number, streamEpoch?: string) => ({
    fileSize, ...(streamEpoch ? { streamEpoch } : {}), fold: { turnEnded: true, lastResult: { endOffset: fileSize - 10 } },
  }) as unknown as Parameters<typeof toldPastItsFile>[1]

  it('same epoch and past the end: stale; inside the file, another epoch or no epoch: not', () => {
    expect(toldPastItsFile({ epoch: 'e', v: 281_753_414 }, evidence(186_682_707, 'e'))).toBe(true)
    expect(toldPastItsFile({ epoch: 'e', v: 186_000_000 }, evidence(186_682_707, 'e'))).toBe(false)
    expect(toldPastItsFile({ epoch: 'old', v: 281_753_414 }, evidence(186_682_707, 'e')), 'another file\'s line is judged by its epoch already').toBe(false)
    expect(toldPastItsFile({ v: 281_753_414 }, evidence(186_682_707, 'e'))).toBe(false)
    expect(toldPastItsFile(undefined, evidence(186_682_707, 'e'))).toBe(false)
    expect(toldPastItsFile({ epoch: 'e', v: 300 }, 'tail-window-exhausted' as Parameters<typeof toldPastItsFile>[1], { fileSize: 200, streamEpoch: 'e' })).toBe(true)
  })

  it('once forgotten, the floor is the judged turn end, as with no told line', () => {
    const ev = evidence(186_682_707, 'e')
    expect(judgedReplayFloor(true, 182_753_238, ev, undefined)).toEqual({ floor: 182_753_238, from: 'judged', atTurnEnd: true })
  })
})

describe('ratchet: the runner\'s read positions drop together', () => {
  // Every ClaudeCodeSession field named like a stream position. A new one either joins
  // _forgetStreamPositionsPast or is named here with why the old file's value cannot outlive it.
  const NOT_A_READ_POSITION: Record<string, string> = {
    _consumedOffset: 'the consumed watermark: the spawn guard and resetConsumedOffsetFromSnapshot reset it',
    _currentEventV: 'the line being handled: set for each line, never kept past it',
    _turnStartOffset: 'set from the new file\'s size at every spawn',
    _foregroundEvidenceV: 'a snapshot position: setForegroundFromSnapshot resets it on an epoch change',
    _queuedFramesFrom: 'a frame count of the queue, not a stream position',
    _switchedFrom: 'a mode switch, not a stream position',
  }
  const src = fs.readFileSync(path.join(__dirname, '../../src/providers/claude-code-session.ts'), 'utf8')
  const fields = [...src.matchAll(/^\s+private (?:readonly )?(_\w*(?:Offset|Start|From|V|Window))\s*[:=]/gm)].map((m) => m[1])
    .filter((f) => !/Context|Compact|Unclamped|RawContext/.test(f))
  const body = src.slice(src.indexOf('private _forgetStreamPositionsPast('), src.indexOf('private _forgetStreamPositionsPast(') + 1500)

  it('finds the fields it guards', () => {
    expect(fields).toEqual(expect.arrayContaining(['_readOffset', '_lineStart', '_heldFrom', '_saidWindow']))
  })

  it.each(fields)('%s is dropped with the old file, or named as no read position', (f) => {
    if (NOT_A_READ_POSITION[f]) return
    expect(body, `${f} is a read position: drop it in _forgetStreamPositionsPast, or name it in NOT_A_READ_POSITION`).toContain(`this.${f}`)
  })

  it('every place the stream file is found replaced calls it', () => {
    const spawnGuard = src.indexOf("'spawn: consumedOffset exceeds stream file size")
    expect(src.slice(spawnGuard, spawnGuard + 800)).toContain("this._forgetStreamPositionsPast(result.fileSize, 'spawn', positionsBeforeSpawn)")
    const snap = src.indexOf('resetConsumedOffsetFromSnapshot(v: number')
    expect(src.slice(snap, snap + 600)).toContain("this._forgetStreamPositionsPast(fileEnd, 'snapshot-epoch')")
    const attach = src.indexOf('toldPastItsFile(told, streamEvidence, file, healed)')
    expect(attach, 'the attach checks the told line before it picks its floor').toBeGreaterThan(0)
    expect(src.slice(attach, attach + 700)).toContain('forgetToldLines(record.claudeSessionId)')
    // The floor's pick, however its binding is declared (a rename of the call still fails here).
    const floor = src.search(/\b(?:const|let) replay = judgedReplayFloor\(/)
    expect(floor, 'the attach picks its floor with judgedReplayFloor').toBeGreaterThan(0)
    expect(attach).toBeLessThan(floor)
  })
})
