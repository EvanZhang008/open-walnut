/**
 * Every test starts with none of the host memory an earlier test left in this process:
 *   - no host outage told (src/logging/outage-repeat.ts). The logger writes a warn/error that
 *     only repeats a host's link-down at info once the first of its kind was told, and that
 *     memory is process-wide. Without this, a test that logs "Connection to devbox failed 0s ago"
 *     would quiet the same line in the next test of the worker, and a card or tap that test
 *     expects would never come;
 *   - no wake or network signal of this machine (src/providers/daemon-reconnect-cause.ts): a
 *     link failure warned inside a signal's grace is written at info, so a signal one test noted
 *     would quiet the next test's warn, and a wake one test noted would make the next test's
 *     reconnect read "just woke". The count only grows (links compare it), so it stays;
 *   - no update gap state of a host (src/providers/daemon-update-gap.ts hostUpdateGap): a build
 *     one test asked for, or held, would be asked for or held in the next test of the same host.
 *   - no network-settle hold of a host update and no reading of this machine's own wake time
 *     (src/providers/daemon-update-settle.ts): a Mac that woke minutes ago would hold every update test.
 *   - no cut of many host links (src/core/hosts/links-lost-together.ts): one a test made would fold the
 *     next test's warns about its hosts into one.
 * Cleared through the same globalThis keys, so this file imports nothing of the app.
 */
import { beforeEach } from 'vitest'

beforeEach(() => {
  const g = globalThis as { [k: symbol]: Map<string, unknown> | undefined }
  g[Symbol.for('open-walnut.outageRepeats')]?.clear()
  g[Symbol.for('open-walnut.hostUpdateGaps')]?.clear()
  const signal = (globalThis as { [k: symbol]: { lastSignalAt: number; lastWakeAt?: number; thawed: unknown } | undefined })[Symbol.for('open-walnut.hostSignal')]
  if (signal) { signal.lastSignalAt = 0; signal.lastWakeAt = 0; signal.thawed = null }
  delete (globalThis as { [k: symbol]: unknown })[Symbol.for('open-walnut.linksLostTogether')]
  const settle = Symbol.for('open-walnut.updateSettle')
  const sg = globalThis as { [k: symbol]: { wake: unknown; readWake: unknown; firstHeld: Map<string, unknown> } | undefined }
  sg[settle] = { wake: null, readWake: null, firstHeld: new Map() }
})
