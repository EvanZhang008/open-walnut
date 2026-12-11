// Every test file's time, judged against the quick tier's budget as the file ends
// (tests/setup/file-time-budget-rule.ts says the rule and why). A file over it is named on the
// console, or failed outside its tests, which every gate reads as a failure (scripts/test-baseline.mjs).
//
// It runs before load-timeout-scale.ts (that one stays the last setup file) and reads the same load
// factor itself; the hook below is a few lines of arithmetic. Its clock and its timers are taken as
// this file loads, before a test can replace them with fake ones.
//
// WALNUT_FILE_TIME_LOG=<file>: each file's numbers are also appended there as a JSON line, to
// re-measure the tiers.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, expect } from 'vitest'
import { loadTimeoutScale } from '../helpers/load-timeout-scale.js'
import { HOLD_TICK_MS, judgeFileTime } from './file-time-budget-rule.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const now = performance.now.bind(performance)
const realSetInterval = setInterval
const realClearInterval = clearInterval
const started = now()
const cpuAtStart = process.cpuUsage()
const startScale = loadTimeoutScale()
let lastTurn = started
let lastCpu = process.cpuUsage()
let holdMs = 0
let holdCpuMs = 0
const cpuSince = (from: NodeJS.CpuUsage): number => { const d = process.cpuUsage(from); return (d.user + d.system) / 1000 }
/** The stretch since the loop's last turn: kept when it is the longest, with the CPU spent in it. */
const turn = (t: number): void => {
  const gap = t - lastTurn - HOLD_TICK_MS
  if (gap > holdMs) { holdMs = gap; holdCpuMs = cpuSince(lastCpu) }
  lastTurn = t
  lastCpu = process.cpuUsage()
}
const tick = realSetInterval(() => turn(now()), HOLD_TICK_MS)
tick.unref?.()

afterAll((suite) => {
  realClearInterval(tick)
  const end = now()
  turn(end)
  const filepath = (suite as { filepath?: string } | undefined)?.filepath ?? expect.getState().testPath ?? ''
  const file = path.relative(ROOT, filepath).split(path.sep).join('/')
  // The load factor as the file started, read here and by load-timeout-scale.ts. Not read again now:
  // a file that left fake timers on would make that reading's busy loop wait on a clock that never moves.
  const scales = [startScale, (globalThis as { __walnutTimeoutScale?: number }).__walnutTimeoutScale ?? 1]
  const wallMs = end - started
  const cpuMs = cpuSince(cpuAtStart)
  const log = process.env.WALNUT_FILE_TIME_LOG
  if (log) {
    try { fs.appendFileSync(log, `${JSON.stringify({ file, wallMs: Math.round(wallMs), cpuMs: Math.round(cpuMs), holdMs: Math.max(0, Math.round(holdMs)), holdCpuMs: Math.round(holdCpuMs), scales })}\n`) } catch { /* a measuring aid only */ }
  }
  const verdict = judgeFileTime({ file, wallMs, cpuMs, holdMs, holdCpuMs, scales })
  if (verdict.level === 'ok') return
  const text = verdict.lines.join('\n')
  if (verdict.level === 'fail') throw new Error(text)
  console.warn(text)
})
