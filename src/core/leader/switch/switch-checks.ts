/**
 * The old leader's checks of a switch that change nothing about who leads, in this leader server's process: the begin's
 * trust rule and refusals (before its record), and the new leader's own check over the copy link. The switch command's
 * routes run them (web/routes/leader-switch.ts /switch/begin and /switch/check), and so does the window's readiness
 * check (readiness.ts), so a window never says ready where the command would refuse.
 */
import { log } from '../../../logging/index.js'
import { withDeadline } from '../../../lib/with-deadline.js'
import type { LeaderSwitchSettings } from './settings.js'
import type { SwitchPeer } from './peer.js'
import type { CheckReport } from './ticket.js'
import type { HostStepsContext } from './handover-host-steps.js'
import type { CatchUpOutcome } from './catch-up.js'
import type { HomeSessionsPlan } from './home-sessions.js'

/** How long a candidate check takes in all (its link, the clear, the verify, the job, its report). */
export const CHECK_DEADLINE_MS = 150_000
/** Kept for the check job and its report after the verify (a verify waits for an apply under way only until then). */
const CHECK_AFTER_VERIFY_MS = 60_000

/** What the host steps of this switch's handover need, or null when this machine or `to` is not in the list. */
export async function hostStepsContext(settings: LeaderSwitchSettings, me: string, to: string, switchId: string): Promise<HostStepsContext | null> {
  const [{ machineById }, { thisWalnutId }, { WALNUT_HOME }] = await Promise.all([
    import('./settings.js'), import('./witness-transport.js'), import('../../../constants.js'),
  ])
  const self = machineById(settings, me)
  const target = machineById(settings, to)
  const walnutId = await thisWalnutId().catch(() => null)
  if (!self || !target || !walnutId) return null
  return { home: WALNUT_HOME, walnutId, machineId: me, self, target, commitWindowMs: settings.commitWindowMs, switchId, log: (level, msg, data) => log.web[level](msg, data) }
}

export type BeginChecks =
  | { ok: true; settings: LeaderSwitchSettings; homeSessions: string; plan: HomeSessionsPlan; oldMachine?: string; peerKind: SwitchPeer['kind'] }
  | { ok: false; status: number; why: string; code?: string }

/**
 * A begin's checks, before its record (leader-relay-door.ts recordBegin): the trust rule and the copy link, the
 * sessions in the data home, the host steps of the handover, and whether the new leader reaches this machine as a host
 * afterwards. Nothing is written.
 */
export async function beginChecks(o: { to: string; me: string; switchId: string }): Promise<BeginChecks> {
  const [{ switchLink }, { homeStopRuntimeRefusal }, { planHomeSessions, planLine }, { listSessions }, { WALNUT_HOME }] = await Promise.all([
    import('./switch-link.js'), import('./home-session-runtime.js'), import('./home-sessions.js'), import('../../session-tracker.js'), import('../../../constants.js'),
  ])
  const link = await switchLink(o.to, o.me)
  if ('refused' in link) return { ok: false, status: 403, why: link.refused }
  const peerKind = link.peer.kind
  link.peer.close()
  // The sessions in the data home: this machine's runtime must stop them for the switch and refuse new ones there
  // (home-session-runtime.ts); what the switch does with each is said now, before anything is handed over.
  const plan = planHomeSessions(await listSessions(), WALNUT_HOME)
  const cannot = await homeStopRuntimeRefusal(plan.live.turn + plan.live.idle)
  if (cannot) return { ok: false, status: 409, why: cannot, code: 'home_stop_unavailable' }
  // The host service the handover leaves on this machine must stay on under the new leader (its row for this machine,
  // old-machine-service.ts), and this machine's daemon must take it (host-follow-ready.ts): refused now, before
  // anything changes, never halfway through the handover or seconds after the commit.
  const ctx = await hostStepsContext(link.settings, o.me, o.to, o.switchId)
  // A look that cannot be made (no link to the daemon) leaves it to the handover's configure, as before.
  const hostSteps = ctx ? await (await import('./handover-host-steps.js')).beforeHandoverRefusal(ctx)
    .catch((err: unknown) => { log.web.warn('leader switch: the host steps were not looked at before the switch', { error: err instanceof Error ? err.message : String(err) }); return null }) : null
  if (hostSteps) return { ok: false, status: 409, why: hostSteps.why, code: hostSteps.code }
  // Will the new leader reach this machine as a host afterwards (old-machine-reach.ts)? Said now, in plain words.
  const reach = await (await import('./old-machine-reach.js')).oldMachineReachNow({ settings: link.settings, machine: o.me, to: o.to, peerKind })
  return { ok: true, settings: link.settings, homeSessions: planLine(plan), plan, ...(reach ? { oldMachine: reach } : {}), peerKind }
}

export type CandidateCheck =
  | { ok: true; report: CheckReport; verify: { drift?: number; error?: string } | unknown }
  | { ok: false; status: number; why: string }

/**
 * The new leader's own check: the target job in check mode on its machine, started over the copy link, and its report.
 * The copy there is verified first (repaired from its chunks where it drifted); the check writes only its report.
 */
export async function candidateCheck(o: { to: string; me: string; switchId: string }): Promise<CandidateCheck> {
  const [{ checkReportName }, { switchLink }, { whenStandbyIdle }] = await Promise.all([import('./ticket.js'), import('./switch-link.js'), import('./catch-up.js')])
  // One deadline for all of it (a link that drops would otherwise hold each step for its own wait); the peer is
  // closed however it ends.
  const until = Date.now() + CHECK_DEADLINE_MS
  const left = () => Math.max(0, until - Date.now())
  const late = (what: string) => (): never => { throw new Error(`${what} did not finish within the check's ${CHECK_DEADLINE_MS / 1000} s`) }
  let peer: SwitchPeer | null = null
  const linking = switchLink(o.to, o.me)
  try {
    const link = await withDeadline(linking, left(), late('the copy link'))
    if ('refused' in link) return { ok: false, status: 409, why: link.refused }
    peer = link.peer
    // An earlier report of this switch is cleared first (on every kind: a null report is none). Not cleared, an
    // old report could be read as this check's: the check does not run.
    const cleared = await withDeadline(link.peer.writeFile(checkReportName(o.switchId), null).then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err))), left(), late('clearing the last report'))
    if (cleared) return { ok: false, status: 409, why: `the last check report on ${o.to} could not be cleared: ${cleared}` }
    // The copy there, verified before the candidate reads it. This leader's own periodic batch may be applying there:
    // waited out (the target refuses a verify meanwhile), within the deadline.
    const verifyBy = Date.now() + Math.max(0, left() - CHECK_AFTER_VERIFY_MS)
    const verified = await withDeadline(whenStandbyIdle(() => link.peer.verify(), { untilMs: verifyBy }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) })), left(), late('the verify'))
    const job = await withDeadline(link.peer.startTargetJob(o.switchId, { check: true }), left(), late('starting the check'))
    if (!job.ok) return { ok: false, status: 409, why: `the check did not start on ${o.to}: ${job.why}` }
    const reportMs = Math.min(90_000, left())
    const reportBy = Date.now() + reportMs
    while (Date.now() < reportBy) {
      const report = await withDeadline(link.peer.readFile(checkReportName(o.switchId)).catch(() => null), Math.max(1, reportBy - Date.now()), () => null)
      if (report) return { ok: true, report: report as CheckReport, verify: verified }
      await new Promise((r) => setTimeout(r, 300))
    }
    return { ok: false, status: 504, why: `the check on ${o.to} did not report within ${Math.round(reportMs / 1000)} s` }
  } catch (err) {
    // A link that came after the deadline is closed when it comes.
    if (!peer) void linking.then((l) => { if (!('refused' in l)) l.peer.close() }, () => {})
    return { ok: false, status: 504, why: err instanceof Error ? err.message : String(err) }
  } finally {
    peer?.close()
  }
}

/** Whether the sessions' records are behind on the standby, said with a catch-up's refusal (session-carry.ts carryBehind). */
export async function carryBehindNow(runner: import('../../standby/runner.js').StandbyRunner | null, batches: ReadonlyArray<{ ms: number; sentBytes: number }>): Promise<string | null> {
  if (!runner) return null
  const [{ carryBehind }, { WALNUT_HOME }] = await Promise.all([import('./session-carry.js'), import('../../../constants.js')])
  // The org nodes' records (carry-org) are only said: those sessions keep running across the switch, never its refusal.
  const org = runner.orgCarryState()
  log.web.info('leader switch: the org nodes\' records with the standby', { lastAt: org.last?.at ?? null, lastOk: org.last?.ok ?? null, reason: org.last?.reason ?? null, underWaySince: org.underWaySince ?? null })
  return carryBehind(WALNUT_HOME, runner.carryState(), batches)
}

/**
 * The standby caught up while this leader still serves (catch-up.ts): its own standby batches, back to back, until one
 * takes at most a quarter of the commit window. Refused (why): the final batch would not fit in the commit window, and
 * nothing was handed over. Within one commit window.
 */
export async function standbyCatchUp(switchId: string): Promise<CatchUpOutcome | { ok: false; why: string }> {
  const [{ readHomeSwitchConfig }, { catchUpStandby }, { standbyRunner }, { WALNUT_HOME }] = await Promise.all([
    import('./settings.js'), import('./catch-up.js'), import('../../standby/runner.js'), import('../../../constants.js'),
  ])
  const cfg = readHomeSwitchConfig(WALNUT_HOME)
  if (!cfg.settings) return { ok: false, why: cfg.problem ?? 'no leader_switch section' }
  // A history rewrite or gc of the data repo runs for minutes: the switch stop would end it part way. Try again after it.
  const gitSync = await import('../../../integrations/git-sync.js')
  if (gitSync.compactionInProgress) return { ok: false, why: 'a history rewrite or gc of the data repo runs now (minutes): switch once it ended' }
  const runner = standbyRunner()
  const r = await catchUpStandby({ runOnce: () => (runner ? runner.runOnce() : Promise.resolve(null)), commitWindowMs: cfg.settings.commitWindowMs, behind: (b) => carryBehindNow(runner, b) })
  log.web.info(`leader switch: the standby ${r.ok ? 'caught up' : 'did not catch up'}`, { switchId, ms: r.ms, budgetMs: r.budgetMs, batches: r.batches, ...(r.ok ? {} : { why: r.why }) })
  return r
}
