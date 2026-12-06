/**
 * Every way a person's words go into a session says where its time went (core/sessions/send-steps.ts).
 *
 * 2026-12-05: real use judged POST /api/v1/quick/send (the Mac's quick bar and the iOS share) at a
 * p95 of 26 s. The chat composer's send logged its steps (`session:send slow`), the quick send
 * logged none, so its two slow sends could not be told apart. The class is every send that runs
 * the message hints (prepareHintedSend): each one passes a step clock, which its route logs. A new
 * send that does not fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { sendSteps, withSendSteps, SEND_STEPS_MS, SLOW_SEND_MS } from '../../../src/core/sessions/send-steps.js'
import { log } from '../../../src/logging/index.js'

const ROOT = join(import.meta.dirname, '../../..')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path))
    else if (/\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

/** The text of the call that opens at `open` (the index of its `(`), up to its matching `)`. */
function callText(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

describe('guard: every hinted send passes a step clock', () => {
  it('each prepareHintedSend call in src/ carries `clock`', () => {
    const calls: Array<{ at: string; timed: boolean }> = []
    for (const file of sourceFiles(join(ROOT, 'src'))) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(/(?<!\w)prepareHintedSend\(/g)) {
        const lineStart = src.lastIndexOf('\n', m.index) + 1
        const before = src.slice(lineStart, m.index)
        // The definition and comment lines are no calls.
        if (/function\s*$/.test(before) || /^\s*(\/\/|\*|\/\*)/.test(before)) continue
        const line = src.slice(0, m.index).split('\n').length
        calls.push({ at: `${relative(ROOT, file)}:${line}`, timed: /\bclock\b/.test(callText(src, m.index! + m[0].length - 1)) })
      }
    }
    expect(calls.filter((c) => !c.timed).map((c) => c.at)).toEqual([])
    // The scan still finds the sends it was written for: the composer, the phone, the quick bar,
    // the relay, the queue's own hints, thread replies and follow-ups, side threads.
    expect(calls.length).toBeGreaterThanOrEqual(9)
  })
})

describe('sendSteps', () => {
  let t = 0
  const real = performance.now
  beforeEach(() => { t = 0; performance.now = () => t })
  afterEach(() => { performance.now = real; vi.restoreAllMocks() })

  it('logs nothing for a fast send, steps for one over SEND_STEPS_MS, slow from SLOW_SEND_MS, once', () => {
    const info = vi.spyOn(log.web, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    const fast = sendSteps('test:send')
    t += 20
    fast.mark('hints')
    fast.done()
    const mid = sendSteps('test:send')
    t += SEND_STEPS_MS
    mid.mark('hints')
    mid.done({ taskId: 't1' })
    const slow = sendSteps('test:send')
    t += SLOW_SEND_MS
    slow.mark('enqueue')
    slow.done({ taskId: 't1' })
    slow.done({ taskId: 't1' })
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('test:send'))).toEqual([['test:send steps', { taskId: 't1', totalMs: SEND_STEPS_MS, steps: { hints: SEND_STEPS_MS } }]])
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('test:send'))).toEqual([['test:send slow', { taskId: 't1', totalMs: SLOW_SEND_MS, steps: { enqueue: SLOW_SEND_MS } }]])
  })

  it('withSendSteps logs a slow send that failed, on the log it names', async () => {
    const warn = vi.spyOn(log.task, 'warn').mockImplementation(() => {})
    await expect(withSendSteps('test:reply', async (clock) => {
      t += 3000
      clock.mark('hints')
      throw new Error('lock lost')
    }, () => ({ taskId: 't2' }), { log: 'task' })).rejects.toThrow('lock lost')
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('test:reply'))).toEqual([['test:reply slow', { taskId: 't2', failed: true, totalMs: 3000, steps: { hints: 3000 } }]])
  })
})
