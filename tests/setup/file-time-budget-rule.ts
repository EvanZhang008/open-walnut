/**
 * The time budget of one quick-tier test file, judged by tests/setup/file-time-budget.ts as the
 * file ends. Pure, so tests/setup/file-time-budget.test.ts holds its rule.
 *
 *   - Its own CPU (the worker process's, from its setup to its last test): over CPU_FAIL_MS it
 *     fails, over CPU_WARN_MS it is named. 2026-12-11: browser-answer-size-guard.test.ts sat in the quick tier at 220 to 250 s, all
 *     of it its own computing, and nothing said so.
 *   - Its wall time: over FILE_WARN_MS (stretched by the load factor its timeouts use,
 *     tests/helpers/load-timeout-scale.ts) it is named on every run, never failed. Wall time cannot
 *     fail a file without failing runs at random: in the deep test's loaded shards on 2026-12-08 to 11
 *     the same file took up to 11 times its usual time (transfer-task 17 s usual, 109 s once), while
 *     the load factor read 1 for nine files in ten. A file's own CPU does not grow with the wait.
 *   - The longest stretch its worker's event loop went without a turn. Once that passes 60 s vitest's
 *     RPC to the runner times out ("Timeout calling onTaskUpdate") and fails a run whose every test
 *     passed. Synchronous tests run back to back without a turn (measured: ten 0.5 s cases, zero turns
 *     of a 100 ms timer), so the stretch is a run of synchronous cases, or one long synchronous call.
 *     Over HOLD_WARN_MS (times the load factor, never past HOLD_CEILING_MS) it is named; it fails
 *     only when the stretch spent over HOLD_FAIL_MS of CPU. A stretch that only waited for a CPU on a
 *     loaded machine is named, never failed: at load 150 on 48 cores a 22 s run of cases lasted 50 s,
 *     and vitest's own timeout, not this guard, is what fails such a run. (A turn between every two tests was tried and kept out: it moved work a test had left
 *     running into the gap before the next test, and a test that counts live tunnels then failed.)
 *
 * The numbers are from a whole quick-tier run on a 48-core host at load 50 to 100 (three shards of
 * two workers, 2026-12-11), described where each is defined.
 */
import { SLOW_TEST_DIRS, SLOW_TEST_FILES } from './slow-tests.js'
import { QUARANTINED_TEST_FILES } from './quarantine.js'

/** Named over this much wall time (times the load factor). Files of 60 s and more are slow for every run that holds them. */
export const FILE_WARN_MS = 60_000
/** Named over this much of its own CPU. */
export const CPU_WARN_MS = 60_000
/**
 * Fails over this much of its own CPU. The most any quick-tier file outside KNOWN_SLOW_QUICK_FILES
 * spent was 79 s (agent-html-security, at load 75); CPU time grows somewhat when cores are shared,
 * so the bar is about twice that. browser-answer-size-guard.test.ts spent over 200 s before its fix.
 */
export const CPU_FAIL_MS = 150_000
/** A stretch named over this (times the load factor): 22 of 6,344 quick-tier files held over 15 s. */
export const HOLD_WARN_MS = 15_000
/** A stretch that spent this much CPU fails. */
export const HOLD_FAIL_MS = 40_000
/** A stretch this long is always named, however loaded the machine: vitest's own RPC timeout (birpc's) is 60 s. */
export const HOLD_CEILING_MS = 50_000
/** How often the setup file looks at its event loop. */
export const HOLD_TICK_MS = 1_000

/**
 * Quick-tier files over CPU_FAIL_MS of their own CPU when the guard was made, each with why: named
 * on every run, never failed for it (a held loop still fails them). This list only shrinks (the guard
 * test pins its length): a file made cheaper leaves it.
 */
export const KNOWN_SLOW_QUICK_FILES: Readonly<Record<string, string>> = {
  // 249 s of CPU in 227 s at load 70 to 95 (2026-12-11), about 2.9 million states: its depth is what it proves.
  'tests/core/leader/switch/split-records-model.test.ts': 'an exhaustive model check of the split witness records; its depth is what it proves',
}

export interface FileTime {
  /** Repo-relative path. */
  file: string
  /** The file's whole time: its setup to its last afterAll. */
  wallMs: number
  /** The longest stretch its event loop went without a turn. */
  holdMs: number
  /** The worker process's CPU in that stretch. */
  holdCpuMs: number
  /** Its worker process's CPU (user and system) over the same span. */
  cpuMs: number
  /** The load factor at the file's start and at its end (the larger is used). */
  scales: number[]
}

export interface FileVerdict { level: 'ok' | 'warn' | 'fail'; lines: string[] }

/** Whether the quick-tier budget applies: every file the slow tier, the quarantine and the live tier do not hold. */
export function isQuickTierFile(file: string): boolean {
  if ((SLOW_TEST_FILES as readonly string[]).includes(file) || (QUARANTINED_TEST_FILES as readonly string[]).includes(file)) return false
  if (SLOW_TEST_DIRS.some((d) => file.startsWith(d.replace(/\*\*$/, '')))) return false
  return !file.endsWith('.live.test.ts')
}

const s = (ms: number): string => `${Math.round(ms / 1000)} s`

/** The verdict on one file's time. */
export function judgeFileTime(t: FileTime): FileVerdict {
  if (!isQuickTierFile(t.file)) return { level: 'ok', lines: [] }
  const scale = Math.max(1, ...t.scales.filter((x) => Number.isFinite(x)))
  const lines: string[] = []
  let level: FileVerdict['level'] = 'ok'
  const raise = (to: 'warn' | 'fail') => { if (level !== 'fail') level = to }
  const load = scale > 1 ? `, at load factor ${scale}` : ''

  if (t.holdMs > Math.min(HOLD_CEILING_MS, HOLD_WARN_MS * scale)) {
    raise(t.holdCpuMs > HOLD_FAIL_MS ? 'fail' : 'warn')
    lines.push(`[file-time-budget] ${t.file} held its worker's event loop ${s(t.holdMs)} without a turn, ${s(t.holdCpuMs)} of it CPU${load} `
      + `(fails over ${s(HOLD_FAIL_MS)} of CPU): synchronous cases back to back, or one long synchronous call (a computation, a spawnSync). `
      + 'Past 60 s vitest\'s RPC to the runner times out ("Timeout calling onTaskUpdate") and fails a run whose tests all passed. '
      + 'Make it cheaper (read and parse a tree once, not per case), await between cases, or run it off the thread (a worker, an async child).')
  }

  const known = KNOWN_SLOW_QUICK_FILES[t.file]
  const wallOver = t.wallMs > FILE_WARN_MS * scale
  if (wallOver || t.cpuMs > CPU_WARN_MS) {
    const fails = t.cpuMs > CPU_FAIL_MS && !known
    raise(fails ? 'fail' : 'warn')
    lines.push(`[file-time-budget] ${t.file} took ${s(t.wallMs)} and ${s(t.cpuMs)} of its own CPU${load}. `
      + (known
        ? `A known slow quick-tier file (${known}).`
        : `A quick-tier file is named over ${s(FILE_WARN_MS)} or ${s(CPU_WARN_MS)} of CPU, and fails over ${s(CPU_FAIL_MS)} of CPU. `
          + 'Find where its time goes (a fixed wait, a fixture rebuilt per case, an oversized input) and cut it; '
          + 'a file that truly runs servers or processes end to end belongs in SLOW_TEST_FILES (tests/setup/slow-tests.ts) with its measured time.'))
  }
  return { level, lines }
}
