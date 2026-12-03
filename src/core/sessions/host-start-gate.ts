/**
 * The Start gate for a remote host (spec section 6). Runs BEFORE any write
 * (task, project metadata, TASK_CREATED, and in the web route before images and
 * the cwd mkdir), so a refused Start leaves nothing behind to roll back. Every
 * refusal is a 409 whose body comes from hostGateBody (host-problem.ts), the
 * same module the web renders from, so the error bar says what the banner says.
 *
 *  - removed / disabled host        -> host_removed
 *  - remotes off on this test server -> host_off (no dial)
 *  - failed                          -> a human Start makes ONE fresh connect
 *                                       (connectHostNow); success goes on, failure
 *                                       -> host_unreachable with the NEW attempt's
 *                                       kind / headline / hint. Automation judges
 *                                       the current frame: no dial, no state reset.
 *                                       A link that did not answer (timeout,
 *                                       tunnel) moments ago, so the pool fails
 *                                       fast on it, is not a stale frame: the
 *                                       Start is refused on it at once, not after
 *                                       a redial that waits 20s for the same no.
 *                                       A failure a person fixes (a login, a key)
 *                                       is always redialled.
 *  - blocking readiness              -> a human Start re-checks first (cached
 *                                       answer on timeout); still blocking ->
 *                                       host_not_ready with the problem's sentence
 *                                       for the model the session will really run
 *  - readiness never checked         -> no gate (nothing true to say)
 * claude_outdated / claude_not_logged_in carry allowOverride; `overrideReadiness`
 * on the request skips exactly those two.
 */

import { log } from '../../logging/index.js'
import {
  BLOCKING_READINESS_KINDS, HOST_REMOVED_NOTE, OVERRIDABLE_KINDS, REMOTE_OFF_NOTE, hostFailureHeadline, hostGateBody,
  type HostGateBody,
} from '../hosts/host-problem.js'
import { foundHostWaitingNote, foundHostWaits } from '../hosts/found-hosts.js'
import type { HostReadiness } from '../hosts/host-readiness.js'
import type { HostStatus } from '../hosts/host-status.js'
import type { ConfigHostDef, ConnectNowResult } from '../hosts/host-connect-action.js'
import { isFollower } from '../server-role.js'

/** The fresh redial a human Start makes for a failed host; the whole gate stays under ~22s (C47). */
export const GATE_CONNECT_DEADLINE_MS = 20_000
/** A blocking cached answer is re-asked this long before it refuses (C56). */
export const GATE_CHECK_DEADLINE_MS = 5_000
/** Failures where the link itself did not answer: no person fixes them between two clicks. */
const LINK_FAILURE_KINDS: ReadonlySet<string> = new Set(['timeout', 'cloud_tunnel'])

/**
 * 'human': a person pressed Start (web draft, phone, a notification's Fix).
 * 'automation': a routine, trigger or watcher. It must never dial (a dial can
 * prompt for a hardware key or an agent), reset a human's failure state, or
 * wait 20s; it judges the frame as it stands.
 */
export type HostGateSource = 'human' | 'automation'

/**
 * Launches a PERSON started (quickStartSession's `source` tag). Anything else
 * (routines, triggers, watchers, subagents, a caller added later) is automation:
 * an unlisted path can never set off a hardware-key tap or an agent prompt.
 */
const HUMAN_LAUNCH_SOURCES: ReadonlySet<string> = new Set([
  'quick-start', 'mobile-launch', 'mobile-launch-bridge', 'cloud-exec-launch', 'notification-fix',
])

export function hostGateSourceFor(source: string): HostGateSource {
  return HUMAN_LAUNCH_SOURCES.has(source) ? 'human' : 'automation'
}

export interface HostStartGateInput {
  host?: string | null
  model?: string | null
  overrideReadiness?: boolean
  source?: HostGateSource
  /** Budget for the gate's own waits (connect + check). The mobile path passes ~10s to stay inside its 30s request. */
  deadlineMs?: number
}

export interface HostStartGateDeps {
  configDef: (host: string) => Promise<ConfigHostDef | undefined>
  frame: (host: string, def: ConfigHostDef) => HostStatus
  connect: (host: string, opts: { deadlineMs: number }) => Promise<ConnectNowResult>
  check: (host: string, opts: { deadlineMs: number; force: boolean }) => Promise<unknown>
  /** `model` = the model the session will run (explicit or the CLI's own default); null = unknown. */
  readinessFor: (host: string, model: string | null) => HostReadiness | undefined
  /** The model a session with no explicit model gets on this host (its CLI's default), when known. */
  cliDefaultModel: (host: string) => Promise<string | undefined>
  /** The pool's own phase for the host ('fails-fast': it learned the failure moments ago). */
  wouldWait?: (host: string) => string
  /** The row is this machine itself (hosts/this-machine-row.ts): a start on it goes the way a local start does. Absent: no row is. */
  isOwnRow?: (host: string) => Promise<boolean>
  cloudMode?: boolean
  now?: () => number
}

async function defaultDeps(): Promise<HostStartGateDeps> {
  const action = await import('../hosts/host-connect-action.js')
  const { hostReadinessForLaunch } = await import('../hosts/host-readiness.js')
  // A stand-in pool without the reader (a module double) never fails fast here.
  // Reading a name a test double does not define throws, rather than giving undefined.
  const pool = await import('../../providers/daemon-connection.js').catch(() => null)
  let wouldWait: ((host: string) => string) | undefined
  try {
    wouldWait = typeof pool?.daemonConnectWouldWait === 'function' ? pool.daemonConnectWouldWait : undefined
  } catch { wouldWait = undefined }
  const { isOwnRowNow } = await import('../hosts/this-machine-row.js')
  return {
    wouldWait,
    isOwnRow: isOwnRowNow,
    configDef: action.configHostDef,
    frame: (host, def) => action.hostStatusFrame(host, def),
    connect: action.connectHostNow,
    check: action.checkHostNow,
    readinessFor: (host, model) => hostReadinessForLaunch(host, model),
    cliDefaultModel: async (host) => {
      // The 'default' row of the host's last CLI model catalog resolves to the CLI's own pick.
      const { getHostModelCatalog } = await import('../host-model-catalog.js')
      const catalog = await getHostModelCatalog(host).catch(() => null)
      return catalog?.models.find((m) => m.value === 'default')?.resolvedModel || undefined
    },
    cloudMode: isFollower(),
  }
}

/** The first problem that refuses this Start; an override skips only the overridable kinds, never a later hard block. */
function blockingProblem(r: HostReadiness | undefined, override: boolean) {
  return r?.problems.find((p) => BLOCKING_READINESS_KINDS.includes(p.kind) && !(override && OVERRIDABLE_KINDS.includes(p.kind)))
}

/** null = go ahead; otherwise the 409 body. Never throws for a host problem. */
export async function hostStartGate(input: HostStartGateInput, depsArg?: HostStartGateDeps): Promise<HostGateBody | null> {
  const host = input.host
  if (!host || host === '__local__') return null
  const deps = depsArg ?? await defaultDeps()
  // A replica never dials and learns readiness from the primary's pushes: the
  // primary gates the relayed launch itself.
  if (deps.cloudMode) return null
  // The leading machine's own row: this machine, run through its own daemon (link.ts). Nothing to connect, nothing to wait for.
  if (await deps.isOwnRow?.(host).catch(() => false)) return null
  const source = input.source ?? 'human'
  const now = deps.now ?? Date.now
  const started = now()
  const budget = input.deadlineMs ?? GATE_CONNECT_DEADLINE_MS + GATE_CHECK_DEADLINE_MS
  const left = () => Math.max(0, budget - (now() - started))
  const def = await deps.configDef(host)
  // A found host waiting for the person's yes (core/hosts/found-hosts.ts): say where the yes is given.
  if (def && foundHostWaits(def)) return hostGateBody({ code: 'host_removed', host, headline: foundHostWaitingNote(def.label ?? host) })
  if (!def || def.enabled === false) return hostGateBody({ code: 'host_removed', host, headline: HOST_REMOVED_NOTE })
  const label = def.label ?? host
  let status = deps.frame(host, def)
  if (status.phase === 'off') return hostGateBody({ code: 'host_off', host, headline: REMOTE_OFF_NOTE })

  if (!status.connected && status.phase === 'failed') {
    let outcome: string | undefined
    // A deliberate Start is a fresh redial, never a refusal on a stale frame
    // (G2). A link that did not answer moments ago is not stale: the pool fails
    // fast on it, and a redial behind a link that holds connections silent
    // spent the whole 20s to hear the same answer.
    const fresh = LINK_FAILURE_KINDS.has(status.kind ?? '') && deps.wouldWait?.(host) === 'fails-fast'
    if (source === 'human' && !fresh) {
      const r = await deps.connect(host, { deadlineMs: Math.min(GATE_CONNECT_DEADLINE_MS, left()) })
      outcome = r.outcome
      status = r.status ?? deps.frame(host, def)
    }
    if (!status.connected) {
      const kind = status.phase === 'failed' ? status.kind ?? 'unknown' : 'timeout'
      log.session.info('start refused: host unreachable', { host, kind, outcome, source, fresh })
      return hostGateBody({ code: 'host_unreachable', host, kind, headline: hostFailureHeadline(kind, label), hint: status.hint })
    }
  }
  if (!status.connected) return null

  const override = input.overrideReadiness === true
  // No explicit model: the session runs the CLI's own default, so that model's floor decides (not Walnut's configured model).
  const model = input.model || await deps.cliDefaultModel(host).catch(() => undefined) || null
  if (!blockingProblem(deps.readinessFor(host, model), override)) return null
  // A human may have fixed it in a terminal a minute ago: ask again first (G6).
  // Automation reads the answer as it stands (a re-check every run would probe the host on every tick).
  const checkMs = Math.min(GATE_CHECK_DEADLINE_MS, left())
  if (source === 'human' && checkMs > 0) await deps.check(host, { deadlineMs: checkMs, force: true }).catch(() => null)
  const problem = blockingProblem(deps.readinessFor(host, model), override)
  if (!problem) return null
  log.session.info('start refused: host not ready', { host, kind: problem.kind, model, source })
  return hostGateBody({
    code: 'host_not_ready', host, kind: problem.kind, headline: problem.message,
    allowOverride: OVERRIDABLE_KINDS.includes(problem.kind),
  })
}
