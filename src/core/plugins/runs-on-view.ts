/**
 * What a plugin's one "Runs on" row says on its page (Apps > the plugin, experiment
 * `plugin_backend_on_host`): the button, the line under it, every machine in its menu with why it can
 * or cannot be picked, the machine it runs on being away, and the hold a sign-in changed elsewhere
 * puts on it. Pure: the route (web/routes/plugin-runs-on-route.ts) hands it what the server holds.
 *
 * One rule with the server's own: a machine is offered only when the "Runs on" write would take it
 * (plugin-jobs-routes.ts backendPlacement: with the experiment on, a plugin whose choice moves its
 * backend goes only to the machine that led before the switch, where its settings and sign-in
 * already are; nothing is ever copied), and only when it has what the plugin needs
 * (plugin-placement.ts). Where it is placed and runs is the runner's own answer (backend-runner.ts
 * whereBackendRuns), and where Automatic puts it the runner's rule too (automaticBackendHosts), so
 * the row never says a machine runs it while this server still does. Walnut's own machine has no row: picking it is Automatic
 * (config-manager.ts setPluginJobsRunOn clears the choice).
 *
 * Every sentence the row, its menu and the plugin's own rows (Calendar's Accounts) show is here.
 */
import { missingRequires } from './plugin-requires.js'

export const RUNS_ON_LOCAL = '__local__'

export interface RunsOnHost {
  /** Its host key; `__local__` for Walnut's own machine. */
  key: string
  label: string
  local: boolean
  os: 'macos' | 'linux' | 'windows' | null
  /** What a `@tag` selector matches (core/hosts/capabilities.ts). */
  tags: readonly string[]
  /** Capabilities it has not reported yet ('system', 'ios', ... ; '*': nothing read yet). */
  unknown: readonly string[]
  connected: boolean
}

export interface RunsOnInput {
  plugin: { id: string; name: string; requires: readonly string[]; hasBackend: boolean; hasJobs: boolean }
  /** `plugin_jobs.<id>.run_on`, as stored. */
  chosen: string | null | undefined
  /** Walnut's own machine first; never the cloud box. */
  hosts: readonly RunsOnHost[]
  /** The machine that led before the last switch into this home, or null. */
  formerLeader: string | null
  experimentOn: boolean
  /** The choice moves the plugin's backend (a built-in plugin, or one installed with no jobs); else only its jobs. */
  movesBackend: boolean
  /** Why its backend cannot run on another machine in this version (integration-loader.ts pluginBackendPlacementRefusal), or null. */
  refusal: string | null
  /** The host its backend is placed on now (backend-runner.ts whereBackendRuns), or null: Walnut's own machine. */
  placedOn: string | null
  /** Where Automatic places its backend (backend-runner.ts automaticBackendHosts): the machine that led before, or null: here. */
  automaticOn: string | null
  /** That host runs it now (whereBackendRuns `runsOn` is that host). */
  liveThere: boolean
  /** That host's last report stands (it answers). */
  reportStands: boolean
  /** Why that host does not run it, from its report, when it answers. */
  notLiveWhy?: string | null
  /** The machine where its sign-in changed while it ran there (backend-record.ts), or null. */
  heldBy: string | null
  /** This server runs the plugin now (its lifecycle is active here). */
  runsHereNow?: boolean
}

export type RunsOnState = 'automatic' | 'chosen' | 'misfit' | 'choose' | 'none'

export interface RunsOnOption {
  /** '' for Automatic, else a host key. */
  key: string
  name: string
  /** The grey line under the name: what picking it does, or why it cannot be picked. */
  detail: string
  enabled: boolean
  picked: boolean
  /** The machine's status dot: only on a row that can be picked (never on Automatic). */
  dot: 'on' | 'off' | null
}

export interface RunsOnView {
  pluginId: string
  /** The page shows the row: the plugin has a backend or jobs that run on a machine. */
  applies: boolean
  state: RunsOnState
  /** The stored choice, or null for Automatic. */
  chosen: string | null
  /** Where it runs now (or its jobs, for a plugin whose choice moves only them); null: nowhere it can work. */
  runsOn: string | null
  runsOnLabel: string | null
  /** Its machine is another than Walnut's and can do its work there. */
  elsewhere: boolean
  /** Its backend is placed on another machine: it is on (a plugin turned off is placed nowhere), wherever it runs now. */
  placedElsewhere: boolean
  button: { label: string; disabled: boolean }
  help: { text: string; tone: 'warning' | null }
  options: RunsOnOption[]
  /** The machine it runs on does not run it now, and nothing runs it meanwhile: what needs it rests. */
  away: { host: string; label: string; words: string; needs: string } | null
  /**
   * Its sign-in changed on another machine, so it runs only there. `action`: the key that runs it
   * here again with this machine's own sign-in (null where it stays there anyway: this machine lacks
   * what it needs); `actionTitle`: what that key does, for its tip and a screen reader.
   */
  hold: { host: string; label: string; words: string; action: string | null; actionTitle: string } | null
  /** A line under the menu's rows: what a pick of this machine means when it counts as Automatic. */
  menuNote: string | null
  /** For the plugin's own rows that need the machine (Calendar's Accounts), when it cannot work yet. */
  needs: string | null
}

const OS_WORD: Record<string, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' }

/** A capability word as a person reads it. */
function wordOf(w: string): string {
  if (OS_WORD[w]) return OS_WORD[w]
  if (w === 'ios') return 'the iOS tools'
  if (w === 'browser') return 'a browser'
  if (w === 'docker') return 'Docker'
  if (w === 'always-on') return 'a machine that stays on'
  if (w.startsWith('mcp:')) return `the ${w.slice(4)} MCP server`
  return w
}

const listWords = (ws: readonly string[]) => (ws.length <= 1 ? ws.map(wordOf).join('') : `${ws.slice(0, -1).map(wordOf).join(', ')} and ${wordOf(ws.at(-1)!)}`)

/** "a Mac", "a Windows machine", ... : the machine a plugin needs, for a sentence. */
function aMachineWith(requires: readonly string[]): string {
  if (requires.length === 1 && requires[0] === 'macos') return 'a Mac'
  if (requires.length === 1 && OS_WORD[requires[0]!]) return `a ${OS_WORD[requires[0]!]} machine`
  return `a machine with ${listWords(requires)}`
}

/** "Add a Mac", for the way out when no machine has what it needs. */
function addOne(requires: readonly string[]): string {
  return `Add ${aMachineWith(requires)} in Settings > Remote Hosts.`
}

/** Its system: the one its daemon reported, else the one the user declared for it (`capabilities`). */
function osOf(h: RunsOnHost): string | null {
  return h.os ?? Object.keys(OS_WORD).find((t) => h.tags.includes(t)) ?? null
}

/** A word the machine has not reported yet (plugin-placement.ts notReported); a system the user
    declared for it counts as said. */
function notReported(h: RunsOnHost, w: string): boolean {
  // A system is said once it is known (Walnut's own machine's always is: its process says it).
  if (w in OS_WORD) return !osOf(h) && h.unknown.some((u) => u === '*' || u === 'system' || u === w)
  return h.unknown.some((u) => u === '*' || u === w || (u === 'mcp' && w.startsWith('mcp:')))
}

export function runsOnView(input: RunsOnInput): RunsOnView {
  const { plugin, hosts } = input
  const requires = [...plugin.requires]
  const name = plugin.name
  const chosen = input.chosen && input.chosen.trim() && input.chosen.trim() !== RUNS_ON_LOCAL ? input.chosen.trim() : null
  const local = hosts.find((h) => h.local)
  const localLabel = local?.label ?? 'this machine'
  const byKey = new Map(hosts.map((h) => [h.local ? RUNS_ON_LOCAL : h.key, h] as const))
  const labelOf = (key: string) => byKey.get(key)?.label ?? key
  const fits = (h: RunsOnHost | undefined) => !!h && missingRequires(requires, h.tags).length === 0
  const needs = listWords(requires)
  // What Walnut's own machine is known to lack (a word it has not reported is no lack).
  const lacksHere = local ? missingRequires(requires, local.tags).filter((w) => !notReported(local, w)) : []
  const whichLocalLacks = lacksHere.length ? `which ${localLabel} lacks` : `which ${localLabel} has not said it has`
  const placesBackend = input.experimentOn && input.movesBackend
  // The write's own rule (plugin-jobs-routes.ts backendPlacement) for a machine other than this one.
  const accepted = (key: string) => !placesBackend || (!input.refusal && key === input.formerLeader)
  // The hold outlives the experiment (backend-record.ts): a plugin it holds runs only there.
  const held = input.heldBy

  // Where it runs: its backend's host, or, for a plugin whose choice moves only its jobs, where they run.
  const runsOn = placesBackend ? (input.placedOn ?? RUNS_ON_LOCAL) : (plugin.hasBackend && !plugin.hasJobs ? RUNS_ON_LOCAL : chosen ?? RUNS_ON_LOCAL)
  const works = fits(byKey.get(runsOn))
  const remote = hosts.filter((h) => !h.local)
  const pickable = remote.filter((h) => fits(h) && accepted(h.key))
  const fitting = remote.filter((h) => fits(h))

  let state: RunsOnState
  let help: string
  let tone: 'warning' | null = null
  let needsLine: string | null = null
  if (chosen) {
    if (runsOn === chosen && works) {
      state = 'chosen'
      help = `Runs on ${labelOf(chosen)}, as you chose. It stays there if Walnut moves.`
    } else {
      state = 'misfit'
      tone = 'warning'
      const h = byKey.get(chosen)
      const why = !h ? 'which is not one of Walnut\'s machines'
        : !fits(h) ? `which ${missingRequires(requires, h.tags).some((w) => notReported(h, w)) ? `has not said it has ${needs}` : `lacks ${needs}`}`
          : placesBackend && input.refusal ? `but ${name} runs only where Walnut runs in this version`
            : `but ${name}'s settings and sign-in are not there`
      help = `Set to run on ${labelOf(chosen)}, ${why}: choose another machine.`
      needsLine = requires.length ? `Needs ${aMachineWith(requires)}: choose another machine under Runs on.` : null
    }
  } else if (works) {
    state = 'automatic'
    help = runsOn === RUNS_ON_LOCAL
      ? `Runs where Walnut runs, now ${localLabel}, and moves with it.`
      : runsOn === input.formerLeader
        ? `Needs ${needs}, ${whichLocalLacks}. Runs on ${labelOf(runsOn)}, where Walnut ran before it moved.`
        : `Runs on ${labelOf(runsOn)}.`
  } else {
    tone = 'warning'
    const lead = `Needs ${needs}, ${whichLocalLacks}.`
    if (pickable.length === 1) {
      state = 'choose'
      help = `${lead} ${fitting.length === 1 ? `Only ${pickable[0]!.label} has it` : `Only ${pickable[0]!.label} can run it`}: choose it to run there.`
      needsLine = `Needs ${aMachineWith(requires)}: choose ${pickable[0]!.label} under Runs on first.`
    } else if (pickable.length > 1) {
      state = 'choose'
      help = `${lead} ${pickable.length} machines have it: choose which one it runs on.`
      needsLine = `Needs ${aMachineWith(requires)}: choose one under Runs on first.`
    } else if (fitting.length > 0) {
      state = 'none'
      help = input.refusal
        ? `${lead} ${name} runs only where Walnut runs in this version.`
        : `${lead} ${fitting.length === 1 ? `${fitting[0]!.label} has it` : `${fitting.length} machines have it`}, but ${name}'s settings and sign-in are not there.`
      needsLine = `Needs ${aMachineWith(requires)} that holds ${name}'s settings and sign-in.`
    } else {
      state = 'none'
      help = `Needs ${needs}, and no machine Walnut knows has it. ${addOne(requires)}`
      needsLine = `Needs ${aMachineWith(requires)}: add one in Settings > Remote Hosts first.`
    }
  }

  // Away: the machine it is placed on does not run it now. When this server runs it meanwhile, nothing
  // rests and the line says so; otherwise nothing runs it, and every view that needs it rests.
  const placedElsewhere = placesBackend && input.placedOn && input.placedOn !== RUNS_ON_LOCAL ? input.placedOn : null
  const notThere = !!placedElsewhere && !input.liveThere
  if (notThere && input.runsHereNow && (state === 'automatic' || state === 'chosen')) {
    help = !input.reportStands ? `${labelOf(placedElsewhere)} is not answering, so ${name} runs here for now.` : `${labelOf(placedElsewhere)} does not run it yet, so ${name} runs here for now.`
  }
  const away = notThere && !input.runsHereNow ? {
    host: placedElsewhere!,
    label: labelOf(placedElsewhere!),
    words: !input.reportStands ? `${labelOf(placedElsewhere!)} is not answering.`
      : `${labelOf(placedElsewhere!)} does not run it${input.notLiveWhy ? `: ${input.notLiveWhy.replace(/\.$/, '')}` : ''}.`,
    needs: !input.reportStands ? `Needs ${labelOf(placedElsewhere!)}, which is not answering` : `Needs ${labelOf(placedElsewhere!)}, which does not run it now`,
  } : null
  if (away && (state === 'automatic' || state === 'chosen')) help = away.words

  // Where Automatic puts it: for a backend, the runner's own rule; for jobs, placePlugin's (here, else the machine that led before).
  const autoWhere = placesBackend
    ? input.automaticOn ?? (fits(local) ? RUNS_ON_LOCAL : null)
    : fits(local) ? RUNS_ON_LOCAL : input.formerLeader && fits(byKey.get(input.formerLeader)) ? input.formerLeader : null

  // The hold. Signed in here again, it runs here, unless Automatic keeps it on that machine because
  // it needs what this one lacks: then it only may run here while that machine does not
  // (backend-placement.ts signedInHereWords, whose words the route answers).
  const stays = !!held && placesBackend && autoWhere === held
  // The key is named by what it does (POST .../backend/sign-in-here: it lifts the hold and runs the
  // plugin here with this machine's own, older sign-in; it starts no sign-in). Where the plugin stays
  // there anyway, the key would change nothing the person sees, so the line only says why it stays.
  const hold = held ? {
    host: held,
    label: labelOf(held),
    words: stays
      ? `Its sign-in changed on ${labelOf(held)}, and ${name} stays there: ${localLabel} lacks ${needs}.`
      : `Its sign-in changed on ${labelOf(held)}, so ${name} stays there until you use this machine's own sign-in.`,
    action: stays ? null : 'Use this machine\'s sign-in',
    actionTitle: stays ? '' : `Runs ${name} on ${localLabel} again with this machine's own sign-in, older than the one on ${labelOf(held)}. Nothing is copied; if it no longer works, ${name} asks you to sign in.`,
  } : null
  if (hold) { help = hold.words; tone = 'warning' }

  // The menu: Automatic, then every other machine, each with why it can or cannot be picked.
  // The hold refuses Automatic only where Automatic would bring it back here (plugin-jobs-routes.ts backendPlacement).
  const autoHeld = !!hold && placesBackend && !stays
  const autoNow = !chosen ? (works ? runsOn : null) : autoWhere
  const lack = lacksHere.length ? `${localLabel} lacks ${needs}` : `${localLabel} has not said it has ${needs}`
  const autoDetail = autoHeld ? `Use this machine's sign-in first: its sign-in changed on ${hold!.label}`
    : !chosen
      ? autoNow === RUNS_ON_LOCAL ? `In use: ${localLabel}, where Walnut runs`
        : autoNow ? `In use: ${labelOf(autoNow)}, because ${lack}`
          : `In use: nowhere yet, as ${lack}`
      : autoWhere === RUNS_ON_LOCAL ? `Moves with Walnut, now ${localLabel}`
        : autoWhere ? `Uses ${labelOf(autoWhere)}, because ${lack}`
          : `Waits for you to choose, as ${lack}`
  const options: RunsOnOption[] = [{ key: '', name: 'Automatic', detail: autoDetail, enabled: !autoHeld, picked: !chosen, dot: null }]
  for (const h of remote) {
    const os = osOf(h) ? OS_WORD[osOf(h)!]! : null
    const missing = missingRequires(requires, h.tags)
    const silent = missing.filter((w) => notReported(h, w))
    const picked = chosen === h.key
    let detail: string
    let enabled = false
    if (silent.length && silent.length === missing.length) detail = `Has not said yet whether it has ${listWords(silent)}`
    else if (missing.length) detail = `${os ? `${os}: ` : ''}needs ${listWords(missing)}`
    else if (placesBackend && input.refusal) detail = `${os ? `${os}: ` : ''}${name} runs only where Walnut runs in this version`
    else if (!accepted(h.key)) detail = `${os ? `${os}: ` : ''}${name}'s settings and sign-in are not there`
    else {
      enabled = true
      detail = picked ? `In use: ${os ? `${os}. ` : ''}Stays here if Walnut moves` : `${os ? `${os}. ` : ''}Keeps ${name} here if Walnut moves`
    }
    options.push({ key: h.key, name: h.label, detail, enabled, picked, dot: enabled ? (h.connected ? 'on' : 'off') : null })
  }

  // A pick of this machine counts as Automatic for a plugin Automatic keeps on the machine that led
  // before (backend-placement.ts placementReceipt): the menu says so, and how to keep it off there.
  const menuNote = placesBackend && autoWhere && autoWhere !== RUNS_ON_LOCAL && !fits(local)
    ? `Choosing ${localLabel} counts as Automatic: it lacks ${needs}. To keep it off ${labelOf(autoWhere)}, turn ${name} off.`
    : null

  const button = state === 'automatic' ? `${labelOf(runsOn)} (automatic)`
    : state === 'chosen' || state === 'misfit' ? labelOf(chosen!)
      : 'Choose a machine'
  // Nothing to pick and nothing to read in the menu (no machine still to say what it has): the button rests.
  const nothingToRead = !remote.some((h) => missingRequires(requires, h.tags).some((w) => notReported(h, w)))
  const disabled = state === 'none' && pickable.length === 0 && nothingToRead && !hold

  return {
    pluginId: plugin.id,
    applies: plugin.hasBackend || plugin.hasJobs,
    state,
    chosen,
    runsOn: works ? runsOn : null,
    runsOnLabel: works ? labelOf(runsOn) : null,
    elsewhere: works && runsOn !== RUNS_ON_LOCAL,
    placedElsewhere: !!placedElsewhere,
    button: { label: button, disabled },
    help: { text: help, tone },
    options,
    away,
    hold,
    menuNote,
    needs: needsLine,
  }
}
