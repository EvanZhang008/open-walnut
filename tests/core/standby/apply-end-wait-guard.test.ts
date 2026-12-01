/**
 * A standby test that waits for an apply to end waits for the apply's own status (apply-status.ts
 * runningApply, or the leader's batch that polls it), never for the batch the target's state names.
 * The state names the new batch before the apply is over: the cleanup, the watch pointer and the
 * answer follow it, and the apply's status says running until then, so an op started on the state
 * alone is refused as busy whenever that tail is slow (2026-12-01: remote-twin-e2e's restart test
 * failed under load with "the target is busy: an apply of batch 2 runs there").
 *
 * This scans the standby tests for a wait loop whose condition reads standbyStatus(): each such
 * loop is the wrong signal. A one-off read of standbyStatus() after the wait stays fine.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(import.meta.dirname)
const WAIT_ON_STATE = /^\s*(for|while)\s*\(.*standbyStatus\(/

describe('standby tests wait for an apply to end on its status', () => {
  it('no wait loop polls the target state for a batch', () => {
    const hits: string[] = []
    for (const name of fs.readdirSync(DIR)) {
      if (!name.endsWith('.ts') || name === path.basename(import.meta.filename)) continue
      fs.readFileSync(path.join(DIR, name), 'utf8').split('\n').forEach((line, i) => {
        if (WAIT_ON_STATE.test(line)) hits.push(`${name}:${i + 1}`)
      })
    }
    expect(hits, 'wait on runningApply(<target>/.incoming) === null (the apply ended), then read standbyStatus once').toEqual([])
  })

  it('catches a loop that polls the state', () => {
    expect(WAIT_ON_STATE.test("    for (let i = 0; i < 600 && (await standbyStatus(sb.target)).batch !== 2; i++) await sleep(100)")).toBe(true)
    expect(WAIT_ON_STATE.test("    while ((await standbyStatus(dir)).batch < 3) await sleep(100)")).toBe(true)
    expect(WAIT_ON_STATE.test("    expect((await standbyStatus(sb.target)).batch).toBe(2)")).toBe(false)
  })
})
