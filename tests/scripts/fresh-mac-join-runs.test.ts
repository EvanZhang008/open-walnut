/**
 * Fresh Mac join holds macOS runners, and GitHub gives an account five of them at once: on
 * 2026-12-23 the iOS runs waited while its three jobs held places for up to 50 minutes each. So a
 * push that touches the join runs the fresh and existing Macs only; the nightly run and a run by hand
 * test all three, existing-swept only there.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'

type Wf = {
  on: { push: { paths: string[] }; schedule: Array<{ cron: string }>; workflow_dispatch: unknown }
  jobs: { join: { strategy: { matrix: { mac: string } } } }
}
const wf = parseYaml(fs.readFileSync(path.join(import.meta.dirname, '..', '..', '.github/workflows/fresh-mac-join.yml'), 'utf8')) as Wf

describe('fresh-mac-join.yml', () => {
  it('runs on a push that touches the join, once a night, and by hand', () => {
    expect(Object.keys(wf.on).sort()).toEqual(['push', 'schedule', 'workflow_dispatch'])
    expect(wf.on.push.paths).toContain('scripts/join.sh')
    expect(wf.on.schedule).toEqual([{ cron: expect.stringMatching(/^\d+ \d+ \* \* \*$/) }])
  })

  it('a push asks for the fresh and existing Macs; the nightly run and a run by hand for all three', () => {
    expect(wf.jobs.join.strategy.matrix.mac).toBe(
      `\${{ fromJSON(inputs.macs || (github.event_name == 'push' && '["fresh","existing"]' || '["fresh","existing","existing-swept"]')) }}`)
  })
})
