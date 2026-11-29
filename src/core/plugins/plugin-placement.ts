/**
 * Which machine a plugin's backend belongs on: the person's choice (`plugin_jobs.<id>.run_on`, the
 * one "Runs on" setting, kept out of `plugins.<id>` so a plugin cannot move its own code), narrowed
 * by what the plugin needs of the machine (its manifest's `requires`, plugin-requires.ts) and read
 * against each machine's capabilities (core/hosts/capabilities.ts). Pure: the caller hands it the
 * machines and their tags.
 *
 *   1. the person chose a machine and it has every word: there;
 *   2. the person chose one that lacks a word: nowhere until they choose again (`misfit`), never a
 *      machine they did not pick;
 *   3. nothing chosen and the leader (`__local__`) has every word: the leader, as today;
 *   4. else the machine that led before a switch (`formerLeader`, machine-facts.ts), when it has
 *      every word: a Mac-only plugin stays on the Mac when the leader moves to a Linux box;
 *   5. else nowhere until the person chooses: one or more machines have every word (`choose`, the
 *      machines in `fits`), or none has them (`none`). A Mac-only plugin is never placed on a Mac
 *      because it happens to be the only one Walnut knows: it may be another person's.
 *
 * A word a machine has not reported yet (`unknown`) is not a yes: that machine does not fit until it
 * says so, and the reason names it.
 */
import { missingRequires } from './plugin-requires.js'

const LOCAL = '__local__'

export interface PlacementHost {
  host: string
  label?: string
  local: boolean
  tags: readonly string[]
  /** Words its daemon has not reported yet (capabilities.ts `unknown`: 'system', 'ios', 'mcp', ...; '*': nothing read yet). */
  unknown?: readonly string[]
}

export type PlacementState = 'placed' | 'misfit' | 'choose' | 'none'

export interface PluginPlacement {
  plugin: string
  requires: string[]
  /** The person's choice, if any. */
  chosen: string | null
  /** Where the backend belongs (null: nowhere until the person chooses, `state` says why). */
  placeOn: string | null
  state: PlacementState
  /** Machines that have every word. */
  fits: string[]
  /** Whether the person can choose: some machine fits. */
  choosable: boolean
  /** The words this server's own machine is known to lack (not those it has not reported yet). */
  missingHere: string[]
  /** One sentence for a person or an agent. */
  why: string
}

const nameOf = (h: PlacementHost | undefined, key: string) => (h ? (h.local ? 'this machine' : h.label && h.label !== h.host ? `${h.label} (${h.host})` : h.host) : key)

/** A word the machine has not reported yet (its daemon has not said its system, its iOS tools, ...). */
const notReported = (h: PlacementHost, w: string) => (h.unknown ?? []).some((u) => u === '*' || u === w
  || (u === 'system' && ['macos', 'linux', 'windows'].includes(w)) || (u === 'mcp' && w.startsWith('mcp:')))

/** Why a machine does not fit: the words it lacks, and those it has not reported yet. */
function lacks(h: PlacementHost, requires: readonly string[]): string {
  const missing = missingRequires(requires, h.tags)
  const unknown = missing.filter((w) => notReported(h, w))
  const no = missing.filter((w) => !unknown.includes(w))
  return [no.length ? `has no ${no.join(', ')}` : '', unknown.length ? `has not reported ${unknown.join(', ')} yet` : ''].filter(Boolean).join(' and ')
}

export function placePlugin(plugin: { id: string; requires?: readonly string[] }, chosenRaw: string | null | undefined, hosts: readonly PlacementHost[], opts: { formerLeader?: string | null } = {}): PluginPlacement {
  const requires = [...(plugin.requires ?? [])]
  const chosen = chosenRaw && chosenRaw.trim() && chosenRaw.trim() !== LOCAL ? chosenRaw.trim() : null
  const byKey = new Map(hosts.map((h) => [h.local ? LOCAL : h.host, h] as const))
  const fits = hosts.filter((h) => missingRequires(requires, h.tags).length === 0).map((h) => (h.local ? LOCAL : h.host))
  const local = byKey.get(LOCAL)
  const missingHere = local ? missingRequires(requires, local.tags).filter((w) => !notReported(local, w)) : []
  const base = { plugin: plugin.id, requires, chosen, fits, choosable: fits.length > 0, missingHere }
  const needs = requires.length ? requires.join(', ') : ''
  // What this machine is known to lack, in the reasons (a word it has not reported is not a lack).
  const lackHere = missingHere.length ? `this machine lacks ${missingHere.join(', ')}` : 'this machine has not reported it'
  if (chosen) {
    const h = byKey.get(chosen)
    if (h && fits.includes(chosen)) return { ...base, placeOn: chosen, state: 'placed', why: `It runs on ${nameOf(h, chosen)}, as chosen.` }
    const reason = h ? lacks(h, requires) : 'is not one of Walnut\'s machines'
    return { ...base, placeOn: null, state: 'misfit', why: `It was set to run on ${nameOf(h, chosen)}, which ${reason}${needs ? ` (it needs ${needs})` : ''}: choose another machine.` }
  }
  if (fits.includes(LOCAL)) return { ...base, placeOn: LOCAL, state: 'placed', why: 'It runs on this machine, where Walnut\'s server runs.' }
  const former = opts.formerLeader && opts.formerLeader !== LOCAL ? opts.formerLeader : null
  if (former && fits.includes(former)) {
    return { ...base, placeOn: former, state: 'placed', why: `It needs ${needs}; ${lackHere}: it runs on ${nameOf(byKey.get(former), former)}, where Walnut ran before the switch.` }
  }
  if (fits.length === 1) return { ...base, placeOn: null, state: 'choose', why: `It needs ${needs}; ${lackHere}, and only ${nameOf(byKey.get(fits[0]!), fits[0]!)} has it: choose it to run there.` }
  if (fits.length > 1) return { ...base, placeOn: null, state: 'choose', why: `It needs ${needs}; ${lackHere}, and ${fits.length} machines have it: choose which one it runs on.` }
  return { ...base, placeOn: null, state: 'none', why: `It needs ${needs}${local ? `; this machine ${lacks(local, requires)}` : ''}, and no machine Walnut knows has it.` }
}
