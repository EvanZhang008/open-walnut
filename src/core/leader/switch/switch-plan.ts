/**
 * What a leader switch moves, keeps on its host and leaves to confirm (docs/reference/leader-switch-hosts.md, "What
 * moves"): the confirm before a start (the design's section 4, GET /api/leader-hosts `switchPlan`) and the result
 * after one (section 7, `switched`). Facts only; the window writes the words (web/src/.../leader/switch-plan-model.ts).
 *
 *   plugins   each plugin that is on and runs a backend, by where it really runs (plugins/backend-places.ts
 *             whereBackendRuns: a placed host only once it holds it, else the leader). Before a switch: one the leader
 *             runs moves with it, unless Automatic would place it on this machine once the other one leads (the
 *             machine that led before: placePlugin's own rule, with the target as the leader); one a host runs stays
 *             there; one placed on a host that does not run it yet is to confirm. After: the same read on the new
 *             leader (one placed and not held yet is to confirm: it runs here until that host reports it).
 *   sessions  the hosts whose daemons run live sessions (they stay there), and this machine's own live sessions
 *             outside the data home (they stay on this machine; the home's move with the switch, readiness.ts).
 *   switched  on the new leader, the last switch by hand that made it lead (records.ts history, not a takeover:
 *             hosts-view.ts takenOverOf has those): when it led, how long Walnut was down (the target job's state),
 *             the sessions it moved or ended (each row's `leaderSwitch` stamp), the leads and VPs that followed
 *             (org/agents-follow.ts), and the copy back to the old machine (the standby copy's state).
 */
import type { PlacementHost } from '../../plugins/plugin-placement.js'

const LOCAL = '__local__'

/** `attention`: it is on but does not run here now (it waits on a setting, a plugin it needs, or it failed). */
export type PluginGroup = 'moves' | 'stays' | 'confirm' | 'attention'

export interface PluginPlan {
  id: string
  name: string
  group: PluginGroup
  /** Where it stays or is placed (a host row); null: this machine (Automatic would place it here after the switch). */
  host: string | null
  /** Placed by Automatic, not by a pick of the person's. */
  automatic?: true
  /** `attention`: why it does not run here, in the plugin manager's words. */
  why?: string
}

/** A plugin as it runs now (whereBackendRuns), with what Automatic reads of it. */
export interface PluginNow {
  id: string
  name: string
  requires: readonly string[]
  /** Where it runs now: a host row, or `__local__` (the leader). */
  runsOn: string
  /** The host it is placed on, or null (the leader runs it). */
  placedOn: string | null
  automatic: boolean
  /** Its backend may run on the machine that led before (integration-loader.ts pluginBackendPlaceable `home`). */
  placeable: boolean
  /** On, but not running here now: why (a setting it needs, a plugin it needs, a failure). */
  down?: string
}

/** What Automatic would do once `target` leads: this machine is then the machine that led before. */
export interface AutomaticAfter {
  on: boolean
  /** The host row the switch goes to, with what it reports having. */
  target: { host: string; tags: readonly string[]; unknown?: readonly string[] }
  here: { tags: readonly string[]; unknown?: readonly string[] }
}

/** Before a switch to `target` (a host row): where each plugin goes. */
export function pluginBefore(p: PluginNow, auto: AutomaticAfter, place: typeof import('../../plugins/plugin-placement.js').placePlugin): PluginPlan {
  const base = { id: p.id, name: p.name }
  if (p.down) return { ...base, group: 'attention', host: null, why: p.down }
  if (p.runsOn !== LOCAL) return { ...base, group: 'stays', host: p.runsOn }
  // Placed on the target: once it leads, the leader runs it, as the leader runs it now.
  if (p.placedOn && p.placedOn !== auto.target.host) return { ...base, group: 'confirm', host: p.placedOn, ...(p.automatic ? { automatic: true as const } : {}) }
  if (!p.placedOn && auto.on && p.placeable && p.requires.length) {
    const hosts: PlacementHost[] = [
      { host: 'target', local: true, tags: [...auto.target.tags], ...(auto.target.unknown ? { unknown: [...auto.target.unknown] } : {}) },
      { host: 'here', local: false, tags: [...auto.here.tags], ...(auto.here.unknown ? { unknown: [...auto.here.unknown] } : {}) },
    ]
    if (place({ id: p.id, requires: p.requires }, null, hosts, { formerLeader: 'here' }).placeOn === 'here') return { ...base, group: 'confirm', host: null, automatic: true }
  }
  return { ...base, group: 'moves', host: null }
}

/**
 * After a switch, on the new leader: where each plugin runs now. `ownRow`: this machine's own host row (own-host-row.ts):
 * a plugin placed on it runs here, the leader, with nothing to confirm.
 */
export function pluginAfter(p: PluginNow, ownRow: string | null = null): PluginPlan {
  const base = { id: p.id, name: p.name }
  if (p.down) return { ...base, group: 'attention', host: null, why: p.down }
  if (p.runsOn !== LOCAL && p.runsOn !== ownRow) return { ...base, group: 'stays', host: p.runsOn }
  if (p.placedOn && p.placedOn !== ownRow) return { ...base, group: 'confirm', host: p.placedOn, ...(p.automatic ? { automatic: true as const } : {}) }
  return { ...base, group: 'moves', host: null }
}

/** A session row as the plan reads it (core/types.ts SessionRecord). */
export interface SessionRow {
  title?: string
  archived?: boolean
  process_status?: string
  /** The host whose daemon runs it, or undefined: this machine's own (session-row-owner.ts execHostOf). */
  execHost?: string
  /** Its folder is the data home or under it: it moves with the switch (home-sessions.ts). */
  inHome: boolean
  leaderSwitch?: { switchId: string; plan: 'move' | 'end'; why?: string }
}

const live = (r: SessionRow) => !r.archived && (r.process_status === 'running' || r.process_status === 'idle')

/** Live sessions that stay: the hosts that run them (sorted), and how many run on this machine outside the data home. */
export function sessionsStaying(rows: readonly SessionRow[]): { hosts: string[]; here: number } {
  const hosts = new Set<string>()
  let here = 0
  for (const r of rows) {
    if (!live(r)) continue
    if (r.execHost) hosts.add(r.execHost)
    else if (!r.inHome) here++
  }
  return { hosts: [...hosts].sort(), here }
}

/** The sessions a switch moved and ended, by their rows' stamps. */
export function sessionsOfSwitch(rows: readonly SessionRow[], switchId: string): { moved: number; ended: Array<{ title: string; why: string }> } {
  let moved = 0
  const ended: Array<{ title: string; why: string }> = []
  for (const r of rows) {
    const s = r.leaderSwitch
    if (!s || s.switchId !== switchId) continue
    if (s.plan === 'move') moved++
    else ended.push({ title: r.title?.trim() || 'A session', why: s.why ?? 'it could not move' })
  }
  return { moved, ended }
}

/** GET /api/leader-hosts `switchPlan`: the confirm's lists for the host the last readiness check was of. */
export interface SwitchPlanFacts {
  host: string
  checkId: string
  plugins: PluginPlan[]
  sessions: { hosts: string[]; here: number }
}

/** GET /api/leader-hosts `switched`: the last switch by hand that made this machine lead, while it is shown. */
export interface SwitchedFacts {
  id: string
  from: string
  /** The old leader's host row here (its row's name on the page), when the promotion named one. */
  fromHost: string | null
  /** When this machine led (ISO), and how long Walnut was down (ms; null: not recorded). */
  ledAt: string
  downtimeMs: number | null
  sessions: { moved: number; ended: Array<{ title: string; why: string }>; hosts: string[] }
  /** Leads and VPs: moved of all, and those that stayed with why; null: no record of them here. */
  agents: { moved: number; of: number; waiting: number; stayed: Array<{ title: string; why: string }> } | null
  plugins: PluginPlan[]
  /** The copy back to the old machine: none landed yet (`waits`), one under way, or landed. Null: no copy back is kept. */
  copyBack: { host: string | null; state: 'waits' | 'sending' | 'landed'; unreachable: boolean } | null
}

/** How long the page says the switch it led after (the person reads it, then closes it). */
export const SWITCHED_SHOWN_MS = 24 * 3_600_000

/** The agents-follow record as the result says it. */
export function agentsOf(r: { switchId: string; nodes: Array<{ title: string; state: string; why?: string }> } | null, switchId: string): SwitchedFacts['agents'] {
  if (!r || r.switchId !== switchId) return null
  return {
    moved: r.nodes.filter((x) => x.state === 'moved').length,
    of: r.nodes.length,
    waiting: r.nodes.filter((x) => x.state === 'queued' || x.state === 'waiting' || x.state === 'moving').length,
    stayed: r.nodes.filter((x) => x.state === 'stayed').map((x) => ({ title: x.title, why: x.why ?? 'it could not move' })),
  }
}

/**
 * The copy back as the result says it, from the standby copy's state (null: no copy kept). Landed: a batch taken since
 * this machine led (an older one is a copy from before the switch).
 */
export function copyBackOf(copy: { host: string | null; held?: { takenAt?: string } | null; underWay?: unknown; unreachable?: boolean } | null, ledAt: string): SwitchedFacts['copyBack'] {
  if (!copy) return null
  const taken = copy.held?.takenAt ? Date.parse(copy.held.takenAt) : NaN
  const landed = Number.isFinite(taken) && taken >= Date.parse(ledAt)
  return { host: copy.host, state: landed ? 'landed' : copy.underWay ? 'sending' : 'waits', unreachable: !!copy.unreachable }
}
