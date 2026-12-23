/**
 * What a plugin's one "Runs on" row says on its page (Apps > the plugin, experiment
 * `plugin_backend_on_host`): the button, the line under it, every machine in its menu with why it can
 * or cannot be picked, the machine it runs on being away, and the hold a sign-in changed elsewhere
 * puts on it. Pure: the route (web/routes/plugin-runs-on-route.ts) hands it what the server holds.
 *
 * One rule with the server's own: a machine is offered only when the "Runs on" write would take it
 * (plugin-jobs-routes.ts backendPlacement: with the experiment on, a plugin whose choice moves its
 * backend goes to any machine that has what the plugin needs. The machine that led before keeps the
 * plugin's settings and sign-in in its handed-over home; any other starts with none and the person
 * signs in there. Nothing is ever copied). Where it is placed and runs is the runner's own answer (backend-runner.ts
 * whereBackendRuns), and where Automatic puts it the runner's rule too (automaticBackendHosts), so
 * the row never says a machine runs it while this server still does. Walnut's own machine has no row: picking it is Automatic
 * (config-manager.ts setPluginJobsRunOn clears the choice).
 *
 * Every sentence the row, its menu and the plugin's own rows (Calendar's Accounts) show is here.
 */
import { clause } from '../../utils/format.js'
import { missingRequires } from './plugin-requires.js'
import type { PlacedNow } from './backend-placement-types.js'
import { sendGateMenuWords, sendGateWords, type SendGateWhy } from './send-gate-words.js'
import { AFTER_CLOSE_WORDS, LEASE_WORDS, goneWords, handoverWords, type SilenceHeld } from './backend-handover.js'
import { ownSignInStep, placedLimits, placedMenuWords } from './own-sign-in.js'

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
  /** Why its backend cannot run on the machine that led before (integration-loader.ts pluginBackendPlacementRefusal), or null. */
  refusal: string | null
  /** Why it cannot run on any other machine, with a sign-in of its own there (the same read, `own` mode), or null. Absent: as `refusal`. */
  ownRefusal?: string | null
  /** Its backend is placed on a machine other than the one that led before: it signs in on that machine alone. */
  placedOwn?: boolean
  /** The machines that kept a handed-over home when Walnut moved off them (every former leader): a plugin the person installed is refused on each. */
  homeKeepers?: readonly string[]
  /** Nothing counts what it sends (a plugin the person installed): its handover stops it on one machine before it starts on the other. */
  strict?: boolean
  /**
   * Which way the gate a send from another machine passes is shut now (backend-leader-sends.ts leaderSendGate), for a plugin that
   * sends to the person's accounts: a new choice of another machine is refused. A plugin already pinned and running on its
   * machine keeps running there (its sends wait for the gate, N5), so that machine stays as it is.
   */
  sendGate?: SendGateWhy
  /** Calendar and IMAP Mail run on different machines, so a calendar of an IMAP account cannot be read meanwhile (both rows say so; the placement is allowed). */
  mailCalendarApart?: boolean
  /** A try again was accepted and nothing is confirmed since: the machine is being tried once more (backend-handover-gate.ts). */
  tryingAgain?: boolean
  /** Its Walnut on the machine it is named to is too old to run it with its own sign-in: it stays stopped (backend-handover-gate.ts). */
  tooOld?: boolean
  /** Machines whose replica said it does not hold this installed plugin's code (never a guess: a machine that did not say is not here). */
  codeMissing?: readonly string[]
  /** Machines whose replica reports and does not stop a built-in plugin at its lease (an older build): a leader with no leader switch places none there. */
  leaseMissing?: readonly string[]
  /** Machines that have no report standing now (offline, just started): a built-in plugin is not placed there until one says it stops it at its lease, and runs here meanwhile. */
  leaseUnreported?: readonly string[]
  /** The plugin is picked on `host` but runs here: that machine cannot run it, or did not answer for the lease (backend-runner.ts). */
  fellBack?: { host: string; why: string; kind?: 'code' | 'load' | 'silent'; detail?: string }
  /** Where its handover waits while it is blocked: stopping on this machine first, or for machines to confirm their stop (a machine that has gone silent: `silent`). */
  handover?: { stage: 'stopping-here' | 'confirming'; waitingOn: readonly string[]; silent: boolean; unasked?: readonly string[] }
  /** The machine it is placed on has no report standing, but its link is up, so the leader never takes it over (backend-handover-gate.ts silenceHeld). */
  waitHeld?: SilenceHeld
  /** The host its backend is placed on now (backend-places.ts whereBackendRuns), or null: Walnut's own machine. */
  placedOn: string | null
  /** Where Automatic places its backend (backend-places.ts automaticBackendHosts): the machine that led before, or null: here. */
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

/** Said on both rows while Calendar and IMAP Mail run on different machines. */
export const MAIL_CALENDAR_APART = 'Calendar and IMAP Mail run on different machines, so calendars of IMAP accounts cannot be read meanwhile.'

/** Where the steps to install a plugin in Walnut on another machine are written. */
export const INSTALL_ON_MACHINE_DOC_URL = 'https://github.com/EvanZhang008/open-walnut/blob/main/docs/reference/plugin-on-another-machine.md#install-it-on-that-machine'

export type RunsOnState = 'automatic' | 'chosen' | 'misfit' | 'choose' | 'none'

/**
 * The three facts every view of a plugin's place reads alike (the row, its menu, a pick's receipt,
 * Calendar's pages; 2026-11-30 review, blocker 1): which machine is picked, which one runs its
 * backend now, and whether that one can do the plugin's work (it has what the plugin needs). A
 * plugin this server keeps running while its machine is away, on a machine that lacks what it
 * needs, runs here but reads nothing: nothing does its work, and that is "away".
 */
export interface RunsOnFacts {
  /** The machine it is picked for (the stored choice, else where Automatic puts it), or null: nowhere fits. */
  picked: string | null
  /** The machine that runs its backend now (a host key or `__local__`), or null: nothing runs it. */
  runsNow: string | null
  /** The machine that runs it can do its work. */
  readable: boolean
  /** Placed on another machine: whether that one runs it, answers but does not run it yet, or does not answer. */
  there: PlacedNow | null
}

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
  /**
   * The machine it runs on does not run it now, and nothing here does its work meanwhile: what needs
   * it rests. `settingsSave`: this server runs it meanwhile (it lacks what the plugin needs, so it
   * reads nothing), so Walnut's own settings for it (hiding an event or a calendar) still save; else
   * nothing runs it and they rest too.
   */
  away: { host: string; label: string; words: string; needs: string; settingsSave: boolean } | null
  /**
   * Its sign-in changed on another machine, so it runs only there. `action`: the key that runs it
   * here again with this machine's own sign-in (null where it stays there anyway: this machine lacks
   * what it needs); `actionTitle`: what that key does, for its tip and a screen reader.
   */
  hold: { host: string; label: string; words: string; action: string | null; actionTitle: string } | null
  /**
   * It runs on a machine that never held its sign-in (nothing is copied there) and its page has an Accounts area
   * of its own (Calendar): `words` is the step that area says for that machine (own-sign-in.ts), `more` the detail.
   * Absent where it runs with its handed-over sign-in, before it runs there, or where the Runs on row says the step (a view with the experiment off has none).
   */
  signIn?: { host: string; label: string; words: string; more: string }
  /** The one key a fallback to this machine offers: try that machine once more (the pick's own write, again). Absent where trying again cannot work. */
  /** `offline`: that machine is not connected, so a try cannot work now (words say when to try again). */
  retry?: { host: string; label: string; action: string; title: string; offline?: string }
  /** A link inside the help sentence: the words of `text` in `help.text` open `href`. */
  helpLink?: { text: string; href: string }
  /** What the row opens on request: the specific reason, how the handover goes, what sign-in there means, what stops meanwhile. */
  details: string | null
  /** A line under the menu's rows: why Walnut's own machine has no row, when it lacks what it needs. */
  menuNote: string | null
  facts: RunsOnFacts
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

/** Where the switch for running a plugin's backend on another machine is (the experiment `plugin_backend_on_host`). */
export const OTHER_MACHINES_SWITCH = 'Plugins on other machines in Settings > Experimental'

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
  // Its name inside a sentence: "This computer" (Remote Hosts' own name for it) reads "this computer".
  const localLabel = !local ? 'this machine' : /^This /.test(local.label) ? `this ${local.label.slice(5)}` : local.label
  const LocalLabel = local && /^This /.test(local.label) ? local.label : localLabel
  const byKey = new Map(hosts.map((h) => [h.local ? RUNS_ON_LOCAL : h.key, h] as const))
  const labelOf = (key: string) => byKey.get(key)?.label ?? key
  const fits = (h: RunsOnHost | undefined) => !!h && missingRequires(requires, h.tags).length === 0
  const needs = listWords(requires)
  // What Walnut's own machine is known to lack (a word it has not reported is no lack).
  const lacksHere = local ? missingRequires(requires, local.tags).filter((w) => !notReported(local, w)) : []
  const whichLocalLacks = lacksHere.length ? `which ${localLabel} lacks` : `which ${localLabel} has not said it has`
  const placesBackend = input.experimentOn && input.movesBackend
  // Its backend would move, but moving one is turned off: it runs here whatever is picked, and a pick waits for the switch.
  const switchedOff = !input.experimentOn && input.movesBackend
  // The write's own rule (plugin-jobs-routes.ts backendPlacement) for a machine other than this one:
  // the machine that led before holds the plugin's sign-in; any other starts with none.
  const refusalFor = (key: string) => (key === input.formerLeader || (input.strict && input.homeKeepers?.includes(key)) ? input.refusal : input.ownRefusal === undefined ? input.refusal : input.ownRefusal)
  // Why it cannot go to `key`: the machine's own reason where it signs in on its own (a plugin that keeps its sign-in in
  // its settings cannot sign in there; it can still run where Walnut ran before), the version's words otherwise.
  const ownReason = (key: string): string | null => (key !== input.formerLeader && !(input.strict && input.homeKeepers?.includes(key)) && input.ownRefusal ? input.ownRefusal.replace(/\.$/, '') : null)
  const refusedWords = (key: string): string => { const why = ownReason(key); return why ? `${name} cannot run there: ${why}` : `${name} runs only where Walnut runs in this version` }
  const codeGone = (key: string) => placesBackend && !!input.codeMissing?.includes(key)
  const leaseGone = (key: string) => placesBackend && !!input.leaseMissing?.includes(key)
  const leaseWaiting = (key: string) => placesBackend && !!input.leaseUnreported?.includes(key)
  const gate = placesBackend ? input.sendGate ?? null : null
  const gateWords = gate ? sendGateWords(gate, name) : null
  // Pinned and running there: not a new choice, so not refused.
  const gateRefuses = (key: string) => !!gate && !(key === chosen && key === input.placedOn)
  const accepted = (key: string) => !placesBackend || (!refusalFor(key) && !codeGone(key) && !leaseGone(key) && !gateRefuses(key))

  // The hold outlives the experiment (backend-record.ts): a plugin it holds runs only there.
  const held = input.heldBy

  // Where it runs: its backend's host, or, for a plugin whose choice moves only its jobs, where they run.
  const runsOn = placesBackend ? (input.placedOn ?? RUNS_ON_LOCAL) : (plugin.hasBackend && !plugin.hasJobs ? RUNS_ON_LOCAL : chosen ?? RUNS_ON_LOCAL)
  const works = fits(byKey.get(runsOn))
  const remote = hosts.filter((h) => !h.local)
  const pickable = remote.filter((h) => fits(h) && accepted(h.key))
  const fitting = remote.filter((h) => fits(h))

  // Placed on a machine that never held its sign-in: it signs in there alone (nothing is copied).
  // "Sign in on H" is said only while H runs it and has no sign-in yet: before it runs there nothing can be signed in to, and after a sign-in nothing is missing.
  const ownedHere = (host: string | null): string | null => (placesBackend && input.placedOwn && input.liveThere && host && host !== RUNS_ON_LOCAL && host === input.placedOn ? host : null)
  // What it says there, true whether or not a sign-in was made (own-sign-in.ts): the plugin's own step on the row, or only whose sign-in it uses.
  const ownStepOf = (host: string) => { const h = byKey.get(host); return ownSignInStep(plugin.id, { label: labelOf(host), os: h ? osOf(h) : null }) }
  const ownSentence = input.placedOn && input.placedOn !== RUNS_ON_LOCAL
    ? ((): string => { const step = ownStepOf(input.placedOn!); return step?.where === 'row' ? step.words : `Uses ${labelOf(input.placedOn!)}'s own sign-in` })()
    : ''

  let state: RunsOnState
  let help: string
  let tone: 'warning' | null = null
  let needsLine: string | null = null
  if (chosen && switchedOff) {
    // The pick is kept for when the switch is on; meanwhile it runs here, doing its work only where this machine has what it needs.
    state = 'misfit'
    tone = 'warning'
    help = works ? `Set to run on ${labelOf(chosen)}, but plugins on other machines are turned off: runs here on ${localLabel}.`
      : `Set to run on ${labelOf(chosen)}, but plugins on other machines are turned off, and ${localLabel} lacks ${needs}.`
    needsLine = !works && requires.length ? `Needs ${aMachineWith(requires)}: turn on ${OTHER_MACHINES_SWITCH} first.` : null
  } else if (chosen) {
    if (runsOn === chosen && works) {
      state = 'chosen'
      help = `Runs on ${labelOf(chosen)}, as you chose, and stays there if Walnut moves.${ownedHere(chosen) ? ` ${ownSentence}.` : ''}`
    } else {
      state = 'misfit'
      tone = 'warning'
      const h = byKey.get(chosen)
      const why = !h ? 'which is not one of Walnut\'s machines'
        : !fits(h) ? `which ${missingRequires(requires, h.tags).some((w) => notReported(h, w)) ? `has not said it has ${needs}` : `lacks ${needs}`}`
          : codeGone(chosen) ? `but its code is not on ${labelOf(chosen)}`
          : leaseGone(chosen) ? `but Walnut on ${labelOf(chosen)} is too old to hand it over safely: update Walnut there`
          : leaseWaiting(chosen) ? `but Walnut on ${labelOf(chosen)} has not reported yet, so ${name} keeps running here until it does`
            : gate && gateRefuses(chosen) ? `but Walnut cannot send from there now. ${gateWords!.words}`
            : placesBackend && refusalFor(chosen) ? `but ${refusedWords(chosen).replace(/^./, (c) => c.toLowerCase())}`
            : `but ${name} cannot run there`
      help = gate && gateRefuses(chosen) && !codeGone(chosen) && !leaseGone(chosen) && fits(h) ? `Set to run on ${labelOf(chosen)}, ${why}`
        : leaseWaiting(chosen) && !leaseGone(chosen) && !codeGone(chosen) && fits(h) ? `Set to run on ${labelOf(chosen)}, ${clause(why)}.`
          : `Set to run on ${labelOf(chosen)}, ${why}: choose another machine.`
      needsLine = requires.length ? `Needs ${aMachineWith(requires)}: choose another machine under Runs on.` : null
    }
  } else if (works) {
    state = 'automatic'
    help = runsOn === RUNS_ON_LOCAL
      ? `Runs where Walnut runs, now ${localLabel}, and moves with it.`
      : runsOn === input.formerLeader
        ? `Needs ${needs}, ${whichLocalLacks}. Runs on ${labelOf(runsOn)}, where Walnut ran before it moved.`
        : `Runs on ${labelOf(runsOn)}.`
  } else if (switchedOff) {
    tone = 'warning'
    state = 'none'
    help = `Needs ${needs}, ${whichLocalLacks}, and plugins on other machines are turned off.`
    needsLine = `Needs ${aMachineWith(requires)}: turn on ${OTHER_MACHINES_SWITCH} first.`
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
      help = `${lead} ${name} runs only where Walnut runs in this version.`
      needsLine = `Needs ${aMachineWith(requires)}, and ${name} cannot run on one yet.`
    } else {
      state = 'none'
      help = `Needs ${needs}, and no machine Walnut knows has it. ${addOne(requires)}`
      needsLine = `Needs ${aMachineWith(requires)}: add one in Settings > Remote Hosts first.`
    }
  }

  // Away: the machine it is placed on does not run it now. When this server runs it meanwhile, nothing
  // rests and the line says so; otherwise nothing runs it, and every view that needs it rests.
  const placedElsewhere = placesBackend && input.placedOn && input.placedOn !== RUNS_ON_LOCAL ? input.placedOn : null
  // Picked there but run here: the machine cannot run it (its code is not there, it did not load) or did not answer for the lease.
  const fellBack = placesBackend && input.fellBack && input.fellBack.host === input.placedOn ? input.fellBack : null
  const notThere = !!placedElsewhere && !input.liveThere && !fellBack
  // This server keeps running it meanwhile (backend-runner.ts), but that does its work only where
  // this machine has what it needs: Calendar on a Linux leader runs and reads no calendar.
  const meanwhileHere = !!input.runsHereNow && fits(local)
  if (notThere && meanwhileHere && (state === 'automatic' || state === 'chosen')) {
    help = !input.reportStands ? `${labelOf(placedElsewhere)} is not answering, so ${name} runs here for now.` : `${labelOf(placedElsewhere)} does not run it yet, so ${name} runs here for now.`
  }
  const away = notThere && !meanwhileHere ? {
    host: placedElsewhere!,
    label: labelOf(placedElsewhere!),
    words: !input.reportStands ? `${labelOf(placedElsewhere!)} is not answering.`
      : `${labelOf(placedElsewhere!)} does not run it${input.notLiveWhy ? `: ${input.notLiveWhy.replace(/\.$/, '')}` : ''}.`,
    needs: !input.reportStands ? `Needs ${labelOf(placedElsewhere!)}, which is not answering` : `Needs ${labelOf(placedElsewhere!)}, which does not run it now`,
    settingsSave: !!input.runsHereNow,
  } : null
  if (away && (state === 'automatic' || state === 'chosen')) help = away.words
  // Picked on a machine that cannot run it: said as what it does now, with the specific reason in Details. Where trying
  // again can work (it did not load, did not answer) a key does it; its code missing is fixed on that machine, or another is chosen.
  const kindOf = (f: NonNullable<typeof fellBack>): 'code' | 'load' | 'silent' => f.kind ?? (/code is not/.test(f.why) ? 'code' : /did not answer/.test(f.why) ? 'silent' : 'load')
  const fellLabel = fellBack ? labelOf(fellBack.host) : ''
  const retry = fellBack && kindOf(fellBack) !== 'code' && (state === 'chosen' || state === 'automatic')
    ? {
      host: fellBack.host, label: fellLabel, action: `Try ${fellLabel} again`, title: `Tries ${fellLabel} once more: ${name} stops here first, then starts there.`,
      // Not connected: a try cannot work now, and says when to try (the route refuses it with the same words).
      ...(byKey.get(fellBack.host)?.connected === false ? { offline: `${fellLabel} is offline. Try again when it's back.` } : {}),
    }
    : null
  const installLink = fellBack && kindOf(fellBack) === 'code' && (state === 'chosen' || state === 'automatic') ? { text: 'Install it there', href: INSTALL_ON_MACHINE_DOC_URL } : null
  if (fellBack && (state === 'chosen' || state === 'automatic')) {
    // A plugin whose sends nothing counts is not run here until that machine confirms it stopped there: say which.
    const runs = input.runsHereNow ? `Runs here on ${localLabel}` : `Will run here on ${localLabel} once ${fellLabel} confirms it stopped`
    const kind = kindOf(fellBack)
    const why = kind === 'code' ? `its code is not on ${fellLabel}. Install it there, or choose another machine.`
      : kind === 'load' ? `${fellLabel} could not load it.`
        : `${fellLabel} did not answer for ${LEASE_WORDS}.`
    help = `${runs}: ${why}`
    tone = 'warning'
  }
  // Waiting for the other machine: the stage it is at now, and that nothing is asked of the person. Only while a handover
  // is under way (the runner names its stage) or it stopped here: a plugin this server still runs and no handover holds
  // is said as it is above, never as "Starting" elsewhere (a solo leader's built-in with no runner holding it).
  const handingOver = !!input.handover || !input.runsHereNow
  // Coming back here: stopped on the machine that ran it and not started here until that is confirmed (nothing runs it meanwhile),
  // also with the experiment turned off while a runner still waits for that stop (backend-runner.ts lingering).
  const comingHere = !placedElsewhere && input.handover?.stage === 'confirming'
  if (input.strict && ((handingOver && placedElsewhere && !input.liveThere && !fellBack) || comingHere) && (state === 'chosen' || state === 'automatic' || comingHere)) {
    const there = placedElsewhere ? labelOf(placedElsewhere) : `here on ${localLabel}`
    const startsNext = placedElsewhere ? `It starts on ${there} next` : `It starts ${there} next`
    const names = input.handover?.waitingOn.join(', ') ?? ''
    if (input.tooOld) {
      // It never starts there, and nothing runs it here meanwhile: said as what is, never as "Starting".
      help = `Stopped: Walnut on ${there} is too old to run it. Update Walnut there, or choose another machine.`
      tone = 'warning'
    } else
    help = input.handover?.stage === 'stopping-here' ? `Stopping here first. ${startsNext}: nothing to do.`
      : input.handover?.stage === 'confirming'
        ? input.handover.unasked?.length ? `Waiting for ${names} to confirm it stopped. ${startsNext}.`
          : `Waiting for ${names} to confirm it stopped. ${startsNext}: nothing to do.${input.handover.silent ? ` If ${names} stays silent for about ${LEASE_WORDS}, it counts as stopped.` : ''}`
        : input.reportStands ? `Starting on ${there}.`
          : input.waitHeld === 'updating' ? `Walnut on ${there} is updating: ${name} stays on ${there} and is not run here meanwhile.`
            : input.waitHeld === 'link-up' ? `Starting on ${there}: it has not answered yet. If the link to ${there} closes, it runs here about ${AFTER_CLOSE_WORDS} later.`
              : input.waitHeld === 'unasked' ? `Starting on ${there}: it has not answered yet. It is not run here until ${there} answers.`
              : `Starting on ${there}: it has not answered yet. If it stays silent for about ${LEASE_WORDS}, it runs here instead.`
    if (!input.tooOld) tone = null
  }
  // A try again was taken: said until a state is confirmed (the machine runs it, or it falls back again).
  if (input.tryingAgain && placesBackend && placedElsewhere && !input.liveThere && !fellBack && !input.tooOld && (state === 'chosen' || state === 'automatic')) {
    help = `Trying ${labelOf(placedElsewhere)} again. ${help}`
  }
  // Calendar reads an IMAP account's calendar through the mail plugin's sign-in on the same server: apart, it cannot.
  if (input.mailCalendarApart && placesBackend && (plugin.id === 'calendar' || plugin.id === 'mail-imap')) {
    help = `${help} ${MAIL_CALENDAR_APART}`
  }

  // Where Automatic puts it: for a backend, the runner's own rule; for jobs, placePlugin's (here, else the machine that led before).
  const autoWhere = placesBackend
    ? input.automaticOn ?? (fits(local) ? RUNS_ON_LOCAL : null)
    : switchedOff ? RUNS_ON_LOCAL
    : fits(local) ? RUNS_ON_LOCAL : input.formerLeader && fits(byKey.get(input.formerLeader)) ? input.formerLeader : null

  // The hold. Signed in here again, it runs here, unless Automatic keeps it on that machine because
  // it needs what this one lacks: then it only may run here while that machine does not
  // (backend-placement.ts signedInHereWords, whose words the route answers).
  const stays = !!held && placesBackend && autoWhere === held
  // The key is named by what it does (POST .../backend/sign-in-here: it lifts the hold and runs the
  // plugin here with this machine's own, older sign-in; it starts no sign-in). Where the plugin stays
  // there anyway, the key would change nothing the person sees, so the line only says why it stays.
  const ownHost = ownedHere(placedElsewhere)
  const ownStep = ownHost ? ownStepOf(ownHost) : null
  const signIn = ownHost && ownStep?.where === 'accounts' ? {
    host: ownHost,
    label: labelOf(ownHost),
    words: ownStep.words,
    more: `${name} uses ${labelOf(ownHost)}'s own sign-in: nothing is copied there. If it moves back here, it uses this machine's own sign-in.`,
  } : null
  // Placed there and running there, or not: with the switch off, or picked elsewhere, nothing runs it on that machine.
  const heldThere = !!held && placesBackend && input.placedOn === held
  const hold = held ? {
    host: held,
    label: labelOf(held),
    words: stays
      ? `Its sign-in changed on ${labelOf(held)}, and ${name} stays there: ${localLabel} lacks ${needs}.`
      : heldThere ? `Its sign-in changed on ${labelOf(held)}, so ${name} stays there until you use this machine's own sign-in.`
        : switchedOff ? `Its sign-in changed on ${labelOf(held)}, and plugins on other machines are turned off: ${name} runs nowhere now.`
          : `Its sign-in changed on ${labelOf(held)}, so ${name} runs neither here nor on ${labelOf(held)} now.`,
    action: stays ? null : 'Use this machine\'s sign-in',
    actionTitle: stays ? '' : `Runs ${name} on ${localLabel} again with this machine's own sign-in, older than the one on ${labelOf(held)}. Nothing is copied; if it no longer works, ${name} asks you to sign in.`,
  } : null
  if (hold) { help = hold.words; tone = 'warning' }

  // The menu: Automatic, then every other machine, each with why it can or cannot be picked.
  // The hold refuses Automatic only where Automatic would bring it back here (plugin-jobs-routes.ts backendPlacement).
  const autoHeld = !!hold && placesBackend && !stays
  const autoNow = !chosen ? (works ? runsOn : null) : autoWhere
  const lack = lacksHere.length ? `${localLabel} lacks ${needs}` : `${localLabel} has not said it has ${needs}`
  // "In use" only while that machine runs it; else what Automatic waits for.
  const inUse = (key: string) => (key !== placedElsewhere || input.liveThere ? `In use: ${labelOf(key)}`
    : input.reportStands ? `Uses ${labelOf(key)} once it runs ${name}` : `Uses ${labelOf(key)} once it answers`)
  const autoDetail = autoHeld ? `Use this machine's sign-in first: its sign-in changed on ${hold!.label}`
    : switchedOff ? (fits(local) ? `Moves with Walnut, now ${localLabel}` : `Runs here on ${localLabel}, which lacks ${needs}`)
    : !chosen
      ? autoNow === RUNS_ON_LOCAL ? `In use: ${localLabel}, where Walnut runs`
        : autoNow ? `${inUse(autoNow)}, because ${lack}`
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
    if (switchedOff) detail = `${os ? `${os}: ` : ''}${picked ? 'Picked, but plugins on other machines are turned off' : `Turn on ${OTHER_MACHINES_SWITCH} first`}`
    else if (silent.length && silent.length === missing.length) detail = `Has not said yet whether it has ${listWords(silent)}`
    else if (missing.length) detail = `${os ? `${os}: ` : ''}needs ${listWords(missing)}`
    else if (codeGone(h.key)) detail = `${os ? `${os}: ` : ''}Its code is not on ${h.label}`
    else if (leaseGone(h.key)) detail = `${os ? `${os}: ` : ''}Update Walnut on ${h.label} first: this version cannot hand a plugin over safely`
    else if (gateRefuses(h.key)) detail = `${os ? `${os}: ` : ''}${sendGateMenuWords(gate!)}`
    else if (!accepted(h.key)) detail = `${os ? `${os}: ` : ''}${refusedWords(h.key)}`
    else {
      enabled = true
      // Nothing counts what an installed plugin sends: it stops on one machine before it starts on the other.
      const gap = placesBackend && input.strict ? `. Stops where it runs now, then starts on ${h.label}` : ''
      detail = picked
        ? `${h.key !== placedElsewhere || input.liveThere ? 'In use: ' : ''}${os ? `${os}. ` : ''}Stays here if Walnut moves`
        : `${os ? `${os}. ` : ''}Keeps ${name} here if Walnut moves${gap}${placesBackend ? placedMenuWords(plugin.id) : ''}`
    }
    options.push({ key: h.key, name: h.label, detail, enabled, picked, dot: enabled ? (h.connected ? 'on' : 'off') : null })
  }

  // Walnut's own machine has no row; for a plugin Automatic keeps on the machine that led before
  // (it lacks what the plugin needs), the menu says why, and how to keep it off there.
  // A shut gate says what to do first; it is the note when some machine is greyed for it.
  const gateGreys = !!gate && remote.some((h) => fits(h) && gateRefuses(h.key))
  const menuNote = gateGreys ? gateWords!.words : placesBackend && autoWhere && autoWhere !== RUNS_ON_LOCAL && !fits(local)
    ? `${LocalLabel} is not listed: it lacks ${needs}. To keep ${name} off ${labelOf(autoWhere)}, turn it off.`
    : null

  const runsNow = placedElsewhere && input.liveThere ? placedElsewhere
    : input.runsHereNow ? RUNS_ON_LOCAL
      : !placesBackend ? (works ? runsOn : null) : null
  const facts: RunsOnFacts = {
    picked: chosen ?? autoWhere ?? null,
    runsNow,
    readable: runsNow === RUNS_ON_LOCAL ? fits(local) : runsNow !== null,
    there: placedElsewhere ? (input.liveThere ? 'running' : input.reportStands ? 'starting' : 'away') : null,
  }

  // What the row opens on request. Never needed to act: the main line says what to do.
  function detailsOf(): string | null {
    const parts: string[] = []
    if (switchedOff && (chosen || !works || held)) parts.push(`Turn on ${OTHER_MACHINES_SWITCH} to run ${name} on another machine.`)
    // Only an answer ends the wait (or the machine's removal): what may be there, and the way out for a machine gone for good.
    const unaskedOn = input.strict ? [...(placedElsewhere && input.waitHeld === 'unasked' && !input.liveThere ? [labelOf(placedElsewhere)] : []), ...(input.handover?.unasked ?? [])] : []
    for (const there of new Set(unaskedOn)) parts.push(`Walnut on ${there} may be an older one, which starts ${name} again by itself when it comes back, so Walnut waits for its answer. ${goneWords(there)}`)
    if (fellBack) {
      const kind = kindOf(fellBack)
      if (kind === 'load' && fellBack.detail) parts.push(`${fellLabel} said: ${clause(fellBack.detail)}.`)
      if (kind === 'silent') parts.push(`Walnut waits ${LEASE_WORDS} for a machine that does not answer, then runs ${name} here. Try again once ${fellLabel} is back.`)
    }
    if (placesBackend && placedElsewhere && !fellBack) {
      const there = labelOf(placedElsewhere)
      if (input.placedOwn) parts.push(`${name} uses ${there}'s own sign-in: nothing is copied there. If it moves back here, it uses this machine's own sign-in.`)
      const limit = placedLimits(plugin.id, there)
      if (limit) parts.push(`${limit}.`)
      if (input.strict) parts.push(handoverWords(name, there, { own: !!input.placedOwn }))
    }
    return parts.length ? parts.join(' ') : null
  }

  const button = state === 'automatic' ? `${labelOf(runsOn)} (automatic)`
    : state === 'chosen' || state === 'misfit' ? labelOf(chosen!)
      : 'Choose a machine'
  // Nothing to pick and nothing to read in the menu (no machine still to say what it has): the button rests.
  const nothingToRead = !remote.some((h) => missingRequires(requires, h.tags).some((w) => notReported(h, w)))
  // With the switch off and nothing picked there is nothing to pick: every other machine waits for the switch.
  const disabled = (state === 'none' && pickable.length === 0 && nothingToRead && !hold) || (switchedOff && !chosen && !hold)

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
    ...(signIn ? { signIn } : {}),
    ...(retry ? { retry } : {}),
    ...(installLink ? { helpLink: installLink } : {}),
    details: detailsOf(),
    menuNote,
    facts,
    needs: needsLine,
  }
}
