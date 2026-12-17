/**
 * The walnut-trigger skill tells every agent to judge in the check and fire only on a finding,
 * and its example does that.
 *
 * 2026-12-17, the Walnut VP's overnight reflection: 337 trigger fires in 12 hours, about 70 of
 * them answered with only the agent-ack line. One check listed newly deployed cells and the
 * session ran the same read-only analysis after each fire to learn nothing was wrong (18 of 21
 * fires, 149 KB of context); another fired "a Mac can take the iOS tests now" 23 times while
 * every run it started was refused busy (its own guard: tests/scripts/ios-fleet-can-start.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SKILL = path.resolve(__dirname, '../../src/data/skills/walnut-trigger/SKILL.md')
const text = () => fs.readFileSync(SKILL, 'utf8')
const section = () => {
  const s = text()
  const at = s.indexOf('\n## Fire only on a finding: the judging goes in the check\n')
  return at < 0 ? '' : s.slice(at, s.indexOf('\n## ', at + 5))
}
let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trigger-skill-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('walnut-trigger skill: fire only on a finding', () => {
  it('comes before the first how-to, and keeps its three rules', () => {
    const s = text()
    expect(section(), 'the section is gone or renamed').not.toBe('')
    expect(s.indexOf('## Fire only on a finding')).toBeLessThan(s.indexOf('## Ready-made triggers first'))
    for (const rule of ['**Run the analysis in the check.**', '**Waiting for room? Ask the gate that will refuse.**',
      '**The item id is what changed, never the clock.**', 'remote-run.sh --can-start', 'mac-free-check.sh', '"timeoutSeconds": 60', 'two free checks in a row']) expect(section(), rule).toContain(rule)
    // The after-fire review sends an ack-only fire back to the check.
    expect(s).toContain('a fire you can answer with only\n  the ack line is one: move what you ran to judge it into the check')
  })

  it('its example check fires only for the rows over the line, each named by its state', () => {
    const code = section().match(/```python\n([\s\S]*?)```/)?.[1] ?? ''
    expect(code).toContain('/abs/path/analyze.py')
    const analyze = path.join(dir, 'analyze.py')
    const check = path.join(dir, 'check.py')
    const write = (rows: unknown[]) => fs.writeFileSync(analyze, `import json\nprint(json.dumps(${JSON.stringify(rows)}))\n`)
    fs.writeFileSync(check, code.replace('/abs/path/analyze.py', analyze))
    const run = () => {
      const r = spawnSync('python3', ['-I', check], { encoding: 'utf8', input: '{"state":null,"lastFireAt":null,"now":"2026-12-17T16:00:00Z"}' })
      expect(r.status, r.stderr).toBe(0)
      return JSON.parse(r.stdout.trim().split('\n').pop() ?? '') as { fire: boolean; items: { id: string; title: string }[]; input: string }
    }
    write([{ cell: 'c01', heavy_zone_pct: 54, restarts: 0 }, { cell: 'c02', heavy_zone_pct: 51, restarts: 0 }])
    expect(run()).toEqual({ fire: false, items: [], input: '' })
    write([{ cell: 'c01', heavy_zone_pct: 72, restarts: 0 }, { cell: 'c02', heavy_zone_pct: 51, restarts: 2 }, { cell: 'c03', heavy_zone_pct: 50, restarts: 0 }])
    const out = run()
    expect(out.fire).toBe(true)
    expect(out.items.map((i) => i.id)).toEqual(['c01:True:0', 'c02:False:2'])
    expect(out.input).toContain('c01: heavier zone 72%, 0 restarts')
  })
})
