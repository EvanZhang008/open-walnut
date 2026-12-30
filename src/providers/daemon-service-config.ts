import path from 'node:path'
import { SERVICE_STDERR_LOG_NAME, SERVICE_STDOUT_LOG_NAME } from './service-log-trim.js'
import {
  DAEMON_SERVICE_PLIST_NAME, DAEMON_SERVICE_UNIT_NAME,
  defaultInstallRootUnder, isServiceSetId, serviceSetEnv, serviceSetNames, shq, type ServiceSet,
} from './service-set.js'

export { DAEMON_SERVICE_LABEL, DAEMON_SERVICE_PLIST_NAME, DAEMON_SERVICE_UNIT_NAME } from './service-set.js'

export type DaemonServicePlatform = 'linux' | 'darwin'

export interface DaemonServiceConfig {
  platform: DaemonServicePlatform
  home: string
  executable: string
  args: string[]
  runtimeDir: string
  stateDir: string
  path: string
  user?: string
  /** The service set's id (service-set.ts); absent or '' for the default set, whose files stay as they were. */
  serviceSet?: string
}
/** The cron boot backend's supervisor script, in the install root (daemon-service-boot-script.ts). */
export const DAEMON_BOOT_SCRIPT_NAME = 'daemon-boot.sh'

// Bounded by the launcher (service-log-trim.ts), whichever writer appends to them.
const STDOUT_LOG_NAME = SERVICE_STDOUT_LOG_NAME
const STDERR_LOG_NAME = SERVICE_STDERR_LOG_NAME

const CONTROL_CHAR = /[\u0000-\u001f\u007f]/
const USER_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

export interface CheckedConfig {
  home: string
  executable: string
  args: string[]
  runtimeDir: string
  stateDir: string
  path: string
  user?: string
  serviceSet?: string
}

function fail(message: string): never {
  throw new Error(`Walnut service config: ${message}`)
}

function checkText(label: string, value: unknown): string {
  if (typeof value !== 'string') fail(`${label} must be a string`)
  const text = value as string
  if (text.length === 0) fail(`${label} must not be empty`)
  if (CONTROL_CHAR.test(text)) fail(`${label} must not contain control characters (NUL, newline, tab)`)
  return text
}

function checkAbsolutePath(label: string, value: unknown): string {
  const text = checkText(label, value)
  if (!text.startsWith('/')) fail(`${label} must be an absolute path, got ${JSON.stringify(text)}`)
  if (text !== text.trim()) fail(`${label} must not have leading or trailing whitespace`)
  for (const segment of text.split('/')) {
    if (segment === '.' || segment === '..') fail(`${label} must not contain "." or ".." segments`)
  }
  return text
}

/**
 * The PATH a service runs with: this shell's absolute entries, then the usual
 * places for a user's own tools. An install over ssh runs with the server's
 * bare PATH, and a boot start has only cron's, so neither alone finds a
 * `claude` the user installed under their home.
 */
export function servicePath(current: string | undefined, home: string): string {
  const extra = [path.join(home, '.local', 'bin'), path.join(home, 'bin'), path.join(home, '.bun', 'bin'), '/usr/local/bin', '/usr/bin', '/bin']
  return absoluteSearchPath([current ?? '', ...extra].join(':'))
}

/**
 * The entries of a PATH that checkSearchPath accepts, in order, each once: absolute, no surrounding
 * space, no control character. A shell's PATH often has an empty entry (`a::b`, a trailing `:`),
 * which means "the current folder" and which a service's config refuses; it is dropped, never
 * passed on (2026-11-26: one in a deploying session's PATH stopped the Mac's production deploy).
 */
export function absoluteSearchPath(current: string | undefined): string {
  const parts = (current ?? '').split(':').filter((part) => searchPathEntryProblem('path', part) === null)
  return [...new Set(parts)].join(':')
}

/** Why one PATH entry is refused, or null: the one rule the check and absoluteSearchPath share. */
function searchPathEntryProblem(label: string, entry: string): string | null {
  if (entry.length === 0) return `${label} must not contain an empty entry`
  if (!entry.startsWith('/')) return `${label} entries must be absolute, got ${JSON.stringify(entry)}`
  if (entry !== entry.trim()) return `${label} entries must not have leading or trailing whitespace`
  if (CONTROL_CHAR.test(entry)) return `${label} must not contain control characters (NUL, newline, tab)`
  return null
}

function checkSearchPath(label: string, value: unknown): string {
  const text = checkText(label, value)
  for (const entry of text.split(':')) {
    const problem = searchPathEntryProblem(label, entry)
    if (problem) fail(problem)
  }
  return text
}

function checkUser(value: unknown): string {
  const text = checkText('user', value)
  if (!USER_NAME.test(text)) fail(`user must be a plain account name or uid, got ${JSON.stringify(text)}`)
  return text
}

function checkPlatform(value: unknown): DaemonServicePlatform {
  if (value !== 'linux' && value !== 'darwin') fail(`unsupported platform ${JSON.stringify(value)}`)
  return value as DaemonServicePlatform
}

/** The checks every rendered config runs, for the cron boot script (daemon-service-boot-script.ts). */
export function checkDaemonServiceConfig(config: DaemonServiceConfig): CheckedConfig {
  return checkConfig(config, 'linux')
}

function checkConfig(config: DaemonServiceConfig, expected: DaemonServicePlatform): CheckedConfig {
  if (config === null || typeof config !== 'object') fail('config must be an object')
  if (checkPlatform(config.platform) !== expected) {
    fail(`expected a ${expected} config, got ${JSON.stringify(config.platform)}`)
  }
  if (!Array.isArray(config.args)) fail('args must be an array')
  return {
    home: checkAbsolutePath('home', config.home),
    executable: checkAbsolutePath('executable', config.executable),
    args: config.args.map((arg, i) => checkText(`args[${i}]`, arg)),
    runtimeDir: checkAbsolutePath('runtimeDir', config.runtimeDir),
    stateDir: checkAbsolutePath('stateDir', config.stateDir),
    path: checkSearchPath('path', config.path),
    user: config.user === undefined ? undefined : checkUser(config.user),
    ...(config.serviceSet ? { serviceSet: checkServiceSet(config.serviceSet) } : {}),
  }
}

function checkServiceSet(value: unknown): string {
  if (!isServiceSetId(value)) fail(`serviceSet must be 16 hex digits, got ${JSON.stringify(value)}`)
  return value as string
}

function serviceEnv(config: CheckedConfig): [string, string][] {
  return [
    ['HOME', config.home],
    ['PATH', config.path],
    ['WALNUT_DAEMON_DIR', config.runtimeDir],
    ['WALNUT_DAEMON_STATE_DIR', config.stateDir],
    // Only a set's (its id, its own runtime-tree dir): the default's unit and plist stay byte for byte as they were.
    ...serviceSetEnv(config.serviceSet, config.stateDir),
  ]
}

/** The default set's install root (service-set.ts has every set's). */
export function daemonInstallRoot(platform: DaemonServicePlatform, home: string): string {
  const base = checkAbsolutePath('home', home)
  return defaultInstallRootUnder(checkPlatform(platform), base)
}

// Environment does not expand $, ExecStart does; both expand %.
function systemdQuoted(value: string, expandsDollar: boolean): string {
  let out = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  if (expandsDollar) out = out.replace(/\$/g, '$$$$')
  return `"${out}"`
}

// WorkingDirectory neither strips quotes nor handles backslash escapes.
function systemdPathValue(value: string): string {
  return value.replace(/%/g, '%%')
}

/**
 * The unit. With `launcher` (the experiment service_launcher, service-launcher-script.ts) it runs that
 * script, which keeps the daemon running, instead of the daemon itself: always restarted, with no start
 * limit, and the same `ExecStart="<file>" "--service"` shape, so an older Walnut can still read and
 * rewrite it (it puts its daemon back in the launcher's place).
 */
export function renderDaemonSystemdUnit(
  config: DaemonServiceConfig,
  scope: 'user' | 'system',
  opts: { launcher?: string } = {},
): string {
  if (scope !== 'user' && scope !== 'system') fail(`unknown systemd scope ${JSON.stringify(scope)}`)
  const checked = checkConfig(config, 'linux')
  if (scope === 'system' && !checked.user) {
    fail('a system-scope unit needs config.user so the Walnut server keeps running as the original user')
  }

  const launcher = opts.launcher === undefined ? null : checkAbsolutePath('launcher', opts.launcher)
  const set = checked.serviceSet ? ` ${checked.serviceSet}` : ''
  const lines: string[] = ['[Unit]', `Description=Open Walnut session daemon${set}${launcher ? ' (its launcher)' : ''}`]
  if (scope === 'system') lines.push('After=network.target')
  // The launcher never gives up on the daemon, and systemd never gives up on the launcher.
  lines.push(...(launcher ? ['StartLimitIntervalSec=0'] : ['StartLimitIntervalSec=60', 'StartLimitBurst=5']), '')

  lines.push('[Service]', 'Type=simple')
  if (scope === 'system') lines.push(`User=${checked.user}`)
  lines.push(
    `WorkingDirectory=${systemdPathValue(checked.home)}`,
    `ExecStart=${[launcher ?? checked.executable, ...checked.args].map((word) => systemdQuoted(word, true)).join(' ')}`,
    ...(launcher ? ['Restart=always', 'RestartSec=1'] : ['Restart=on-failure', 'RestartSec=5']),
    // The launcher alone gets the stop's SIGTERM: it stops the daemon, whose CLI sessions keep running.
    'KillMode=process',
    `TimeoutStopSec=${launcher ? 90 : 60}`,
    'UMask=0077',
  )
  for (const [key, value] of serviceEnv(checked)) {
    lines.push(`Environment=${systemdQuoted(`${key}=${value}`, false)}`)
  }

  lines.push('', '[Install]', `WantedBy=${scope === 'system' ? 'multi-user.target' : 'default.target'}`, '')
  return lines.join('\n')
}

function xmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function serviceExecutableMatch(platform: DaemonServicePlatform, text: string): RegExpMatchArray {
  const pattern = platform === 'linux'
    ? /^ExecStart=("(?:\\.|[^"\\\n])*") "--service"$/gm
    : /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>\s*<string>--service<\/string>\s*<\/array>/g
  const matches = [...text.matchAll(pattern)]
  if (matches.length !== 1) throw new Error('Service executable configuration is not recognized; use an explicit installation')
  return matches[0]
}

export function readDaemonServiceExecutable(platform: DaemonServicePlatform, text: string): string {
  const encoded = serviceExecutableMatch(platform, text)[1]
  const decoded = platform === 'linux'
    ? encoded.slice(1, -1).replace(/\\([\\"])|%%|\$\$/g, (match, escaped) => escaped ?? match[0])
    : encoded.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity]!)
  if ((platform === 'linux' ? systemdQuoted(decoded, true) : xmlText(decoded)) !== encoded) {
    throw new Error('Service executable encoding is not recognized')
  }
  return checkAbsolutePath('executable', decoded)
}

function readServiceEnv(platform: DaemonServicePlatform, text: string, key: string): string | null {
  // The cron boot script: `export KEY='value'` in sh single quotes.
  const exported = platform === 'linux' ? new RegExp(`^export ${key}=((?:'[^']*'|\\\\')+)$`, 'm').exec(text) : null
  if (exported) return exported[1].replace(/'([^']*)'|\\'/g, (_m, inner: string | undefined) => inner ?? "'")
  if (platform === 'linux') {
    for (const m of text.matchAll(/^Environment=(?:"((?:\\.|[^"\\\n])*)"|(\S+))$/gm)) {
      const decoded = m[1] !== undefined ? m[1].replace(/\\([\\"])|%%/g, (match, escaped) => escaped ?? '%') : m[2].replace(/%%/g, '%')
      if (decoded.startsWith(`${key}=`)) return decoded.slice(key.length + 1)
    }
    return null
  }
  const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(text)
  return m ? m[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity]!) : null
}

/**
 * Does an installed config (unit, LaunchAgent or cron boot script) carry the env a set's config
 * carries now (serviceSetEnv)? An update that replaces only the executable keeps the rest of the
 * text, so a set installed by an older Walnut, before WALNUT_RUNTIME_DIR was in it, is rendered
 * whole instead. Always true for the default set, whose files stay as they were.
 */
export function carriesServiceSetEnv(platform: DaemonServicePlatform, text: string, config: Pick<DaemonServiceConfig, 'serviceSet' | 'stateDir'>): boolean {
  return serviceSetEnv(config.serviceSet, config.stateDir).every(([key, value]) => readServiceEnv(platform, text, key) === value)
}

/** The daemon dir an installed service config pins (its WALNUT_DAEMON_DIR), or null when it names none. */
export function readDaemonServiceDir(platform: DaemonServicePlatform, text: string): string | null {
  const dir = readServiceEnv(platform, text, 'WALNUT_DAEMON_DIR')
  return dir && dir.startsWith('/') ? dir : null
}

/** The same config, naming another daemon dir; everything else in it stays, byte for byte. */
export function replaceDaemonServiceDir(platform: DaemonServicePlatform, text: string, dir: string): string {
  checkAbsolutePath('runtimeDir', dir)
  const updated = platform === 'darwin'
    ? text.replace(/(<key>WALNUT_DAEMON_DIR<\/key>\s*<string>)[^<]*(?=<\/string>)/, (_m, key: string) => key + xmlText(dir))
    : text.replace(/^Environment="WALNUT_DAEMON_DIR=(?:\\.|[^"\\\n])*"$/m, () => `Environment=${systemdQuoted(`WALNUT_DAEMON_DIR=${dir}`, false)}`)
      .replace(/^export WALNUT_DAEMON_DIR=.*$/m, () => `export WALNUT_DAEMON_DIR=${shq(dir)}`)
  if (readDaemonServiceDir(platform, updated) !== dir) throw new Error('The Walnut server dir of this service configuration is not recognized')
  return updated
}

/** The account a system-scope unit runs the daemon as (`User=`), or null for a user unit. */
export function readDaemonServiceUser(text: string): string | null {
  return /^User=(\S+)$/m.exec(text)?.[1] ?? null
}

/**
 * The service configs an install may leave for this user on this platform: the
 * LaunchAgent on macOS; the user unit, the system unit, then the cron boot script, on Linux.
 * Of the default set, or of `set` (service-set.ts).
 */
export function daemonServiceConfigFiles(platform: string, home: string, set?: Pick<ServiceSet, 'unit' | 'plist' | 'installRoot'>): string[] {
  const unit = set?.unit ?? DAEMON_SERVICE_UNIT_NAME
  if (platform === 'darwin') return [path.join(home, 'Library', 'LaunchAgents', set?.plist ?? DAEMON_SERVICE_PLIST_NAME)]
  if (platform === 'linux') {
    return [
      path.join(home, '.config', 'systemd', 'user', unit),
      path.join('/etc', 'systemd', 'system', unit),
      // Not daemonInstallRoot: the remote probe passes a literal '$HOME'.
      path.join(set?.installRoot ?? defaultInstallRootUnder('linux', home), DAEMON_BOOT_SCRIPT_NAME),
    ]
  }
  return []
}

export interface ServiceAccount { name: string | null; uid: number | null }

/** The config runs its daemon as `me`: a user unit or LaunchAgent always does, a system unit by `User=`. */
export function serviceConfigRunsAs(platform: string, text: string, me: ServiceAccount): boolean {
  const user = platform === 'linux' ? readDaemonServiceUser(text) : null
  return user === null || user === me.name || user === String(me.uid)
}

/**
 * Does this config run the daemon of `dir`? One that pins a daemon dir governs
 * that dir only, whichever account it runs as (a daemon of another account in
 * this dir is no less a reason not to start one). One that pins none (a config
 * Walnut did not write) governs when it runs as `me`, to stay on the safe side. One of `me` that pins
 * /tmp/open-walnut governs its home's dir too: it moves there after a reboot (lib/daemon-dir.ts
 * serviceStartDir).
 */
export function serviceConfigGovernsDir(platform: string, text: string, dir: string, me: ServiceAccount): boolean {
  if (platform !== 'linux' && platform !== 'darwin') return true
  const pinned = readDaemonServiceDir(platform, text)
  if (!pinned) return serviceConfigRunsAs(platform, text, me)
  if (path.resolve(pinned) === path.resolve(dir)) return true
  const home = readServiceEnv(platform, text, 'HOME')
  return path.resolve(pinned) === '/tmp/open-walnut' && !!home && serviceConfigRunsAs(platform, text, me)
    && path.resolve(dir) === path.join(path.resolve(home), '.cache', 'open-walnut')
}

export function replaceDaemonServiceExecutable(platform: DaemonServicePlatform, text: string, executable: string): string {
  checkAbsolutePath('executable', executable)
  readDaemonServiceExecutable(platform, text)
  const match = serviceExecutableMatch(platform, text)
  const encoded = platform === 'linux' ? systemdQuoted(executable, true) : xmlText(executable)
  const updated = match[0].replace(match[1], () => encoded)
  return text.slice(0, match.index!) + updated + text.slice(match.index! + match[0].length)
}

/**
 * The config has the launcher's shape (its restart policy), whatever it runs: an older Walnut's update
 * puts its daemon in the launcher's place and keeps the rest, so a later plain update renders it whole.
 */
export function hasLauncherShape(platform: DaemonServicePlatform, text: string): boolean {
  return platform === 'darwin' ? /<key>KeepAlive<\/key>\s*<true\/>/.test(text) : /^Description=.*\(its launcher\)$/m.test(text)
}

/** The LaunchAgent; with `launcher` it runs that script (kept alive whatever its exit), as the unit does. */
export function renderDaemonLaunchAgent(config: DaemonServiceConfig, opts: { launcher?: string } = {}): string {
  const checked = checkConfig(config, 'darwin')
  const launcher = opts.launcher === undefined ? null : checkAbsolutePath('launcher', opts.launcher)

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>Label</key>',
    `\t<string>${xmlText(serviceSetNames(checked.serviceSet ?? '').label)}</string>`,
    '\t<key>ProgramArguments</key>',
    '\t<array>',
  ]
  for (const word of [launcher ?? checked.executable, ...checked.args]) {
    lines.push(`\t\t<string>${xmlText(word)}</string>`)
  }
  lines.push(
    '\t</array>',
    '\t<key>WorkingDirectory</key>',
    `\t<string>${xmlText(checked.home)}</string>`,
    '\t<key>RunAtLoad</key>',
    '\t<true/>',
    '\t<key>KeepAlive</key>',
    ...(launcher ? ['\t<true/>'] : ['\t<dict>', '\t\t<key>SuccessfulExit</key>', '\t\t<false/>', '\t</dict>']),
    '\t<key>ThrottleInterval</key>',
    `\t<integer>${launcher ? 1 : 5}</integer>`,
    '\t<key>ExitTimeOut</key>',
    `\t<integer>${launcher ? 90 : 60}</integer>`,
    '\t<key>AbandonProcessGroup</key>',
    '\t<true/>',
    '\t<key>EnvironmentVariables</key>',
    '\t<dict>',
  )
  for (const [key, value] of serviceEnv(checked)) {
    lines.push(`\t\t<key>${xmlText(key)}</key>`, `\t\t<string>${xmlText(value)}</string>`)
  }
  lines.push(
    '\t</dict>',
    '\t<key>StandardOutPath</key>',
    `\t<string>${xmlText(path.join(checked.stateDir, STDOUT_LOG_NAME))}</string>`,
    '\t<key>StandardErrorPath</key>',
    `\t<string>${xmlText(path.join(checked.stateDir, STDERR_LOG_NAME))}</string>`,
    '</dict>',
    '</plist>',
    '',
  )
  return lines.join('\n')
}
