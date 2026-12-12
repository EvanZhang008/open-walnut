/**
 * Setting the leader switch up from Settings > Remote Hosts, with no config.yaml typed by hand
 * (docs/reference/leader-switch-hosts.md, "Setup"): the places a witness may be kept, the rules a pick of three meets,
 * and the two sections a setup writes (`standby` and `leader_switch`). Pure: the facts come from setup-facts.ts.
 *
 * The rules, each from the switch's own docs (docs/reference/leader-switch.md):
 *   - three witnesses on three machines: two places on one machine fail together, so one machine id is offered once;
 *     this computer is not offered (the lead's layout keeps the witnesses on always-on places, "Where the witnesses
 *     are");
 *   - this server's first setup reaches EVERY witness before it first leads ("Setup only from nothing" and "The first
 *     lead needs two witnesses set up from nothing"): a witness is made from nothing only when each other witness of
 *     the list was read and holds nothing (witness-wire.ts setupAllowed: one not reached refuses it), and a host's
 *     witness answers before the first lead only over a door that host dialed (a registered reach; the leader's own
 *     link opens once it leads, and the setup writes no direct door for a host). So every picked witness is the
 *     companion's door (way b) or a host that dialed this server's door for hosts; the companion's relay never counts
 *     (permitWays drops it while relay_commit is off, and a host's witness is set up over a link only);
 *   - the standby's machine, as a later candidate, reaches a majority without this computer ("every machine that may
 *     become leader is a witness itself or has direct paths to two"): its own witness (way a) and the companion (way b).
 */
import path from 'node:path'

/** Three witnesses: a majority of two. */
export const SETUP_WITNESSES = 3
export const SETUP_MAJORITY = Math.floor(SETUP_WITNESSES / 2) + 1

/** Where the setup puts the standby copy and the home a switch makes, under the standby host's HOME. */
export const TARGET_STANDBY_REL = '.open-walnut-standby'
export const TARGET_HOME_REL = '.open-walnut-main'

export interface SetupHostFacts {
  alias: string
  label: string
  /** The machine id its daemon gave (live or remembered); null: not known yet. */
  machine: string | null
  /**
   * Walnut on this host (its one service, which keeps a witness there). `unanswered`: no word from
   * it now (the link is down, a check got no answer, or it is not checked yet), which is no word
   * that it stopped (host-server/status-unanswered.ts). `checking`: Walnut is still looking at what
   * the host has (it may have answered and need an update).
   */
  service: 'running' | 'off' | 'not-running' | 'unanswered' | 'checking'
  /** It dialed this server's door for hosts: a way to it before this server leads. */
  dialed: boolean
}

export interface PlaceFacts {
  /** This machine's id (permitHolderId). */
  me: string | null
  hosts: SetupHostFacts[]
  /** The paired companion's witness door, or why there is none. */
  companion: { url: string } | { why: string }
}

export interface SetupPlace {
  /** `host:<alias>` or `companion`. */
  key: string
  kind: 'host' | 'companion'
  label: string
  host?: string
  machine?: string | null
  url?: string
  /** This server reaches it before its first lead. */
  beforeLead: boolean
  /** Why it cannot be picked; null: it can. */
  why: string | null
}

export const COMPANION_KEY = 'companion'
export const hostPlaceKey = (alias: string): string => `host:${alias}`

/** The places a witness may be kept, in the order the page lists them: the hosts, then the companion. */
export function placesFor(f: PlaceFacts): SetupPlace[] {
  const out: SetupPlace[] = []
  const byMachine = new Map<string, string>()
  for (const h of f.hosts) {
    // This computer as a host row (its own daemon under another alias): it is no witness place here.
    if (h.machine && f.me && h.machine === f.me) continue
    const same = h.machine ? byMachine.get(h.machine) : undefined
    const why = !h.machine ? `${h.label}'s machine is not known yet: Walnut learns it when the host connects`
      : same ? `the same machine as ${same}: two witnesses on one machine fail together, so they count as one`
      : h.service === 'off' ? `Walnut on this host is off: the witness is kept by that Walnut`
      : h.service === 'not-running' ? `Walnut on this host is not running now`
      : h.service === 'unanswered' ? `Walnut on this host has not answered now: it can be picked once it does`
      : h.service === 'checking' ? `Walnut is still checking Walnut on this host: it can be picked once it runs`
      : null
    if (h.machine && !same) byMachine.set(h.machine, h.label)
    out.push({ key: hostPlaceKey(h.alias), kind: 'host', label: h.label, host: h.alias, machine: h.machine, beforeLead: h.dialed, why })
  }
  const c = f.companion
  out.push({ key: COMPANION_KEY, kind: 'companion', label: 'Cloud companion', ...('url' in c ? { url: c.url } : {}), beforeLead: 'url' in c, why: 'why' in c ? c.why : null })
  return out
}

export interface PickJudgement {
  /** Why the pick cannot be saved as it is (empty: it can, as far as the picks go). */
  problems: string[]
  /** The picked places, in slot order (only those found). */
  picked: SetupPlace[]
  /** What this server reaches before its first lead: every witness (a first setup reads each one). */
  firstLead: { count: number; need: number; missing: Array<{ label: string; why: string }> }
  /** What the standby's machine reaches without this computer. */
  targetReach: { count: number; need: number }
}

/** Judge a pick of witnesses (place keys, in slot order) for a standby on host `target`. */
export function judgePicks(places: readonly SetupPlace[], keys: readonly string[], target: string): PickJudgement {
  const problems: string[] = []
  const picked: SetupPlace[] = []
  if (keys.length !== SETUP_WITNESSES) problems.push(`pick ${SETUP_WITNESSES} witnesses (${keys.length} picked)`)
  const seen = new Set<string>()
  for (const k of keys) {
    const p = places.find((pl) => pl.key === k)
    if (!p) { problems.push(`${k} is not a place a witness can be kept`); continue }
    if (seen.has(k)) { problems.push(`${p.label} is picked twice`); continue }
    seen.add(k)
    if (p.why) problems.push(`${p.label}: ${p.why}`)
    picked.push(p)
  }
  const missing = picked.filter((p) => !p.beforeLead).map((p) => ({
    label: p.label,
    why: p.kind === 'host'
      ? `${p.label} has not dialed this computer's door for hosts: a first setup reads every witness before this computer leads, and it reaches a host's witness only that way then`
      : `no paired Cloud companion`,
  }))
  const firstLead = { count: picked.length - missing.length, need: SETUP_WITNESSES, missing }
  const targetReach = { count: picked.filter((p) => (p.kind === 'host' && p.host === target) || p.kind === 'companion').length, need: SETUP_MAJORITY }
  return { problems, picked, firstLead, targetReach }
}

/**
 * The host row that is this computer, by its machine id (its own daemon under an alias of Remote Hosts), or null: a
 * switch's new leader sends its standby copy back to this computer through that row (`host_key`; final-stop.ts refuses
 * a switch without one, and the readiness check says so).
 */
export function hereHostKey(f: PlaceFacts): string | null {
  return (f.me && f.hosts.find((h) => h.machine === f.me)?.alias) || null
}

export interface SectionsInput {
  /** The standby host: its alias, machine id and HOME there. */
  target: { alias: string; machine: string; home: string }
  /** This machine: its id, data home, the folder a copy from the other machine lands in, and its host row (hereHostKey). */
  here: { machine: string; home: string; standbyDir: string; hostKey?: string | null }
  /** The port each machine's leader server listens on (this server's own). */
  port: number
  /** The witnesses, in slot order (judgePicks' `picked`). */
  picked: readonly SetupPlace[]
  /** How the standby host runs Walnut (`standby.walnut`). */
  walnut: string[]
}

export interface SetupSections {
  standby: { host: string; dir: string; walnut: string[] }
  leader_switch: {
    witnesses: Array<{ id: string; machine?: string; host?: string; url?: string }>
    machines: Array<{ id: string; home: string; standby_dir: string; port: number; host_key?: string }>
  }
}

export type SetupWitness = SetupSections['leader_switch']['witnesses'][number]

/** The witnesses of a pick, in slot order: `w1`..`w3`, a host's by machine and alias, the companion's by its door. */
export function witnessEntries(picked: readonly SetupPlace[]): SetupWitness[] {
  return picked.map((p, n) => {
    const id = `w${n + 1}`
    return p.kind === 'companion' ? { id, url: p.url! } : { id, machine: p.machine!, host: p.host! }
  })
}

/** The two sections a setup writes. No witness key: `witnesses init` mints them (witness-keys.ts). */
export function buildSections(i: SectionsInput): SetupSections {
  const targetStandby = path.posix.join(i.target.home, TARGET_STANDBY_REL)
  const witnesses = witnessEntries(i.picked)
  return {
    standby: { host: i.target.alias, dir: targetStandby, walnut: i.walnut },
    leader_switch: {
      witnesses,
      machines: [
        { id: i.here.machine, home: i.here.home, standby_dir: i.here.standbyDir, port: i.port, ...(i.here.hostKey ? { host_key: i.here.hostKey } : {}) },
        { id: i.target.machine, home: path.posix.join(i.target.home, TARGET_HOME_REL), standby_dir: targetStandby, port: i.port, host_key: i.target.alias },
      ],
    },
  }
}

/**
 * `standby.walnut` for a host whose Walnut the host-server manager installed (host-server/install.ts): its newest build
 * that finished installing (`.ready`), found at each run. A path to one build would go stale: an update removes older
 * builds (pruneScript). `root` is the install root as the scripts write it (HOST_ROOT, `$HOME/...`), plain characters only.
 */
export function hostWalnutLauncher(root: string): string[] {
  if (!/^(\$HOME)?\/[A-Za-z0-9_./-]+$/.test(root) || root.includes('..')) throw new Error(`a host install root of plain characters: ${JSON.stringify(root)}`)
  const script = [
    `R="${root.replace(/\/+$/, '')}"`,
    'for a in $(ls -1dt "$R"/app/*/ 2>/dev/null); do',
    '  if [ -f "${a}.ready" ] && [ -x "${a}walnut" ]; then unset BUN_BE_BUN; exec "${a}walnut" "$@"; fi',
    'done',
    'echo "no installed Walnut under $R/app" >&2',
    'exit 127',
  ].join('\n')
  return ['sh', '-c', script, 'walnut']
}
