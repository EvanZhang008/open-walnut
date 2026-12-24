/**
 * The two readers of the stall flight recorder's records: `scripts/walnut-logs.sh
 * stalls` (one line per record) and `scripts/stall-profile-summary.mjs` (a kept
 * profile with its stalls). Both are what a person reads when the server froze,
 * so the hold fields the recorder writes must come out under the names the docs
 * use, and a record from before those fields must still read.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { stallRecordMessageOf } from '../../src/core/stall-cause.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

const NEW_HOLD = {
  windowMs: 10_002, mainCpuMs: 1_500, holdCpuMs: 1_480, afterHoldCpuMs: 20, loopIdleMs: 30, holdFromMs: -999, holdToMs: 9_002,
  afterWaitMs: 20_001, afterHoldPauseMs: 3_000, baseCpuShare: 0.05, baseTurnMs: 5, mainSysMs: 3, mainCpuSource: 'thread',
  procCpuMs: 1_502, majorFaults: 0, minorFaults: 10, invCtxSwitches: 4_000, volCtxSwitches: 0, gcMs: 0, gcCount: 0,
  gcMaxMs: 0, gcMajor: 0, gcMajorMs: 0, rssMb: 300, heapUsedMb: 100, heapTotalMb: 150, externalMb: 5, arrayBuffersMb: 1,
  load1: 140, cores: 14, freeMemMb: 900, verdict: 'starved',
}
/** A record from before the span fields (no holdCpuMs, pauses, base rate). */
const OLD_HOLD = {
  windowMs: 4_000, mainCpuMs: 3_800, mainSysMs: 3, mainCpuSource: 'thread', procCpuMs: 3_802, majorFaults: 0, minorFaults: 10,
  invCtxSwitches: 40, volCtxSwitches: 0, gcMs: 0, gcCount: 0, gcMaxMs: 0, gcMajor: 0, rssMb: 300, heapUsedMb: 100,
  heapTotalMb: 150, externalMb: 5, arrayBuffersMb: 1, load1: 10, cores: 14, freeMemMb: 900, verdict: 'cpu',
}
const PROFILE_HOLD = { samples: 40, coverage: 0.97, codeShare: 1, idleShare: 0, gcShare: 0, top: [{ frame: 'marinaBlock /x/marina.ts:10', share: 0.9 }] }
const PROFILE_AFTER = { samples: 12, coverage: 0.8, codeShare: 0.75, idleShare: 0.25, gcShare: 0, top: [{ frame: 'acmeAfter /x/acme.ts:20', share: 0.7 }] }

/** A short hold's record (stall-recorder-short.ts): the gap between two runs of the checkpoint timer, and its slice. */
const SHORT_HOLD = {
  holdId: '4242-7', gapMs: 412, holdMinMs: 312, threadCpuMs: 380, sampledMs: 320, holdStart: '2026-10-09T01:02:00.000Z', suspectSection: null,
  profileHold: { samples: 16, coverage: 0.96, codeShare: 1, idleShare: 0, gcShare: 0, top: [{ frame: 'marinaBlock /x/marina.ts:10', share: 1 }] },
  stacks: [{ share: 1, frames: ['marinaBlock /x/marina.ts:10', 'acmeCaller /x/acme.ts:3'] }], profile: null,
}

let dir: string
const profilePath = (name: string): string => path.join(dir, 'stall-profiles', `stall-${name}.cpuprofile`)
const slicePath = (): string => path.join(dir, 'stall-profiles', 'slice-20261009T010200Z-412ms-4242-7.cpuprofile')

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-readers-'))
  fs.mkdirSync(path.join(dir, 'stall-profiles'))
  // A starved hold's record is written under the machine's name (stall-recorder.ts emitRecord): the readers show both.
  const record = (min: string, lateByMs: number, hold: { verdict: string }, extra: object, name: string) => JSON.stringify({
    time: `2026-10-09T01:${min}:00.000Z`, level: 'warn', subsystem: 'web', message: stallRecordMessageOf(hold),
    lateByMs, hold, ...extra, profile: profilePath(name),
  })
  // `stalls 0` reads the newest two log files whatever their date, from the start of time.
  fs.writeFileSync(path.join(dir, 'open-walnut-2026-10-09.log'), [
    record('00', 9_002, NEW_HOLD, { profileHold: PROFILE_HOLD, profileAfter: PROFILE_AFTER, holdIds: ['4242-5', '4242-6'] }, 'new'),
    record('01', 3_000, OLD_HOLD, {}, 'old'),
    // A short hold with its slice; one whose gap leaves room for a hold under 250 ms, with no file; the hour's cap line.
    JSON.stringify({ time: '2026-10-09T01:02:01.000Z', level: 'warn', subsystem: 'web', message: 'event-loop short hold flight record', ...SHORT_HOLD, slice: slicePath() }),
    JSON.stringify({ time: '2026-10-09T01:03:01.000Z', level: 'warn', subsystem: 'web', message: 'event-loop short hold flight record', ...SHORT_HOLD, holdId: '4242-8', gapMs: 290, holdMinMs: 190, slice: null, reason: 'too-large' }),
    // A gap nothing was sampled in, the thread's CPU low, the process's page faults many: a record with its counts and no slice.
    JSON.stringify({
      time: '2026-10-09T01:04:01.000Z', level: 'warn', subsystem: 'web', message: 'event-loop short hold flight record',
      holdId: '4242-9', gapMs: 520, holdMinMs: 420, threadCpuMs: 4, sampledMs: 0, majorFaults: 12, minorFaults: 3400, involuntarySwitches: 31, voluntarySwitches: 2, load1: 6.2,
      holdStart: '2026-10-09T01:04:00.000Z', suspectSection: null, stacks: [], slice: null, profile: null, reason: 'unsampled-faults',
    }),
    // macOS: a gap with nothing sampled, few faults and many switches. A wait inside the kernel or a starved thread: no hold for sure, a record all the same.
    JSON.stringify({
      time: '2026-10-09T01:05:01.000Z', level: 'warn', subsystem: 'web', message: 'event-loop short hold flight record',
      holdId: '4242-10', gapMs: 355, holdMinMs: 255, threadCpuMs: 13, sampledMs: 0, majorFaults: 0, minorFaults: 16, involuntarySwitches: 128, voluntarySwitches: 1, load1: 3.1,
      holdStart: '2026-10-09T01:05:00.000Z', suspectSection: null, stacks: [], slice: null, profile: null, reason: 'unsampled-kernel-wait-or-starved',
    }),
    JSON.stringify({ time: '2026-10-09T02:00:00.000Z', level: 'warn', subsystem: 'web', message: 'event-loop short holds past the hourly slice cap', holds: 5, longestGapMs: 610, maxPerHour: 30, maxBytesPerHour: 2_097_152 }),
  ].join('\n') + '\n')
  // The slice: the hold's 16 samples and the 50 ms either side, with what it is in the profile itself.
  fs.writeFileSync(slicePath(), JSON.stringify({
    walnutSlice: {
      version: 1, holdId: '4242-7', pid: 4242, holdStart: '2026-10-09T01:02:00.000Z', gapMs: 412, holdMinMs: 312, threadCpuMs: 380, sampledMs: 320,
      intervalUs: 20_000, samples: 26, held: 21, heldCode: 16, holdFromUs: 5_050_000, holdToUs: 5_462_000, suspectSection: null, stacks: SHORT_HOLD.stacks,
    },
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, hitCount: 0, children: [2, 4] },
      { id: 2, callFrame: { functionName: 'acmeCaller', scriptId: '7', url: 'file:///x/acme.ts', lineNumber: 2, columnNumber: 0 }, hitCount: 0, children: [3] },
      { id: 3, callFrame: { functionName: 'marinaBlock', scriptId: '8', url: 'file:///x/marina.ts', lineNumber: 9, columnNumber: 0 }, hitCount: 16, children: [] },
      { id: 4, callFrame: { functionName: '(idle)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, hitCount: 10, children: [] },
    ],
    // 3 idle samples before the hold, 16 of code in it, 7 idle after: 20 ms apart from the slice's start.
    startTime: 5_000_000, endTime: 5_520_000,
    samples: [...Array(3).fill(4), ...Array(16).fill(3), ...Array(7).fill(4)], timeDeltas: Array(26).fill(20_000),
  }))
  // 300 samples 20 ms apart in one code frame, and the meta naming the stall.
  const prof = {
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 }, children: [2] },
      { id: 2, callFrame: { functionName: 'marinaBlock', url: 'file:///x/marina.ts', lineNumber: 9, columnNumber: 0 }, children: [] },
    ],
    startTime: 1_000_000, endTime: 1_000_000 + 300 * 20_000, samples: Array(300).fill(2), timeDeltas: Array(300).fill(20_000),
  }
  for (const [name, hold, extra] of [['new', NEW_HOLD, { profileHold: PROFILE_HOLD, profileAfter: PROFILE_AFTER }], ['old', OLD_HOLD, {}]] as const) {
    fs.writeFileSync(profilePath(name), JSON.stringify(prof))
    fs.writeFileSync(profilePath(name).replace(/\.cpuprofile$/, '.json'), JSON.stringify({
      version: 1, pid: 1, node: 'v24', intervalUs: 20_000, window: { startMono: 0, endMono: 6_000 }, offsetUs: 1_000_000,
      stalls: [{ lateByMs: hold.windowMs - 1_000, at: '2026-10-09T01:00:00.000Z', holdStartMono: 100, holdEndMono: 5_000, suspectSection: null, hold, ...extra }],
    }))
  }
})
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('walnut-logs.sh stalls', () => {
  it('prints every hold field under its name, and "-" for a record from before them', () => {
    const out = execFileSync('bash', [path.join(ROOT, 'scripts/walnut-logs.sh'), 'stalls', '0'], {
      env: { ...process.env, WALNUT_LOG_DIR: dir }, encoding: 'utf8',
    })
    const lines = out.split('\n')
    const fresh = lines.find((l) => l.includes('late=9002ms'))
    expect(fresh).toContain(' starved code=1 sampled=0.97 cpu=1500/10002ms held=1480ms after=20ms afterCode=0.75 waited=30ms pause=20001/3000ms base=0.05/5ms ')
    // The ids its stall lines name it by.
    expect(fresh).toMatch(/ ids=4242-5,4242-6$/)
    const old = lines.find((l) => l.includes('late=3000ms'))
    expect(old).toContain(' cpu code=- sampled=- cpu=3800/4000ms held=-ms after=-ms afterCode=- waited=-ms pause=-/-ms base=-/-ms ')
  })

  it('prints a short hold with the range it lasted, its top frame and its slice, and counts them apart from the ones past the cap', () => {
    const out = execFileSync('bash', [path.join(ROOT, 'scripts/walnut-logs.sh'), 'stalls', '0'], {
      env: { ...process.env, WALNUT_LOG_DIR: dir }, encoding: 'utf8',
    })
    const lines = out.split('\n')
    expect(lines.find((l) => l.includes('short hold 4242-7 '))).toBe(
      `2026-10-09T01:02:01.000Z short hold 4242-7 gap=412ms held=312..412ms cpu=380ms sampled=320ms code=1 section=- top=marinaBlock /x/marina.ts:10 ${slicePath()}`)
    // No file for this one: the line says why.
    expect(lines.find((l) => l.includes('short hold 4242-8 '))).toMatch(/ gap=290ms held=190\.\.290ms .* too-large$/)
    // Nothing sampled, but the process took page faults: the line carries the gap's counts and says why there is no slice.
    expect(lines.find((l) => l.includes('short hold 4242-9 '))).toBe(
      '2026-10-09T01:04:01.000Z short hold 4242-9 gap=520ms held=420..520ms cpu=4ms sampled=0ms faults=12major/3400minor switches=31inv/2vol load=6.2 code=- section=- top=- unsampled-faults')
    // A gap that read starved on macOS is listed as what it is, not as a hold, with both kinds of switches.
    expect(lines.find((l) => l.includes(' 4242-10 '))).toBe(
      '2026-10-09T01:05:01.000Z unsampled gap 4242-10 gap=355ms held=255..355ms cpu=13ms sampled=0ms faults=0major/16minor switches=128inv/1vol load=3.1 code=- section=- top=- unsampled-kernel-wait-or-starved')
    // None of them is taken for a stall of a second or more.
    expect(lines.filter((l) => l.includes('late='))).toHaveLength(2)
    // The holds are counted without it; it has a count of its own.
    expect(out).toContain('short holds: n=3 of 250ms or more=2 maybe 150 to 250ms=1 with a slice=1 no samples but page faults=1 past the hourly cap (counted only)=5; gaps with no samples and many switches (a wait in the kernel, or starved; macOS)=1')
    expect(out).toMatch(/: 2 profiles, 1 slices /)
  })
})

describe('walnut-logs.sh loop', () => {
  it('counts the histogram stalls by what held the loop; a line that does not say reads as what was open', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-readers-'))
    try {
      const line = (maxMs: number, extra: object) => JSON.stringify({
        time: '2026-10-09T01:00:00.000Z', level: 'warn', subsystem: 'web', message: 'event-loop stall detected (histogram)', maxMs, ...extra,
      })
      fs.writeFileSync(path.join(home, 'open-walnut-2026-10-09.log'), [
        line(600, { heldBy: 'runtime fullGC askGc gc.ts:1', suspectSection: 'health' }),
        line(500, { heldBy: 'flight record 4242-7', suspectSection: 'health' }),
        line(400, { heldBy: 'flight record 4242-8', suspectSection: null }),
        // Nothing named it, and a line from before the field.
        line(300, { heldBy: null, suspectSection: 'sync' }),
        line(300, { suspectSection: 'sync' }),
        line(300, { suspectSection: 'sync' }),
      ].join('\n') + '\n')
      const out = execFileSync('bash', [path.join(ROOT, 'scripts/walnut-logs.sh'), 'loop', '0'], { env: { ...process.env, WALNUT_LOG_DIR: home }, encoding: 'utf8' })
      expect(out).toContain([
        'stalls (histogram): n=6 maxMs=600 offCpu=0, held by:', '  3  open: sync', '  2  a flight record (see: stalls)', '  1  runtime fullGC askGc gc.ts:1', '',
      ].join('\n'))
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
})

describe('stall-profile-summary.mjs', () => {
  const summary = (name: string): string =>
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/stall-profile-summary.mjs'), profilePath(name), '--top', '3'], { encoding: 'utf8' })

  it('writes out the span: the hold, the pauses on both sides, the base rate and the profile after the hold', () => {
    const out = summary('new')
    expect(out).toContain('verdict starved: loop thread cpu 1500 ms (sys 3) of a 10002 ms window, 1480 ms of it in the hold itself'
      + ' (-999 to 9002 ms around the deadline, the loop waiting in poll 30 ms of it) and 20 ms after it, right after a 20001 ms pause,'
      + ' with a 3000 ms pause before the probe (the loop ran 5% of the time before, its largest turn 5 ms); process cpu 1502 ms')
    expect(out).toContain('of 40 samples, 97% of the hold sampled; top marinaBlock /x/marina.ts:10 90%')
    expect(out).toContain('profile after the hold, up to the probe: code 75% of 12 samples, 80% sampled; top acmeAfter /x/acme.ts:20 70%')
  })

  it('reads a slice by the hold it names itself: only the samples inside the hold, with its range', () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/stall-profile-summary.mjs'), slicePath(), '--top', '3'], { encoding: 'utf8' })
    expect(out).toContain('short hold 4242-7 at 2026-10-09T01:02:00.000Z: the checkpoint timer\'s runs 412 ms apart, so held 312 to 412 ms; suspectSection none')
    expect(out).toContain('loop thread cpu 380 ms; code sampled for 320 ms of it (16 of the hold\'s 21 samples)')
    // The 16 code samples of 20 ms and the idle ones after them, up to the hold's end.
    expect(out).toMatch(/320\.0 ms\s+100\.0%\s+marinaBlock \/x\/marina\.ts:10:1/)
    expect(out).toContain('marinaBlock /x/marina.ts:10:1\n      <- acmeCaller /x/acme.ts:3:1')
  })

  it('reads a record from before the span fields as it always did', () => {
    const out = summary('old')
    expect(out).toContain('verdict cpu: loop thread cpu 3800 ms (sys 3) of a 4000 ms window; process cpu 3802 ms')
    expect(out).not.toContain('in the hold itself')
    expect(out).not.toContain('profile after the hold')
  })
})
