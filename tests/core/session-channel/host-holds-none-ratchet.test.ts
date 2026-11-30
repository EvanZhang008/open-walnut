/**
 * Every leader-side check of a host's answer "I do not hold this session" goes through ONE
 * predicate (src/core/session-channel/host-api.ts hostHoldsNone / hostHoldsNoneErr), which also
 * counts a host that runs no session side at all (host_runs_sessions_off on any route but a start).
 *
 * 2026-11-30: a daemon update rolled a host back to a plain host server with no session side. Its
 * routes answered every send, call and Restart host_runs_sessions_off; the send path knew only
 * not_own_session, so it parked every line for good, and the Restart path answered 500. Each check
 * had its own comparison, and a new one would again know only the case its author saw. This test
 * fails on any new use of either code in src/ (a comparison, a `case`, an `.includes`, a Set, a
 * literal) other than an import, a re-export or a producer's `error: CODE`, unless that one line is
 * named below with why; on a named line that is gone; and when a module that judges a host's answer
 * for one session stops using the predicates.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HOST_SESSIONS_OFF, HostCallError, NOT_OWN_SESSION, hostHoldsNone, hostHoldsNoneErr, hostSessionsOff } from '../../../src/core/session-channel/host-api.js'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')

/** The lines that name a code on purpose: [file, a piece of the line, why]. Each must still be there. */
const NAMED_ON_PURPOSE: Array<[string, string, string]> = [
  ['src/core/session-channel/host-api.ts', "export const HOST_SESSIONS_OFF = 'host_runs_sessions_off'", 'the code itself'],
  ['src/core/session-channel/host-api.ts', "export const NOT_OWN_SESSION = 'not_own_session'", 'the code itself'],
  ['src/core/session-channel/host-api.ts', 'return error === NOT_OWN_SESSION || error === HOST_SESSIONS_OFF', 'hostHoldsNone'],
  ['src/core/session-channel/host-api.ts', 'return error === HOST_SESSIONS_OFF', 'hostSessionsOff'],
  ['src/core/session-channel/host-api.ts', 'return m.endsWith(`: ${NOT_OWN_SESSION}`) || m.endsWith(`: ${HOST_SESSIONS_OFF}`)', 'hostHoldsNoneErr'],
  ['src/core/session-channel/companion-host-ops.ts', 'if (why === NOT_OWN_SESSION) return', 'the phone\'s /api/v1 answer for a host that does not run the session (404), apart from routes not up'],
]

/** Modules that judge a host's answer for one session: each must ask the predicates. */
const JUDGES = [
  'src/providers/host-judged-send.ts',
  'src/providers/host-judged-runner.ts',
  'src/providers/host-handover.ts',
  'src/core/session-channel/leader-boot.ts',
  'src/core/sessions/host-history-reads.ts',
]

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/** `m` blanked out, its newlines kept (so offsets still give the line). */
const blank = (m: string): string => m.replace(/[^\n]/g, ' ')

/** The file with its comments, imports and re-exports blanked: what is left is code that may use a code. */
function codeOf(text: string): string {
  return text
    // A block comment from where a line starts (a glob such as '**/*.ts' in a string is no comment).
    .replace(/(^|\n)[ \t]*\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[\s;{}(),])\/\/[^\n]*/g, (m, lead: string) => lead + blank(m.slice(lead.length)))
    .replace(/\bimport\s+(?:type\s+)?\{[^}]*\}\s*from\s*['"][^'"]+['"]/g, blank)
    .replace(/\bexport\s+(?:type\s+)?\{[^}]*\}(?:\s*from\s*['"][^'"]+['"])?/g, blank)
}

const USE = new RegExp(`\\b(?:NOT_OWN_SESSION|HOST_SESSIONS_OFF|${NOT_OWN_SESSION}|${HOST_SESSIONS_OFF})\\b`, 'g')

/** Every use of either code in `text` that is no producer's `error: CODE`: its line number and line. */
function usesOf(text: string): Array<{ line: number; text: string }> {
  const code = codeOf(text)
  const lines = text.split('\n')
  const out: Array<{ line: number; text: string }> = []
  for (const m of code.matchAll(USE)) {
    if (/\berror\s*:\s*['"`]?$/.test(code.slice(Math.max(0, m.index - 40), m.index))) continue
    const line = code.slice(0, m.index).split('\n').length
    out.push({ line, text: lines[line - 1].trim() })
  }
  return out
}

describe('one predicate for "the host holds none of this session"', () => {
  it('says it for both codes, and for a call refused with either; a start\'s refusal and other refusals are not it', () => {
    expect(hostHoldsNone(NOT_OWN_SESSION)).toBe(true)
    expect(hostHoldsNone(HOST_SESSIONS_OFF)).toBe(true)
    expect(hostHoldsNone('busy')).toBe(false)
    expect(hostSessionsOff(HOST_SESSIONS_OFF)).toBe(true)
    expect(hostSessionsOff(NOT_OWN_SESSION)).toBe(false)
    expect(hostHoldsNoneErr(new HostCallError('reinitialize', 'devbox', HOST_SESSIONS_OFF))).toBe(true)
    expect(hostHoldsNoneErr(new Error(`requestTurnCompleteSelfReport on devbox: ${NOT_OWN_SESSION}`))).toBe(true)
    expect(hostHoldsNoneErr(new HostCallError('reinitialize', 'devbox', 'busy'))).toBe(false)
    expect(new HostCallError('reinitialize', 'devbox', HOST_SESSIONS_OFF).message).toBe(`reinitialize on devbox: ${HOST_SESSIONS_OFF}`)
  })

  it('finds every shape of a check, and passes imports, re-exports, producers and comments', () => {
    const shapes = [
      'if (a.error === NOT_OWN_SESSION) x()',
      'if (HOST_SESSIONS_OFF !== why) x()',
      'switch (why) {\n  case NOT_OWN_SESSION:\n    x()\n}',
      'if ([NOT_OWN_SESSION, HOST_SESSIONS_OFF].includes(why)) x()',
      'const CODES = new Set([HOST_SESSIONS_OFF])',
      'const off = a.error ===\n  HOST_SESSIONS_OFF',
      'const r = new RegExp(`busy|${HOST_SESSIONS_OFF}`)',
      `if (/busy|${HOST_SESSIONS_OFF}$/.test(m)) x()`,
      `if (why === '${NOT_OWN_SESSION}') x()`,
      'm.endsWith(`: ${NOT_OWN_SESSION}`)',
    ]
    for (const s of shapes) expect(usesOf(s), s).not.toEqual([])
    const fine = [
      "import { HOST_SESSIONS_OFF, NOT_OWN_SESSION } from './host-api.js'",
      "import {\n  HOST_SESSIONS_OFF,\n  NOT_OWN_SESSION,\n} from './host-api.js'",
      'export { NOT_OWN_SESSION }',
      'return { status: 503, body: { ok: false, error: HOST_SESSIONS_OFF } }',
      '// a check against NOT_OWN_SESSION in words',
      '/** `error: HOST_SESSIONS_OFF` === NOT_OWN_SESSION */',
      "const url = 'http://leader-door' // HOST_SESSIONS_OFF",
    ]
    for (const s of fine) expect(usesOf(s), s).toEqual([])
  })

  it('no file uses either code by itself, outside the lines named on purpose, and every named line is still there', () => {
    const found: string[] = []
    const matched = new Set<number>()
    for (const file of walk(SRC)) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      for (const u of usesOf(fs.readFileSync(file, 'utf8'))) {
        const named = NAMED_ON_PURPOSE.findIndex(([f, piece]) => f === rel && u.text.includes(piece))
        if (named >= 0) matched.add(named)
        else found.push(`${rel}:${u.line}: ${u.text}`)
      }
    }
    expect(found, 'use hostHoldsNone / hostHoldsNoneErr / hostSessionsOff (host-api.ts), or name the line in NAMED_ON_PURPOSE with why').toEqual([])
    expect(NAMED_ON_PURPOSE.filter((_, i) => !matched.has(i)).map(([f, piece]) => `${f}: ${piece}`), 'a named line is gone: drop it from NAMED_ON_PURPOSE').toEqual([])
  })

  it.each(JUDGES)('%s asks the predicate', (rel) => {
    expect(fs.readFileSync(path.join(ROOT, rel), 'utf8')).toMatch(/\b(?:hostHoldsNone(?:Err)?|hostSessionsOff)\(/)
  })
})
