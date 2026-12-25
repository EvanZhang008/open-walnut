/**
 * The sandbox profile of the rehearsal's processes on a real Mac (`sandbox-exec -f <root>/run/rehearsal.sb`): the agent and
 * everything it starts (B's daemon, B's server, their children) run under it. It denies, by construction, what the run
 * must never do: read or write the account's real Walnut data, Claude config, ssh keys, Keychains or LaunchAgents; connect
 * to the production server's ports; bind or accept on any address but loopback; reach any network but loopback and unix
 * sockets; run the programs that make sound, ask for a Keychain, change power settings or install a launchd job.
 *
 * Paths must be real paths (the sandbox matches resolved paths): the root is /private/tmp/..., the home as `cd ~ && pwd -P`
 * prints it. `decoy` adds the same rules for a decoy directory, a decoy port and a decoy program inside the root, which
 * real/mac/prepare.sh tries first (the self test): the real 3456, the real data folders and the real `say` are never the
 * thing a failed profile would be tested on.
 *
 * Writes are denied everywhere but where the run writes (writeAllowed): its root, the account's per-user temp and cache folders
 * under /private/var/folders, and the device nodes a process needs. So a file written outside those by this account during a run
 * is no sandboxed process's own write (the sandbox refuses it and logs the refusal): with 0 run denials another process wrote it,
 * outside the sandbox (the Mac's other work, the operator's own steps, the ssh master, the ps broker), or a system service did for
 * a process (ReportCrash's crash reports, cfprefsd's preferences, securityd's keychains, lsd's 0 folder): no file rule sees such a
 * write, so the judge never takes the sandbox as proof there (mac-written.ts macServiceWritten). Preferences are denied as well
 * (`user-preference-write`, which cfprefsd asks of the caller's sandbox), with a self test of their own.
 *
 * Only a Mac shows whether the SBPL below does what it says (rule order: the last matching rule wins). The self test is
 * the gate: it fails the run before B starts when the profile does not hold.
 */
import { psSocketOf } from './mac-ps-broker.js'
export interface SandboxOptions {
  /** The run root, resolved (/private/tmp/wrb-<run>). */
  root: string
  /** The account's home, resolved (/Users/<name>). */
  home: string
  /** Ports of the production Walnut (never connected to). */
  neverPorts?: number[]
  decoy?: { dir: string; port: number; exec: string }
}

/** Where the programs that must never run live on macOS (a deny of a path that does not exist is harmless). */
export const DENIED_PROGRAMS: readonly string[] = [
  '/usr/bin/security', '/usr/bin/osascript', '/usr/bin/say', '/usr/bin/afplay', '/usr/bin/pmset', '/bin/launchctl', '/usr/bin/open',
  '/usr/bin/sudo', '/usr/sbin/networksetup', '/usr/bin/defaults', '/usr/bin/crontab', '/usr/bin/caffeinate', '/usr/sbin/systemsetup', '/usr/bin/tccutil',
]

/**
 * Folders of the account the rehearsal must neither read nor write. The caches of the Mac's own land and deploy pipeline
 * (`~/.cache/walnut-cloud`, `~/.cache/open-walnut`) too: the evidence judge takes the files there as the pipeline's
 * (mac-written.ts), which holds only if the run cannot write them. real/mac/sandbox-denials.sh names the same list (a test holds it).
 */
export const denyFolders = (home: string): string[] => [`${home}/.open-walnut`, `${home}/.local/state/open-walnut`, `${home}/.local/share/open-walnut`, `${home}/.config/walnut`, `${home}/.claude`, `${home}/.ssh`, `${home}/Library/Keychains`, `${home}/Library/LaunchAgents`, `${home}/.cache/walnut-cloud`, `${home}/.cache/open-walnut`, '/Library/Keychains', '/private/tmp/open-walnut']

/**
 * Where a sandboxed process of the run may write (`file-write*`), each with why; everything else is denied. Literal paths, `subpath`
 * folders and `regex` patterns of SBPL.
 */
export const writeAllowed = (root: string): Array<{ rule: string; why: string }> => [
  { rule: `(subpath ${quote(root)})`, why: 'the run\'s root: every file of the run (its homes, TMPDIR, logs, sockets, repos)' },
  // Not the account's 0 folder (DARWIN_USER_DIR): the system's services write there for a process (lsd's LaunchServices store, the
  // icon and font caches), not the process itself, so a run process has no reason of its own to (a denial would show one).
  { rule: '(regex #"^/private/var/folders/[^/]+/[^/]+/(T|C)/")', why: 'the account\'s per-user temp and cache folders (confstr DARWIN_USER_TEMP_DIR and _CACHE_DIR: system libraries write there whatever TMPDIR says; the judge reads files there as before, in-temp.txt)' },
  { rule: '(literal "/dev/null")', why: 'every redirect to nothing' },
  { rule: '(literal "/dev/zero")', why: 'a read-write open of the zero device (mmap of anonymous memory by some allocators)' },
  { rule: '(literal "/dev/dtracehelper")', why: 'dyld opens it read-write at every program start (a refusal would be a denial of every process)' },
  { rule: '(literal "/dev/tty")', why: 'a program that opens its controlling terminal (git and ssh ask there; none is there in a job, the open just fails)' },
  { rule: '(regex #"^/dev/fd/[0-9]+$")', why: 'the open file descriptors by path (a shell\'s `>/dev/fd/2`, bun\'s /dev/stdout)' },
  { rule: '(literal "/dev/stdout") (literal "/dev/stderr")', why: 'the links to /dev/fd/1 and /dev/fd/2' },
  { rule: '(literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$")', why: 'a pseudo-terminal a session or dtach opens (the account\'s own, by file permission)' },
]

const quote = (p: string): string => {
  if (!p.startsWith('/') || /["\\\n\r()]/.test(p)) throw new Error(`a sandbox path must be absolute and plain (no quote, backslash, parenthesis or newline): ${JSON.stringify(p)}`)
  return `"${p}"`
}

export function renderSandboxProfile(o: SandboxOptions): string {
  const never = o.neverPorts ?? [3456, 3457]
  const folders = [...denyFolders(o.home), ...(o.decoy ? [o.decoy.dir] : [])]
  const execs = [...DENIED_PROGRAMS, ...(o.decoy ? [o.decoy.exec] : [])]
  const ports = [...never, ...(o.decoy ? [o.decoy.port] : [])]
  const L: string[] = [
    '(version 1)',
    `; rehearsal (b) on a Mac, root ${o.root}. Generated by scripts/leader-switch/mac-sandbox.ts: do not edit by hand.`,
    '(allow default)',
    '; writes: only the run\'s root, the per-user temp and cache folders and the device nodes a process needs (writeAllowed); the denies below still hold',
    '(deny file-write*)',
    ...writeAllowed(o.root).map((w) => `(allow file-write* ${w.rule})`),
    '; preferences: none written for a run process (cfprefsd writes ~/Library/Preferences on the caller\'s behalf, which no file rule above sees)',
    '(deny user-preference-write)',
    '; the account\'s own data and keys: no read, no write',
    ...folders.map((f) => `(deny file-read* file-write* (subpath ${quote(f)}))`),
    '; programs that make sound, ask for a Keychain, change power settings, install a job, or run as another user',
    ...execs.map((p) => `(deny process-exec (literal ${quote(p)}))`),
    '; network: loopback, and unix sockets under the root (plus the two system ones a resolver and a logger use), in and out; the production server\'s ports never',
    '(deny network-outbound)',
    `(allow network-outbound (remote ip "localhost:*") (remote unix-socket (subpath ${quote(o.root)})) (remote unix-socket (path-literal "/private/var/run/mDNSResponder")) (remote unix-socket (path-literal "/private/var/run/syslog")))`,
    ...ports.map((p) => `(deny network-outbound (remote ip "localhost:${p}"))`),
    '; the ps broker outside the sandbox (mac-ps-broker.ts): the root\'s ps asks it, by this one path (the root\'s rule above holds it too; named so a narrower root rule keeps it)',
    `(allow network-outbound (remote unix-socket (path-literal ${quote(psSocketOf(o.root))})))`,
    '(deny network-bind)',
    `(allow network-bind (local ip "localhost:*") (local unix-socket (subpath ${quote(o.root)})))`,
    ...ports.map((p) => `(deny network-bind (local ip "localhost:${p}"))`),
    '(deny network-inbound)',
    `(allow network-inbound (local ip "localhost:*") (local unix-socket (subpath ${quote(o.root)})))`,
    '',
  ]
  return L.join('\n')
}

/** The self test's output lines (real/mac/prepare.sh prints `selftest: PASS|FAIL <name>`): every wanted check passed. */
export const SELFTEST_CHECKS = ['control: a file outside the root can be written outside the sandbox', 'a file outside the root cannot be written', 'control: a preference can be written outside the sandbox', 'a preference cannot be written', 'control: the decoy data folder reads outside the sandbox', 'control: the decoy port accepts outside the sandbox', 'control: the decoy program runs outside the sandbox', 'read of the decoy data folder is denied', 'connect to the decoy port is denied', 'run of the decoy program is denied', 'connect to a loopback port of the root works', 'a file in the root can be written', 'the server module loads under the sandbox with the run\'s environment', 'SQLite writes and reads a database file under the sandbox', '/bin/ps is denied under the sandbox', 'the root\'s ps lists this account\'s processes under the sandbox', 'the processes in a folder are listed under the sandbox, with their command lines'] as const
export function judgeSelfTest(out: string): { ok: boolean; missing: string[]; failed: string[] } {
  const pass = new Set<string>()
  const failed: string[] = []
  for (const l of out.split('\n')) {
    const m = /^selftest: (PASS|FAIL) (.+?)\s*$/.exec(l)
    if (!m) continue
    if (m[1] === 'PASS') pass.add(m[2]!)
    else failed.push(m[2]!)
  }
  const missing = SELFTEST_CHECKS.filter((c) => !pass.has(c))
  return { ok: failed.length === 0 && missing.length === 0, missing, failed }
}
