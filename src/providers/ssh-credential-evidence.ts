/**
 * Why did ssh say "Permission denied (publickey)"? ssh itself never says: an
 * expired certificate, an agent that is not running and a key the host does
 * not accept all read the same. The difference decides the next step (a login
 * command versus a key problem) and whether Walnut can simply wait and retry,
 * so on an auth failure this asks the LOCAL side, where the answer lives:
 *
 *   - every certificate (the agent's, and `ssh -G`'s certificatefile) is past
 *     its valid-until, none is still valid, AND either one of them is this
 *     host's own certificatefile or no other key could have been offered
 *                                                                 → cert-expired
 *   - no usable agent (SSH_AUTH_SOCK unset, or `ssh-add -L` cannot reach it)
 *     and every `ssh -G` identityfile is absent or passphrase-protected
 *                                                                 → agent-missing
 *   - the agent holds no keys, same identityfile condition        → agent-empty
 *
 * Anything else is a plain `auth` failure (a key the host does not accept, the
 * wrong user): an expired certificate that has nothing to do with this host,
 * next to a key that was offered and refused, must not send the user to a
 * login command and put the host on the credential retry schedule.
 *
 * "Another key" means one that is not a certificate's own key: an agent loaded
 * with `ssh-add` holds a key AND its certificate, and that key is the same
 * credential (compared by SHA256 fingerprint).
 *
 * The finding rides the error as ONE line, `walnut-ssh-evidence: <tag> ...`,
 * which classifyHostConnectError reads and summarizeConnectFailure keeps.
 * Everything runs as async child processes with short timeouts (never on the
 * event loop), only after an auth failure. Private key files are only ever
 * handed to `ssh-keygen -y -P ''` (which prints the public half, or refuses a
 * passphrase-protected key); their contents never enter this process.
 */

import { execFile } from '../lib/spawn-off-thread.js'
import fs from 'node:fs/promises'
import { sshAgentEnv, sshAgentSock, sshHome } from '../lib/ssh-home.js'
import { pointInTime } from '../core/time-words.js'

export const SSH_EVIDENCE_PREFIX = 'walnut-ssh-evidence:'

export type SshEvidenceTag = 'agent-missing' | 'agent-empty' | 'cert-expired' | 'key-missing'

export interface SshEvidence {
  tag: SshEvidenceTag
  /** Human detail: "SSH_AUTH_SOCK is not set", "valid until 2026-09-24 08:00". */
  detail: string
}

export interface RunResult { code: number; stdout: string; stderr: string }

export interface EvidenceDeps {
  env?: Record<string, string | undefined>
  run?: (file: string, args: string[], input?: string) => Promise<RunResult>
  readFile?: (p: string) => Promise<string>
  now?: () => number
}

const TIMEOUT_MS = 3_000
/** Bound on keys / certificates / identity files looked at, so a crowded agent cannot stall a connect. */
const MAX_ITEMS = 8

function defaultRun(file: string, args: string[], input?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    // sshAgentEnv: the agent this process's ssh uses (in Walnut Demo, the account's once it uses the account's ~/.ssh).
    const child = execFile(file, args, { encoding: 'utf-8', timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, env: sshAgentEnv() }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
}

/** True for the ssh failures worth asking the agent about. */
export function looksLikeCredentialFailure(message: string): boolean {
  return /permission denied \([^)]*publickey|could not open a connection to your authentication agent|error connecting to agent/i.test(message)
    && !message.includes(SSH_EVIDENCE_PREFIX)
}

/** Certificate lines of `ssh-add -L` (or a -cert.pub file): `<type>-cert-v01@openssh.com <base64> [comment]`. */
export function certLines(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => /^\S+-cert-v01@openssh\.com\s+\S+/.test(l))
}

/**
 * The valid-until of one `ssh-keygen -L` report, in ms (local time, which is how
 * ssh-keygen prints it), Infinity for "forever" / "after X", null when unreadable.
 */
export function certValidUntil(keygenReport: string): number | null {
  const line = keygenReport.split('\n').map((l) => l.trim()).find((l) => l.startsWith('Valid:'))
  if (!line) return null
  if (/^Valid:\s*forever/i.test(line) || /^Valid:\s*after\s/i.test(line)) return Infinity
  const m = line.match(/(?:\bto|\bbefore)\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/)
  if (!m) return null
  const t = new Date(m[1]).getTime()
  return Number.isFinite(t) ? t : null
}

/** The valid-from of the same report, or null when it names none. */
export function certValidFrom(keygenReport: string): number | null {
  const m = keygenReport.match(/^\s*Valid:\s*from\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/m)
  const t = m ? new Date(m[1]).getTime() : NaN
  return Number.isFinite(t) ? t : null
}

/** When the certificates read last were signed, by when each runs out: a sign-in letter says it (sign-in-words.ts). */
const signedAt = new Map<number, number>()
const SIGNED_KEPT = 20
/** When this machine's certificate that runs out at `expiresAt` was signed; undefined when none like it was read. */
export function certSignedAt(expiresAt: number): number | undefined {
  return signedAt.get(expiresAt)
}

function fmt(ms: number): string {
  return pointInTime(ms, { dated: true })
}

function filesFromSshG(output: string, key: string, home: string): string[] {
  const re = new RegExp(`^${key}\\s+(.+)$`, 'i')
  return output.split('\n')
    .map((l) => l.trim().match(re)?.[1]?.trim())
    .filter((p): p is string => !!p && p.toLowerCase() !== 'none')
    .map((p) => (p.startsWith('~/') ? home + p.slice(1) : p))
}

/** `certificatefile` paths `ssh -G <target>` resolves for this host (config only, no network). */
export function certificateFilesFromSshG(output: string, home: string): string[] {
  return filesFromSshG(output, 'certificatefile', home)
}

/** `identityfile` paths `ssh -G <target>` resolves (the defaults included, whether or not they exist). */
export function identityFilesFromSshG(output: string, home: string): string[] {
  return filesFromSshG(output, 'identityfile', home)
}

/**
 * The certificate files this host signs in with, as ssh loads them: the `certificatefile`s it names
 * (`named`), or when it names none the `<identityfile>-cert.pub` ssh loads beside each identity file
 * by itself. An old certificate beside a file that never expires must not hide the named one running
 * out, nor stand in for one not readable.
 */
export function hostCertificateFiles(output: string, home: string): { files: string[]; named: boolean } {
  const named = certificateFilesFromSshG(output, home)
  const files = named.length ? named : identityFilesFromSshG(output, home).map((f) => `${f}-cert.pub`)
  return { files: [...new Set(files)].slice(0, MAX_ITEMS), named: named.length > 0 }
}

/**
 * The ONE reader of a host's own certificates (hostCertificateFiles, read): the expiry ahead
 * (sshCertificateExpiry) and the reason a refused dial gives (gatherSshCredentialEvidence) both read
 * it, so a certificate that runs out is also the reason its refusal names (2026-11-26: only the
 * expiry reader looked beside the identity file, so the refusal read as a plain key refusal and sent
 * a second letter). `own`: the host names it, so it is the one that mattered even with other keys
 * refused; one found beside an identity file counts like the agent's, only when no other key was.
 */
export async function hostCertificateLines(sshGOutput: string, home: string, readFile: (p: string) => Promise<string>): Promise<Array<{ line: string; own: boolean }>> {
  const { files, named } = hostCertificateFiles(sshGOutput, home)
  const out: Array<{ line: string; own: boolean }> = []
  for (const file of files) {
    try { for (const line of certLines(await readFile(file))) out.push({ line, own: named }) } catch { /* configured but absent */ }
  }
  return out.slice(0, MAX_ITEMS)
}

/** Plain (non-certificate) public key lines of `ssh-add -L`. */
export function plainKeyLines(text: string): string[] {
  return text.split('\n').map((l) => l.trim())
    .filter((l) => /^(ssh-|ecdsa-|sk-)\S+\s+\S+/.test(l) && !/-cert-v01@openssh\.com\s/.test(l))
}

/** The `SHA256:…` fingerprint in `ssh-keygen -l` output, or in a `-L` report's "Public key:" line. */
export function fingerprintOf(text: string, certReport = false): string | null {
  const scope = certReport ? text.split('\n').find((l) => /^\s*Public key:/.test(l)) ?? '' : text
  return scope.match(/SHA256:[A-Za-z0-9+/=]+/)?.[0] ?? null
}

/**
 * Ask the local agent (and the host's configured certificate files) what is
 * wrong. Null = nothing conclusive: the plain auth hint stands.
 */
export async function gatherSshCredentialEvidence(sshTarget: string, deps: EvidenceDeps = {}): Promise<SshEvidence | null> {
  const env = deps.env ?? process.env
  const run = deps.run ?? defaultRun
  const readFile = deps.readFile ?? ((p: string) => fs.readFile(p, 'utf-8'))
  const now = (deps.now ?? Date.now)()

  // 1. The agent: which keys and certificates ssh could have offered from it.
  let agent: 'unset' | 'unreachable' | 'empty' | 'ok' = 'unset'
  const agentKeys: string[] = []
  const certs: Array<{ line: string; own: boolean }> = []
  if (sshAgentSock(env)) {
    const listed = await run('ssh-add', ['-L'])
    if (listed.code === 2 || /could not open a connection|error connecting to agent/i.test(listed.stderr)) agent = 'unreachable'
    else if (listed.code === 1 && /no identities/i.test(listed.stdout + listed.stderr)) agent = 'empty'
    else {
      agent = 'ok'
      agentKeys.push(...plainKeyLines(listed.stdout).slice(0, MAX_ITEMS))
      for (const line of certLines(listed.stdout).slice(0, MAX_ITEMS)) certs.push({ line, own: false })
    }
  }

  // 2. This host's own configuration: its certificate files and identity files.
  const home = sshHome(env)
  let identityFiles: string[] = []
  try {
    const g = await run('ssh', ['-G', sshTarget])
    certs.push(...await hostCertificateLines(g.stdout, home, readFile))
    identityFiles = identityFilesFromSshG(g.stdout, home).slice(0, MAX_ITEMS)
  } catch { /* ssh -G unavailable */ }

  // A passphrase-less identity file is a key ssh offers with no agent at all.
  const fileKeys = (await Promise.all(identityFiles.map(async (file) => {
    const r = await run('ssh-keygen', ['-y', '-P', '', '-f', file])
    return r.code === 0 ? plainKeyLines(r.stdout)[0] ?? null : null
  }))).filter((k): k is string => !!k)

  // 3. Certificates: all expired, and it plausibly was the one that mattered.
  let latestExpired = -Infinity
  let anyValid = false
  let ownExpired = false
  const certKeyPrints = new Set<string>()
  // `-f -`, never `-f /dev/stdin`: Node hands a child its stdin as a socketpair, and on Linux
  // opening /dev/stdin (/proc/self/fd/0) on a socket fails with ENXIO, so every read came back
  // empty there. macOS opens it fine, which is why only Linux CI saw it.
  for (const cert of certs) {
    const report = await run('ssh-keygen', ['-L', '-f', '-'], cert.line + '\n')
    const until = certValidUntil(report.stdout)
    const print = fingerprintOf(report.stdout, true)
    if (print) certKeyPrints.add(print)
    if (until === null) continue
    if (until > now) anyValid = true
    else {
      latestExpired = Math.max(latestExpired, until)
      if (cert.own) ownExpired = true
    }
  }
  if (!anyValid && Number.isFinite(latestExpired)) {
    // A key that is not some certificate's own key was offered too, and refused.
    const prints = await Promise.all([...agentKeys, ...fileKeys].map(async (key) =>
      fingerprintOf((await run('ssh-keygen', ['-l', '-f', '-'], key + '\n')).stdout)))
    const otherKey = prints.some((p) => !p || !certKeyPrints.has(p))
    if (ownExpired || !otherKey) return { tag: 'cert-expired', detail: `SSH certificate expired at ${fmt(latestExpired)}` }
    return null
  }
  if (anyValid || agent === 'ok' || fileKeys.length > 0) return null

  // 4. Nothing ssh could have offered at all.
  if (agent === 'empty') return { tag: 'agent-empty', detail: 'the SSH agent holds no keys' }
  if (agent === 'unreachable') return { tag: 'agent-missing', detail: 'the SSH agent at SSH_AUTH_SOCK does not answer' }
  return { tag: 'agent-missing', detail: 'SSH_AUTH_SOCK is not set for Walnut' }
}

/**
 * When this machine's SSH certificate for a host stops being valid, in ms (ssh-keygen's local
 * time): the latest valid-until of the host's own certificates (its certificatefile, or when it names none the
 * `-cert.pub` beside each identityfile, which ssh loads by itself), or of the agent's
 * when the host names none (a renewed one next to an expired one is what ssh uses). Infinity for a
 * certificate valid forever, null when the host signs in with no certificate (or none is readable).
 * Read ahead of time, so the user hears before it expires (hosts/ssh-cert-expiry-alert.ts):
 * config and local files only, no network, async child processes with short timeouts.
 */
export async function sshCertificateExpiry(sshTarget: string, deps: EvidenceDeps = {}): Promise<number | null> {
  const env = deps.env ?? process.env
  const run = deps.run ?? defaultRun
  const readFile = deps.readFile ?? ((p: string) => fs.readFile(p, 'utf-8'))
  const home = sshHome(env)
  let lines: string[] = []
  try {
    lines = (await hostCertificateLines((await run('ssh', ['-G', sshTarget])).stdout, home, readFile)).map((c) => c.line)
  } catch { /* ssh -G unavailable */ }
  if (!lines.length && sshAgentSock(env)) {
    const listed = await run('ssh-add', ['-L']).catch(() => null)
    if (listed?.code === 0) lines = certLines(listed.stdout).slice(0, MAX_ITEMS)
  }
  let latest: number | null = null
  for (const line of lines) {
    // `-f -`: see gatherSshCredentialEvidence.
    const report = (await run('ssh-keygen', ['-L', '-f', '-'], line + '\n')).stdout
    const until = certValidUntil(report)
    if (until === null) continue
    latest = Math.max(latest ?? -Infinity, until)
    const from = certValidFrom(report)
    if (from === null) continue
    signedAt.delete(until)
    signedAt.set(until, from)
    if (signedAt.size > SIGNED_KEPT) signedAt.delete(signedAt.keys().next().value!)
  }
  return latest
}

export function formatSshEvidence(e: SshEvidence): string {
  return `${SSH_EVIDENCE_PREFIX} ${e.tag} (${e.detail})`
}

/**
 * The first key file the host's SSH settings name that is not there (ssh's "no such identity"
 * line), whole, or null. Never shortened to `~`: in Walnut Demo HOME is the Demo's own, and bun's
 * os.userInfo() reads $HOME too, so a `~` there read as the person's real home (2026-11-08).
 * ssh prints that line only for an IdentityFile the settings name, so it is the person's own key,
 * and the reason before any agent: the agent evidence alone sent a person whose config named a
 * missing key to start an agent.
 */
export function missingKeyFile(message: string): string | null {
  const m = /^no such identity: (.+): no such file or directory$/im.exec(message)
  return m ? m[1]!.trim() : null
}

/** Append the evidence line to an auth failure; any other error comes back untouched. */
export async function annotateCredentialFailure(err: unknown, sshTarget: string, deps: EvidenceDeps = {}): Promise<unknown> {
  const message = err instanceof Error ? err.message : String(err)
  if (!looksLikeCredentialFailure(message)) return err
  let evidence: SshEvidence | null = null
  const key = missingKeyFile(message)
  if (key) evidence = { tag: 'key-missing', detail: key }
  else try { evidence = await gatherSshCredentialEvidence(sshTarget, deps) } catch { return err }
  if (!evidence) return err
  const annotated = new Error(`${message}\n${formatSshEvidence(evidence)}`)
  if (err instanceof Error && err.stack) annotated.stack = err.stack
  return annotated
}
