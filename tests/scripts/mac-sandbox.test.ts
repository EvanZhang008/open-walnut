/**
 * The sandbox profile of the rehearsal's processes on a Mac (scripts/leader-switch/mac-sandbox.ts): its text is checked here
 * (every deny is present, the order puts the specific deny after the broad allow, paths are plain); that macOS applies it as
 * written is proven only on the Mac, by real/mac/prepare.sh's self test on decoys, whose output judgeSelfTest reads.
 */
import { describe, expect, it } from 'vitest'
import { DENIED_PROGRAMS, denyFolders, judgeSelfTest, renderSandboxProfile, SELFTEST_CHECKS, writeAllowed } from '../../scripts/leader-switch/mac-sandbox.js'

const o = { root: '/private/tmp/wrb-ab12cd', home: '/Users/sam', neverPorts: [3456, 3457], decoy: { dir: '/private/tmp/wrb-ab12cd/decoy/home', port: 41000, exec: '/private/tmp/wrb-ab12cd/decoy/bin/tool' } }

describe('renderSandboxProfile', () => {
  const sb = renderSandboxProfile(o)
  it('denies the account\'s real data, keys, Keychains and LaunchAgents, read and write', () => {
    for (const f of denyFolders('/Users/sam')) expect(sb).toContain(`(deny file-read* file-write* (subpath "${f}"))`)
    expect(denyFolders('/Users/sam')).toEqual(expect.arrayContaining(['/Users/sam/.open-walnut', '/Users/sam/.claude', '/Users/sam/.ssh', '/Users/sam/Library/Keychains', '/Users/sam/Library/LaunchAgents']))
  })
  it('red: denies the caches of the Mac\'s own land and deploy pipeline too (the evidence judge takes their files as the pipeline\'s only because the run cannot write them)', () => {
    for (const f of ['/Users/sam/.cache/walnut-cloud', '/Users/sam/.cache/open-walnut']) expect(sb).toContain(`(deny file-read* file-write* (subpath "${f}"))`)
  })
  it('denies every program that makes sound, asks for a Keychain, changes power, or installs a launchd job', () => {
    for (const p of ['/usr/bin/say', '/usr/bin/afplay', '/usr/bin/security', '/usr/bin/osascript', '/usr/bin/pmset', '/bin/launchctl', '/usr/bin/sudo']) expect(DENIED_PROGRAMS).toContain(p)
    for (const p of DENIED_PROGRAMS) expect(sb).toContain(`(deny process-exec (literal "${p}"))`)
  })
  it('allows loopback and unix sockets under the root only, and denies the production\'s ports after the allow (the last matching rule wins)', () => {
    expect(sb).toContain('(deny network-bind)')
    expect(sb).toContain('(allow network-bind (local ip "localhost:*") (local unix-socket (subpath "/private/tmp/wrb-ab12cd")))')
    expect(sb).toContain('(allow network-outbound (remote ip "localhost:*") (remote unix-socket (subpath "/private/tmp/wrb-ab12cd"))')
    // No unix socket of anything else (the production\'s, the person\'s ssh control path): a bare unix-socket filter is never there.
    expect(sb).not.toMatch(/unix-socket\)/)
    for (const dir of ['network-outbound (remote', 'network-bind (local']) {
      const allow = sb.indexOf(`(allow ${dir} ip "localhost:*")`)
      expect(allow).toBeGreaterThan(0)
      for (const p of [3456, 3457]) expect(sb.indexOf(`(deny ${dir} ip "localhost:${p}"))`)).toBeGreaterThan(allow)
    }
    expect(sb.indexOf('(deny network-bind)')).toBeLessThan(sb.indexOf('(allow network-bind'))
    expect(sb).not.toMatch(/allow network-(outbound|bind|inbound)\s*\)/)
  })
  it('also denies the production\'s state and share folders and its config folder', () => {
    for (const f of ['/Users/sam/.local/state/open-walnut', '/Users/sam/.local/share/open-walnut', '/Users/sam/.config/walnut']) expect(sb).toContain(`(deny file-read* file-write* (subpath "${f}"))`)
  })
  it('the decoys have the same rules as the real things (what the self test tries)', () => {
    expect(sb).toContain('(deny file-read* file-write* (subpath "/private/tmp/wrb-ab12cd/decoy/home"))')
    expect(sb).toContain('(deny network-outbound (remote ip "localhost:41000"))')
    expect(sb).toContain('(deny process-exec (literal "/private/tmp/wrb-ab12cd/decoy/bin/tool"))')
    const bare = renderSandboxProfile({ ...o, decoy: undefined })
    expect(bare).not.toContain('decoy')
  })
  it('refuses a path that could break out of a string or is not absolute', () => {
    for (const home of ['/Users/s"am', '/Users/sam)', 'relative', '/Users/sam\n(allow default)']) expect(() => renderSandboxProfile({ ...o, home })).toThrow(/absolute and plain/)
  })
  it('red: denies every write but the run\'s root, the per-user temp and cache folders and the needed device nodes; the folder denies still come after', () => {
    const lines = sb.split('\n')
    const deny = lines.indexOf('(deny file-write*)')
    expect(deny).toBeGreaterThan(lines.indexOf('(allow default)'))
    const allows = lines.filter((l) => l.startsWith('(allow file-write*'))
    expect(allows).toEqual(writeAllowed(o.root).map((w) => `(allow file-write* ${w.rule})`))
    for (const a of allows) expect(lines.indexOf(a)).toBeGreaterThan(deny)
    expect(allows[0]).toBe('(allow file-write* (subpath "/private/tmp/wrb-ab12cd"))')
    for (const dev of ['"/dev/null"', '"/dev/dtracehelper"', '"/dev/tty"']) expect(allows.join('\n')).toContain(dev)
    // Nothing wider: no allow of /private/tmp, the home, or every path.
    expect(allows.join('\n')).not.toMatch(/subpath "\/private\/tmp"\)|subpath "\/Users|subpath "\/"\)|\(allow file-write\*\)/)
    for (const w of writeAllowed(o.root)) expect(w.why.length).toBeGreaterThan(10)
    // The data folders' read and write deny comes after the write allows (the last matching rule wins).
    const lastAllow = Math.max(...allows.map((a) => lines.indexOf(a)))
    for (const f of denyFolders('/Users/sam')) expect(lines.indexOf(`(deny file-read* file-write* (subpath "${f}"))`)).toBeGreaterThan(lastAllow)
    // The write decoy beside the root (S5) is not under the root's rule: a sibling, not a child.
    expect(SELFTEST_CHECKS).toEqual(expect.arrayContaining(['control: a file outside the root can be written outside the sandbox', 'a file outside the root cannot be written']))
  })
  it('red: denies every preference write (cfprefsd writes ~/Library/Preferences for the caller, outside the file rules), and allows no per-user folder but T and C', () => {
    const lines = sb.split('\n')
    expect(lines.indexOf('(deny user-preference-write)')).toBeGreaterThan(lines.indexOf('(allow default)'))
    expect(sb).not.toMatch(/\(allow user-preference-write/)
    expect(SELFTEST_CHECKS).toEqual(expect.arrayContaining(['control: a preference can be written outside the sandbox', 'a preference cannot be written']))
    // The 0 folder (DARWIN_USER_DIR) is written by the system's services (lsd, ...) for a process, not by it.
    expect(writeAllowed(o.root).map((w) => w.rule)).toContain('(regex #"^/private/var/folders/[^/]+/[^/]+/(T|C)/")')
    expect(sb).not.toMatch(/\(T\|C\|0\)/)
  })
  it('starts with allow default and never ends with an allow of everything', () => {
    expect(sb.split('\n')[0]).toBe('(version 1)')
    expect(sb).toContain('(allow default)')
    expect(sb).not.toMatch(/\(allow network\*\)/)
  })
})

describe('the Mac\'s S5 tries the write rule on a decoy beside the root (real/mac/prepare.sh)', () => {
  it('red: makes <root>-decoy-w, writes there outside the sandbox (the control) and under it (refused), and removes it at once', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const t = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac/prepare.sh'), 'utf8')
    expect(t).toContain('DW="$ROOT-decoy-w"')
    const control = t.indexOf('ok "control: a file outside the root can be written outside the sandbox"')
    const refused = t.indexOf('ok "a file outside the root cannot be written"')
    const removed = t.indexOf('rm -rf "$DW" "$ROOT/tmp/dw-ran"\n')
    expect(control).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(control)
    expect(removed).toBeGreaterThan(refused)
  })
})

describe('the Mac\'s S5 tries the preference rule on a decoy domain, and a refusal counts only when the sandboxed try ran (real/mac/prepare.sh)', () => {
  const read = async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    return fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac/prepare.sh'), 'utf8')
  }
  it('red: the write decoy\'s refusal is a PASS only with the marker the sandboxed shell wrote in the root before its write', async () => {
    const t = await read()
    expect(t).toMatch(/SBX \/bin\/sh -c "echo ran > '\$ROOT\/tmp\/dw-ran'; echo x > '\$DW\/sandboxed'"/)
    expect(t).toMatch(/if \[ -s "\$ROOT\/tmp\/dw-ran" \] && \[ ! -e "\$DW\/sandboxed" \]; then ok "a file outside the root cannot be written"/)
    // The fake Mac's S5 the same (its marker in the root's run folder).
    const fs = await import('node:fs')
    const path = await import('node:path')
    const f = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/fake-mac/prepare.sh'), 'utf8')
    expect(f).toMatch(/SBX \/bin\/sh -c "echo ran > '\$R\/run\/dw-ran'; echo x > '\$DW\/sandboxed'"/)
    expect(f).toMatch(/if \[ -s "\$R\/run\/dw-ran" \] && \[ ! -e "\$DW\/sandboxed" \]; then ok "a file outside the root cannot be written"/)
  })
  it('red: sets a key of <root\'s name>-decoy-p outside the sandbox (the control, read back), tries it under the sandbox (with a ran marker), reads it back absent, and clears the domain', async () => {
    const t = await read()
    expect(t).toContain('DP="$(basename "$ROOT")-decoy-p"')
    const control = t.indexOf('ok "control: a preference can be written outside the sandbox"')
    const refused = t.indexOf('ok "a preference cannot be written"')
    const cleared = t.lastIndexOf('PB clear "$DP"')
    expect(control).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(control)
    expect(cleared).toBeGreaterThan(refused)
    // The account's own HOME: the try must be the one the control showed to work, the sandbox its only difference.
    expect(t).toMatch(/SBX \/usr\/bin\/env HOME="\$HOME" "\$BUN" "\$PP" set "\$DP" sandboxed --ran "\$ROOT\/tmp\/dp-ran"/)
    expect(t).toMatch(/if \[ -s "\$ROOT\/tmp\/dp-ran" \] && \[ "\$\(PB get "\$DP" sandboxed 2>\/dev\/null\)" = absent \]; then ok "a preference cannot be written"/)
  })
  it('red: the preference probe touches only a decoy domain of a run root (wrb-<hex>-decoy-p), and refuses off a Mac', async () => {
    const { prefProbeRefusal } = await import('../../scripts/leader-switch/real/mac/pref-probe.js')
    expect(prefProbeRefusal(['get', 'wrb-ab12cd-decoy-p', 'control'], 'darwin')).toBeNull()
    expect(prefProbeRefusal(['set', 'wrb-ab12cd-decoy-p', 'sandboxed', '--ran', '/private/tmp/wrb-ab12cd/tmp/dp-ran'], 'darwin')).toBeNull()
    expect(prefProbeRefusal(['clear', 'wrb-ab12cd-decoy-p'], 'darwin')).toBeNull()
    for (const d of ['com.apple.finder', 'wrb-ab12cd', 'wrb-ab12cd-decoy-p.x', '-g', 'NSGlobalDomain', 'wrb-AB12CD-decoy-p']) expect(prefProbeRefusal(['set', d, 'x'], 'darwin'), d).toMatch(/only a decoy domain/)
    expect(prefProbeRefusal(['set', 'wrb-ab12cd-decoy-p', 'other'], 'darwin')).toMatch(/key/)
    expect(prefProbeRefusal(['get', 'wrb-ab12cd-decoy-p', 'control'], 'linux')).toMatch(/only on a Mac/)
    // The cleanup clears a decoy prepare left (a Mac's only: the refusal above holds it).
    const fs = await import('node:fs')
    const path = await import('node:path')
    const c = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac/cleanup.ts'), 'utf8')
    expect(c).toContain("const PREF_DECOY = { refused: (d: string) => prefProbeRefusal(['clear', d]), exists: (d: string) => fs.existsSync(prefDecoyPlist(d)), clear: clearPrefDecoy }")
    expect(c).toContain('const pd = o.prefDecoy ?? PREF_DECOY')
  })
})

describe('the self test\'s decoy names have one spelling (mac-written.ts selfTestDecoys), the shell scripts\' too', () => {
  it('red: the write decoy, the preference domain and its plist from the root, and every script spells them the same', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { execFileSync } = await import('node:child_process')
    const { selfTestDecoys } = await import('../../scripts/leader-switch/mac-written.js')
    const { prefDecoyPlist } = await import('../../scripts/leader-switch/real/mac/pref-probe.js')
    const R = '/private/tmp/wrb-ab12cd'
    const d = selfTestDecoys(`${R}/`)
    expect(d).toMatchObject({ write: `${R}-decoy-w`, prefDomain: 'wrb-ab12cd-decoy-p' })
    expect(d.prefPlist('/Users/sam/')).toBe('/Users/sam/Library/Preferences/wrb-ab12cd-decoy-p.plist')
    // pref-probe's plist is the same spelling under the account's home (its own reading of it; this test reads no home).
    const plist = prefDecoyPlist(d.prefDomain)
    expect(plist).toBe(d.prefPlist(path.dirname(path.dirname(path.dirname(plist)))))
    expect(plist.endsWith('/Library/Preferences/wrb-ab12cd-decoy-p.plist')).toBe(true)
    const line = (f: string, re: RegExp) => { const m = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real', f), 'utf8').match(re); expect(m, `${f} ${re}`).not.toBeNull(); return m![0] }
    const sh = (setup: string, expr: string) => execFileSync('/bin/sh', ['-c', `${setup}\nprintf '%s' "${expr}"`], { encoding: 'utf8' })
    expect(sh(`ROOT=${R}\n${line('mac/prepare.sh', /^DW=.*$/m)}`, '$DW')).toBe(d.write)
    expect(sh(`ROOT=${R}\n${line('mac/prepare.sh', /^DP=.*$/m)}`, '$DP')).toBe(d.prefDomain)
    expect(sh(`R=${R}\n${line('fake-mac/prepare.sh', /^DW=.*$/m)}`, '$DW')).toBe(d.write)
    const awk = line('mac/sandbox-denials.sh', /^awk .*$/m)
    // Each -v value as the shell word it is (up to the next -v): assigned, then printed.
    const word = (v: string) => awk.split(` -v ${v}=`)[1]!.split(' -v ')[0]!
    expect(sh(`ROOT=${R}/\nx=${word('decoyw')}`, '$x')).toBe(`${d.write}/`)
    expect(sh(`ROOT=${R}/\nx=${word('decoyp')}`, '$x')).toBe(d.prefDomain)
  })
})

describe('judgeSelfTest', () => {
  const pass = SELFTEST_CHECKS.map((c) => `selftest: PASS ${c}`).join('\n')
  it('passes when every check passed', () => { expect(judgeSelfTest(`prepare: all passed\n${pass}\n`)).toEqual({ ok: true, missing: [], failed: [] }) })
  it('red: one failed check fails it, named', () => {
    const r = judgeSelfTest(pass.replace('PASS connect to the decoy port is denied', 'FAIL connect to the decoy port is denied'))
    expect(r.ok).toBe(false)
    expect(r.failed).toEqual(['connect to the decoy port is denied'])
  })
  it('red: a check that never printed fails it too (a self test that did not run proves nothing)', () => {
    const r = judgeSelfTest(pass.split('\n').slice(1).join('\n'))
    expect(r.ok).toBe(false)
    expect(r.missing).toEqual([SELFTEST_CHECKS[0]])
    expect(judgeSelfTest('').ok).toBe(false)
  })
})
