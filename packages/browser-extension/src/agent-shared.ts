/**
 * What the agent modules share (agent.ts runs the commands; agent-page.ts, agent-shot.ts,
 * agent-downloads.ts and agent-trusted.ts do their parts): the agent tabs and who holds each,
 * the checks every page goes through, and reaching a frame's script.
 */
import { groupAgentTab, groupChainSettled, noteGroupUse, noteTaskStep, type GroupApi } from './agent-groups'
import { groupPersonTab, restorePersonTab } from './agent-groups-person'
import { ext, isSafari, type Tab } from './ext'
import { siteKey } from '../../../src/core/vault/url-match'
import { tabStore } from './tab-store'
import { noteWait } from './step-time'
import { keptReady } from './agent-keep'
import { walnutAddress } from './walnut-address'
import { injectContent, pageCheck, reachPage, toPage, type ReachError } from './page-reach'
import { windowOf } from './agent-window'
import { ownAgentWindow, type OwnApi } from './agent-window-own'
import { more } from './agent-api'
import { endLinger } from './cdp'
import { popupsLive } from './agent-popups'
import { passkeysOff } from './agent-passkey'

/** `allow.record`: Walnut keeps a picture of this step for the Browser replay; post it with this token (agent-replay.ts). */
/** `ms`: the time Walnut still waits for the step's answer as it hands it over (step-time.ts); an older Walnut sends none. */
export interface WireCommand { id: string; action: string; args: Record<string, unknown>; allow: { any: boolean; sites: string[]; walnut?: string[]; record?: string }; ms?: number }

export class AgentError extends Error {
  constructor(message: string, readonly code: string, readonly extra: Record<string, unknown> = {}) { super(message) }
}

/**
 * The agent tabs and who opened each (a task's owner key) and its name for the frame. `handed`:
 * the person handed this tab over from the side panel, and its site (allowed in this tab alone).
 * `taken`: the person's own tab an agent took (`take`). `popup`: a tab an agent tab opened;
 * `fromPerson`: opened from one of the person's tabs (its page can reach theirs through `opener`).
 * `viaHanded`: opened from a tab the person handed over (agent-tab-kind.ts), which agents may use as that tab.
 */
export interface AgentTab {
  owner: string; who?: string; history?: string[]; handed?: string; taken?: boolean; popup?: boolean; fromPerson?: boolean; viaHanded?: boolean; grant?: string
  /** The person took the tab over from the Browser view (agent-takeover.ts): since when; agents wait. */
  driving?: number
  /** While the person has it: when a passkey Walnut keeps was given to its page (agent-takeover.ts passkeyGiven). */
  givenAt?: number
  /** While the person has it: their last key, click or scroll in its pages (agent-takeover.ts personInput). */
  inputAt?: number
  /** The holding (its grant) whose hand-over put this tab into its task's group of the person's window: once per holding. */
  grouped?: string
  /** When an agent last made or stepped in this holding (noteUsed): an idle one outside the agent window is let go (agent-idle.ts). */
  usedAt?: number
  /** A popup's opener tab (agent-opened.ts): a window the popup opens is the agent's while a step runs anywhere up its chain. */
  from?: number
}
const rawAgentTabs = tabStore<AgentTab>('agentTabs', keptReady)
/** One holding of a tab, named: every new hold of it gets its own, so work started for one holding can tell when it ended. */
export const newGrant = (): string => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
/**
 * `grant` names the holding (review 2026-11-07): a set is always a new holding (a fresh grant
 * unless the caller made one for it); `update` keeps the holding; `setIf` / `deleteIf` act only
 * on the holding they name, so a pending open, a late Stop or a frame never acts on the next one.
 */
export const agentTabs = {
  ...rawAgentTabs,
  set: (tabId: number, v: AgentTab) => rawAgentTabs.set(tabId, { ...v, grant: v.grant ?? newGrant(), usedAt: Date.now() }),
  /** A new holding made only if `ok` accepts what is there: in use from now, as `set`. */
  setIf: (tabId: number, ok: (cur: AgentTab | undefined) => boolean, v: AgentTab) => rawAgentTabs.setIf(tabId, ok, { ...v, usedAt: Date.now() }),
  /** Every release ends a holding by deleting it: the tab is let go as it is (letGo). */
  delete: async (tabId: number) => { await rawAgentTabs.delete(tabId); await letGo(tabId) },
  deleteIf: async (tabId: number, ok: (cur: AgentTab) => boolean) => {
    const done = await rawAgentTabs.deleteIf(tabId, ok)
    if (done) await letGo(tabId)
    return done
  },
}

/**
 * The agent no longer holds the tab (Stop on the page or in the Browser view, the side panel's
 * release and Stop all, Done (the task's tidy-up), close, agents turned off, the tab closed): the
 * agent's cursor leaves every frame of it (page-cursor.ts), and a tab of the person's window leaves
 * its task's group for where it was (agent-groups-person.ts). The cursor's message is not waited
 * for: a page that does not answer never holds a release up.
 */
async function letGo(tabId: number): Promise<void> {
  void Promise.resolve().then(() => ext.tabs.sendMessage(tabId, { type: 'agent-cursor', off: true })).catch(() => undefined)
  // The agent is done with the tab: its steps' lingering debugger hold goes now (cdp.ts linger).
  void endLinger(more.debugger, tabId).catch(() => undefined)
  await restorePersonTab(ext as unknown as GroupApi, tabId).catch(() => undefined)
  // Its page's new windows are the browser's own again (agent-popups.ts `live`): else a later click
  // of the person's there would ask the extension, refused, and open nothing (review 2026-11-20).
  opening.delete(tabId)
  await popupsLive(tabId, 0)
  // And its passkey requests (agent-passkey.ts): the person's own, in a tab that is theirs again.
  await passkeysOff(tabId)
}

/**
 * Agents switched off this many times: work that started before a switch-off does not hand a tab
 * to an agent after it.
 */
let offCount = 0
export const agentsOffCount = () => offCount
export const noteAgentsOff = () => { offCount++ }

/** The person's own tab (handed or taken): given back on close, never closed, never moved. */
export const personsTab = (rec: AgentTab | undefined) => !!(rec?.handed || rec?.taken)
/** The person's tab, or one it opened: never the page's own JavaScript (evaluate) there. */
export const nearPerson = (rec: AgentTab | undefined) => personsTab(rec) || !!rec?.fromPerson

/** The agent window, where an agent's own tabs open. */
export async function agentWindowId(): Promise<number | undefined> {
  await keptReady()
  // Never a window the person works in (agent-window-own.ts gives such a window up).
  return ownAgentWindow(ext as unknown as OwnApi)
}

/** An agent's own tab of the agent window (not the person's, not one near them, no other window): its record and tab. */
export async function agentsOwnHere(tabId: number): Promise<{ rec: AgentTab; tab: Tab } | undefined> {
  const rec = await agentTabs.get(tabId).catch(() => undefined)
  if (!rec || nearPerson(rec)) return undefined
  const tab = await ext.tabs.get(tabId).catch(() => null)
  return tab && tab.windowId !== undefined && tab.windowId === await agentWindowId() ? { rec, tab } : undefined
}

/**
 * The sites (origins) an owner signed in on with fill_login: no page JavaScript (evaluate) runs
 * there for that owner, since it could read the password Walnut just put in. Memory only, as
 * the agent tabs are (kept across an extension reload, agent-keep.ts).
 */
const filled = tabStore<string[]>('agentFilled', keptReady)
const ownerKey = (owner: string) => [...owner].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
export const originOf = (u: string | undefined) => { try { return new URL(u ?? '').origin } catch { return '' } }
export async function noteFilled(owner: string, url: string): Promise<void> {
  const o = originOf(url)
  if (!o) return
  const k = ownerKey(owner)
  const had = (await filled.get(k)) ?? []
  if (!had.includes(o)) await filled.set(k, [...had, o].slice(-50))
}
/** Every site an owner signed in on with fill_login (origins). */
export async function filledOrigins(owner: string): Promise<string[]> {
  return (await filled.get(ownerKey(owner))) ?? []
}
export async function filledHere(owner: string, url: string): Promise<boolean> {
  return ((await filled.get(ownerKey(owner))) ?? []).includes(originOf(url))
}

/**
 * Tabs whose document an agent's own script (evaluate) or real input (the debugger) touched: the
 * document's id then (content.ts DOC_ID). fill_login refuses such a page until it loads again
 * (a navigation or a reload is a new document, so a new id), since a script left in it could
 * read the password Walnut puts in. Memory only, as the agent tabs are.
 */
const tamperedTabs = tabStore<{ owner: string; doc: string; at: number }>('agentTampered', keptReady)
/** Marked when the page did not say which document it is: holds until the tab loads again. */
const UNKNOWN_DOC = '*'
export async function noteTampered(tabId: number, owner: string, askPage = true): Promise<void> {
  const page = askPage ? await pageCheck(tabId, 3000) : null
  await tamperedTabs.set(tabId, { owner, doc: page?.doc ?? UNKNOWN_DOC, at: Date.now() })
}
/** The document now loaded in the tab is the one an agent touched (any owner's: what its script left stays in the page). */
export async function tamperedNow(tabId: number, doc: string | undefined): Promise<boolean> {
  const t = await tamperedTabs.get(tabId)
  if (!t) return false
  if (t.doc !== UNKNOWN_DOC && doc && t.doc !== doc) { await tamperedTabs.delete(tabId); return false }
  return true
}
/** A load of the tab ends a mark made with no document id (one with an id ends by the id). */
export async function tabLoading(tabId: number): Promise<void> {
  const t = await tamperedTabs.get(tabId)
  if (t?.doc === UNKNOWN_DOC) await tamperedTabs.delete(tabId)
}
export const forgetTampered = (tabId: number) => tamperedTabs.delete(tabId)

/** Until when each tab counts as acted in (a new tab or a download then is the agent's). */
export const acting = new Map<number, number>()
/**
 * Until when a window a page opens with no opener named is weighed as this agent tab's (any step,
 * evaluate included: agent.ts beforeStep). Kept apart from `acting`, which also names whose a
 * download is (download-owner.ts): a read step never makes a download the agent's.
 */
export const opening = new Map<number, number>()
/** The grant of the last step in each tab: what a window its page opens may load (agent-opened.ts pageOpen). */
export const stepAllow = new Map<number, WireCommand['allow']>()
export const ACTING_MS = 15_000
/** An agent's step runs in the tab, or just ran (`acting` or `opening`): only then is a tab it opens the agent's. */
export const stepLive = (tabId: number, now = Date.now()): boolean => Math.max(acting.get(tabId) ?? 0, opening.get(tabId) ?? 0) >= now

/** When each tab's use was last written to its holding: at most once a minute, a step being many calls. */
const usedNoted = new Map<number, number>()
/** When a step last used the tab, as this background knows it (its write to the holding may still be on its way). */
export const usedNow = (tabId: number): number => usedNoted.get(tabId) ?? 0
/** An agent's step in the tab: its holding is in use (agent-idle.ts lets an idle one go). */
export function noteUsed(tabId: number, now = Date.now()): void {
  if (now - (usedNoted.get(tabId) ?? 0) < 60_000) return
  usedNoted.set(tabId, now)
  if (usedNoted.size > 200) for (const [id, at] of usedNoted) if (now - at > 60_000) usedNoted.delete(id)
  void agentTabs.update(tabId, (rec) => ({ ...rec, usedAt: now })).catch(() => undefined)
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const walnutCheck = { isWalnutPage: async (_url: string): Promise<boolean> => false }

export function allowed(allow: WireCommand['allow'], url: string): boolean {
  const site = siteKey(url)?.domain
  if (!site) return false
  return allow.any || allow.sites.includes(site)
}

/** What a tab may use: the allowed sites, and the site of a tab the person handed over. */
export function allowFor(allow: WireCommand['allow'], rec: AgentTab | undefined): WireCommand['allow'] {
  return rec?.handed && !allow.sites.includes(rec.handed) ? { ...allow, sites: [...allow.sites, rec.handed] } : allow
}

export const WALNUT_PAGE = 'Agents never use Walnut\'s own pages in the browser.'

/** The page may be an agent's: a web page, not Walnut, on an allowed site. */
export async function checkPage(allow: WireCommand['allow'], url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) throw new AgentError('Agents use web pages only (http or https).', 'not_a_web_page')
  if (await walnutCheck.isWalnutPage(url) || walnutAddress(allow.walnut, url)) throw new AgentError(WALNUT_PAGE, 'walnut_page')
  if (!allowed(allow, url)) throw new AgentError('That site is not allowed for agents yet.', 'site_not_allowed', { url, site: siteKey(url)?.domain })
}

/** Resolves when the tab has finished loading (or after `ms`). */
export function loaded(tabId: number, ms = 30_000): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    // The step running in the tab says what it waits on if it runs out of time (step-time.ts).
    const unwait = noteWait(tabId, 'page_load')
    const finish = () => { if (done) return; done = true; unwait(); ext.tabs.onUpdated.removeListener(on); clearTimeout(t); resolve() }
    const on = (id: number, change: { status?: string }) => { if (id === tabId && change.status === 'complete') finish() }
    const t = setTimeout(finish, ms)
    ext.tabs.onUpdated.addListener(on)
    void ext.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') setTimeout(() => void ext.tabs.get(tabId).then((t2) => { if (t2.status === 'complete') finish() }).catch(finish), 150) }).catch(finish)
  })
}

/** A page action may start a navigation: wait a moment for one, and for it to load. */
export function settled(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    let loading = false
    const on = (id: number, change: { status?: string }) => { if (id === tabId && change.status === 'loading') loading = true }
    ext.tabs.onUpdated.addListener(on)
    setTimeout(() => {
      ext.tabs.onUpdated.removeListener(on)
      if (loading) void loaded(tabId, 15_000).then(resolve)
      else resolve()
    }, 700)
  })
}

/**
 * The frame and pill on an agent's tab (content.ts): `driving` while the person took it over. A tab
 * an agent opened in the agent window goes into its task's tab group as it is marked (agent-groups.ts).
 * A tab the person handed over (Act in tab: `handed`) goes into that task's group of their window
 * once per holding, at its first mark (agent-groups-person.ts), until it is let go (letGo): a later
 * mark (Take over, Hand back) never puts it back after the person dragged it out, and a tab the
 * agent took or opened from a handed one is never grouped there (review 2026-11-09).
 */
export async function mark(tabId: number, on: boolean, who?: string, mode?: 'driving'): Promise<void> {
  const rec = on ? await agentTabs.get(tabId) : undefined
  const driving = mode === 'driving' || typeof rec?.driving === 'number'
  await toPage(tabId, { type: 'agent-mark', on, ...(who ? { who } : {}), ...(driving ? { mode: 'driving' } : {}) }, 4000)
  // Grouped, then folded once the agent is quiet (a new group opens unfolded: review 2026-11-08).
  if (rec && !personsTab(rec)) trackGrouping(groupHeldTab(tabId, rec))
  // Every new holding starts the task's step clock (a hand-over too), so the sweep never ends a
  // group a stale clock calls quiet before the agent's first step (agent-group-sweep.ts).
  else if (rec) noteTaskStep(ext as unknown as GroupApi, rec.owner)
  // A hand-over, outside the agent window (groupPersonTab leaves that one alone): the task's group
  // of the person's window, once for this holding (recorded with its grant before it is grouped).
  if (rec?.handed && rec.grant && rec.grouped !== rec.grant && await firstGrouping(tabId, rec.grant)) {
    trackGrouping(groupPersonTab(ext as unknown as GroupApi, tabId, rec.owner, rec.who, async () => (await agentTabs.get(tabId))?.grant === rec.grant))
  }
}

/** The groupings a mark started and did not wait for (a mark returns before its tab is grouped). */
const groupings = new Set<Promise<unknown>>()
function trackGrouping(p: Promise<unknown>): void {
  groupings.add(p)
  const done = () => { groupings.delete(p) }
  void p.then(done, done)
}
/** Resolves once every grouping started by a mark is done, so a test waits on the work, not a clock. */
export async function groupingsSettled(): Promise<void> {
  while (groupings.size) await Promise.allSettled([...groupings])
  await groupChainSettled()
}

/**
 * An agent's tab of the agent window, into its task's group: at its mark, and once more after the
 * sweep ended its group while the task was quiet (agent-group-sweep.ts regroupQuietTab).
 */
export async function groupHeldTab(tabId: number, held?: AgentTab): Promise<void> {
  const rec = held ?? await agentTabs.get(tabId)
  if (!rec || personsTab(rec)) return
  await groupAgentTab(ext as unknown as GroupApi, tabId, rec.owner, rec.who, await agentWindowId(), async () => (await agentTabs.get(tabId))?.grant === rec.grant)
  noteGroupUse(ext as unknown as GroupApi, rec.owner)
  noteTaskStep(ext as unknown as GroupApi, rec.owner)
}

/** Records that this holding's tab is grouped now: true for the one mark that recorded it (a second at once finds it done). */
async function firstGrouping(tabId: number, grant: string): Promise<boolean> {
  let first = false
  await agentTabs.update(tabId, (cur) => {
    if (cur.grant !== grant || cur.grouped === grant) return cur
    first = true
    return { ...cur, grouped: grant }
  })
  return first
}

const UNREACHED: Record<ReachError, string> = {
  gone: 'That tab was closed: open <url> starts a new one (tabs lists yours).',
  not_web: 'Agents use web pages only (http or https).',
  no_script: 'Walnut could not reach this page (the browser keeps the extension out of it, or it stopped answering): reload the tab and try again.',
}

/**
 * A page that is the agents' alone: in the agent window (which holds no tab of the person's:
 * agent-window-own.ts); held, and not one the person handed over, an agent took, or opened from
 * such a tab; or held by nobody and made by agents (a leftover: one the person took back with
 * Stop is no longer in that list). Only such a page is loaded again when no message reaches it
 * (page-reach.ts).
 */
async function agentsPage(tabId: number): Promise<boolean> {
  const rec = await agentTabs.get(tabId).catch(() => undefined)
  if (rec && nearPerson(rec)) return false
  const tab = await ext.tabs.get(tabId).catch(() => null)
  if (!tab || tab.windowId === undefined || tab.windowId !== await agentWindowId().catch(() => undefined)) return false
  if (rec) return true
  const made = ((await ext.storage.session.get('agentMade').catch(() => ({} as Record<string, unknown>))).agentMade ?? {}) as Record<string, unknown>
  return made[String(tabId)] !== undefined
}

/** The page's script answers, put in first when the tab had none (page-reach.ts). */
export async function reached(tabId: number, wake = true): Promise<{ walnut: boolean; href: string; doc?: string; hidden?: boolean }> {
  // Only where an update cuts pages off (Safari): nowhere else was a new load seen to mend anything.
  const r = await reachPage(tabId, wake, wake && isSafari ? { reload: () => agentsPage(tabId) } : {})
  if (!r.ok) throw new AgentError(UNREACHED[r.why], r.why === 'gone' ? 'not_your_tab' : 'page_not_ready')
  return r
}

export async function ownTab(args: Record<string, unknown>): Promise<{ tabId: number; tab: Tab; rec: AgentTab }> {
  const tabId = typeof args.tab === 'number' ? args.tab : NaN
  const rec = await agentTabs.get(tabId)
  if (!rec) throw new AgentError('That tab is not one an agent opened (or the person took it back with Stop): tabs lists yours, open <url> starts a new one.', 'not_your_tab')
  const tab = await ext.tabs.get(tabId).catch(() => null)
  if (!tab) { await agentTabs.delete(tabId); throw new AgentError('That tab was closed: open <url> starts a new one (tabs lists yours).', 'not_your_tab') }
  return { tabId, tab, rec }
}

/** A tab as every answer names it: its id, address and title, and which window it is in (Walnut's agent window or the person's). */
export const where = async (tabId: number) => {
  const t = await ext.tabs.get(tabId).catch(() => ({} as Tab))
  return { tab: tabId, url: t.url, title: t.title, ...(await windowOf(ext, t.windowId)) }
}

/** Page ops that only look before a step acts (where to click, the drag's ends, a capture): no answer means nothing ran. */
const BEFORE_STEP = new Set(['locate', 'drag_points', 'find', 'has_text', 'capture', 'annotate', 'watch_mark'])

type PageReply = { ok: boolean; result?: Record<string, unknown>; error?: { message: string; code: string; extra?: Record<string, unknown> } }

/**
 * One op in one frame of the tab (0 the top). A frame whose script is missing (it loaded before
 * the extension) gets it and is asked once more.
 */
export async function frameOp(tabId: number, frameId: number, op: string, args: Record<string, unknown>, allow: WireCommand['allow'], ms = 20_000): Promise<Record<string, unknown>> {
  const msg = { type: 'agent', op, args: { ...args, frame: frameId ? `f${frameId}` : undefined }, allow }
  let r = await toPage<PageReply>(tabId, msg, ms, frameId)
  if (!r && frameId && await injectContent(tabId)) { await sleep(200); r = await toPage<PageReply>(tabId, msg, ms, frameId) }
  // `unanswered`: the step (or a read after it) was sent and no answer came, so it may have run
  // (agent-change.ts lostAnswer); a look before the step that went unanswered did nothing.
  if (!r) throw new AgentError('The page did not answer in time (it may be busy or frozen): try again.', 'page_not_ready', BEFORE_STEP.has(op) ? {} : { unanswered: true })
  if (!r.ok) throw new AgentError(r.error?.message ?? 'The page could not do that.', r.error?.code ?? 'page_error', r.error?.extra ?? {})
  return r.result ?? {}
}
