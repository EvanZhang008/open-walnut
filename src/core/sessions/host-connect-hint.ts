/**
 * Human wording for a remote host's connection state, shared by the folder
 * picker (list-dirs) and anything else that has to explain "why no answer yet".
 *
 * Two jobs:
 *   - a connect PHASE becomes a sentence a first-time user can act on ("the
 *     session daemon is being installed, this can take a minute" instead of a
 *     spinner that looks hung);
 *   - a connect FAILURE becomes a kind + a next step. The raw ssh text is kept
 *     (it is the greppable truth) but the hint says what to do about it.
 *
 * Pure: no I/O, so the mapping is unit-tested exhaustively.
 */

import type { DaemonConnectPhase } from '../../providers/daemon-connection.js'
import { thisMachine, thisMachineLabel } from '../own-machine.js'
import { IS_DEMO } from '../../constants.js'
import type { ConnectTransfer } from '../../providers/connect-transfer.js'

/** Connect phases that mean "still working" (the client should keep polling). */
export const IN_PROGRESS_PHASES: ReadonlySet<DaemonConnectPhase> = new Set<DaemonConnectPhase>([
  'idle', 'ssh', 'probe', 'upload', 'start', 'tunnel', 'handshake', 'reconnecting',
])

export function describeConnectPhase(phase: DaemonConnectPhase, hostLabel: string): string {
  switch (phase) {
    case 'ssh': return `Opening an SSH connection to ${hostLabel}`
    case 'probe': return `Checking whether Walnut is running on ${hostLabel}`
    case 'upload': return `Uploading Walnut to ${hostLabel}`
    case 'start': return `Starting Walnut on ${hostLabel}`
    case 'tunnel': return `Opening the tunnel to ${hostLabel}`
    case 'handshake': return `Handshaking with the Walnut server on ${hostLabel}`
    case 'reconnecting': return `Reconnecting to ${hostLabel}`
    case 'connected': return `Connected to ${hostLabel}`
    case 'failed': return `Could not connect to ${hostLabel}`
    case 'idle':
    default:
      return `Connecting to ${hostLabel}`
  }
}

/**
 * The ordered, user-visible steps of a first connect. `idle`, `connected`,
 * `reconnecting` and `failed` are states, not steps, so they are deliberately
 * absent: a progress list needs exactly the things that happen in sequence.
 */
export const DAEMON_CONNECT_STEPS: readonly DaemonConnectPhase[] = [
  'ssh', 'probe', 'upload', 'start', 'tunnel', 'handshake',
]

/**
 * A connect is IN FLIGHT: the steps above plus a reconnect. Unlike
 * IN_PROGRESS_PHASES this excludes `idle`: "nothing has tried" is not work in
 * flight, and a warmup that treated it as such would never dial anything.
 */
export const CONNECT_IN_FLIGHT_PHASES: ReadonlySet<DaemonConnectPhase> = new Set<DaemonConnectPhase>([
  ...DAEMON_CONNECT_STEPS, 'reconnecting',
])

/** Short button-width labels for the steps above (the sentence form is describeConnectPhase). */
const STEP_LABELS: Record<string, string> = {
  'ssh': 'SSH',
  'probe': 'Probe',
  'upload': 'Upload Walnut',
  'start': 'Start Walnut',
  'tunnel': 'Tunnel',
  'handshake': 'Handshake',
}

export interface ConnectStep {
  phase: DaemonConnectPhase
  label: string
  status: 'done' | 'active' | 'todo'
  /**
   * Only on the active `upload` step while the daemon's file goes onto the host:
   * bytes there so far of `total`, sent from here (`upload`) or downloaded by the
   * host itself (`download`). A client that knows nothing of it shows the step as before.
   */
  progress?: ConnectTransfer
}

/**
 * The step list with the transfer on the active `upload` step, and the sentence
 * for that step when the host downloads the file itself (then installs it).
 * Anything else (no transfer, another phase, no total) leaves both as they were.
 */
export function withTransfer(
  steps: ConnectStep[], phase: string, transfer: ConnectTransfer | undefined, hostLabel: string,
): { steps: ConnectStep[]; phaseLabel?: string } {
  if (phase !== 'upload' || !transfer || !(transfer.total > 0)) return { steps }
  const progress: ConnectTransfer = { via: transfer.via, done: Math.max(0, Math.min(transfer.total, transfer.done)), total: transfer.total }
  const out = steps.map((s) => (s.phase === 'upload' && s.status === 'active' ? { ...s, progress } : s))
  if (transfer.via !== 'download') return { steps: out }
  // Full: the host checks it, runs it once and moves it in (up to a minute).
  return progress.done < progress.total
    ? { steps: out, phaseLabel: `${hostLabel} is downloading Walnut from its release` }
    : { steps: out, phaseLabel: `${hostLabel} downloaded Walnut from its release and is installing it` }
}

/**
 * The step list as a progress indicator: everything before the current phase is
 * `done`, the current phase is `active`, the rest are `todo`.
 *
 * `connected` marks every step done. `idle`, `reconnecting` and `failed` return
 * the list with NOTHING active: they are not a position in the sequence, and
 * guessing one (e.g. painting 'ssh' active while a host sits idle) is how a
 * progress bar starts lying. The caller decides how to render that.
 */
export function describeConnectSteps(phase: DaemonConnectPhase): ConnectStep[] {
  const activeIndex = DAEMON_CONNECT_STEPS.indexOf(phase)
  const allDone = phase === 'connected'
  return DAEMON_CONNECT_STEPS.map((step, i) => ({
    phase: step,
    label: STEP_LABELS[step] ?? step,
    status: allDone ? 'done'
      : activeIndex < 0 ? 'todo'
      : i < activeIndex ? 'done'
      : i === activeIndex ? 'active'
      : 'todo',
  }))
}

/**
 * Extra reassurance for the step that can take minutes on a fresh host.
 * Returned only for those: a note on every phase becomes wallpaper.
 */
export function connectPhaseNote(phase: DaemonConnectPhase, hostLabel: string): string | undefined {
  if (phase !== 'upload') return undefined
  // It runs in the server, so closing the picker or the dialog never stops it. The note has to
  // say so, or nothing shows that the install continues in the background after a close.
  return `First connect installs Walnut on ${hostLabel}; this can take a few minutes. It keeps going in the background: you can close this.`
}

export type HostConnectErrorKind =
  | 'auth'
  | 'host_key'
  | 'cert_expired'
  | 'agent_missing'
  // The SSH proxy (ProxyCommand) answered that ITS login expired: a login fixes it, not a retry.
  | 'proxy_login'
  | 'proxy'
  | 'shell_noise'
  | 'dns'
  | 'unreachable'
  | 'refused'
  | 'timeout'
  | 'runtime'
  // The machine answers ssh but is not Linux (a Mac): the ssh path installs a Linux daemon only.
  | 'not_linux'
  | 'daemon'
  | 'ephemeral'
  | 'listing'
  // The cloud box host (core/hosts/cloud-box-host.ts) is reached through the
  // companion's web address, not SSH, so its failures have their own words.
  | 'cloud_update'
  | 'cloud_exec_off'
  | 'cloud_other_mac'
  | 'cloud_tunnel'
  | 'unknown'

export interface HostConnectHint {
  kind: HostConnectErrorKind
  /** One sentence telling the user what to do next. */
  hint: string
  /**
   * The same attempt can succeed later with nothing changed on this machine or
   * the host (a network blip, a proxy that dropped the link, a daemon still
   * booting). False means a person has to act first; for the credential kinds
   * the warmup still re-dials on its own (CREDENTIAL_WAIT_KINDS), so a login
   * done outside Walnut reconnects without a click.
   */
  retryable: boolean
}

/** Failures a person fixes OUTSIDE Walnut (a login command, an agent): re-dialled on a schedule. */
export const CREDENTIAL_WAIT_KINDS: ReadonlySet<HostConnectErrorKind> = new Set<HostConnectErrorKind>(['cert_expired', 'agent_missing', 'proxy_login'])

/**
 * 1, 2, 5 minutes, then every 5. A login Walnut can see (a file it watches, the
 * agent) redials within seconds (core/hosts/host-credential-signal.ts); this
 * clock bounds the wait after one it cannot see. It used to go hourly after 10
 * minutes, which left a host dark for up to an hour after the login (2026-09-26:
 * 412 of a 413-minute outage was spent waiting). Twelve dials an hour per host
 * is still far from the 30s loop that once hammered hosts for a night.
 */
const CREDENTIAL_RETRY_STEPS_MS = [1, 2, 5].map((m) => m * 60_000)
const CREDENTIAL_RETRY_CAP_MS = 5 * 60_000

/** Delay before credential re-dial number `attempt` (0-based). */
export function credentialRetryDelayMs(attempt: number): number {
  return CREDENTIAL_RETRY_STEPS_MS[Math.max(0, Math.floor(attempt))] ?? CREDENTIAL_RETRY_CAP_MS
}

/** Whether a plain retry of the same attempt can succeed, per kind (the API's `retryable`). */
export const RETRYABLE: Record<HostConnectErrorKind, boolean> = {
  auth: false, host_key: false, cert_expired: false, agent_missing: false, proxy_login: false, proxy: true, shell_noise: false,
  dns: false, unreachable: true, refused: true, timeout: true, runtime: false, not_linux: false, daemon: true,
  ephemeral: false, listing: true, unknown: true,
  cloud_update: false, cloud_exec_off: false, cloud_other_mac: false, cloud_tunnel: true,
}

/**
 * Extra facts about the target the hints quote back. The prose calls the host
 * by its `label` (the name every surface shows; the hostname when there is
 * none); `user@host` appears only inside a `backticked` command. The
 * known_hosts key needs the bare hostname and port.
 */
export interface HostConnectTarget {
  label?: string
  hostname?: string
  port?: number
  user?: string
  /** A machine on the host network (`transport: net`): no SSH between, so no SSH kind applies. */
  net?: boolean
  /** The key file the host's SSH settings name that is not there (an `auth` failure's evidence). */
  keyFile?: string
}

/**
 * What a host network machine's failure can be: Walnut's own sentences (net-link.ts) and the
 * network's timeout, unreachable and daemon. An SSH kind read into walnut-net's words (a `dns`
 * that waits 10 minutes, a `runtime` for a word like node) would set the wrong retry pace.
 */
const NET_KINDS: ReadonlySet<HostConnectErrorKind> = new Set<HostConnectErrorKind>(['unreachable', 'timeout', 'daemon', 'ephemeral', 'unknown'])

/** The bare hostname inside an ssh target ("-p 2222 alice@devbox" -> "devbox"). */
function bareHostOf(sshTarget: string): string {
  const last = sshTarget.trim().split(/\s+/).pop() ?? ''
  return last.replace(/^[^@]*@/, '')
}

/** What the prose calls the host: its label, else its hostname. Never `user@host`. */
export function hintSubject(sshTarget: string, target: HostConnectTarget = {}): string {
  return target.label?.trim() || target.hostname?.trim() || bareHostOf(sshTarget) || sshTarget
}

/**
 * The `ssh-keygen -R` argument for a host: known_hosts stores a non-default
 * port as `[host]:port`, and removing the bare name would leave that entry.
 */
function knownHostsName(sshTarget: string, target: HostConnectTarget): string {
  const host = target.hostname || bareHostOf(sshTarget)
  return target.port && target.port !== 22 ? `'[${host}]:${target.port}'` : host
}

/** The next step for a kind. Exported so a surface holding only the kind can still say it. */
export function hintForKind(kind: HostConnectErrorKind, sshTarget: string, target: HostConnectTarget = {}): string {
  const who = hintSubject(sshTarget, target)
  const hostname = target.hostname?.trim() || bareHostOf(sshTarget) || sshTarget
  switch (kind) {
    case 'ephemeral': return IS_DEMO
      ? 'The Demo does not reach this host, and never touches the Walnut server there. Use your own Walnut for it.'
      : 'This is a throwaway test server: it stays off remote hosts and never touches the Walnut server there. Use the main Walnut server for remote hosts, or start the test server with WALNUT_EPHEMERAL_REMOTE_HOSTS=1 to give it an isolated Walnut server of its own on each host it reaches over SSH.'
    case 'shell_noise': return `SSH works, but the login shell on ${who} did not run Walnut's command as written (a ForceCommand, or a login shell that is not a shell). Check that \`ssh ${sshTarget} sh -c 'echo ok'\` prints just ok, then Retry.`
    case 'host_key': return `The host key of ${who} changed since this machine last saw it. If the host was rebuilt, run \`ssh-keygen -R ${knownHostsName(sshTarget, target)}\` and then \`ssh ${sshTarget}\` once to accept the new key; if nothing changed on the host, stop: a changed key can also mean someone is intercepting the connection.`
    case 'cert_expired': return 'Your SSH certificate expired; run your organization\'s login command, then Retry.'
    case 'agent_missing': return 'Walnut could not reach an SSH agent holding your key (no agent running, or no key loaded). Start your agent or run your organization\'s login command, then Retry.'
    case 'proxy_login': return `SSH to ${who} goes through a proxy (ProxyCommand), and the proxy says its own login expired. Run your organization's login command, then Retry.`
    case 'proxy': return `SSH to ${who} goes through a proxy or jump host (ProxyCommand / ProxyJump), and it closed the connection. Check that \`ssh ${sshTarget}\` works in a terminal (VPN, the jump host, or the proxy's own login), then Retry.`
    case 'auth': if (target.keyFile) return `The SSH settings for ${who} name the key file ${target.keyFile} (IdentityFile), and it is not on this computer. Put that key there, or point IdentityFile at a key you have, then Retry.`
      return `Walnut runs \`ssh ${sshTarget}\` without a password prompt. Make sure that command works from this machine on its own (an SSH key or ssh-agent, and any VPN or auth step your host needs), then Retry.`
    case 'dns': return `The hostname "${hostname}" does not resolve from this machine. Check the hostname in Settings › Remote Hosts (or your VPN / SSH config).`
    case 'refused': return `Nothing is listening for SSH on ${who}. Check the port and that sshd is running on the host.`
    case 'unreachable': return `${who} is not reachable from this machine right now (VPN down, host asleep, or a firewall). Retry once the network is back.`
    case 'timeout': if (target.net) return `${thisMachineLabel()} reached ${who} on the host network, but its Walnut server sent nothing back in time. Walnut keeps trying; if it goes on, check that ${who} is awake and online.`
      return `Connecting to ${who} took too long. The host may be unreachable (VPN?), or a first-time Walnut install is still running; Retry in a moment.`
    case 'not_linux': return `${who} is not a Linux machine. Walnut sets up SSH hosts on Linux only; add a Mac with Settings › Remote Hosts › Add host › Join a machine with a link, and run its one command there.`
    case 'runtime': return 'Walnut needs bun or node on the host, and neither could run there. Install one (`curl -fsSL https://bun.sh/install | bash`, or Node.js from your package manager), then Retry.'
    case 'daemon': if (target.net) return `${who} answers on the host network, but its Walnut server did not take the connection; it may still be starting. Walnut keeps trying; if it goes on, look at Walnut on that machine.`
      return 'SSH works but the Walnut server there did not come up. Retry; if it keeps failing, check `daemon-start.log` in Walnut\'s folder on the host (/tmp/open-walnut, or ~/.cache/open-walnut when /tmp is unusable).'
    case 'listing': return `${who} is connected, but this directory could not be listed. Check that the path exists and is readable there, then Retry.`
    case 'cloud_update': return `The cloud companion (Settings › Phones & Cloud › Cloud Companion) runs an older Walnut build that cannot host ${thisMachine()}'s sessions. Deploy the current build there; ${who} connects on its own once it answers.`
    case 'cloud_exec_off': return `The cloud companion (Settings › Phones & Cloud › Cloud Companion) is not set up to run sessions. Set \`cloud.exec.enabled: true\` in its config.yaml and restart it, then Retry.`
    case 'cloud_other_mac': return `The cloud companion (Settings › Phones & Cloud › Cloud Companion) belongs to another Mac. To run sessions from ${thisMachine()} instead, hand it to ${thisMachine()} on the companion: \`walnut device list\` shows ${thisMachine()}'s name, and \`walnut device owner <name>\` makes it the owner (the other Mac's computers are disconnected from it). Then Retry.`
    case 'cloud_tunnel': return `Walnut reaches ${who} through the cloud companion, not SSH. Check that the companion is up and ${thisMachine()} is still paired with it (Settings › Phones & Cloud › Cloud Companion), then Retry.`
    case 'unknown':
    default:
      // A machine on the host network has no SSH to try by hand.
      if (target.net) return `Retry, and if it keeps failing check that ${who} is awake and online: ${thisMachine()} reaches it over the host network, not SSH.`
      return `Retry, and if it keeps failing run \`ssh ${sshTarget}\` from a terminal to see what SSH itself says.`
  }
}

/**
 * Sentences Walnut writes itself, checked FIRST and on the text as written.
 * The host's names are blanked out before the ssh patterns below run, and that
 * would corrupt these: a name can be one of their words (a host called `server`
 * turned "ephemeral server" into "ephemeral"). Their detail can also quote
 * words the ssh patterns would misread (shell_noise quotes what the login shell
 * printed). Global flag: every occurrence is checked against the name spans.
 */
const WALNUT_SENTENCES: Array<[HostConnectErrorKind, RegExp]> = [
  // core/hosts/cloud-box-host.ts, cloud-box-probe.ts, providers/daemon-connection.ts
  ['cloud_update', /cloud companion needs an update/g],
  ['cloud_exec_off', /cloud companion has session hosting turned off/g],
  ['cloud_other_mac', /another mac is connected to this cloud companion/g],
  ['cloud_tunnel', /cloud companion tunnel failed/g],
  // core/hosts/net-link.ts: a host network machine walnut-net could not reach, or reached
  // with no daemon answering (before the socket's own words, a reset or a timeout).
  ['unreachable', /is not online on the host network/g],
  // Before 'daemon': a server that sent nothing back in time is not one that is not running.
  ['timeout', /is reachable, but its walnut server did not answer in time|the walnut server on .{1,200}? did not answer in time/g],
  // net-link.ts: this machine's own forward port gone, or its connection changed during the dial (the link's).
  ['unreachable', /is reachable, but this machine's port to it was closed|is reachable, but its connection changed while walnut dialed/g],
  // Something answered in HTTP there: something runs, so never "did not start".
  ['unknown', /is reachable, but what answered there was not its walnut server/g],
  ['daemon', /is reachable, but the walnut (?:daemon|server) there did not answer|is reachable, but its walnut server did not take the connection/g],
  // providers/daemon-connection.ts (a test server) and providers/remote-sh.ts
  ['ephemeral', /ephemeral server|attach-only/g],
  ['shell_noise', /shell_noise:/g],
  // providers/daemon-connection.ts (notLinuxSentence)
  ['not_linux', /walnut sets up ssh hosts on linux only/g],
]

/**
 * Evidence in ssh and daemon output, MOST SPECIFIC FIRST: ssh output often
 * carries several of these words at once (a changed host key prints its
 * warning and then "Permission denied"; a proxy failure says "Connection
 * closed"). The `walnut-ssh-evidence:` tags come from
 * providers/ssh-credential-evidence.ts, which asks this machine's agent why ssh
 * only said "Permission denied".
 */
const PATTERNS: Array<[HostConnectErrorKind, RegExp]> = [
  ['host_key', /remote host identification has changed|host key verification failed|host key for \S+ has changed|you have requested strict checking|offending \S+ key in|disabled to avoid man-in-the-middle/],
  ['cert_expired', /walnut-ssh-evidence: cert-expired|certificate (has )?expired|expired certificate|certificate invalid: expired/],
  // A key file the host's settings name that is not there: the person's own key, and the reason before any agent.
  ['auth', /walnut-ssh-evidence: key-missing/],
  ['agent_missing', /walnut-ssh-evidence: agent-(missing|empty)|could not open a connection to your authentication agent|error connecting to agent|ssh_auth_sock is not set/],
  // A proxy that says its sign-in is invalid or expired (a cookie, a token, a session).
  // Before 'proxy': the same failure also prints "Connection closed by UNKNOWN port 65535".
  ['proxy_login', /walnut-ssh-evidence: proxy-login|proxy[\s\S]{0,300}?\b(cookie|token|login|session|credential)s?\b[^\n]{0,40}?\b(invalid|expired)\b/],
  ['proxy', /kex_exchange_identification|ssh_exchange_identification|connection closed by unknown port 65535|proxycommand|proxyjump|proxy (connect|error|failed)|stdio forwarding failed|jump host/],
  // ssh's own refusal shapes only: a bare "permission denied" is also what an
  // EACCES in a daemon start log says, and that is not a key problem.
  ['auth', /permission denied \([a-z0-9@.,-]+\)|too many authentication failures|no supported authentication methods|unprotected private key file/],
  ['dns', /could not resolve hostname|name or service not known|nodename nor servname|no address associated|temporary failure in name resolution/],
  ['refused', /connection refused/],
  ['unreachable', /no route to host|network is unreachable|connection reset|broken pipe|connection closed by/],
  ['timeout', /timed out|timeout|etimedout/],
  ['runtime', /bun|node|runtime|glibc|command not found|exec format error|illegal instruction/],
  // The program by each name a sentence gives it: connect errors say "Walnut server" now, and an
  // older host or the host program still says "daemon".
  ['daemon', /daemon|walnut server|process manager|handshake|capabilit|hello|tunnel|websocket/],
]

/**
 * The tag summarizeConnectFailure adds when ssh output says the proxy's login
 * expired: the proxy's own sentence runs past the 160-character summary, and a
 * summary cut before "cookie is invalid" read as a plain proxy failure, so every
 * fail-fast re-throw put the host back on the fast transient retry.
 */
export const PROXY_LOGIN_EVIDENCE = 'walnut-ssh-evidence: proxy-login (the SSH proxy says its own login is invalid or expired)'

/** The key file a failure's evidence names as missing (ssh-credential-evidence.ts `key-missing`), or undefined. */
export function missingKeyOf(message: string | undefined): string | undefined {
  return message ? /walnut-ssh-evidence: key-missing \((.+?)\)(?:\]|$)/m.exec(message)?.[1] : undefined
}

/**
 * Map a connect failure (the one-line summary from summarizeConnectFailure, or a
 * raw ssh/daemon error) to a kind, a next step and whether a plain retry can
 * work.
 *
 * `hostNames` are the user's own words for the host (alias, label, hostname,
 * user): the failure text embeds them ("Connection to node-box failed …"), and a
 * name like `node-box` or `bun-box` must not read as a runtime problem, so the
 * ssh patterns read the text with every name blanked out. Walnut's own
 * sentences are read before that, on the text as written; there a name only
 * disqualifies an occurrence that lies wholly inside it (a host labelled
 * "Ephemeral server" is still just a host). The echoed ssh command line is
 * dropped too: Walnut's own `-o StrictHostKeyChecking=no` must never read as a
 * host key problem.
 */
export function classifyHostConnectError(
  message: string,
  sshTarget: string,
  hostNames: readonly string[] = [],
  target: HostConnectTarget = {},
): HostConnectHint {
  const text = message.toLowerCase()
    .split('\n').filter((line) => !line.trim().startsWith('command failed:')).join('\n')
    .replace(/(^|\s)-o\s*\S+/g, ' ')
  const names = hostNames.map((name) => name.trim().toLowerCase()).filter(Boolean).map(nameToken)
  const spans = names.flatMap((re) => [...text.matchAll(re)].map((hit): [number, number] => [hit.index, hit.index + hit[0].length]))
  const said = (re: RegExp) => [...text.matchAll(re)].some((hit) => {
    const start = hit.index
    const end = start + hit[0].length
    return !spans.some(([s, e]) => s <= start && end <= e)
  })
  let kind = WALNUT_SENTENCES.find(([, re]) => said(re))?.[0]
  if (!kind) {
    const blanked = names.reduce((m, re) => m.replace(re, ' '), text)
    kind = PATTERNS.find(([, re]) => re.test(blanked))?.[0] ?? 'unknown'
  }
  if (target.net && !NET_KINDS.has(kind)) kind = 'unknown'
  const keyFile = kind === 'auth' ? missingKeyOf(message) : undefined
  return { kind, hint: hintForKind(kind, sshTarget, keyFile ? { ...target, keyFile } : target), retryable: RETRYABLE[kind] }
}

/** A host name as a whole token: a user named `me` must not punch a hole in "permission". */
function nameToken(lowerName: string): RegExp {
  const escaped = lowerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![a-z0-9_.-])${escaped}(?![a-z0-9_-])`, 'g')
}

/**
 * The host IS connected; listing the directory itself failed (EACCES, a daemon
 * RPC error). Not an SSH problem, so none of the connect hints apply: an
 * "EACCES: permission denied" here used to be read as an SSH key problem.
 */
export function describeListingError(hostLabel: string): HostConnectHint {
  return { kind: 'listing', hint: hintForKind('listing', hostLabel, { label: hostLabel }), retryable: RETRYABLE.listing }
}

/** The connect error of a machine that answers ssh but is not Linux (`uname -s`); the not_linux kind reads it. */
export function notLinuxSentence(host: string, os: string): string {
  return `${host} runs ${os.slice(0, 40)}: Walnut sets up SSH hosts on Linux only`
}
