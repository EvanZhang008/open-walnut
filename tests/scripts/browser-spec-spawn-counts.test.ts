/**
 * A browser spec counts a Start's spawns through countersAfterSpawns
 * (tests/e2e/browser/host-problems-fixture-helpers.ts), never by subtracting the fixture's spawn
 * counts it read itself.
 *
 * A Start answers once its session record exists and its panel shows; the MockDaemon spawns the
 * session after that answer (session:start runs on its own). A spec that read the counters as the
 * panel showed could read them before the spawn: 2026-12-16, host-problems-draft-2.spec.ts C46
 * read no spawn at load 90, the spawn logged 0.1 s after the read. countersAfterSpawns waits for
 * the spawns, then asserts their count exactly. Comparing an unchanged count (a refused Start
 * spawns nothing) needs no wait and stays allowed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const BROWSER = path.resolve(__dirname, '../e2e/browser')
const HELPER = 'host-problems-fixture-helpers.ts'

describe('browser specs count spawns after they land', () => {
  it('no spec subtracts spawn counts itself', () => {
    const offenders: string[] = []
    for (const name of fs.readdirSync(BROWSER)) {
      if (!name.endsWith('.ts') || name === HELPER) continue
      fs.readFileSync(path.join(BROWSER, name), 'utf8').split('\n').forEach((line, i) => {
        if (/spawns\.length\s*-/.test(line)) offenders.push(`${name}:${i + 1}`)
      })
    }
    // Use countersAfterSpawns(request, before, n) instead.
    expect(offenders).toEqual([])
  })
})
