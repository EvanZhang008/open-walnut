/**
 * Hook tests start each shell as the CLI's /bin/sh would be (tests/helpers/hook-shells.ts says why).
 *
 * 2026-12-15: the readback hook tests ran /bin/zsh as itself on a host that has zsh, and its "no
 * matches found" for a glob with no match failed every call, while Claude Code runs every hook with
 * `/bin/sh -c`. Class guard: a hook test lists no shells of its own and starts no hook shell by its
 * own path; and every shell, started through asSh, is in its POSIX mode under each spawn API.
 */
import { describe, it, expect } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'

const ROOT = path.resolve(__dirname, '../..')
const NO_MATCH = '/no-such-folder-hook-shells/*.none'
// A glob with no match stays as it is, and the name in $0 says how the shell was started.
const PROBE = `for x in ${NO_MATCH}; do printf '%s' "$x"; done; printf ' %s' "\${0##*/}"`
const WANT = `${NO_MATCH} sh`
/** Tests of a shell that is no hook's: they keep their own list. */
const NOT_HOOKS: Record<string, string> = {
  // The Bash tool runs a command in the user's own login shell, zsh started as zsh.
  'tests/providers/session-shell.test.ts': 'the preamble of the session shell',
}

function testFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : testFiles(p)
    // Shared helpers too (readback-session.ts starts the readback hook's shells for its tests).
    return /\.ts$/.test(e.name) && !p.endsWith(path.join('helpers', 'hook-shells.ts')) ? [p] : []
  })
}

describe('hook shells', () => {
  it('every shell here runs as sh: a glob with no match goes through, under spawnSync and execFile', async () => {
    expect(HOOK_SHELLS).toContain('/bin/sh')
    for (const shell of HOOK_SHELLS) {
      const r = spawnSync(asSh(shell), ['-c', PROBE], { encoding: 'utf8' })
      expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }, shell).toEqual({ status: 0, stdout: WANT, stderr: '' })
      const out = await new Promise<string>((resolve, reject) => execFile(asSh(shell), ['-c', PROBE], { encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(stdout))))
      expect(out, shell).toBe(WANT)
    }
  })

  it('no hook test lists its own shells or starts a hook shell by its own path', () => {
    const own: string[] = []
    const raw: string[] = []
    for (const f of testFiles(path.join(ROOT, 'tests'))) {
      const text = fs.readFileSync(f, 'utf8')
      const rel = path.relative(ROOT, f)
      if (!(rel in NOT_HOOKS) && /\bSHELLS\s*=\s*\[[^\]]*'\/bin\/zsh'/.test(text)) own.push(rel)
      if (!/helpers\/hook-shells\.js'/.test(text)) continue
      // Any shell-like first argument (shell, sh, SHELLS[0], HOOK_SHELLS[i], aShell...) not wrapped in asSh().
      for (const m of text.matchAll(/\b(?:spawnSync|spawn|execFileSync|execFile)\(\s*([A-Za-z_$][\w$]*)(?:\[[^\]]*\])?!?\s*,/g)) {
        if (/shell/i.test(m[1]!) || m[1] === 'sh') raw.push(`${rel}: ${m[0]}`)
      }
    }
    expect(own, 'a list of shells of its own: use HOOK_SHELLS from tests/helpers/hook-shells.ts').toEqual([])
    expect(raw, 'a hook shell started by its own path: start asSh(shell)').toEqual([])
  })
})
