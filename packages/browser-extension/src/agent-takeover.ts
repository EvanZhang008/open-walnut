/**
 * Take over (2026-11-08, the user: "I want it to be able to take over if needed"): from the task's
 * Browser view in Walnut the person takes an agent's tab for a while (to sign in, solve a check,
 * look around), uses it with their own mouse and keys in Chrome, and hands it back.
 *
 *   - Take over brings that tab's window to the front with the tab on screen. It is the one place
 *     an agent's window is ever focused, and only on the person's own click in Walnut (the route
 *     takes it from a person's request only, browser-view-v1.ts); never on an agent's command.
 *   - While the person has the tab, every agent command on it is refused (`person_driving`), so the
 *     agent never fights them; its other tabs go on. The tab's pill says who has it, with Hand back.
 *   - Hand back, from the Browser view or the pill (the person's trusted click), gives the tab to
 *     the agent again; Walnut hears it at once (POST /browser/handback) and an agent waiting for
 *     the person (request_sign_in) carries on.
 *   - A passkey request in an agent's tab is the person's too (pagePasskey): held, Walnut asks
 *     them, and it goes to the browser as they take the tab over, so its prompt shows then.
 */
import { ext, type Sender } from './ext'
import { popupsLive } from './agent-popups'
import { passkeysOff, releasePasskeys } from './agent-passkey'
import { HOLD_MS } from './agent-passkey-page'
import { more } from './agent-api'
import { call } from './walnut-api'
import { endLinger } from './cdp'
import { toPage } from './page-reach'
import { AgentError, agentTabs, agentWindowId, mark, opening, personsTab, where, type AgentTab, type WireCommand } from './agent-shared'
import { revealForPerson } from './agent-window'
import { personIn } from './person-in'

/** The person has the tab: since when (ms). */
export const drivingSince = (rec: AgentTab | undefined): number | undefined => (typeof rec?.driving === 'number' ? rec.driving : undefined)

/**
 * The person has the front tab of this window (they took it over): nothing else may be brought up
 * there, neither a picture of another tab nor an agent's screenshot, or it would pull their tab
 * away mid sign-in (review 2026-11-08).
 */
export async function frontDriven(windowId: number | undefined): Promise<boolean> {
  if (windowId === undefined) return false
  const [front] = await ext.tabs.query({ active: true, windowId }).catch(() => [])
  return front?.id !== undefined && drivingSince(await agentTabs.get(front.id)) !== undefined
}

/** Refused while the person has the tab. */
export function drivingRefusal(rec: AgentTab | undefined): AgentError | null {
  const since = drivingSince(rec)
  if (since === undefined) return null
  const at = new Date(since).toISOString().slice(11, 16)
  return new AgentError(
    `The person took this tab over (Take over in the task's Browser view, since ${at} UTC) and is using it now. `
    + 'Do not act in it until they hand it back: work in another tab, or wait (request_sign_in waits for them when you asked them to sign in).',
    'person_driving', { since: new Date(since).toISOString() })
}

const ownerOf = (c: WireCommand) => (typeof c.args.owner === 'string' ? c.args.owner : undefined)

/** `view_takeover {tab, owner}`: the person's click on Take over. */
export async function takeOver(c: WireCommand): Promise<Record<string, unknown>> {
  const tabId = typeof c.args.tab === 'number' ? c.args.tab : NaN
  const want = ownerOf(c)
  const since = Date.now()
  let held = false
  await agentTabs.update(tabId, (rec) => {
    if (want && rec.owner !== want) return rec
    held = true
    return { ...rec, driving: drivingSince(rec) ?? since }
  })
  if (!held) throw new AgentError('That tab is no agent\'s now (closed, or given back with Stop).', 'not_your_tab')
  // The person has the tab now: the agent's lingering debugger hold goes (cdp.ts linger).
  await endLinger(more.debugger, tabId).catch(() => undefined)
  // Their clicks open windows as the browser does (an agent's step asks the extension: agent-popups.ts).
  opening.delete(tabId)
  await popupsLive(tabId, 0)
  const tab = await ext.tabs.get(tabId).catch(() => null)
  if (!tab || tab.windowId === undefined) throw new AgentError('That tab was closed.', 'not_your_tab')
  const rec = await agentTabs.get(tabId)
  // Only the agent's own window is brought forward. A tab of the person's (handed over, or taken
  // in their window) is already where they work: their window is never switched or focused.
  if (!personsTab(rec) && tab.windowId === await agentWindowId()) {
    // The person's own click on Take over, never an agent's command: the window comes forward for them.
    await revealForPerson(ext, tab, 'takeover')
  }
  await mark(tabId, true, rec?.who, 'driving')
  // A passkey request the page made while the agent had the tab was held for this moment
  // (pagePasskey): the tab is in front of the person now, so the browser shows its prompt.
  await passkeysOff(tabId)
  releasePasskeys(tabId)
  return { ...(await where(tabId)), driving: true, since: new Date(drivingSince(rec) ?? since).toISOString() }
}

/** The tab is the front tab of the browser window the person is in: the browser shows a passkey prompt there. */
async function inFrontOfPerson(tabId: number): Promise<boolean> {
  const tab = await ext.tabs.get(tabId).catch(() => null)
  if (!tab?.active || tab.windowId === undefined) return false
  const win = await ext.windows.get(tab.windowId).catch(() => null)
  return win?.state !== 'minimized' && await personIn(tab.windowId)
}

/**
 * A page's passkey request, through its relay (agent-passkey-page.ts): `hold` when the person must
 * take the tab first. Not an agent's tab, the person has it, or it is in front of them already:
 * the browser's own, at once. Else Walnut is told (POST /browser/passkey: it asks the person in the
 * task's Browser view and with a notification), and only when it took the ask is the request held;
 * a Walnut that did not answer, or an older one, leaves the browser's own answer, as before.
 */
export async function pagePasskey(msg: { [k: string]: unknown; op?: unknown }, sender: Sender): Promise<{ ok: true; hold?: true; ms?: number }> {
  const go = { ok: true as const }
  const tabId = sender.tab?.id
  if (tabId === undefined) return go
  const rec = await agentTabs.get(tabId).catch(() => undefined)
  if (!rec || drivingSince(rec) !== undefined || await inFrontOfPerson(tabId)) return go
  // The site the person reads is the tab's own address, as the browser has it now: never a name
  // the page gave (it can fire the ask itself, from any frame), and never an address Walnut read
  // before the page moved on.
  let host = ''
  try { const u = new URL(String((await ext.tabs.get(tabId).catch(() => sender.tab))?.url ?? '')); if (u.protocol === 'https:' || u.protocol === 'http:') host = u.hostname } catch { /* no address: the ask names no site */ }
  // `owner`: a page that asks as it loads may be heard before Walnut read the answer of its tab's `open`.
  const told = await call<{ asked?: boolean }>('POST', '/browser/passkey', { tab: tabId, op: msg.op === 'create' ? 'create' : 'get', owner: rec.owner, ...(host ? { host } : {}) }, { noSession: true, quiet: true, timeoutMs: 5000 }).catch(() => undefined)
  if (told?.asked !== true) return go
  // Taken over while Walnut was told: theirs already.
  if (drivingSince(await agentTabs.get(tabId).catch(() => undefined)) !== undefined) return go
  return { ok: true, hold: true, ms: HOLD_MS }
}

/**
 * The person came to a tab or a window themselves (a click on the agent's window, on its tab): a
 * passkey request held in an agent's tab now in front of them goes to the browser, whose prompt
 * shows there. `windowId`: the window that got the focus, when no tab is named.
 */
export async function personCameTo(at: { tabId?: number; windowId?: number }): Promise<void> {
  let tabId = at.tabId
  if (tabId === undefined && at.windowId !== undefined && at.windowId >= 0) tabId = (await ext.tabs.query({ active: true, windowId: at.windowId }).catch(() => []))[0]?.id
  if (tabId === undefined || !(await agentTabs.get(tabId).catch(() => undefined)) || !(await inFrontOfPerson(tabId))) return
  releasePasskeys(tabId)
}

/** The tabs whose pages tell the person's input now. In this worker's memory: after it restarts, a frame loaded later is not told, and the top frame learns it from the tab's record. */
const inputWatch = new Set<number>()
/**
 * Whether the tab's pages tell the person's input now. The tab's record is read only for a tab
 * this worker remembers as watched (no other tab costs a read), and has the last word: a tab that
 * was handed back, let go or closed since is not watched.
 */
export async function inputWatched(tabId: number | undefined): Promise<boolean> {
  if (tabId === undefined || !inputWatch.has(tabId)) return false
  const rec = await agentTabs.get(tabId).catch(() => undefined)
  const on = drivingSince(rec) !== undefined && rec?.givenAt !== undefined
  if (!on) inputWatch.delete(tabId)
  return on
}

/** What the person reads in the tab as Walnut takes it back by itself. */
export const BACK_BY_ITSELF = 'Your passkey was given: this tab went back to the Walnut agent. Take over in Walnut to use it again.'

/**
 * A passkey Walnut keeps was given to a page of this tab (bg-passkey.ts, as its answer goes to the
 * page). In an agent's tab the person has, Walnut is told (POST /browser/passkey-given). Only when
 * it answers that it takes the tab back for this (`handsBack`: the experiment is on and the tab's
 * passkey ask is open) is the moment kept and the person's input in the tab's pages told from
 * then on (content.ts watchPersonInput): left alone, the tab goes back to the agent by itself
 * (`handBack` with `ifQuiet`). Any other tab, an older Walnut or the experiment off: nothing is
 * kept and nothing is listened to.
 */
export async function passkeyGiven(tabId: number, op: 'create' | 'get'): Promise<void> {
  const at = Date.now()
  let theirs = false
  await agentTabs.update(tabId, (rec) => {
    if (drivingSince(rec) === undefined) return rec
    theirs = true
    return { ...rec, givenAt: at }
  })
  if (!theirs) return
  const told = await call<{ handsBack?: boolean }>('POST', '/browser/passkey-given', { tab: tabId, op }, { noSession: true, quiet: true, timeoutMs: 5000 }).catch(() => undefined)
  if (told?.handsBack !== true) {
    await agentTabs.update(tabId, (rec) => { if (rec.givenAt !== at) return rec; const { givenAt: _g, ...rest } = rec; return rest })
    return
  }
  inputWatch.add(tabId)
  // Every frame of the tab tells their input from now.
  void Promise.resolve().then(() => ext.tabs.sendMessage(tabId, { type: 'agent-person-has' })).catch(() => undefined)
}

/**
 * The person's own key, click or scroll in a page of an agent's tab they have (content.ts tells it,
 * with when): after their passkey was given it means they are doing more there themselves, so the
 * tab is not taken back by itself. `at`: the page's time of that input, never one to come.
 * True while the tab is theirs.
 */
export async function personInput(tabId: number | undefined, at: unknown): Promise<boolean> {
  if (tabId === undefined) return false
  const now = Date.now()
  const when = typeof at === 'number' && at <= now && now - at < 60_000 ? at : now
  let theirs = false
  await agentTabs.update(tabId, (rec) => {
    if (drivingSince(rec) === undefined) return rec
    theirs = true
    return (rec.inputAt ?? 0) >= when ? rec : { ...rec, inputAt: when }
  })
  // False: the tab is not theirs now (handed back, let go), and the page stops telling.
  if (!theirs) inputWatch.delete(tabId)
  return theirs
}

/**
 * `view_handback {tab, owner}` from the Browser view, or the pill's Hand back: the agent may use
 * the tab again. True when the person had it.
 *
 * `ifQuiet` (`view_handback {if_quiet}`, Walnut's own act after a passkey was given): only when the
 * person did nothing in the tab since that passkey; 'used' when they did, or when no passkey is
 * known to have been given here, and the tab stays theirs.
 */
export async function handBack(tabId: number, want?: string, ifQuiet = false): Promise<boolean | 'used'> {
  let had = false
  let used = false
  await agentTabs.update(tabId, (rec) => {
    if ((want && rec.owner !== want) || drivingSince(rec) === undefined) return rec
    if (ifQuiet && (rec.givenAt === undefined || (rec.inputAt ?? 0) > rec.givenAt)) { used = true; return rec }
    had = true
    const { driving: _d, givenAt: _g, inputAt: _i, ...rest } = rec
    // Back with the agent: in use from now, so the idle pass (agent-idle.ts) never takes it at once.
    return { ...rest, usedAt: Date.now() }
  })
  if (used) return 'used'
  if (had) inputWatch.delete(tabId)
  const rec = await agentTabs.get(tabId)
  if (rec) await mark(tabId, true, rec.who)
  // Taken back by Walnut, not by their Done: the tab says why its pill changed.
  if (had && ifQuiet) void toPage(tabId, { type: 'toast', text: BACK_BY_ITSELF, ms: 8000 }, 4000).catch(() => undefined)
  return had
}
