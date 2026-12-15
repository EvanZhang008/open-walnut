/**
 * Ratchet: the account's own home is read from the passwd entry (src/lib/account.ts), never from
 * os.userInfo().homedir, which bun answers with $HOME. A guard that tells a test's or a demo's
 * process (a faked HOME) from the account's own by that value sees the fake home as the real one
 * (2026-12-14: a test's session daemon under a temp HOME took itself for the account's production
 * daemon and left the real /tmp/open-walnut/sessions.json linked into its temp dir).
 *
 * Every read of `.homedir` off os.userInfo() in code that runs (src/, scripts/, plugins, test helpers) is listed here with why it may use $HOME.
 * A new one fails this test: read accountInfo() / knownAccount() / primeAccount() instead.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
/** Where code that runs, or runs a test's processes, lives. */
const SCANNED = ['src', 'scripts', 'tests/helpers', 'tests/setup', 'plugin-store']

/** file (relative to the repo root) → why its read of os.userInfo().homedir stays. */
const ALLOWED: Record<string, string> = {
  // The one reader: on Node, os.userInfo() IS the passwd entry.
  'src/lib/account.ts': 'the Node branch of accountInfo(), where os.userInfo() reads passwd',
  // A terminal's HOME is the daemon's own env, as its sessions' is; nothing is judged by it.
  'src/providers/daemon-standalone.ts': 'the terminal (pty) user: its env HOME, not a guard',
  // Asked only after accountInfo() could not answer: the documented last resort.
  'src/core/search/semantic-default.ts': 'last resort after the passwd lookup failed',
  // A plugin cannot import src/lib/account.ts; under bun its stand-in-home check never fires (its
  // other signals still catch a test copy). Known, to be read from passwd there: remove it then.
  'plugin-store/walnut-rhythm/src/server/test-copy.ts': 'known: the stand-in home check of a plugin',
  // A real-Mac drill script: names the preferences of the HOME it runs under; nothing is judged by it.
  'scripts/leader-switch/real/mac/pref-probe.ts': 'a drill script: the preferences of its own HOME',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p, out) }
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name)) out.push(p)
  }
  return out
}

/**
 * Code lines (comments dropped) that take `.homedir` off an os.userInfo() result: on the same
 * line, or off a name the result was given (`const u = os.userInfo()` ... `u.homedir`).
 */
function homedirReads(text: string): string[] {
  const code = text.split('\n')
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .map((line) => line.replace(/\/\/.*$/, ''))
  const names = [...code.join('\n').matchAll(/\b(\w+)\s*=\s*(?:os\.)?userInfo\([^)]*\)/g)].map((m) => m[1])
  return code.filter((line) => (/userInfo\([^)]*\)/.test(line) && /(\.homedir\b|\{[^}]*\bhomedir\b[^}]*\}\s*=)/.test(line))
    || names.some((n) => new RegExp(`\\b${n}\\.homedir\\b`).test(line)))
}

describe('the account home comes from passwd, never from os.userInfo().homedir', () => {
  const found = new Map<string, string[]>()
  for (const file of SCANNED.flatMap((d) => walk(path.join(ROOT, d)))) {
    const reads = homedirReads(fs.readFileSync(file, 'utf8'))
    if (reads.length > 0) found.set(path.relative(ROOT, file).split(path.sep).join('/'), reads)
  }

  it('no new file reads os.userInfo().homedir', () => {
    const fresh = [...found.keys()].filter((f) => !(f in ALLOWED))
    expect(fresh, `read the home with accountInfo()/knownAccount()/primeAccount() (src/lib/account.ts): ${fresh.join(', ')}`).toEqual([])
  })

  it('each allowed file still has exactly one such read (a second one needs its own reason)', () => {
    for (const [file, reads] of found) if (file in ALLOWED) expect(reads.length, `${file}: ${reads.join(' | ')}`).toBe(1)
  })

  it('the allowlist names only files that still read it (it only shrinks)', () => {
    expect(Object.keys(ALLOWED).filter((f) => !found.has(f))).toEqual([])
  })

  it('the scan sees the shapes it bans', () => {
    // Built from parts: this file names the read only as test data (tests/setup/exec-guard-ratchet.test.ts).
    const H = 'homedir'
    expect(homedirReads(`const h = os.userInfo().${H}`)).toHaveLength(1)
    expect(homedirReads(`  user: () => { const u = os.userInfo(); return { home: u.${H} } },`)).toHaveLength(1)
    expect(homedirReads(`const me = os.userInfo()\nconst dir = path.join(me.${H}, ".cache")`)).toHaveLength(1)
    expect(homedirReads(`const { ${H} } = os.userInfo()`)).toHaveLength(1)
    expect(homedirReads(`const h = os.userInfo({ encoding: 'utf8' }).${H}`)).toHaveLength(1)
    expect(homedirReads(` * os.userInfo().${H} answers $HOME`)).toHaveLength(0)
    expect(homedirReads(`const h = accountInfo().${H}`)).toHaveLength(0)
  })
})
