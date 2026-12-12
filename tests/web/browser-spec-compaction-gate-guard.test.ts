/**
 * A browser spec that starts the mock CLI's paced compaction (`compaction-test:<n>:<gapMs>`) before
 * the page that watches it is open holds its boundary behind a gate file (` gate:<file>`, opened by
 * the spec once it has seen the compaction in flight). Paced alone, the compaction is a race against
 * the page: compaction-one-row.spec.ts started a 7 s compaction and then loaded its page, which took
 * 27 s on a loaded dev host, so it only ever saw the finished turn, folded, and failed on every
 * commit (2026-12-12). A compaction typed into a page already open (`keyboard.type`, `.fill`) has
 * its watcher in place and needs no gate.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const PACED = /compaction-test:\d+:\d+/
const GATED = /compaction-test:\d+:\d+ gate:/
const TYPED = /\.(type|fill)\(\s*['"`]compaction-test:/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}

/** A line that starts a paced compaction no open page watches yet, with no gate on its boundary. */
function ungated(line: string): boolean {
  if (/^\s*(\/\/|\*)/.test(line)) return false
  return PACED.test(line) && !GATED.test(line) && !TYPED.test(line)
}

describe('browser specs hold a paced compaction open until they have watched it', () => {
  it('every paced compaction a spec starts before its page is open carries a gate', () => {
    const offenders = files(DIR).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((line, i) => ({ line, at: `${path.relative(ROOT, f)}:${i + 1}` }))
      .filter(({ line }) => ungated(line))
      .map(({ at, line }) => `${at}: ${line.trim()}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape that failed', () => {
    expect(ungated("      taskId: TASK_ID, message: 'compaction-test:5:1000', project: 'Walnut',")).toBe(true)
    expect(ungated("  await sendViaRpc(page, 'session:start', { taskId, message: 'compaction-test:25:1000' })")).toBe(true)
    expect(ungated('      taskId: TASK_ID, message: `compaction-test:5:1000 gate:${gate}`, project: \'Walnut\',')).toBe(false)
    expect(ungated("  await page.keyboard.type('compaction-test:10:2000')")).toBe(false)
    expect(ungated("  await input.fill('compaction-test:10:2000')")).toBe(false)
    expect(ungated(' * The spec spaces them 1s apart (`compaction-test:5:1000`)')).toBe(false)
    expect(ungated("      taskId: 'stl-task-b3', message: 'compaction-test:3', project: 'Walnut',")).toBe(false)
  })
})
