/**
 * With the experiment switchable_leader off, no permit code is reached: the server and every
 * outward door reach the switchable leader only through modules that import nothing of the
 * permit (doors.ts) or through a dynamic import behind the experiment (boot.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const staticImports = (text: string) => [...text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!)

describe('the switchable leader with the experiment off', () => {
  it('doors.ts imports nothing but its replica half (replica-doors.ts), which imports nothing at all', () => {
    expect(staticImports(read('src/core/leader/switch/doors.ts'))).toEqual(['./replica-doors.js'])
    expect(staticImports(read('src/core/leader/switch/replica-doors.ts'))).toEqual([])
  })

  it('own-host-row.ts, which about 35 files import to ask which host row is this machine, loads nothing of the switch', () => {
    // It lives in the hosts layer (2026-12-05: in leader/switch/ it was a switch module every server loaded, and the rehearsal's
    // no-witness check counts each one). Its static imports are the experiment flags, the machine id and the machine list's own
    // leaf, which imports nothing: not settings.ts (the permit rules, ops and the witness wire), so a server with no witnesses
    // loads none of the switch through it.
    expect(staticImports(read('src/core/hosts/own-host-row.ts'))).toEqual(['../experimental.js', '../machine-id.js', './machine-rows.js'])
    expect(staticImports(read('src/core/hosts/machine-rows.ts'))).toEqual([])
    expect(staticImports(read('src/core/experimental.ts'))).toEqual([])
  })

  it('boot.ts imports nothing at load: the settings, the machine id and the runtime come behind the checks', () => {
    expect(staticImports(read('src/core/leader/switch/boot.ts'))).toEqual([])
  })

  it('no file outside the switch imports its permit side statically, except through doors.ts', () => {
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) { walk(rel); continue }
        if (!/\.tsx?$/.test(e.name) || rel.startsWith(path.join('src', 'core', 'leader'))) continue
        for (const spec of staticImports(read(rel))) {
          if (/leader\/switch\/(?!doors\.js)/.test(spec) || /leader\/permit\//.test(spec)) offenders.push(`${rel}: ${spec}`)
        }
      }
    }
    walk('src')
    // The CLI command and the status route are only loaded by their own dynamic imports.
    expect(offenders.filter((o) => !o.startsWith(path.join('src', 'web', 'routes', 'leader-switch.ts')))).toEqual([])
  })

  it('the server reaches the switch only behind the experiment', () => {
    const server = read('src/web/server.ts')
    const at = server.indexOf("import('../core/leader/switch/boot.js')")
    expect(at).toBeGreaterThan(0)
    const before = server.slice(Math.max(0, at - 700), at)
    // The experiment with witnesses set up, a home a switch marked, or one that ran the takeover (its own progress
    // stamps: it stands down through the witnesses, stand-down.ts): nothing else reaches boot.ts.
    expect(before).toMatch(/if \(\(flagOn && witnessesSet\) \|\| switchMarked \|\| switchStart \|\| ranTakeover\)/)
    // That last one is a file check, never an import: a home that never ran the takeover loads nothing of the switch.
    expect(before).toMatch(/const ranTakeover = !flagOn && \(fs\.existsSync\(path\.join\(WALNUT_HOME, 'local', 'leader-switch', 'takeover-ran\.json'\)\)\s+\|\| fs\.existsSync\(path\.join\(WALNUT_HOME, 'cache', 'leader-progress\.json'\)\)\)/)
    const progress = read('src/core/leader/switch/progress.ts')
    expect(progress).toContain("export const PROGRESS_REL = 'cache/leader-progress.json'")
    expect(progress).toContain("export const TAKEOVER_RAN_REL = 'local/leader-switch/takeover-ran.json'")
    expect(server).toMatch(/if \(leaderPermitHandle\) app\.use\('\/api\/leader'/)
  })
})
