/**
 * Seeing every step of a live mock run, in order, in a log of renders the page records.
 *
 * A spec that watches a mock run on a real clock cannot require a short state: under load
 * the page hears the run late and in bursts, and a newer snapshot that lands in the same
 * frame replaces an older one before it is drawn. That is right for the product (it shows
 * what is true now) and must not decide the test. 2026-12-09: workflow-live-run.spec.ts
 * failed about 2 runs in 5 on a loaded machine, each time at its shortest step; three
 * snapshots planned 450 ms apart reached the page 1 to 4 ms apart, 1.9 s late, and only
 * the last was drawn; and Scope's 1.8 s ran out before the test had opened the card.
 *
 * So the mock holds the run after the snapshot that starts each step (` gate:<prefix>` on
 * its scenario: it waits for the file `<prefix>-<i>`), and the spec opens step i's hold
 * only once its recorder has seen that step. Nothing waits on a clock; a step the page
 * never draws while it is held fails the spec. Guard: tests/e2e/held-steps-guard.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, type TestInfo } from '@playwright/test'

/** A step's name (the failure message) and whether one recorded render shows it. */
export type HeldStep<S> = [name: string, shows: (render: S) => boolean]

/** The gate files of one run: a prefix the mock waits on, under the fixture's root. */
export function heldRunGate(fixtureRoot: string, testInfo: TestInfo): { prefix: string; clear: () => void } {
  const name = `held-steps-${testInfo.testId}-${testInfo.repeatEachIndex}-${testInfo.retry}`
  const clear = () => {
    for (const f of fs.readdirSync(fixtureRoot)) if (f.startsWith(`${name}-`)) fs.rmSync(path.join(fixtureRoot, f), { force: true })
  }
  clear()
  return { prefix: path.join(fixtureRoot, name), clear }
}

/**
 * Each step must be seen, in this order, in the renders `readLog` returns (a log that only
 * grows). Once step i (from 0) is seen, `onSeen(i)` runs while the run is still held there
 * (a screenshot), then the hold `<prefix>-<i + 1>` opens.
 */
export async function seeEachStepHeld<S>(
  readLog: () => Promise<S[]>, prefix: string, steps: HeldStep<S>[], onSeen?: (i: number) => Promise<void>,
): Promise<void> {
  let from = 0
  for (const [i, [name, shows]] of steps.entries()) {
    await expect.poll(async () => {
      const at = (await readLog()).findIndex((s, j) => j >= from && shows(s))
      if (at >= 0) from = at
      return at >= 0
    }, { message: `${name} (renders from #${from})`, timeout: 30_000, intervals: [100] }).toBe(true)
    await onSeen?.(i)
    fs.writeFileSync(`${prefix}-${i + 1}`, 'seen')
  }
}
