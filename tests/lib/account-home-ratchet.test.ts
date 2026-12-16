/**
 * Ratchet: the account's own home is read from the passwd entry (src/lib/account.ts), never from
 * os.userInfo() home, which bun answers with $HOME. A guard that tells a test's or a demo's
 * process (a faked HOME) from the account's own by that value sees the fake home as the real one
 * (2026-12-14: a test's session daemon under a temp HOME took itself for the account's production
 * daemon and left the real /tmp/open-walnut/sessions.json linked into its temp dir).
 *
 * Judged by what is allowed, so no way of writing a home read slips past (a bracket, an optional
 * chain, a name given the result, a destructuring, two lines, a wrapper, a renamed import): in code
 * that runs (src/, scripts/, plugins, test helpers and setup) os.userInfo() is used only as
 * `userInfo().uid`, `.gid`, `.username` or `.shell`. Every other code line naming `userInfo` is
 * listed here per file, with why and how many, so a second one in a listed file fails too. A new one
 * fails this test: read accountInfo() / knownAccount() / primeAccount() instead. What no source scan
 * sees, the behavioural guard does: tests/providers/daemon-fallback-dir-twins-e2e.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { stripComments } from '../helpers/daemon-import-graph.js'

const ROOT = path.resolve(__dirname, '../..')
/** Where code that runs, or runs a test's processes, lives. */
const SCANNED = ['src', 'scripts', 'tests/helpers', 'tests/setup', 'plugin-store']

/** file (relative to the repo root) → its other `userInfo` code lines, and why they stay. */
const ALLOWED: Record<string, { lines: number; why: string }> = {
  // The one reader: on Node, os.userInfo() IS the passwd entry.
  'src/lib/account.ts': { lines: 1, why: 'the Node branch of accountInfo(), where os.userInfo() reads passwd' },
  // The service-unit check (name and uid) and the terminal (pty) user, whose HOME is the daemon's own env.
  'src/providers/daemon-standalone.ts': { lines: 2, why: 'the unit check (name, uid) and the terminal user (its env HOME, not a guard)' },
  // Asked only after accountInfo() could not answer: the documented last resort.
  'src/core/search/semantic-default.ts': { lines: 1, why: 'passwd first; os.userInfo() only as the last resort after that lookup failed' },
  // A plugin cannot import src/lib/account.ts; under bun its stand-in-home check never fires (its
  // other signals still catch a test copy). Known, to be read from passwd there: remove it then.
  'plugin-store/walnut-rhythm/src/server/test-copy.ts': { lines: 1, why: 'known: the stand-in home check of a plugin' },
  // A real-Mac drill script: names the preferences of the HOME it runs under; nothing is judged by it.
  'scripts/leader-switch/real/mac/pref-probe.ts': { lines: 1, why: 'a drill script: the preferences of its own HOME' },
  // Scans test files for this very read.
  'tests/setup/exec-guard-ratchet.test.ts': { lines: 1, why: 'a ratchet whose pattern names it' },
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p, out) }
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name)) out.push(p)
  }
  return out
}

/** A use of os.userInfo() that reads no home: one of the fields the env cannot fake on its own. */
const ALLOWED_USE = /\buserInfo\([^()]*\)\s*\.\s*(uid|gid|username|shell)\b/g

/** The code lines (comments dropped) naming `userInfo` other than as an allowed field read. */
function homedirReads(text: string): string[] {
  return stripComments(text).split('\n').filter((line) => /\buserInfo\b/.test(line.replace(ALLOWED_USE, '')))
}

describe('the account home comes from passwd, never from os.userInfo() home', () => {
  const found = new Map<string, string[]>()
  for (const file of SCANNED.flatMap((d) => walk(path.join(ROOT, d)))) {
    const reads = homedirReads(fs.readFileSync(file, 'utf8'))
    if (reads.length > 0) found.set(path.relative(ROOT, file).split(path.sep).join('/'), reads)
  }

  it('no new file reads os.userInfo() home', () => {
    const fresh = [...found.keys()].filter((f) => !(f in ALLOWED))
    expect(fresh, `read the home with accountInfo()/knownAccount()/primeAccount() (src/lib/account.ts): ${fresh.join(', ')}`).toEqual([])
  })

  it('a listed file has exactly the lines listed (a new one needs its own reason)', () => {
    for (const [file, reads] of found) if (file in ALLOWED) expect(reads.length, `${file}: ${reads.map((l) => l.trim()).join(' | ')}`).toBe(ALLOWED[file]!.lines)
  })

  it('the allowlist names only files that still read it (it only shrinks)', () => {
    expect(Object.keys(ALLOWED).filter((f) => !found.has(f))).toEqual([])
  })

  it('the scan sees every shape of the read', () => {
    // Built from parts: this file names the read only as test data (tests/setup/exec-guard-ratchet.test.ts).
    const H = 'homedir'
    const shapes = [
      `const h = os.userInfo().${H}`,
      `const h = os.userInfo()['${H}']`,
      `const u = os.userInfo()\nconst h = u?.${H}`,
      `const u = os.userInfo()\nconst { ${H} } = u`,
      `const h = os\n  .userInfo()\n  .${H}`,
      `const me = () => os.userInfo()\nconst h = me().${H}`,
      `const h = pick(os.userInfo())\nfunction pick(u) { return u.${H} }`,
      `import { userInfo as who } from 'node:os'\nconst h = who().${H}`,
      `const h = os.userInfo({ encoding: 'utf8' }).${H}`,
    ]
    for (const s of shapes) expect(homedirReads(s).length, s).toBeGreaterThan(0)
    expect(homedirReads(`// os.userInfo().${H} answers $HOME\nconst h = os.homedir()`)).toEqual([])
    expect(homedirReads(`const h = accountInfo().${H}`)).toEqual([])
    expect(homedirReads('const uid = os.userInfo().uid\nconst who = os.userInfo({ encoding: "utf8" }).username')).toEqual([])
  })
})
