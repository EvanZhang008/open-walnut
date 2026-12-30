/**
 * Guard: the hold a host replica puts on its account doors (holdAccountDoorsUntilLeader, and the
 * leader-counted sender that lifts it) is NOT a copy of the person's data, so no CLI launch picks
 * `--strict-mcp-config` because of it. That flag takes the person's own MCP servers away from a
 * session or a slim run, which a replica of the real data must keep (only a copy drops them).
 * Three launchers choose it by asking accountDoorsClosedWhy(); folding the hold into that answer, or
 * choosing the flag from another door question, would silently strip the MCP servers of every
 * session a placed plugin's machine runs.
 *
 * Read from the source: every reader of accountDoorsClosedWhy() is listed here (a new one must be
 * looked at: does it pick CLI arguments?), every `--strict-mcp-config` push sits under exactly that
 * question or a named non-door reason, and no launcher file asks any other door question.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as doors from '../../../../src/core/leader/switch/doors.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const SRC = path.join(ROOT, 'src')

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sources(p, out)
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out
}

/** A file's code without whole-line and end-of-line comments (a comment naming a call is no call). */
function code(file: string): string {
  return fs.readFileSync(file, 'utf-8').split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .map((l) => l.replace(/\s\/\/.*$/, ''))
    .join('\n')
}

const rel = (f: string) => path.relative(SRC, f).split(path.sep).join('/')
const all = sources(SRC).filter((f) => rel(f) !== 'core/leader/switch/doors.ts')

/** The launchers that pick `--strict-mcp-config` by accountDoorsClosedWhy(). */
const LAUNCHERS = [
  'providers/claude-code-session.ts',
  'providers/inline-subagent.ts',
  'providers/micro-claude-warm.ts',
]
/** Other readers of it, which choose no CLI argument by it. The model adapter always passes the flag and drops it
 *  only for a claude that refuses it; on a copy it never does. */
const OTHER_READERS = ['model/providers/adapter-claude-cli.ts', 'core/integration-loader.ts', 'core/plugins/backend-leader-sends.ts', 'core/plugins/solo-counting.ts']

afterEach(() => {
  doors.installReplicaOutwardSender(null)
  doors.holdAccountDoorsUntilLeader(null)
  doors.closeAccountDoors(null)
})

describe('the hold is not a copy', () => {
  it('accountDoorsClosedWhy answers null under the hold, under the leader-counted sender, and only a copy answers a reason', () => {
    expect(doors.accountDoorsClosedWhy()).toBeNull()
    doors.holdAccountDoorsUntilLeader('its plugins run here for the leader')
    expect(doors.accountDoorsGuarded()).toBe(true)
    expect(doors.accountDoorsClosedWhy()).toBeNull()
    doors.installReplicaOutwardSender({ async begin() {}, report() {} })
    expect(doors.accountDoorsClosedWhy()).toBeNull()
    doors.closeAccountDoors('a copy of the data')
    expect(doors.accountDoorsClosedWhy()).toBe('a copy of the data')
  })
})

describe('every place that reads accountDoorsClosedWhy() (source)', () => {
  const readers = all.filter((f) => /\baccountDoorsClosedWhy\(/.test(code(f))).map(rel).sort()

  it('is a listed launcher or a listed non-argument reader: a new one is looked at first', () => {
    expect(readers).toEqual([...LAUNCHERS, ...OTHER_READERS].sort())
  })

  it('each launcher pushes --strict-mcp-config under exactly that question, and asks no other door question', () => {
    for (const file of LAUNCHERS) {
      const text = code(path.join(SRC, file))
      const pushes = [...text.matchAll(/(?:else\s+)?if\s*\((.+?)\)\s*[\w.]+\.push\([^)]*'--strict-mcp-config'/g)].map((m) => m[1])
      expect(pushes.length, `${file} no longer pushes --strict-mcp-config under an if: update this guard`).toBeGreaterThan(0)
      for (const cond of pushes) expect(['accountDoorsClosedWhy()', 'slim'], `${file}: --strict-mcp-config under (${cond})`).toContain(cond)
      expect(pushes, `${file} has no accountDoorsClosedWhy() push`).toContain('accountDoorsClosedWhy()')
      expect(text, `${file} must not choose arguments by the hold or the leader-counted sender`).not.toMatch(/accountDoorsGuarded|replicaSendPathInstalled|holdAccountDoorsUntilLeader|installReplicaOutwardSender/)
    }
  })

  it('every other --strict-mcp-config in src is a listed, door-free reason', () => {
    const others = all.filter((f) => !LAUNCHERS.includes(rel(f)) && /--strict-mcp-config/.test(code(f))).map(rel)
    // The cron supervisor's relaunch keeps a flag its session already had. The model adapter always pushes it:
    // its calls have every tool off, so no server of the person's is of use to them.
    expect(others.sort()).toEqual(['model/providers/adapter-claude-cli.ts', 'providers/daemon-cron-supervision.ts'])
  })
})
