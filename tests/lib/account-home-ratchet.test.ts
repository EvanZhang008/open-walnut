/**
 * Ratchet: the account's own home and name are read from the passwd entry (src/lib/account.ts),
 * never from os.userInfo(), whose home, name and shell bun answers with $HOME, $USER and $SHELL. A guard that tells a test's or a demo's
 * process (a faked HOME) from the account's own by that value sees the fake home as the real one
 * (2026-12-14: a test's session daemon under a temp HOME took itself for the account's production
 * daemon and left the real /tmp/open-walnut/sessions.json linked into its temp dir).
 *
 * Judged by what is allowed, so no way of writing a home read slips past (a bracket, an optional
 * chain, a name given the result, a destructuring, two lines, a wrapper, a renamed import, a name
 * built at run time): in code that runs (src/, scripts/, plugins, test helpers and setup)
 * os.userInfo() is used only as `userInfo().uid` or `.gid`, the two fields the env cannot fake, and
 * the os module is never read by a computed key. Every other code line naming `userInfo`, or reading
 * the os module by `[...]`, Reflect or Object, is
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
  // The terminal (pty) user, whose HOME and SHELL are the daemon's own env; the core reads passwd's shell apart.
  'src/providers/daemon-standalone.ts': { lines: 1, why: 'the terminal user (its env HOME, not a guard)' },
  // Asked only after accountInfo() could not answer: the documented last resort.
  'src/core/search/semantic-default.ts': { lines: 1, why: 'passwd first; os.userInfo() only as the last resort after that lookup failed' },
  // A real-Mac drill script: names the preferences of the HOME it runs under; nothing is judged by it.
  'scripts/leader-switch/real/mac/pref-probe.ts': { lines: 1, why: 'a drill script: the preferences of its own HOME' },
  // Who cleared a flaky test's entry: a label in a log row, nothing is judged by it.
  'scripts/flaky-log.mjs': { lines: 1, why: 'a label for a log row' },
  // Wraps the call to give the account's name (USER) to code that asks bun for it: passes every other field on, reads none.
  'src/lib/account-env.ts': { lines: 3, why: 'gives os.userInfo() the username the service was started for; its home is never read' },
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

/** A use of os.userInfo() that reads nothing the env fakes: its uid or gid. */
const ALLOWED_USE = /\buserInfo\([^()]*\)\s*\.\s*(uid|gid)\b/g
const OS_MODULE = String.raw`['"](?:node:)?os['"]`

/** The names a file gives the os module (a default or namespace import, a require, a dynamic import). */
function osModuleNames(code: string): string[] {
  // `os` always: a file may read it by a name it imported elsewhere, and no other `os` is in this code.
  const names = new Set<string>(['os'])
  for (const m of code.matchAll(new RegExp(String.raw`import\s+(?:\*\s+as\s+)?(\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*${OS_MODULE}`, 'g'))) names.add(m[1]!)
  for (const m of code.matchAll(new RegExp(String.raw`(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:import|require)\(\s*${OS_MODULE}\s*\)`, 'g'))) names.add(m[1]!)
  return [...names]
}

/** The code lines (comments dropped) naming `userInfo` other than as an allowed field read, or reading the os module by a computed key. */
function homedirReads(text: string): string[] {
  const code = stripComments(text)
  const computed = osModuleNames(code).map((n) => new RegExp(String.raw`(?<![\w.])${n}\s*\??\.?\s*\[|\b(?:Reflect|Object)\.\w+\(\s*${n}\s*[,)]|\}\s*=\s*${n}\b(?!\s*\.)`))
  const inline = new RegExp(String.raw`(?:import|require)\(\s*${OS_MODULE}\s*\)\s*\)?\s*\[`)
  return code.split('\n').filter((line) => /\buserInfo\b/.test(line.replace(ALLOWED_USE, ''))
    || inline.test(line) || computed.some((re) => re.test(line) && (!/\}\s*=/.test(line) || /\{[^}]*\[/.test(line))))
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
    const U = 'username'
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
      `const n = os.userInfo().${U}`,
      `const { shell } = os.userInfo()`,
      // A name built at run time.
      `const h = os['user' + 'Info']().${H}`,
      `const h = os?.['user' + 'Info']().${H}`,
      `const f = Reflect.get(os, 'userIn' + 'fo')\nconst h = f().${H}`,
      `const f = Object.getOwnPropertyDescriptor(os, 'userIn' + 'fo')`,
      `const { ['user' + 'Info']: f } = os`,
      `import * as o from 'node:os'\nconst h = o['user' + 'Info']().${H}`,
      `const o = await import('node:os')\nconst h = o[k]().${H}`,
      `const o = require('os')\nconst h = o[k]().${H}`,
      `const h = (await import('node:os'))['user' + 'Info']().${H}`,
    ]
    for (const s of shapes) expect(homedirReads(s).length, s).toBeGreaterThan(0)
    expect(homedirReads(`// os.userInfo().${H} answers $HOME\nconst h = os.homedir()`)).toEqual([])
    expect(homedirReads(`const h = accountInfo().${H}`)).toEqual([])
    expect(homedirReads('const uid = os.userInfo().uid\nconst gid = os.userInfo({ encoding: "utf8" }).gid')).toEqual([])
    // Other names with a bracket, and the module's plain fields, are not a read.
    expect(homedirReads(`import os from 'node:os'\nconst a = list[0]\nconst { tmpdir } = os\nconst cpus = os.cpus()[0]\nconst x = hosts[os.hostname()]\nconst nics = Object.values(os.networkInterfaces())`)).toEqual([])
  })
})
