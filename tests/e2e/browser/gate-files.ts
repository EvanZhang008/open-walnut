/**
 * Gate files that hold a mock CLI stream at a point a spec watches (the mock's ` gate:<file>`): the
 * stream waits there until the spec writes the file, so the spec sees that moment however slowly the
 * machine draws. One file per stream, in the fixture's root; `clear` removes them.
 */
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

export function gateFiles(stamp: string, kind: string) {
  const made: string[] = []
  let root = ''
  return {
    async make(name: string): Promise<string> {
      root ||= (await discoverBrowserFixture(TEST_PORT)).fixtureRoot
      const gate = `${root}/${kind}-gate-${stamp}-${name}`
      fs.rmSync(gate, { force: true })
      made.push(gate)
      return gate
    },
    open: (gate: string) => fs.writeFileSync(gate, 'open'),
    clear: () => { for (const gate of made) fs.rmSync(gate, { force: true }) },
  }
}
