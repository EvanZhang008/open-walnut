/**
 * Ratchet: a leader-switch rehearsal's machine B asks no keychain and connects to nothing outside the host
 * (src/utils/rehearsal-offline.ts, WALNUT_REHEARSAL_OFFLINE=1). Mac run c7a0ba: the sandbox denied B's daemon /usr/bin/security
 * and *:443. The fake Mac runs B on Linux, where the darwin-only keychain branch and the sandbox's network rule are not reached
 * (fake-mac-sandbox.ts, fidelity), so the guard is here and in the units (tests/providers/claude-check-core.test.ts,
 * tests/providers/host-facts-core.test.ts, tests/core/vault/rehearsal-offline-vault.test.ts):
 *  - every call of the keychain program (`security`) in src sits in a file that tests the flag, or goes through the vault's
 *    runner, which does; a new caller fails here until it does too;
 *  - the daemon's known automatic outward probes (host.facts, host.endpoint) test it; this locks only those: the network guard is
 *    the sandbox, which refuses B every outward connection and makes each one a run denial;
 *  - the rehearsal sets it for B (the agent, and B's daemon and servers, whose env is made afresh), and nothing in src sets it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { agentEnvFor, B_MAC_ENV } from '../../scripts/leader-switch/mac-dial.js'
import { isThrowawayDataDir, keepAwakeAllowed } from '../../src/core/helper-build.js'
import { DENIED_PROGRAMS } from '../../scripts/leader-switch/mac-sandbox.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const FLAG = 'WALNUT_REHEARSAL_OFFLINE'

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...files(rel)) }
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name)) out.push(rel)
  }
  return out
}
/** Comments dropped: a `security` in prose is no call. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const read = (f: string) => code(fs.readFileSync(path.join(REPO, f), 'utf8'))
/** The keychain program as a call's first argument: `run('/usr/bin/security', [...])`, `execFile('security', [...])`, or as a line of its own before its argument list. */
const KEYCHAIN_CALL = /['"`](?:\/usr\/bin\/)?security['"`]\s*,\s*(?:\[|[A-Za-z_$])/
const VAULT_CALL = /runVaultHelper\(\s*['"`](?:\/usr\/bin\/)?security['"`]/
const testsFlag = (text: string) => text.includes(FLAG) || /\brehearsalOffline\(/.test(text)
/** How many lines before a call its own flag test may stand (the top of the function that runs it). */
const GUARD_LINES = 12
/**
 * Each call of the keychain program in `text` (a literal name or path, or a constant that holds one: `const SECURITY_BIN =
 * '/usr/bin/security'` then `run(SECURITY_BIN, ...)`) whose own lines before it hold no flag test, as `<line>: <code>`. A call
 * through the vault runner is guarded there (child-run.ts).
 */
function keychainSites(text: string): number[] {
  const consts = [...text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*['"`](?:\/usr\/bin\/)?security['"`]/g)].map((m) => m[1]!)
  const res = [new RegExp(KEYCHAIN_CALL.source, 'g'), ...consts.map((c) => new RegExp(`(?:\\(|,)\\s*${c.replace(/\$/g, '\\$')}\\s*,`, 'g'))]
  const lineOf = (i: number) => text.slice(0, i).split('\n').length
  const vault = new Set([...text.matchAll(new RegExp(VAULT_CALL.source, 'g'))].map((m) => lineOf(m.index!)))
  return [...new Set(res.flatMap((re) => [...text.matchAll(re)].map((m) => lineOf(m.index!))))].filter((n) => !vault.has(n)).sort((x, y) => x - y)
}
function unguardedSites(text: string): string[] {
  const lines = text.split('\n')
  return keychainSites(text).filter((n) => !lines.slice(Math.max(0, n - 1 - GUARD_LINES), n).some((x) => testsFlag(x))).map((n) => `${n}: ${lines[n - 1]!.trim().slice(0, 120)}`)
}

describe('the keychain program is never run by a rehearsal\'s B', () => {
  const src = files('src')
  it('finds the callers it guards (a scan that finds none proves nothing)', () => {
    const callers = src.filter((f) => keychainSites(read(f)).length > 0)
    expect(callers).toEqual(expect.arrayContaining(['src/providers/claude-check-core.ts', 'src/core/claude-cli-detect.ts', 'src/core/helper-build.ts']))
    // A call split over lines (`execFile(\n 'security',\n [...]`) is one too.
    expect(keychainSites("execFile(\n  'security',\n  ['find-generic-password'],\n)")).toEqual([2])
    expect(src.filter((f) => VAULT_CALL.test(read(f))).length).toBeGreaterThanOrEqual(2)
  })
  it('red: the rule is per call: a second call in a file that tests the flag elsewhere, and a call through a constant, are found (review r1 B5)', () => {
    const guarded = ['function a() {', `  if (process.env.${FLAG} === '1') return null`, "  return run('/usr/bin/security', ['find-generic-password'])", '}']
    const later = [...guarded, ...Array.from({ length: GUARD_LINES + 2 }, () => '  // other code'), 'function b() {', "  return execFile('/usr/bin/security', ['delete-generic-password'])", '}']
    expect(unguardedSites(guarded.join('\n'))).toEqual([])
    expect(unguardedSites(later.join('\n'))).toEqual([`${guarded.length + GUARD_LINES + 4}: return execFile('/usr/bin/security', ['delete-generic-password'])`])
    const constant = ["const SECURITY_BIN = '/usr/bin/security'", ...Array.from({ length: GUARD_LINES + 2 }, () => ''), "spawn(SECURITY_BIN, ['add-generic-password'])"]
    expect(unguardedSites(constant.join('\n'))).toEqual([`${constant.length}: spawn(SECURITY_BIN, ['add-generic-password'])`])
    expect(unguardedSites("x = runVaultHelper('security', ['find-generic-password'])")).toEqual([])
  })
  it('red: every call in src tests the flag in its own lines, or calls through the vault runner, which does', () => {
    const missing = src.flatMap((f) => unguardedSites(read(f)).map((x) => `${f}:${x}`))
    expect(missing).toEqual([])
    expect(testsFlag(read('src/core/vault/child-run.ts'))).toBe(true)
  })
})

// The outward part locks only the probes known to run on their own (host.facts, host.endpoint). It is no network guard: an outward
// connection of B is refused by the rehearsal's sandbox on the Mac (network-outbound), and the judge counts each as a run denial.
describe('the daemon\'s known automatic outward probes stay home in a rehearsal\'s B (the sandbox is the network guard)', () => {
  it('red: host.facts (github.com, the cloud metadata) and host.endpoint (the model endpoint) test the flag', () => {
    const t = read('src/providers/host-facts-core.ts')
    expect(t).toMatch(/var network = !\(cmd && cmd\.network === false\) && !offline\(\)/)
    expect(t).toMatch(/if \(offline\(\)\) return \{[^}]*notProbed/)
    expect(t).toContain(`deps.env.${FLAG} === '1'`)
  })
})

describe('the rehearsal sets the flag for B, and only the rehearsal', () => {
  it('red: the Mac and the fake Mac shape set it on the agent, and B\'s daemon and servers get it too', () => {
    expect(agentEnvFor('/private/tmp/wrb-1', true)[FLAG]).toBe('1')
    expect(agentEnvFor('/tmp/f/b2b-real', false, true)[FLAG]).toBe('1')
    expect(agentEnvFor('/tmp/f/b2b-real', false)).not.toHaveProperty(FLAG)
    expect(B_MAC_ENV).toContain(FLAG)
    // real-world.ts builds B's envExtra (its daemon's and servers' env) from B_MAC_ENV.
    expect(read('scripts/leader-switch/real-world.ts')).toMatch(/const bMacEnv: Record<string, string> = Object\.fromEntries\(B_MAC_ENV\.flatMap[\s\S]*?envExtra: \{[^\n]*\n[\s\S]*?\.\.\.bMacEnv \}/)
  })
  it('nothing in src sets it (a real user never has it)', () => {
    const sets = files('src').filter((f) => new RegExp(`${FLAG}['"\`]?\\s*(:|=(?!=))`).test(read(f).replace(/export const REHEARSAL_OFFLINE_ENV = '[A-Z_]+'/, '')))
    expect(sets).toEqual([])
  })
})

/**
 * The other programs B's sandbox refuses (mac-sandbox.ts DENIED_PROGRAMS). A Linux stand-in never reaches a Mac's branch, so a caller is
 * found here first: run 3c7e5e's server asked sudo about the lid setting 5 s after it started. A file that runs one tests the
 * rehearsal's flag or nativeHelpersAllowed (no real data dir), or says here why a rehearsal's B never gets to it.
 */
const NEVER_IN_A_REHEARSAL: Record<string, string> = {
  'src/commands/demo-residual-processes.ts': 'a command a person types (walnut demo)',
  'src/core/battery.ts': 'called by keep-awake (gated in web/server.ts), battery-alert (off when isolated) and links-cut-count (tests the flag)',
  'src/core/browser-control/browser-wake.ts': 'a browser step someone asked for',
  'src/core/browser-control/extension-install.ts': 'a click in Settings',
  'src/core/browser-control/open-walnut-app.ts': 'a link someone opened',
  'src/core/charger-blink-hold.ts': 'runs inside the keep-awake monitor only, which web/server.ts starts behind keepAwakeAllowed',
  'src/core/keep-awake.ts': 'web/server.ts starts it behind keepAwakeAllowed',
  'src/core/launchd-self-remove.ts': 'a server launchd itself started (its job name in the environment): B is no launchd job',
  'src/core/stt/media-control.ts': 'an open microphone',
  'src/core/tailscale-install.ts': 'a click in Settings',
  'src/providers/daemon-service-cli.ts': 'the login service: B\'s daemon is started by the driver and installs none',
  'src/providers/daemon-service-cron.ts': 'the login service, as above',
  'src/providers/daemon-service-launchd.ts': 'the login service, as above',
  'src/providers/daemon-service-manager.ts': 'the login service, as above',
  'src/providers/daemon-service-scope.ts': 'the login service, as above (Linux only)',
  'src/providers/daemon-service-system.ts': 'the login service, as above (Linux only)',
  'src/providers/host-fix-core.ts': 'a fix someone asked for (updating the Claude CLI)',
  'src/web/routes/files.ts': 'a click on a file',
  'src/web/routes/notes-v2.ts': 'a click on a note\'s file',
  'src/web/routes/permissions.ts': 'a click in Settings',
}

describe('no program the rehearsal\'s sandbox refuses is started by B on its own', () => {
  const names = DENIED_PROGRAMS.map((p) => path.basename(p)).filter((n) => n !== 'security')
  /** The first argument of a call, before its argument list, or a constant with the program's path. */
  const RUNS = new RegExp(`\\(\\s*['"\`](?:/usr/s?bin/|/bin/)?(?:${names.join('|')})['"\`]\\s*,\\s*(?:\\[|args\\b|wakeCommand\\b)|=\\s*['"\`](?:/usr/s?bin/|/bin/)(?:${names.join('|')})['"\`]`)
  const callers = files('src').filter((f) => RUNS.test(read(f)))
  const guarded = (t: string) => testsFlag(t) || /\bnativeHelpersAllowed\b/.test(t)
  it('red: every file that runs one is guarded, or says why B never gets to it', () => {
    expect(RUNS.test("execImpl('/usr/bin/sudo', ['-n'])") && RUNS.test("const PMSET = '/usr/bin/pmset'") && !RUNS.test("ws.on('open', () => {})")).toBe(true)
    expect(callers.filter((f) => !guarded(read(f)) && !NEVER_IN_A_REHEARSAL[f])).toEqual([])
    expect(Object.keys(NEVER_IN_A_REHEARSAL).filter((f) => !callers.includes(f)), 'no longer runs one: drop it').toEqual([])
  })
  it('red: the keep-awake monitor starts on a Mac\'s real data dir, and only there', () => {
    expect(read('src/web/server.ts')).toMatch(/if \(keepAwakeAllowed\(\)\) \{\s*const \{ startKeepAwakeMonitor \}/)
    for (const real of ['/Users/x/.open-walnut', '/Volumes/data/walnut']) expect(keepAwakeAllowed('darwin', () => !isThrowawayDataDir(real)), real).toBe(true)
    expect(keepAwakeAllowed('darwin', () => !isThrowawayDataDir('/private/tmp/wrb-1/machine/home'))).toBe(false)
    expect(keepAwakeAllowed('linux', () => true)).toBe(false)
  })
})
