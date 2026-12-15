/**
 * dtach lifecycle helpers — when to keep vs reap the persistent dtach sessions.
 *
 * Core rule: connection-break events (WS flap, idle, server restart) NEVER kill
 * the dtach session — that's the whole point. Only explicit intent (user
 * "End terminal"), loss of ownership (session deleted), or a clean orphan sweep may
 * destroy it. Task completion uses a conditional kill: a dtach session running
 * a real foreground process (build/test) is kept; an idle shell is reaped.
 *
 * A dtach "session" is a unix socket (see dtachSocketPath) plus the detached
 * `dtach -A` master process holding the pty, whose pid and start time sit in
 * the `.dpid` record beside the socket. Killing it = SIGTERM that one master
 * once its identity is proved (dtach-master.ts: never a name or a pattern),
 * then remove the socket and the record; the shell under it gets SIGHUP when
 * the master's pty closes.
 *
 * A PLAIN terminal (dtach unavailable, see dtach-check.ts) has no socket and no
 * master: the socket helpers below simply find nothing, and conditionalReap
 * ends such a shell through the TerminalManager, which holds its only process.
 */

import { localIfOwnRow, ownRowsOf } from '../../core/hosts/this-machine-row.js'
import type { SessionRecord } from '../../core/types.js'
import { dtachSocketPath, dtachPidPath, dtachOwnerMarkerPath, DTACH_SOCKET_DIR, REMOTE_DTACH_SOCKET_DIR, REMOTE_TEST_ROOT } from './spawn.js'
import { hostLinkRunsScripts, runOnTerminalHost } from './host-shell.js'
import { buildIsolatedRetireScript } from '../../providers/remote-isolation.js'
import { chooseDtachMaster, dtachProbeScript, parseDtachProbe, stopDtachMaster, type StopOutcome } from './dtach-master.js'
import { WALNUT_HOME } from '../../constants.js'
import { sessionStoreView } from '../../core/session-tracker.js'
import { getConfig } from '../../core/config-manager.js'
import { shellQuote } from '../../providers/session-io.js'
import { log } from '../../logging/index.js'
import { parseTerminalKey, terminalKeyFor } from '../../core/terminal-key.js'

const CMD_TIMEOUT_MS = 8_000

/**
 * One terminal of a session: `terminalKey` names which (core/terminal-key.ts);
 * absent means the session's first terminal, whose key is the session id.
 */
export type TerminalRef = Pick<SessionRecord, 'claudeSessionId' | 'host'> & { terminalKey?: string }

function keyOf(ref: TerminalRef): string {
  return ref.terminalKey ?? ref.claudeSessionId
}

/**
 * Shell names that mean "no foreground task" when reported as the descendant command.
 *
 * CROSS-FILE COUPLING (do NOT prune the dash-prefixed / `login` entries):
 * spawn.ts launches the shell as a LOGIN shell (`-l`). A login shell reports in
 * `ps comm` with a LEADING DASH (`-zsh`, `-bash`, …) or, on some systems, as
 * `login`. These are NOT duplicates of `zsh`/`bash` — they are the exact strings
 * hasForegroundProcess() will see for an idle login shell. If they're removed,
 * an idle login shell is misclassified as a running task → conditionalReap
 * returns 'kept' → the terminal is NEVER reaped (permanent, silent leak).
 */
const SHELL_COMMANDS = new Set([
  'bash', 'zsh', '-zsh', '-bash', 'sh', '-sh', 'fish', '-fish',
  'tcsh', '-tcsh', 'csh', '-csh', 'ksh', 'dash', '-dash',
  'dtach', 'login',
])

/**
 * Run a shell snippet locally, or on the terminal's host the terminal's way
 * (host-shell.ts: ssh over the shared ControlMaster warmed by the probe and the
 * spawn, or the host's daemon link where it has no SSH route).
 */
function runShell(host: string | undefined, script: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return runOnTerminalHost(host, script, { timeoutMs: CMD_TIMEOUT_MS, ssh: 'command' })
}

/**
 * Run a dtach-master.ts script on the terminal's host under /bin/sh. Over ssh a
 * script runs in the login shell, and zsh (a common one) does not split an
 * unquoted `$owners` into words, so a pid list would read as one bad word.
 */
function runPosix(host: string | undefined, script: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return runOnTerminalHost(host, script, { timeoutMs: CMD_TIMEOUT_MS, ssh: 'posix' })
}

/**
 * Does the dtach session have a real foreground process (not just a shell)?
 * dtach has no `display-message`; instead we inspect the process tree under the
 * session's master. If the deepest descendant is a plain shell → idle;
 * anything else (node/vim/npm/...) → a real task is running.
 *
 * Returns false when the session is absent or only an idle shell.
 *
 * The master is the verified one (dtach-master.ts: its pid record, else the
 * socket's owner, each proved by start time and argv), never a command-line
 * match, which also picked up any process that only named the socket. The
 * probe carries the WHOLE process table in the same round trip, and the tree is
 * walked in JS. WHY `ps -ax -o pid= -o ppid= -o comm=` (and NOT `ps --ppid`):
 * `--ppid` is GNU-only and errors with "ps: illegal option" on macOS BSD ps;
 * the BSD `-g` fallback means process-GROUP-id (not pid). `ps -ax -o pid= -o
 * ppid= -o comm=` is portable across macOS BSD ps and Linux GNU ps (one -o per
 * column: procps 3.3.10 takes everything after a column's `=` as its header,
 * commas included), so we get the same table on both and resolve the leaf
 * ourselves.
 */
export async function hasForegroundProcess(recorded: TerminalRef): Promise<boolean> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const record = await localIfOwnRow(recorded)
  const sock = dtachSocketPath(keyOf(record), !!record.host)
  const res = await runPosix(record.host, dtachProbeScript(sock, true))
  const probe = parseDtachProbe(res.stdout)
  const masters = chooseDtachMaster(probe, sock).targets.map((t) => String(t.pid))
  if (masters.length === 0) return false // no verified dtach master → no session

  // Build ppid → children[] adjacency from the ps table.
  const children = new Map<string, { pid: string; comm: string }[]>()
  for (const line of probe.table) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (!m) continue
    const [, pid, ppid, commRaw] = m
    // comm may be a full path (Linux GNU ps); take the basename for matching.
    const comm = commRaw.trim().split('/').pop() ?? ''
    if (!children.has(ppid)) children.set(ppid, [])
    children.get(ppid)!.push({ pid, comm })
  }

  // Walk down from the master to the deepest descendant (the foreground cmd).
  return masters.some((masterPid) => {
    let leaf = ''
    let cur = masterPid
    const seen = new Set<string>()
    while (!seen.has(cur)) {
      seen.add(cur)
      const kids = children.get(cur)
      if (!kids || kids.length === 0) break
      // Follow the first child; on a single interactive terminal the tree is linear.
      const next = kids[0]
      leaf = next.comm
      cur = next.pid
    }
    return !!leaf && !SHELL_COMMANDS.has(leaf)
  })
}

/** Where a shell is: its directory, and the root of the git repository that holds it (if any). */
export interface ShellPlace { cwd: string; root: string | null }

/** The working directory of process `pid` on the host (Linux /proc, else lsof), and its git root. */
function cwdScript(pid: number): string {
  return [
    `d=$(readlink /proc/${pid}/cwd 2>/dev/null || lsof -a -p ${pid} -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')`,
    '[ -n "$d" ] || exit 0',
    'echo "CWD:$d"',
    'r=$(git -C "$d" rev-parse --show-toplevel 2>/dev/null) && echo "ROOT:$r"',
  ].join('\n')
}

async function placeOf(host: string | undefined, pid: number): Promise<ShellPlace | null> {
  if (!Number.isInteger(pid) || pid <= 1) return null
  const lines = (await runPosix(host, cwdScript(pid))).stdout.split('\n').map((l) => l.trim())
  const cwd = lines.find((l) => l.startsWith('CWD:/'))?.slice(4)
  if (!cwd) return null
  const root = lines.find((l) => l.startsWith('ROOT:/'))?.slice(5) ?? null
  return { cwd, root }
}

/**
 * The directory the terminal's shell is in now (after the user's `cd`), with
 * the root of the git repository it is in (`git diff` prints paths from
 * there), so a relative path the output prints opens the file it means. The
 * shell is the deepest shell under the verified dtach master (a wrapper `sh -c` may sit
 * above it; a running `vim` below it is not a shell). `plainPid`: a shell this
 * server runs without dtach (its pty's own process). Null when it cannot be told.
 */
export async function terminalShellCwd(recordedRef: TerminalRef, plainPid?: number): Promise<ShellPlace | null> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const ref = await localIfOwnRow(recordedRef)
  if (plainPid !== undefined) return placeOf(ref.host, plainPid)
  const sock = dtachSocketPath(keyOf(ref), !!ref.host)
  const probe = parseDtachProbe((await runPosix(ref.host, dtachProbeScript(sock, true))).stdout)
  const master = chooseDtachMaster(probe, sock).targets[0]
  if (!master) return null
  const children = new Map<string, { pid: string; comm: string }[]>()
  for (const line of probe.table) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (!m) continue
    const [, pid, ppid, commRaw] = m
    if (!children.has(ppid!)) children.set(ppid!, [])
    children.get(ppid!)!.push({ pid: pid!, comm: commRaw!.trim().split('/').pop() ?? '' })
  }
  let shell = ''
  let cur = String(master.pid)
  const seen = new Set<string>()
  while (!seen.has(cur)) {
    seen.add(cur)
    const next = children.get(cur)?.[0]
    if (!next) break
    if (SHELL_COMMANDS.has(next.comm) && next.comm !== 'dtach' && next.comm !== 'login') shell = next.pid
    cur = next.pid
  }
  return shell ? placeOf(ref.host, Number(shell)) : null
}

/**
 * Explicitly destroy a session's dtach session (signal its verified master,
 * remove socket + record). 'left' when a process may hold the socket but could
 * not be proved its master: nothing was signalled and the socket is kept, and
 * `reason` says why (what "End terminal" reports instead of claiming it ended).
 */
export async function stopDtachSession(recorded: TerminalRef): Promise<StopOutcome> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const record = await localIfOwnRow(recorded)
  const sock = dtachSocketPath(keyOf(record), !!record.host)
  const ctx = { sessionId: record.claudeSessionId, terminalKey: keyOf(record), host: record.host }
  const res = await stopDtachMaster((script) => runPosix(record.host, script), sock, ctx)
  if (res.outcome === 'stopped') {
    log.web.info('dtach session killed', { ...ctx, source: res.source, pids: res.signalled })
  } else if (res.outcome === 'nothing') {
    log.web.debug('dtach kill noop (likely already gone)', { ...ctx, reason: res.reason })
  }
  return res
}

/**
 * A test server shutting down ends the terminals it opened on remote hosts (their
 * sockets live in its own root there, remote-isolation.ts, which goes next), each
 * master proved before it is signalled. Bounded per host by the caller.
 */
export async function endTestServerRemoteTerminals(hosts: string[]): Promise<void> {
  await Promise.all(hosts.map(async (host) => {
    try {
      const { owner, ids } = await listWalnutDtach(host)
      if (owner !== WALNUT_HOME) return
      for (const id of ids) await stopDtachSession({ claudeSessionId: id, host }).catch(() => {})
    } catch { /* the host is gone: nothing of ours can be ended there now */ }
  }))
}

/**
 * After the daemons retired: the test server's /tmp root on each host its terminal
 * reached, removed the way a daemon's is (buildIsolatedRetireScript: never a symlink
 * or another user's dir, and only once any daemon of that dir is proven stopped).
 */
export async function retireTestServerTerminalRoots(hosts: string[]): Promise<void> {
  if (!REMOTE_TEST_ROOT) return
  const root = REMOTE_TEST_ROOT
  await Promise.all(hosts.map(async (host) => {
    try { await runShell(host, buildIsolatedRetireScript(root)) } catch { /* the host is gone: its daemon-less root is swept by the next test server there */ }
  }))
}

/** stopDtachSession, outcome only. */
export async function killDtachSession(record: TerminalRef): Promise<StopOutcome['outcome']> {
  return (await stopDtachSession(record)).outcome
}

/**
 * Conditional reap of ONE terminal. Keeps the dtach session if a client is
 * actively viewing it OR a foreground process is still running; otherwise
 * kills it. Returns 'killed' | 'kept'.
 *
 * The viewing check exists because task completion is a data-model event that
 * says nothing about the user's screen: marking a task done while its terminal
 * tab is open used to vaporize the shell mid-look ("terminal randomly dies").
 * An idle viewed terminal is later collected by the periodic reaper / orphan
 * sweep once the session record itself is deleted.
 */
export async function conditionalReapTerminal(recordedRef: TerminalRef): Promise<'killed' | 'kept'> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const ref = await localIfOwnRow(recordedRef)
  const key = keyOf(ref)
  const ctx = { sessionId: ref.claudeSessionId, terminalKey: key }
  try {
    const { terminalManager } = await import('./terminal-manager.js')
    if (terminalManager.isViewing(key)) {
      log.web.info('dtach kept (client attached)', ctx)
      return 'kept'
    }
    // Plain shell: no dtach master to inspect, and its detached pty dies at
    // grace expiry anyway, so end it now like an idle shell.
    if (terminalManager.liveMode(key)?.persistent === false) {
      terminalManager.end(key)
      log.web.info('plain terminal ended (no dtach socket)', ctx)
      return 'killed'
    }
  } catch { /* terminal feature disabled → fall through to process check */ }
  if (await hasForegroundProcess(ref)) {
    log.web.info('dtach kept (foreground process running)', ctx)
    return 'kept'
  }
  // A master that could not be proved is left running, so the terminal is kept.
  return (await killDtachSession(ref)) === 'left' ? 'kept' : 'killed'
}

/**
 * Conditional reap of EVERY terminal of a session (task completion / session
 * stop): each one by conditionalReapTerminal. 'kept' when any was kept.
 */
export async function conditionalReap(recorded: Pick<SessionRecord, 'claudeSessionId' | 'host'>): Promise<'killed' | 'kept'> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const record = await localIfOwnRow(recorded)
  const keys = await sessionTerminalKeys(record)
  let kept = false
  for (const terminalKey of keys) {
    if ((await conditionalReapTerminal({ ...record, terminalKey })) === 'kept') kept = true
  }
  return kept ? 'kept' : 'killed'
}

/**
 * The keys of a session's terminals: the ones this process holds, the sockets on
 * its host, and always its first terminal (a listing that fails must not lose
 * the one terminal a session had before it could hold several).
 */
export async function sessionTerminalKeys(recorded: Pick<SessionRecord, 'claudeSessionId' | 'host'>): Promise<string[]> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const record = await localIfOwnRow(recorded)
  const sid = record.claudeSessionId
  const keys = new Set<string>([terminalKeyFor(sid)])
  try {
    const { terminalManager } = await import('./terminal-manager.js')
    for (const { slot } of terminalManager.liveSlots(sid)) keys.add(terminalKeyFor(sid, slot))
  } catch { /* terminal feature disabled */ }
  try {
    const listed = await listWalnutDtach(record.host)
    for (const id of listed.ids) if (parseTerminalKey(id).sessionId === sid) keys.add(id)
  } catch (err) {
    log.web.debug('sessionTerminalKeys: list failed', { sessionId: sid, host: record.host, error: String(err) })
  }
  return [...keys].sort((a, b) => parseTerminalKey(a).slot - parseTerminalKey(b).slot)
}

/**
 * The slots of a session's persistent terminals whose dtach socket is on its
 * host now: what another device, or this page after a reload, can reattach.
 * Throws when the host could not be listed.
 */
export async function listSessionDtachSlots(recorded: Pick<SessionRecord, 'claudeSessionId' | 'host'>): Promise<number[]> {
  // A record on this machine's own host row is this machine's (this-machine-row.ts): no ssh to itself.
  const record = await localIfOwnRow(recorded)
  const listed = await listWalnutDtach(record.host)
  const slots = listed.ids
    .map((id) => parseTerminalKey(id))
    .filter((k) => k.sessionId === record.claudeSessionId)
    .map((k) => k.slot)
  return [...new Set(slots)].sort((a, b) => a - b)
}

/**
 * List walnut dtach socket terminal keys (core/terminal-key.ts) present on a host (local or remote),
 * the ids that have a master pid record (`.dpid`), and the dir's ownership
 * marker (see dtachOwnerMarkerPath in spawn.ts). One round-trip: `OWNER:<data-dir>`
 * line first, then the socket paths, then the record paths (two `ls` calls, so a
 * zsh login shell's "no matches" for one never hides the other).
 */
async function listWalnutDtach(host: string | undefined): Promise<{ owner: string | null; ids: string[]; records: string[] }> {
  const dir = shellQuote(host ? REMOTE_DTACH_SOCKET_DIR : DTACH_SOCKET_DIR)
  const script =
    `echo "OWNER:$(cat ${shellQuote(dtachOwnerMarkerPath(!!host))} 2>/dev/null)"; ` +
    `ls -1 ${dir}/walnut-*.dsock 2>/dev/null || true; ` +
    `ls -1 ${dir}/walnut-*.dpid 2>/dev/null || true`
  const res = await runShell(host, script)
  const lines = res.stdout.split('\n')
  const ownerLine = lines.find((l) => l.startsWith('OWNER:'))
  const owner = ownerLine?.slice('OWNER:'.length).trim() || null
  const idsWith = (ext: string) => lines
    .map((l) => l.trim())
    .filter((l) => l.endsWith(ext))
    .map((p) => (p.split('/').pop() ?? '').replace(/^walnut-/, '').slice(0, -ext.length))
    .filter((id) => /^[A-Za-z0-9_-]+$/.test(id))
  return { owner, ids: idsWith('.dsock'), records: idsWith('.dpid') }
}

/**
 * May THIS instance sweep the socket dir it sees on `host`?
 *
 * The sweep's kill rule ("sid absent from MY registry → kill") is only sound
 * when the sockets were created against MY registry. The `.owner` marker
 * records which data dir (WALNUT_HOME) the sockets belong to; it is written
 * exclusively by the SPAWN paths — a sweeper never claims, so a misconfigured
 * instance (isolated registry, inherited production socket dir — the
 * 2026-08-18 recurrence) sees a foreign marker and refuses.
 *
 *   marker == my WALNUT_HOME → sweep.
 *   marker missing           → refuse (pre-upgrade sockets are unattributable;
 *                              the true owner claims on its next spawn, which
 *                              re-enables sweeping. An empty dir has nothing
 *                              to reap anyway).
 *   marker foreign           → refuse + loud log. LOCAL self-heal: if the
 *                              foreign data dir no longer exists (a torn-down
 *                              temp instance claimed first), drop the stale
 *                              marker so the true owner's next spawn reclaims.
 *                              (Remote markers hold LOCAL Mac paths, so an
 *                              existence check on the remote host would be
 *                              meaningless — remote foreign markers only log.)
 */
async function maySweepDtachDir(host: string | undefined, owner: string | null, socketCount: number): Promise<boolean> {
  if (owner === WALNUT_HOME) return true
  if (owner === null) {
    if (socketCount > 0) {
      log.web.info('reapOrphanDtach: socket dir unclaimed, skipping (owner claims on next spawn)', { host, socketCount })
    }
    return false
  }
  log.web.warn('reapOrphanDtach: socket dir owned by another instance, refusing to sweep', {
    host, owner, myHome: WALNUT_HOME, socketCount,
  })
  if (!host) {
    try {
      const { existsSync, rmSync } = await import('node:fs')
      if (!existsSync(owner)) {
        rmSync(dtachOwnerMarkerPath(), { force: true })
        log.web.warn('reapOrphanDtach: dropped stale owner marker (data dir gone)', { owner })
      }
    } catch { /* best-effort */ }
  }
  return false
}

/**
 * Orphan reaper: sweep `walnut-*.dsock` dtach sockets on the local host (and
 * known remote hosts) and kill any whose backing session no longer exists in
 * the registry. Safety net for the "conditional keep" strategy. Best-effort.
 *
 * `remoteHosts`: also ssh the remote hosts. Off under vitest by default, for the
 * host warmup's reason (hostWarmupGateReason): every test that boots a server
 * would otherwise ssh each host in its config, and the developer's real ones
 * when HOME is real.
 */
export async function reapOrphanDtach(opts: { remoteHosts?: boolean } = {}): Promise<void> {
  const remoteHosts = opts.remoteHosts ?? !process.env.VITEST
  let liveIds: Set<string>
  /** The hosts of the store's sessions, collected in the same pass (the store's own rows, never copied). */
  const sessionHosts = new Set<string>()
  try {
    // One synchronous pass over the store's rows: a sweep copied all ~8.5k of them to read two fields.
    const view = await sessionStoreView()
    liveIds = new Set<string>()
    for (const s of view) {
      liveIds.add(s.claudeSessionId)
      if (s.host) sessionHosts.add(s.host)
    }
  } catch (err) {
    log.web.warn('reapOrphanDtach: failed to list sessions', { error: String(err) })
    return
  }

  // Same guard as conditionalReap: never vaporize a terminal a client is
  // looking at, even if its session record is already gone.
  let isViewing: (key: string) => boolean = () => false
  try {
    const { terminalManager } = await import('./terminal-manager.js')
    isViewing = (key) => terminalManager.isViewing(key)
  } catch { /* terminal feature disabled */ }

  // Determine hosts to sweep. Orphans are by definition on hosts that may no
  // longer have a live session (the last session was deleted), so sweeping only
  // live-session hosts would leak their sockets forever. Sweep local + EVERY
  // configured host, unioned with hosts of live sessions.
  const hosts = new Set<string | undefined>([undefined])
  if (remoteHosts) {
    for (const h of sessionHosts) hosts.add(h)
    try {
      const config = await getConfig()
      for (const h of Object.keys(config.hosts ?? {})) hosts.add(h)
      // The leading machine's own row is this machine: its sockets are swept as the local ones, never over ssh to itself
      // (core/hosts/this-machine-row.ts), whatever session still names the row.
      for (const h of ownRowsOf(config)) hosts.delete(h)
      // A host with no SSH route is swept over its daemon link, only while that link is
      // up and can run a script: the sweep never dials one, nor fails on every start.
      const { hostHasSshRoute } = await import('../../core/hosts/host-status.js')
      // The link's dial gate (core/hosts/link.ts dialRefusal): a host turned off, or a found host
      // waiting for the person's yes, is never dialled, whatever sessions it still has. A host removed
      // in Settings that ~/.ssh/config also names comes back as such a found host with its sessions'
      // records, and every pass of this sweep ssh-ed it again (drill round 4, R4-1).
      const { dialRefusal } = await import('../../core/hosts/link.js')
      for (const [h, def] of Object.entries(config.hosts ?? {})) {
        if (def && !hostHasSshRoute(def) && !(await hostLinkRunsScripts(h))) hosts.delete(h)
        else if (def && dialRefusal(def)) hosts.delete(h)
      }
    } catch (err) {
      log.web.warn('reapOrphanDtach: failed to load config hosts', { error: String(err) })
    }
  }

  for (const host of hosts) {
    let ids: string[]
    try {
      const listed = await listWalnutDtach(host)
      // Ownership gate: only the instance whose registry the sockets belong to
      // may apply the "absent from my registry → kill" rule. See maySweepDtachDir.
      if (!(await maySweepDtachDir(host, listed.owner, listed.ids.length))) continue
      ids = listed.ids
      await dropStaleRecords(host, listed.records.filter((sid) => !ids.includes(sid)))
    } catch (err) {
      log.web.warn('reapOrphanDtach: list failed', { host, error: String(err) })
      continue
    }
    for (const key of ids) {
      // A key names one terminal of a session (core/terminal-key.ts).
      const sid = parseTerminalKey(key).sessionId
      if (liveIds.has(sid)) continue // session still tracked → keep
      if (isViewing(key)) continue   // client actively viewing → keep
      log.web.info('reaping orphan dtach session', { sid, terminalKey: key, host })
      try {
        await killDtachSession({ claudeSessionId: sid, host, terminalKey: key })
      } catch (err) {
        log.web.warn('reapOrphanDtach: kill failed', { sid, terminalKey: key, host, error: String(err) })
      }
    }
  }
}

/**
 * A master that ended on its own (its shell exited) removes its socket but not
 * its pid record. Remove each record whose socket is still absent when the
 * removal runs (a new master for that id writes its record after its socket).
 * Files only: nothing is signalled.
 */
async function dropStaleRecords(host: string | undefined, sids: string[]): Promise<void> {
  if (sids.length === 0) return
  const lines = sids.map((sid) => {
    const sock = dtachSocketPath(sid, !!host)
    return `[ -S ${shellQuote(sock)} ] || rm -f ${shellQuote(dtachPidPath(sid, !!host))}`
  })
  await runShell(host, `${lines.join('; ')}; echo DONE`)
}
