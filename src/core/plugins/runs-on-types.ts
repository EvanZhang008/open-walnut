/**
 * What a plugin's "Runs on" row is made of (runs-on-view.ts writes it, the web console draws it). A
 * leaf: it imports one type, so the web type check reads no file of the server's rules for it
 * (tests/web/web-type-graph.test.ts).
 */
import type { PlacedNow } from './backend-placement-types.js'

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
