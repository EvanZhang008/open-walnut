/**
 * The agent's state outlives an extension reload (2026-11-10, seen in the user's Chrome: after a
 * self-update the agent window was no longer known, so the next open made a second one with the
 * old one left open; the agent's own tab there read as the person's, the sign-in hint asked the
 * person to hand it over, and nothing ever tidied it). Chrome clears storage.session on a reload
 * and keeps every window, tab and group with the same ids, so the keys session-keys.ts marks
 * `kept` are mirrored into storage.local (KEPT) and put back after a reload, before anything reads
 * them: the first poll then reports the same holdings, with the same grants, as before the reload,
 * and the hub sees no change.
 *
 *   - Put back only on proof of a reload: self-update.ts stamps the mirror right before it reloads
 *     (keepForReload), or Chrome says the extension was updated (runtime.onInstalled, `update`) and
 *     no browser start follows within EVENT_WAIT_MS. A browser start (runtime.onStartup) gives every
 *     window, tab and group a new id, and session restore may hand out the very same small ids
 *     again, so a kept id is never trusted then: the mirror is dropped (agent-groups-person.ts finds
 *     its own groups again by their titles), and what a stamp already put back goes again.
 *   - On disk only what is needed to check an id: a tab's window and its page's origin, never an
 *     address (a holding's address list stays in storage.session and comes back as the tab's now).
 *   - Each id only while it still names the same thing: the window still there; a tab still there,
 *     in the window it was in, and for a holding on the same site (a tab the person handed over
 *     with Act in tab: on the very site they handed over). Anything else is dropped, as before.
 *   - A holding of the person's tab (Act in tab, `take`) is a permission they gave for that tab: it
 *     comes back only while that same tab is in the same window on the same site. A reload is not
 *     the person taking the tab back; a different page in it, or a browser start, is a new start.
 *   - Safari gives every window and tab a new id when the extension is updated (its Mac app was
 *     replaced), and closes the extension's own page in the agent window (2026-12-22, read in the
 *     user's Safari: each update left the old agent window open with the agents' pages in it,
 *     known to nobody, and the next open made another). No kept id names anything then, so the
 *     old agent window is looked for by what it held: the one normal window whose tabs are web
 *     pages on the same sites in the same order as the mirror's (`relocated`), and the mirror
 *     holds those only while every page in the agent window is one agents made or hold. It is the agent
 *     window again and its tabs are tabs made for agents, which the tidy closes once nothing
 *     holds them. Holdings are not put back there: a tab's place in a row is no proof of whose
 *     page it is. No such window, or more than one: nothing is put back, as before.
 *     The same sites in a row are no proof either (a window of the person's with one tab on the
 *     site an agent was on two seconds before the update, while the agent window had moved on:
 *     its page would have been closed as a leftover). So each mirror puts a new mark into every
 *     page it writes down, where only the extension's own scripts can read it (their isolated
 *     world, which Safari keeps through an update), and the window found must hold that mark in
 *     every page: a page that never was the agents', or was loaded since, has none. And only on
 *     a mirror written in the last RELOCATE_FRESH_MS (it is written again every SEEN_MS there):
 *     an extension that was off for a while did not see which windows were closed and opened,
 *     and a window of the person's with the same sites in it is never taken for the agents'.
 *     A change of the agent window's tabs (one made, closed, moved, on another address, loaded)
 *     writes the mirror again at once there, and a page that stops being the agents' (taken,
 *     handed over, given back with Stop, driven, dragged out, a tab of the person's beside it)
 *     loses its mark the moment the change is seen (`unmarkLeft`), before that write. The
 *     mirror's writes run one after the other, and one that a later write has passed (it hung,
 *     or a page left the agents' while it ran) marks no page and writes nothing, so the mirror
 *     on disk never names a page by what was true before. An old agent window that was not
 *     found (two alike, a page loaded since) stays the person's to close.
 *   - Nothing here focuses a window or changes a tab: it reads ids and writes storage.
 */
import { ext, isSafari } from './ext'
import { within } from './within'
import { AGENT_PAGE } from './agent-window-own'
import { siteKey } from '../../../src/core/vault/url-match'
import { KEPT_KEYS, type KeptKey } from './session-keys'

export const KEPT = 'agentKept'
/** The mark in storage.session that it was not cleared (a wake of the background, not a reload). */
export const ALIVE = 'agentAlive'
/** A stamp from self-update.ts counts this long (the reload follows it at once). */
export const RELOAD_FRESH_MS = 60_000
/** With no stamp, how long a cleared start waits for Chrome to say why (onInstalled or onStartup). */
export const EVENT_WAIT_MS = 2000
/** A change is mirrored this soon after it (one write for a burst), and a steady stream of changes at least this often. */
export const MIRROR_MS = 250
export const MIRROR_MAX_MS = 2000
/** Where an update gives new ids: the mirror is written again this often, and found again by its pages only this fresh. */
export const SEEN_MS = 60_000
export const RELOCATE_FRESH_MS = 5 * 60_000
/** A page takes or tells its mark in this long, or it counts as having none. */
export const MARK_MS = 1000
/** One write of the mirror holds the next at most this long (a browser call that never answers). */
export const WRITE_MS = 5000

type T = { id?: number; windowId?: number; url?: string; pendingUrl?: string; index?: number }
type Area = { get(k: string | string[]): Promise<Record<string, unknown>>; set(o: Record<string, unknown>): Promise<void>; remove?(k: string | string[]): Promise<void> }
/** The calls it needs, loosely typed (tests pass a fake). */
export interface KeepApi {
  storage: { session: Area; local: Area; onChanged?: { addListener(f: (c: Record<string, unknown>, area: string) => void): void } }
  tabs: {
    get(id: number): Promise<T>
    query?(q: { windowId?: number }): Promise<T[]>
    onAttached?: { addListener(f: (tabId: number) => void): void }
    onCreated?: { addListener(f: (tab: T) => void): void }
    onRemoved?: { addListener(f: (tabId: number, info: { windowId?: number }) => void): void }
    onMoved?: { addListener(f: (tabId: number, info: { windowId?: number }) => void): void }
    onUpdated?: { addListener(f: (tabId: number, change: { url?: string; status?: string }, tab: T) => void): void }
  }
  scripting?: { executeScript(o: { target: { tabId: number; frameIds: number[] }; func: (m: string) => string; args: [string] }): Promise<{ result?: unknown }[]> }
  windows: { get(id: number): Promise<{ id?: number; type?: string }>; getAll?(o: { populate: boolean }): Promise<{ id?: number; type?: string; tabs?: T[] }[]> }
  tabGroups?: { get(id: number): Promise<{ id: number; windowId: number }> }
  runtime: {
    getURL(p: string): string
    onInstalled?: { addListener(f: (d: { reason?: string }) => void): void }
    onStartup?: { addListener(f: () => void): void }
  }
}

/**
 * The mirror: the kept keys as they were, and where each tab they name was then. Only origins of
 * pages go to disk (storage.local): a holding's address list stays in storage.session, and comes
 * back as the tab's address now.
 */
export interface Kept {
  at: number
  reloading?: number
  values: Partial<Record<KeptKey, unknown>>
  tabs: Record<string, { windowId?: number; origin?: string }>
  /** The agent window's web pages, in the order of its tabs: their sites only, the mark each page holds (`relocated`), and their tabs (`rememberMarked`). */
  window?: { origins: string[]; mark?: string; tabs?: number[] }
}

type Map_ = Record<string, unknown>
const asMap = (v: unknown): Map_ => (v && typeof v === 'object' && !Array.isArray(v) ? v as Map_ : {})
const originOf = (u: unknown) => { try { return new URL(String(u ?? '')).origin } catch { return '' } }
const urlOf = (t: T) => t.url || t.pendingUrl || ''

/** Every tab id the kept keys name. */
function tabIdsOf(values: Kept['values']): number[] {
  const ids = new Set<number>()
  for (const k of ['agentTabs', 'agentMade', 'agentTampered'] as const) for (const id of Object.keys(asMap(values[k]))) ids.add(Number(id))
  if (typeof values.agentPage === 'number') ids.add(values.agentPage)
  return [...ids].filter(Number.isInteger)
}

async function snapshot(api: KeepApi, current: () => boolean = () => true): Promise<Kept> {
  const values = await api.storage.session.get([...KEPT_KEYS]) as Kept['values']
  const tabs: Kept['tabs'] = {}
  for (const id of tabIdsOf(values)) {
    const t = await api.tabs.get(id).catch(() => null)
    if (t) tabs[String(id)] = { windowId: t.windowId, origin: originOf(urlOf(t)) }
  }
  // Addresses (a sign-in code, a reset link in a query) never go to disk.
  const holdings: Map_ = {}
  for (const [k, rec] of Object.entries(asMap(values.agentTabs))) { const { history: _h, ...rest } = asMap(rec); holdings[k] = rest }
  // Only where an update gives new ids (`relocated`): no other browser reads it.
  // (A write whose turn has passed read an older window: it tells nobody.)
  if (current()) state.window = typeof values.agentWindow === 'number' ? values.agentWindow : undefined
  const window = state.renumbers ? await agentWindowPages(api, values, current) : undefined
  return { at: Date.now(), values: { ...values, ...(values.agentTabs ? { agentTabs: holdings } : {}) }, tabs, ...(window ? { window } : {}) }
}

const isWeb = (u: string) => /^https?:\/\//i.test(u)
const inOrder = (tabs: T[]) => [...tabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))

/**
 * The page's mark (module header), after writing `set` when given: '' for none, or a page no
 * script runs in. In the extension's own world of the page, which the page cannot read.
 */
async function pageMark(api: KeepApi, tabId: number, set = ''): Promise<string> {
  if (!api.scripting) return ''
  const r = await within(Promise.resolve().then(() => api.scripting!.executeScript({
    target: { tabId, frameIds: [0] },
    func: (m: string) => { const g = globalThis as { __walnutAgentsPage?: string }; if (m) g.__walnutAgentsPage = m; return g.__walnutAgentsPage ?? '' },
    args: [set],
  })).catch(() => undefined), MARK_MS, undefined)
  const v = r?.[0]?.result
  return typeof v === 'string' ? v : ''
}

/**
 * The sites of the agent window's pages, in the order of its tabs, with the mark this mirror put
 * into each, and only while every tab there (the extension's own page aside) is a web page agents
 * made or hold. One tab that is the person's (given back with Stop, dragged in, handed over, taken,
 * or one of the agents' the person is driving now) or a blank one, or a page that did not take the
 * mark, and nothing is written: that window is then never found again by its pages, so no page of
 * the person's becomes an agents' leftover that the tidy closes.
 */
async function agentWindowPages(api: KeepApi, values: Kept['values'], current: () => boolean): Promise<Kept['window']> {
  const found = await agentsPages(api, values)
  // A write whose turn has passed (`writeMirror`) read the agents' tabs as they were: it marks nothing.
  if (!current()) return undefined
  if (!found) { state.marked = new Set(); return undefined }
  // A new mark each time: a page that left the agents' since (the person took it) keeps an old one.
  const mark = crypto.randomUUID()
  const took = await Promise.all(found.ids.map((id) => pageMark(api, id, mark)))
  if (!current()) return undefined
  const all = took.every((m) => m === mark)
  state.marked = new Set(all ? found.ids : [])
  return all ? { origins: found.origins, mark, tabs: found.ids } : undefined
}

/**
 * A page that holds the mark of the mirror on disk and is no longer one of the agent window's own
 * (the person took it, was handed it, got it back with Stop, drives it, or put a tab of theirs
 * beside it) loses the mark now, not at the next write a moment later; a write under way is past.
 */
async function unmarkLeft(api: KeepApi): Promise<void> {
  // (The change may be what woke the background: which pages hold the mark is read first, `rememberMarked`.)
  await state.ready
  if (!state.marked.size) return
  const found = await agentsPages(api, await api.storage.session.get([...KEPT_KEYS]) as Kept['values'])
  const still = new Set(found?.ids ?? [])
  const left = [...state.marked].filter((id) => !still.has(id))
  if (!left.length) return
  state.turn++
  for (const id of left) { state.marked.delete(id); void pageMark(api, id, crypto.randomUUID()) }
  // The mirror on disk names a mark those pages no longer hold: the next write says what is there now.
  mirrorSoon(api)
}

/**
 * Something that may change whose the agent window's pages are was seen (a kept key, a tab of that
 * window). Where pages are marked, a write under way read them before the change: its turn is past
 * now, before anything else runs, so it marks and writes nothing; the write asked for here does.
 */
function changed(api: KeepApi): void {
  if (state.renumbers) {
    state.turn++
    void unmarkLeft(api).catch(() => undefined)
  }
  mirrorSoon(api)
}

/** The agent window's pages, when every tab there is the agents' (above): their sites in the order of the tabs, and their tabs. */
async function agentsPages(api: KeepApi, values: Kept['values']): Promise<{ origins: string[]; ids: number[] } | undefined> {
  const windowId = values.agentWindow
  if (typeof windowId !== 'number') return undefined
  const tabs = await Promise.resolve().then(() => api.tabs.query?.({ windowId })).catch(() => undefined)
  if (!tabs) return undefined
  // (As agent-shared.ts `nearPerson` tells them: a tab the person handed over, one an agent took, one
  // opened from such a tab, and one the person is driving now are the person's.)
  const agents = new Set(Object.keys(asMap(values.agentMade)).map(Number))
  for (const [k, rec] of Object.entries(asMap(values.agentTabs))) { const r = asMap(rec); if (r.handed || r.taken || r.fromPerson || typeof r.driving === 'number') agents.delete(Number(k)); else agents.add(Number(k)) }
  const own = api.runtime.getURL('')
  const origins: string[] = []
  const ids: number[] = []
  for (const t of inOrder(tabs.filter((x) => x.windowId === windowId))) {
    const u = urlOf(t)
    if (own && u.startsWith(own)) continue
    if (!isWeb(u) || t.id === undefined || !agents.has(t.id)) return undefined
    origins.push(originOf(u))
    ids.push(t.id)
  }
  return origins.length ? { origins, ids } : undefined
}

/**
 * The mirror after an update that gave everything a new id (module header): the old agent window
 * found by what it held, with its tabs as tabs made for agents, or the mirror as it was (which
 * then names nothing, so nothing comes back). Only where nothing the mirror names is left: a
 * window or tab still there under its id is a reload that kept the ids, the usual way.
 */
export async function relocated(api: KeepApi, kept: Kept): Promise<Kept> {
  const old = kept.values.agentWindow
  const want = kept.window?.origins
  const mark = kept.window?.mark
  if (typeof old !== 'number' || !want?.length || !mark || !api.windows.getAll) return kept
  // The extension watched the windows until now: only then is the mirror's window still the agents'.
  const age = Date.now() - kept.at
  if (!(age >= 0 && age < RELOCATE_FRESH_MS)) return kept
  if (await api.windows.get(old).catch(() => null)) return kept
  for (const id of tabIdsOf(kept.values)) if (await api.tabs.get(id).catch(() => null)) return kept
  const own = api.runtime.getURL('')
  const wins = await api.windows.getAll({ populate: true }).catch(() => [])
  const same = wins.filter((w) => {
    if (w.id === undefined || (w.type !== undefined && w.type !== 'normal')) return false
    // Every tab a web page (the extension's own page aside), on the same sites in the same order.
    const pages = inOrder(w.tabs ?? []).map(urlOf).filter((u) => !(own && u.startsWith(own)))
    return pages.length === want.length && pages.every((u, i) => isWeb(u) && originOf(u) === want[i])
  })
  if (same.length !== 1) return kept
  const w = same[0]
  const pages = (w.tabs ?? []).filter((t) => isWeb(urlOf(t)))
  // Every page there holds the mirror's mark: the pages the agents had, and not loaded again since.
  if (pages.some((t) => t.id === undefined) || !(await Promise.all(pages.map((t) => pageMark(api, t.id!)))).every((m) => m === mark)) return kept
  const made: Map_ = {}
  const tabs: Kept['tabs'] = {}
  for (const t of pages) {
    if (t.id === undefined) continue
    made[String(t.id)] = Date.now()
    tabs[String(t.id)] = { windowId: w.id, origin: originOf(urlOf(t)) }
  }
  const values: Kept['values'] = { agentWindow: w.id, agentMade: made }
  // (Not agentDownloads: its ids are the run before's.)
  for (const key of ['agentFilled', 'debuggerCancelledAt'] as const) if (kept.values[key] !== undefined) values[key] = kept.values[key]
  return { at: kept.at, values, tabs }
}

/**
 * The kept keys as they may come back now: each id checked against what Chrome has (module
 * header). Pure of writes, so a test can read the rules alone.
 */
export async function validKept(api: KeepApi, kept: Kept): Promise<Partial<Record<KeptKey, unknown>>> {
  const v = kept.values
  const out: Partial<Record<KeptKey, unknown>> = {}
  /** The tab, still there and in the window it was in. */
  const tabNow = async (id: number): Promise<T | null> => {
    const f = kept.tabs[String(id)]
    const t = f ? await api.tabs.get(id).catch(() => null) : null
    return t && t.windowId === f!.windowId ? t : null
  }
  let win: number | undefined
  if (typeof v.agentWindow === 'number') {
    const w = await api.windows.get(v.agentWindow).catch(() => null)
    if (w && (w.type === undefined || w.type === 'normal')) win = out.agentWindow = v.agentWindow
  }
  if (win !== undefined && typeof v.agentPage === 'number') {
    const t = await tabNow(v.agentPage)
    if (t && t.windowId === win && urlOf(t).startsWith(api.runtime.getURL(AGENT_PAGE))) out.agentPage = v.agentPage
  }
  const holdings: Map_ = {}
  for (const [k, rec] of Object.entries(asMap(v.agentTabs))) {
    const r = asMap(rec) as { owner?: unknown; handed?: unknown }
    const t = typeof r.owner === 'string' ? await tabNow(Number(k)) : null
    if (!t) continue
    const now = urlOf(t)
    if (!originOf(now) || originOf(now) !== kept.tabs[k]?.origin) continue
    // The person's Act in tab allowed one site, in this tab alone: only while it is still on it.
    if (typeof r.handed === 'string' && siteKey(now)?.domain !== r.handed) continue
    holdings[k] = { ...r, history: [now] }
  }
  if (Object.keys(holdings).length) out.agentTabs = holdings
  for (const key of ['agentMade', 'agentTampered'] as const) {
    const m: Map_ = {}
    for (const [k, x] of Object.entries(asMap(v[key]))) if (await tabNow(Number(k))) m[k] = x
    if (Object.keys(m).length) out[key] = m
  }
  const groupIn = async (gid: unknown, windowId: number | undefined) => {
    if (typeof gid !== 'number' || windowId === undefined || !api.tabGroups) return false
    return (await api.tabGroups.get(gid).catch(() => null))?.windowId === windowId
  }
  const groups: Map_ = {}
  for (const [owner, gid] of Object.entries(asMap(v.agentGroups))) if (await groupIn(gid, win)) groups[owner] = gid
  if (Object.keys(groups).length) out.agentGroups = groups
  const person: Map_ = {}
  // owner\0windowId → the group of that window (agent-groups-person.ts groupKey).
  for (const [key, gid] of Object.entries(asMap(v.agentPersonGroups))) if (await groupIn(gid, Number(key.slice(key.lastIndexOf('\u0000') + 1)))) person[key] = gid
  if (Object.keys(person).length) out.agentPersonGroups = person
  // No window, tab or group ids in these: as they were.
  for (const key of ['agentFilled', 'agentDownloads', 'debuggerCancelledAt'] as const) if (v[key] !== undefined) out[key] = v[key]
  return out
}

/** Put the valid kept keys back, never over what storage.session has now (a newer write wins): what was written. */
async function restore(api: KeepApi, kept: Kept): Promise<Record<string, unknown>> {
  const back = await validKept(api, kept)
  const now = await api.storage.session.get(Object.keys(back)) as Record<string, unknown>
  const write: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(back)) {
    const cur = now[k]
    if (cur === undefined) write[k] = x
    else if (asMap(cur) === cur && asMap(x) === x) write[k] = { ...(x as Map_), ...(cur as Map_) }
  }
  if (Object.keys(write).length) await api.storage.session.set(write)
  return write
}

const state = {
  ready: Promise.resolve() as Promise<void>,
  mirroring: false,
  timer: undefined as ReturnType<typeof setTimeout> | undefined,
  every: undefined as ReturnType<typeof setInterval> | undefined,
  installed: false,
  started: false,
  /** This browser gives everything a new id at an update (Safari): `relocated` runs first. */
  renumbers: false,
  /** The agent window as the last mirror had it (a change of its tabs writes the mirror again). */
  window: undefined as number | undefined,
  /** The mirror's writes, one after the other: each puts its own mark into the pages (`agentWindowPages`). */
  writing: Promise.resolve() as Promise<void>,
  /** The write whose turn it is: one given up on (WRITE_MS), or begun before a page left the agents', is past. */
  turn: 0,
  /** The tabs whose pages hold the mark of the mirror on disk. */
  marked: new Set<number>(),
  /** What a restore wrote, while a browser start may still say those ids were the run before's. */
  restored: undefined as Record<string, unknown> | undefined,
  firstChangeAt: 0,
  wake: undefined as ((trust: boolean) => void) | undefined,
  startedAt: 0,
}

/** Resolves once the kept state is back (or known to be gone): every reader of the agent's state awaits it. */
export const keptReady = (): Promise<void> => state.ready

/**
 * One write of the mirror, after the one before it (or WRITE_MS after that one began, when it never
 * ends). A write that a later one has passed read the agents' tabs as they were then: when it
 * wakes it marks no page and writes nothing, so the mirror on disk is always the latest write's.
 */
function writeMirror(api: KeepApi, extra: Partial<Kept> = {}): Promise<void> {
  const write = state.writing.then(async () => {
    const turn = ++state.turn
    const kept = await snapshot(api, () => turn === state.turn)
    if (turn === state.turn) await api.storage.local.set({ [KEPT]: { ...kept, ...extra } })
  })
  // (Its time runs from when it begins, not from when it was asked for behind another.)
  state.writing = state.writing.then(() => within(write.catch(() => undefined), WRITE_MS, undefined)).then(() => undefined)
  return write
}

function mirrorSoon(api: KeepApi): void {
  if (!state.mirroring) return
  const now = Date.now()
  if (!state.timer) state.firstChangeAt = now
  clearTimeout(state.timer)
  const wait = Math.max(0, Math.min(MIRROR_MS, state.firstChangeAt + MIRROR_MAX_MS - now))
  state.timer = setTimeout(() => { state.timer = undefined; void writeMirror(api).catch(() => undefined) }, wait)
}

/**
 * Why storage.session was cleared, when no stamp says. Chrome's `update` alone is not enough: a
 * browser start may bring it too (a folder updated while the browser was closed), with onStartup
 * in either order, so the whole EVENT_WAIT_MS from the start is waited, and an onStartup in it wins.
 */
function waitForWhy(): Promise<boolean> {
  if (state.started) return Promise.resolve(false)
  return new Promise((resolve) => {
    const t = setTimeout(() => { state.wake = undefined; resolve(state.installed && !state.started) }, Math.max(0, state.startedAt + EVENT_WAIT_MS - Date.now()))
    state.wake = () => { clearTimeout(t); state.wake = undefined; resolve(false) }
  })
}

/**
 * A wake of the background (Safari unloads it 30 s after its last event) forgot which pages hold
 * the mark of the mirror on disk: read from that mirror, so a page the person takes before the next
 * write loses its mark too, however long changes keep that write from ending.
 */
async function rememberMarked(api: KeepApi): Promise<void> {
  const kept = (await api.storage.local.get(KEPT))[KEPT] as Kept | undefined
  if (typeof kept?.values?.agentWindow === 'number') state.window = kept.values.agentWindow
  state.marked = new Set(kept?.window?.tabs ?? [])
}

async function decide(api: KeepApi): Promise<void> {
  if ((await api.storage.session.get(ALIVE))[ALIVE] !== undefined) {
    if (state.renumbers) await rememberMarked(api)
    return
  }
  await api.storage.session.set({ [ALIVE]: Date.now() })
  const kept = (await api.storage.local.get(KEPT))[KEPT] as Kept | undefined
  if (!kept?.values) return
  // Read once: a stamp counts for this start only (the mirror is written again once ready).
  await api.storage.local.remove?.(KEPT)
  const stamped = typeof kept.reloading === 'number' && Date.now() - kept.reloading < RELOAD_FRESH_MS && Date.now() >= kept.reloading
  const trust = stamped || await waitForWhy()
  if (!trust || state.started) return
  state.restored = {}
  state.restored = await restore(api, state.renumbers ? await relocated(api, kept) : kept)
  if (state.started) await dropRestored(api)
}

/**
 * A browser start after all (a crash right after a stamp): the ids put back were the run before's.
 * Only a key still as the restore wrote it goes; one written since is the new run's.
 */
async function dropRestored(api: KeepApi): Promise<void> {
  const back = state.restored
  state.restored = undefined
  if (!back) return
  const now = await api.storage.session.get(Object.keys(back)).catch(() => ({} as Record<string, unknown>))
  const same = Object.keys(back).filter((k) => JSON.stringify(now[k]) === JSON.stringify(back[k]))
  if (same.length) await api.storage.session.remove?.(same).catch(() => undefined)
}

/**
 * At the background's start, before anything reads the agent's state (initAgent). The listeners
 * are added at once, so the event that woke the background reaches them.
 */
export function startKeep(api: KeepApi = ext as unknown as KeepApi, renumbers = isSafari): Promise<void> {
  state.startedAt = Date.now()
  state.renumbers = renumbers
  api.runtime.onInstalled?.addListener((d) => { if (d?.reason === 'update') state.installed = true })
  api.runtime.onStartup?.addListener(() => {
    state.started = true
    state.wake?.(false)
    if (state.restored) void dropRestored(api)
  })
  api.storage.onChanged?.addListener((changes, area) => {
    if (area === 'session' && KEPT_KEYS.some((k) => k in changes)) changed(api)
  })
  // A tab the person dragged to another window: where it is now. A page that holds the mark of the
  // mirror on disk loses it at once, and a write under way is past (it would put the mark back).
  api.tabs.onAttached?.addListener((tabId) => {
    if (state.marked.delete(tabId)) void pageMark(api, tabId, crypto.randomUUID())
    changed(api)
  })
  if (renumbers) {
    // The agent window's pages changed with no kept key changing (the person closed a page there
    // and opened one of their own, a page went to another site, tabs were put in another order):
    // the mirror's sites are the ones there now, not the ones of a minute ago.
    const inAgentWindow = (windowId: number | undefined) => {
      if (windowId === undefined) return
      if (windowId === state.window) changed(api)
      // (The event that woke the background comes before the mirror's window is read.)
      else if (!state.mirroring) void state.ready.then(() => { if (windowId === state.window) changed(api) })
    }
    api.tabs.onCreated?.addListener((tab) => inAgentWindow(tab?.windowId))
    api.tabs.onRemoved?.addListener((_id, info) => inAgentWindow(info?.windowId))
    api.tabs.onMoved?.addListener((_id, info) => inAgentWindow(info?.windowId))
    // (A page that finished loading: the mark put into the page before it went with that page.)
    api.tabs.onUpdated?.addListener((_id, change, tab) => { if (change?.url !== undefined || change?.status === 'complete') inAgentWindow(tab?.windowId) })
  }
  state.ready = decide(api).catch(() => undefined).then(() => {
    state.mirroring = true
    mirrorSoon(api)
    // Its time says the extension ran until then (`relocated`), and its window's pages are the ones there now.
    clearInterval(state.every)
    if (renumbers) state.every = setInterval(() => mirrorSoon(api), SEEN_MS)
  })
  return state.ready
}

/** Right before self-update.ts reloads the extension: the mirror as it is now, stamped. */
export async function keepForReload(api: KeepApi = ext as unknown as KeepApi): Promise<void> {
  await state.ready
  clearTimeout(state.timer)
  // (Its own time limit: the reload that follows must not wait on a browser call that never answers.)
  await within(writeMirror(api, { reloading: Date.now() }), 2 * WRITE_MS, undefined)
}

export function _resetKeepForTesting(): void {
  clearTimeout(state.timer)
  clearInterval(state.every)
  Object.assign(state, { ready: Promise.resolve(), mirroring: false, timer: undefined, every: undefined, writing: Promise.resolve(), turn: 0, marked: new Set<number>(), installed: false, started: false, renumbers: false, window: undefined, restored: undefined, firstChangeAt: 0, wake: undefined, startedAt: 0 })
}
