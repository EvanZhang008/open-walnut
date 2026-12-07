/**
 * Ratchet: no file of src (or the rehearsal's scripts/leader-switch) runs a program that is setuid or setgid on macOS by its
 * absolute path, nor a bare `ps` with a PATH pinned to the system folders. Under the leader-switch rehearsal's sandbox on a Mac,
 * macOS refuses every such exec (`deny(1) forbidden-exec-sugid`: Mac run 312589, five of them, from /bin/ps), and a caller that
 * swallows the error reads an empty process table. `ps` goes through src/utils/ps-program.ts (psProgram: the rehearsal points it
 * at its root's ps, the ps broker's client; psProgramOr('ps') where a caller pins a PATH and runs a bare ps, which it keeps unset) or by its bare
 * name on the caller's own PATH, which the rehearsal starts with the root's bin.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../..')

/** Programs macOS ships setuid or setgid (its /bin, /usr/bin, /usr/sbin, /usr/libexec). */
const MAC_SUGID = ['/bin/ps', '/usr/bin/top', '/usr/bin/at', '/usr/bin/atq', '/usr/bin/atrm', '/usr/bin/batch', '/usr/bin/crontab', '/usr/bin/login', '/usr/bin/newgrp', '/usr/bin/quota', '/usr/bin/su', '/usr/bin/sudo', '/usr/sbin/traceroute', '/usr/sbin/traceroute6', '/usr/bin/wall', '/usr/bin/write', '/usr/sbin/postdrop', '/usr/sbin/postqueue', '/usr/libexec/authopen', '/usr/libexec/security_authtrampoline']

/** Each kept use, with why the rehearsal's sandbox never needs it to run. */
const ALLOWED: Record<string, string[]> = {
  // The one place the path is named.
  'src/utils/ps-program.ts': ['/bin/ps'],
  // The profile's own list of programs it denies (never run).
  'scripts/leader-switch/mac-sandbox.ts': ['/usr/bin/crontab', '/usr/bin/sudo'],
  // The ps broker of the Mac rehearsal runs the real /bin/ps OUTSIDE the sandbox (a host_exec job of its own, the sheet's S4b),
  // for the sandboxed side's ps client (mac-ps-broker.ts): the one program that execs it, never from under the sandbox.
  'scripts/leader-switch/real/mac/ps-broker.ts': ['/bin/ps'],
  // `sudo -n pmset`: the rehearsal's profile denies sudo (mac-sandbox.ts DENIED_PROGRAMS); a keep-awake that cannot run is its answer.
  'src/core/keep-awake.ts': ['/usr/bin/sudo'],
}

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...files(rel)) }
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name)) out.push(rel)
  }
  return out
}

/** Comments are dropped (a `/bin/ps` in prose is no exec); a quoted path is a use. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

describe('no exec of a macOS setuid program by its absolute path outside src/utils/ps-program.ts', () => {
  const all = [...files('src'), ...files('scripts/leader-switch')]
  it('finds the files it scans', () => {
    expect(all.length).toBeGreaterThan(500)
    expect(all).toContain('src/utils/ps-program.ts')
  })
  it('names each one only where it is allowed', () => {
    const found: string[] = []
    for (const f of all) {
      const text = code(fs.readFileSync(path.join(REPO, f), 'utf8'))
      for (const p of MAC_SUGID) {
        if (!new RegExp(`['"\`]${p.replace(/\//g, '\\/')}['"\`]`).test(text)) continue
        if (!(ALLOWED[f] ?? []).includes(p)) found.push(`${f}: ${p}`)
      }
    }
    expect(found).toEqual([])
  })
  it('runs no ps from a shell line with a PATH pinned to the system folders (`PATH=/bin:/usr/bin ps`)', () => {
    const found: string[] = []
    for (const f of all) {
      fs.readFileSync(path.join(REPO, f), 'utf8').split('\n').forEach((l, i) => { if (/PATH=\/[^\s'"`]*\s+(?:exec\s+)?ps\s/.test(l)) found.push(`${f}:${i + 1}`) })
    }
    expect(found).toEqual([])
  })
  it('runs no bare ps in a file that pins a PATH to the system folders in an env of its own (a constant, a base env)', () => {
    // Each file kept, with why its pinned PATH never reaches one of its bare `ps` runs in the rehearsal's daemon or server.
    const KEPT: Record<string, string> = {}
    const found: string[] = []
    for (const f of all) {
      const text = code(fs.readFileSync(path.join(REPO, f), 'utf8'))
      if (/['"]ps['"]\s*,/.test(text) && /PATH:\s*['"`]\/[^'"`]*['"`]/.test(text) && !(f in KEPT)) found.push(f)
    }
    expect(found).toEqual([])
  })
  it('runs no bare ps with a PATH pinned to the system folders (that PATH finds the setuid /bin/ps)', () => {
    const found: string[] = []
    for (const f of all) {
      code(fs.readFileSync(path.join(REPO, f), 'utf8')).split('\n').forEach((l, i) => {
        if (/['"]ps['"]\s*,/.test(l) && /PATH:\s*['"`]/.test(l)) found.push(`${f}:${i + 1}`)
      })
    }
    expect(found).toEqual([])
  })
})
