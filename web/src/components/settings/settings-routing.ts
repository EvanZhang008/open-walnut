/**
 * Pane routing for /settings (pure; re-exported from SettingsNav).
 *
 * A pane is one visible nav entry plus every navHidden section folded under it
 * (NAV_OWNER). The URL hash names either a pane or a folded section (open its
 * owner, then scroll to it). A plugin panel key (`<plugin>:<panel>`) is no pane:
 * it forwards to the plugin's page in Apps (legacyPluginTarget). Anything else
 * opens General and is logged, never an error screen.
 */
import { log } from '@/utils/log'
import { CORE_SETTINGS_CONTRIBUTIONS, type CoreSettingsContribution } from './core-settings-registry'
import type { FilterEntry } from './settings-filter'
import { WAY_PANES, wayPaneForRow } from './settings-way-panes'
import { ENGINE_SIGN_IN_ROW_PREFIX, HINT_ROW_PREFIX, HOST_ROW_PREFIX, legacyPluginTarget } from './settings-legacy-links'

export { WAY_PANES, wayPaneForRow } from './settings-way-panes'
export { legacyPluginTarget } from './settings-legacy-links'

/**
 * Where a Settings hash goes when it is no Settings place but an old link to a plugin
 * (`#plugin-store`, `#<plugin>:<panel>`), else null. A hash Walnut's own panes answer
 * (a host row whose alias holds a `:`, say) always stays in Settings.
 */
export function settingsHashMovedTo(hash: string): string | null {
  if (resolvePane(hash, { silent: true }).known) return null
  return legacyPluginTarget(hash)
}

export const DEFAULT_PANE_ID = 'general'

/** Section id -> the visible entry it renders under (itself when visible). */
export const NAV_OWNER: Readonly<Record<string, string>> = (() => {
  const owner: Record<string, string> = {}
  let lastVisible = ''
  for (const entry of CORE_SETTINGS_CONTRIBUTIONS) {
    if (!entry.navHidden) lastVisible = entry.id
    owner[entry.id] = lastVisible
  }
  return owner
})()

/** Sub-page id -> the entry it sits under (core-settings-registry `parent`). */
export const PANE_PARENT: Readonly<Record<string, string>> = Object.fromEntries(
  CORE_SETTINGS_CONTRIBUTIONS.flatMap((entry) => (entry.parent ? [[entry.id, entry.parent] as const] : [])),
)

/** Tab pane id -> the entry whose tab bar it sits under (core-settings-registry `tabOf`). */
export const TAB_OF: Readonly<Record<string, string>> = Object.fromEntries(
  CORE_SETTINGS_CONTRIBUTIONS.flatMap((entry) => (entry.tabOf ? [[entry.id, entry.tabOf] as const] : [])),
)

/** The entry a tab sits under, or null when the pane is not a tab. */
export function tabParent(paneId: string): string | null {
  return TAB_OF[paneId] ?? null
}

/** The entry a sub-page sits under, or null for a top-level pane. */
export function parentPane(paneId: string): string | null {
  return PANE_PARENT[paneId] ?? null
}

/**
 * Whether a nav row shows: a sub-page's row only while its parent or one of its
 * siblings is the open pane, a tab's row only while Find a setting is filtering
 * (a hit must show).
 */
export function navRowShown(rowKey: string, activePane: string, filtering: boolean): boolean {
  // A tab is reached from its entry's tab bar; only a Find a setting hit lists it.
  if (TAB_OF[rowKey]) return filtering
  const parent = PANE_PARENT[rowKey]
  if (!parent || filtering) return true
  return activePane === parent || PANE_PARENT[activePane] === parent
}

/** Visible core panes in registry order. */
export const CORE_PANE_IDS: readonly string[] = CORE_SETTINGS_CONTRIBUTIONS
  .filter((entry) => !entry.navHidden)
  .map((entry) => entry.id)

/** Every section a core pane mounts: the lead first, then its folded sections. */
export function sectionsForPane(paneId: string): CoreSettingsContribution[] {
  return CORE_SETTINGS_CONTRIBUTIONS.filter((entry) => NAV_OWNER[entry.id] === paneId)
}

export function isCorePane(paneId: string): boolean {
  return CORE_PANE_IDS.includes(paneId)
}

export interface ResolvedPane {
  paneId: string
  /** Element to scroll to after the pane mounts; null means "top of the pane". */
  targetId: string | null
  /** False when the hash named nothing known (the General fallback). */
  known: boolean
  /** The target is ONE ROW (a deep link from elsewhere in the app), not a section:
   *  the page lands it a third down and flashes it so the eye finds the control. */
  row?: boolean
}

/**
 * Hashes that name one ROW rather than a pane or section: `#<key>` opens the
 * owning pane and highlights that control. For links from the place a setting
 * takes effect (the session strip pointing at its panel count), where "open
 * General" alone would leave the person hunting.
 */
export const ROW_TARGETS: Readonly<Record<string, { paneId: string; elementId: string }>> = {
  'session-panels': { paneId: 'general', elementId: 'settings-session-panels' },
  // The Reply language setting, reached from its hint's "What it sends" in Message hints.
  'session-reply-language': { paneId: 'sessions', elementId: 'settings-reply-language' },
  // Walnut Health's error log, reached from the bell's Errors view (HealthErrorsLink).
  'walnut-health-errors': { paneId: 'walnut-health', elementId: 'walnut-health-errors' },
  // The switch of Threads as a whole, reached from "Threads are off" (ThreadsOffNote, a session's Threads row).
  'experimental-threads': { paneId: 'experimental', elementId: 'experimental-threads' },
}

/**
 * Panes that were removed, mapped to the pane that now holds what is left of
 * them, so an old link or bookmark still lands somewhere that makes sense.
 * Engines (2026-10-27): its one Walnut setting, the default engine, is in
 * Sessions; each engine's own settings are in the session's popover.
 */
export const RETIRED_PANES: Readonly<Record<string, string>> = {
  engines: 'sessions',
  // Removed the same day with nothing left to show: General, without the unknown-hash warning.
  integrations: 'general',
  heartbeat: 'general',
}

function decodeHash(hash: string): string {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** A hashchange on the window: the hash it brought, and the router location Settings showed when it came. */
export interface NativeHash {
  hash: string
  over: object
}

/**
 * The hash Settings shows: the router's, as the page renders, so the pane changes in the very commit
 * that moves the router. A copy kept in state and set from an effect lags it by one more render, and
 * for that moment the address names one pane while another is on screen: a tab pressed then had its
 * pane swapped under the press, and the pane came back new, with the press forgotten (2026-12-14,
 * browser-access-tunnel.spec.ts: Tunnel pressed, All devices open). A native `#x` link or code
 * setting window.location.hash fires hashchange: that hash shows at once, until the router moves.
 * Guard: tests/web/phones-cloud-landing-press.test.ts.
 */
export function settingsHashShown(routed: { hash: string }, native: NativeHash | null): string {
  // The router's location object, not its key: entries the browser made (a native link, the first
  // load) all carry the key 'default', and every router move hands over a new object.
  return native && native.over === routed ? native.hash : routed.hash
}

/**
 * `hash` -> which pane shows and what to scroll to. `silent` skips the
 * unknown-hash warning.
 */
export function resolvePane(hash: string, opts: { silent?: boolean } = {}): ResolvedPane {
  const id = decodeHash(hash)
  if (!id) return { paneId: DEFAULT_PANE_ID, targetId: null, known: true }
  const owner = NAV_OWNER[id]
  if (owner) return { paneId: owner, targetId: owner === id ? null : id, known: true }
  const retired = RETIRED_PANES[id]
  if (retired) return { paneId: retired, targetId: null, known: true }
  const row = ROW_TARGETS[id]
  if (row) return { paneId: row.paneId, targetId: row.elementId, known: true, row: true }
  const way = /^devices-way-(?:panel-)?(cloud|tailscale|browser|wifi)$/.exec(id)?.[1] as keyof typeof WAY_PANES | undefined
  if (way) return { paneId: WAY_PANES[way], targetId: null, known: true }
  const wayPane = wayPaneForRow(id)
  if (wayPane) return { paneId: wayPane, targetId: id, known: true, row: true }
  // One host's row inside Remote Hosts (`#rh-host-<alias>`, host-settings-nav.ts):
  // open the pane that section renders under and scroll to that row.
  if (id.startsWith(HOST_ROW_PREFIX)) {
    return { paneId: NAV_OWNER['remote-hosts'] ?? 'remote-hosts', targetId: id, known: true }
  }
  if (id.startsWith(HINT_ROW_PREFIX) && id.length > HINT_ROW_PREFIX.length) {
    return { paneId: NAV_OWNER.sessions ?? 'sessions', targetId: id, known: true, row: true }
  }
  // An engine's sign-in, one host's row or the whole group (the chat's "Open Settings to sign in").
  if (id.startsWith(ENGINE_SIGN_IN_ROW_PREFIX) && id.length > ENGINE_SIGN_IN_ROW_PREFIX.length) {
    return { paneId: NAV_OWNER.sessions ?? 'sessions', targetId: id, known: true, row: true }
  }
  if (!opts.silent) log.warn('settings', 'unknown settings hash', { hash })
  return { paneId: DEFAULT_PANE_ID, targetId: null, known: false }
}

/** The plugin id half of a plugin panel key (`<pluginId>:<panelId>`). */
export function pluginIdOfKey(key: string): string | null {
  const i = key.indexOf(':')
  return i > 0 ? key.slice(0, i) : null
}


/**
 * Find-a-setting metadata for one core pane: the lead's label, title,
 * description and keywords plus every folded section's, counted under the
 * owner (a folded label or title ranks at keyword level unless the query starts it).
 */
export function corePaneFilterEntry(paneId: string): FilterEntry {
  const [lead, ...folded] = sectionsForPane(paneId)
  const names = [lead.title].filter((n) => n && n !== lead.label)
  const foldedNames = folded.flatMap((s) => [s.label, s.title]).filter((n) => n && n !== lead.label && !names.includes(n))
  return {
    key: paneId,
    kind: 'pane',
    label: lead.label,
    names,
    foldedNames: [...new Set(foldedNames)],
    // Read when matched: a pane's sentence may name the server's machine by its platform.
    get descriptions() { return [lead.description, ...folded.map((s) => s.description)] },
    keywords: [...lead.keywords, ...folded.flatMap((s) => s.keywords)],
    rows: [...(lead.rows ?? []), ...folded.flatMap((s) => s.rows ?? [])],
  }
}
