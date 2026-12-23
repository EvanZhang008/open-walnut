/**
 * A plugin's handover between machines when nothing counts what it sends (the experiment
 * `plugin_backend_on_host`): a plugin the person installed, and every plugin on a leader that counts with
 * the solo send ledger (no leader switch: its own doors are not counted). Under the leader switch's permit
 * Walnut's own plugins count each send through the leader's ledger, so the machine that stops and the
 * machine that starts may overlap for a moment and nothing is sent twice. Any other plugin's sends are its
 * own, so its handover never overlaps: stop it on the machine that runs it, wait until that is confirmed, then start it on the
 * other (a short gap, never two at once).
 *
 * `handoverStep` is the rule, pure; the leader's runner (backend-runner.ts) feeds it what it knows:
 * where the plugin is told to run (`target`), whether this leader stopped running it, and each other
 * machine the plugin was named to and has not confirmed stopped. A machine confirms by a report newer
 * than the spec that dropped the plugin, whose applied list (`pluginBackendsApplied`, replica/
 * plugin-backends.ts) no longer holds it and whose entry for it, if any, is not live.
 */
import type { BackendHostView } from './backend-placement-types.js'
import { INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS, LEADER_LINK_CLOSE_MS } from '../../lib/plugin-backend-names.js'

/**
 * The wait for a machine that does not answer, in words: its link closing, then its lease and the leader's margin
 * (a cut of both ways, or of only the way back). A cut of only the way there takes about a minute more.
 */
export const LEASE_WORDS = `${Math.ceil((LEADER_LINK_CLOSE_MS + INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS) / 60_000)} minutes`

/** The wait once the link to a machine that stopped answering has closed: its lease and the leader's margin. */
export const AFTER_CLOSE_WORDS = `${Math.ceil((INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS) / 60_000)} minutes`

/**
 * Why a machine's silence does not count although no report of it stands (backend-handover-gate.ts): its link is up, so it
 * may hear this leader still, while Walnut updates there (`updating`) or not (`link-up`); or no report of it ever said it asks
 * this leader before it starts a plugin again (`unasked`: an older Walnut there starts one again by itself once it hears this
 * leader, from the spec it kept). The leader never takes over then.
 */
export type SilenceHeld = 'updating' | 'link-up' | 'unasked'

/** Why a plugin is not run here while `label` is silent and not known to ask first (SilenceHeld `unasked`). */
export const UNASKED_WORDS = (label: string): string => `It is not run here until ${label} answers: Walnut there may be an older one, which starts it again by itself when it comes back. ${goneWords(label)}`

/** The way out of a wait only an answer ends, for a machine that is gone for good. */
export const goneWords = (label: string): string => `If ${label} is gone for good, remove it or turn it off in Settings > Remote Hosts, with any other row of that machine.`

/** Where a handover stands, and what the runner does next. */
export interface HandoverStep {
  /** The plugin may run on its target now (the leader, or the host named in its spec). */
  may: boolean
  /** The leader stops running it first (it is not the target, or the target is a host not yet allowed). */
  stopLeader: boolean
  /** In words a person reads: what it waits for (empty when `may`). */
  why: string
  /** Where the handover stands for the row: stopping on this machine first, waiting for machines to confirm their stop, or free to go. */
  stage: HandoverStage
  /** (`confirming`) the machines it waits for, by name. */
  waitingOn: string[]
}

export type HandoverStage = 'go' | 'stopping-here' | 'confirming'

/** How a plugin whose sends nothing counts changes machines, and what is never sent there, for a row's or a receipt's Details. */
export function handoverWords(pluginName: string, host: string, o: { own: boolean }): string {
  return `${pluginName} stops where it runs now before it starts on ${host}, so it never runs on two machines at once.${o.own ? ` Set any password or key it needs on ${host}: none is sent there.` : ''}`
}

export interface HandoverInput {
  /** The machine it is told to run on: a host key, or null for the leader. */
  target: string | null
  /** The leader no longer runs it (held here, settled). */
  leaderStopped: boolean
  /**
   * Every other machine the plugin was named to that has not confirmed it stopped, with its name for a sentence, and why its
   * silence does not count now (its link is up: backend-handover-gate.ts silenceHeld), when it does not.
   */
  unconfirmed: ReadonlyArray<{ host: string; label: string; held?: SilenceHeld }>
  /** The target's name for a sentence. */
  targetLabel?: string
}

export function handoverStep(o: HandoverInput): HandoverStep {
  if (o.target === null) {
    if (o.unconfirmed.length === 0) return { may: true, stopLeader: false, why: '', stage: 'go', waitingOn: [] }
    return { may: false, stopLeader: false, stage: 'confirming', waitingOn: o.unconfirmed.map((u) => u.label), why: `It waits for ${listOf(o.unconfirmed.map((u) => u.label))} to confirm it stopped there (${untilSilent(o.unconfirmed)}): Walnut never runs it on two machines at once.` }
  }
  if (!o.leaderStopped) return { may: false, stopLeader: true, stage: 'stopping-here', waitingOn: [], why: `It is stopping here first, then starts on ${o.targetLabel ?? o.target}: Walnut never runs it on two machines at once.` }
  if (o.unconfirmed.length > 0) return { may: false, stopLeader: false, stage: 'confirming', waitingOn: o.unconfirmed.map((u) => u.label), why: `It waits for ${listOf(o.unconfirmed.map((u) => u.label))} to confirm it stopped there, then starts on ${o.targetLabel ?? o.target} (${untilSilent(o.unconfirmed)}).` }
  return { may: true, stopLeader: false, why: '', stage: 'go', waitingOn: [] }
}

/**
 * How long the wait for `unconfirmed` lasts if they do not answer: the lease's time, unless a machine's link is up (the
 * leader never counts it as stopped then), when it says what the wait depends on instead.
 */
function untilSilent(unconfirmed: HandoverInput['unconfirmed']): string {
  const updating = unconfirmed.filter((u) => u.held === 'updating').map((u) => u.label)
  const linked = unconfirmed.filter((u) => u.held === 'link-up').map((u) => u.label)
  const unasked = unconfirmed.filter((u) => u.held === 'unasked').map((u) => u.label)
  if (updating.length === 0 && linked.length === 0 && unasked.length === 0) return `about ${LEASE_WORDS} if it does not answer`
  return [
    ...(unasked.length ? [`only ${unasked.length > 1 ? 'their answers, or removing those machines,' : 'its answer, or removing that machine,'} ends the wait: Walnut on ${listOf(unasked)} may be an older one, which starts it again by itself when it comes back`] : []),
    ...(updating.length ? [`Walnut on ${listOf(updating)} ${updating.length > 1 ? 'are' : 'is'} updating`] : []),
    ...(linked.length ? [linked.length > 1 ? `if ${listOf(linked)} do not answer, about ${AFTER_CLOSE_WORDS} after their links close` : `if ${linked[0]} does not answer, about ${AFTER_CLOSE_WORDS} after its link closes`] : []),
  ].join('; ')
}

function listOf(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * Whether `view` confirms that `host`'s replica stopped running `pluginId` after the spec that
 * dropped it was delivered (`droppedAt`, the leader's clock when that spec's send finished): a fresh
 * report that arrived later, from the replica program, whose applied list is there and does not hold
 * the plugin, and whose entry for it (a plugin the replica still reports) is not live. A replica that
 * sends no applied list confirms only when it reports no entry for the plugin at all (a build or a start that
 * runs no plugin backend): an entry of any state, a load still going on included, is not a stop.
 */
export function stopConfirmed(view: (BackendHostView & { server?: { pluginBackends?: unknown; pluginBackendsApplied?: unknown } | null }) | undefined, pluginId: string, droppedAt: number | undefined, fresh: (view: BackendHostView) => boolean): boolean {
  if (!view || droppedAt === undefined || !fresh(view) || view.program !== 'replica') return false
  if (typeof view.lastReportAt !== 'number' || view.lastReportAt < droppedAt) return false
  const applied = view.server?.pluginBackendsApplied
  const entry = (view.server?.pluginBackends as Record<string, { state?: unknown } | undefined> | undefined)?.[pluginId]
  if (!Array.isArray(applied)) return !entry
  if (applied.includes(pluginId)) return false
  return !entry || entry.state !== 'live'
}
