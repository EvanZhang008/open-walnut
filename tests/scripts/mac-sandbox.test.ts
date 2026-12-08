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
    const removed = t.indexOf('rm -rf "$DW"\n')
    expect(control).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(control)
    expect(removed).toBeGreaterThan(refused)
    expect(t).toMatch(/if SBX \/bin\/sh -c "echo x > '\$DW\/sandboxed'" 2>\/dev\/null \|\| \[ -e "\$DW\/sandboxed" \]; then no "a file outside the root cannot be written"/)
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
