/**
 * Guard: a test run's words are never his, through every door that names a writer from a caller
 * (2026-12-15 replay: a press carrying x-walnut-test-run on a decision card was filed as his answer
 * and took the card out of needs). A test run (core/test-run.ts: a check's window, a test CLI, the
 * Simulator) still stands in for the person where a route lets it (it sees and reaches what he does,
 * each route's own test-run handling: approvals, the vault, the browser); only the writer of words
 * and presses changes, to an agent's. The chat's filing reads it the same (hints/hint-send.ts).
 *
 * A door is a `resolve...Caller` function of src/core that maps a caller to the writer a record
 * names; a new one fails here until it is probed below, or listed as naming no writer.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { withTestRun } from '../../src/core/test-run.js'
import { resolveThreadCaller } from '../../src/core/org/thread-caller.js'
import { boardWriter, resolveBoardCaller } from '../../src/core/boards/board-team.js'

const ROOT = path.resolve(__dirname, '../..')

/** Each door, read for a caller with no session: the writer it names. */
const DOORS: Record<string, () => Promise<string>> = {
  resolveThreadCaller: async () => (await resolveThreadCaller(undefined)).by,
  resolveBoardCaller: async () => boardWriter(await resolveBoardCaller(undefined)),
}

/** `resolve...Caller` functions that name no writer, and why. */
const NAMES_NO_WRITER: Record<string, string> = {
  resolveCaller: 'the session a sid names (core/sessions/session-send-core.ts); every writer door above reads it through resolveCallerPlacement',
}

function doorsInSrc(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) doorsInSrc(p, out)
    else if (p.endsWith('.ts')) for (const m of fs.readFileSync(p, 'utf8').matchAll(/export (?:async )?function (resolve\w*Caller)\b/g)) out.push(m[1]!)
  }
  return out
}

describe("a test run's words are never his", () => {
  it('every writer door of src/core is probed here, or says why it names no writer', () => {
    expect(doorsInSrc(path.join(ROOT, 'src/core')).filter((n) => !(n in DOORS) && !(n in NAMES_NO_WRITER))).toEqual([])
  })

  for (const [name, read] of Object.entries(DOORS)) {
    it(`${name}: a test run with no session writes as an agent; the same caller outside a test run is he (control)`, async () => {
      expect(await withTestRun('garden-check', read)).toBe('agent')
      expect(await read()).toBe('human')
    })
  }
})
