/**
 * Walnut agents in this browser (the server side is core/browser-control/hub.ts). Off until
 * the person turns it on in the popup. Then the background asks Walnut for work (a long poll
 * with its device token), runs each command, and posts the result.
 *
 * What an agent can reach: tabs it opened, in one Walnut agent window of their own, and the tabs
 * those open; a tab of the person's only when they handed it over (the side panel) or the agent
 * took it with `take` (never the one they are on); only on sites the person allowed (each command
 * carries the list, checked here against the tab's and each frame's real address), never Walnut's
 * own pages or the browser's. Each agent tab wears a frame and a Stop button; Stop gives the tab
 * back. `tabs {all}` lists the person's tabs by title and address only, never what is in them.
 * Page actions are in agent-page.ts, screenshots in agent-shot.ts, downloads in
 * agent-downloads.ts, and real input (off by default) in agent-trusted.ts (drags in agent-drag.ts,
 * dialogs in agent-dialog.ts).
 */
import { browserName, ext, isChrome, isSafari, type Sender } from './ext'
import { more } from './agent-api'
import { ApiError, call, connection } from './walnut-api'
import { buildOf } from './self-update'
import { siteKey } from '../../../src/core/vault/url-match'
import { pageCheck, reachPage } from './page-reach'
import { personIn } from './person-in'
import {
  ACTING_MS, AgentError, WALNUT_PAGE, agentTabs, agentWindowId, agentsOffCount, agentsOwnHere, opening, stepAllow, allowFor, checkPage, forgetTampered, loaded, mark, newGrant, noteAgentsOff, noteFilled, noteUsed, ownTab, personsTab, reached, sleep, tabLoading, tamperedNow, walnutCheck, where,
  type AgentTab, type WireCommand,
} from './agent-shared'
import { PAGE_OPS, pageOp } from './agent-page'
import { watchOpened } from './agent-opened'
import { CHANGE_ACTS, withChange } from './agent-change'
import { screenshot } from './agent-shot'
import { downloadsAction, watchDownloads } from './agent-downloads'
import { DEBUGGER_OPS, TRUSTED_OPS, defaultTrustedAct, trustedAct, trustedByDefault, trustedReady } from './agent-trusted'
import { fileAccessOn } from './agent-upload'
import { QUIET_WHYS, wakeForStep } from './agent-awake'
import { AGENTS_TAB, PATCH_MS, popupsAsTabs } from './agent-popups'
import { watchPasskeys } from './agent-passkey'
import { fillFrames } from './bg-fill'
import { inHandedReach } from './agent-tab-kind'
import { noteScreenShare, openInAgentWindow, resizeAgentWindow, windowOf } from './agent-window'
import { bringUpForCommand, noteWorked, viewFrame, viewWatch, watchedOwner, type PushAnswer } from './agent-view'
import { drivingRefusal, handBack, takeOver } from './agent-takeover'
import { reveal } from './agent-reveal'
import { openGrant, watchGrantClose } from './grant-open'
import { NET_OPS, netAct, startRecording, stopRecording } from './agent-net'
import { watchMedia } from './agent-media'
import { noteGroupUse, noteTaskStep, setGroupBusy, type GroupApi } from './agent-groups'
import { agentsLeftover, forgetAgentMade, noteAgentMade, tidyLeftovers } from './agent-tidy'
import { releaseIdle } from './agent-idle'
import { regroupQuietTab, sweepTaskGroups } from './agent-group-sweep'
import { restoreLeftPersonTabs } from './agent-groups-person'
import { openHolder } from './pill-walnut'
import { keptReady, startKeep } from './agent-keep'
import { endBeat, startBeat, watchBeat } from './agent-alive'
import { allSites } from './site-access'
import { refuseWhileDialog } from './agent-dialog'
import { backAct, closeAct, navigateAct } from './agent-leave'
import { closeTab } from './tab-close'
import { inTurn, STALE_MS, TURN_MS } from './tab-turn'
import { bindClock, clockOf, endClock, enter, inTime, startClock, timePart, trackClock, type StepClock } from './step-time'
import { within } from './within'
import { replayStep } from './agent-replay'

export { setTrustedInput, trustedInputState } from './trusted-switch'

const HISTORY_MAX = 30

export async function agentOn(): Promise<boolean> {
  return (await ext.storage.local.get('agentControl')).agentControl === true
}


/** Tabs the person handed over: agents act in those even with the browser-wide switch off. */
async function handedTabs(): Promise<number[]> {
  const out: number[] = []
  for (const id of await agentTabs.keys()) if (inHandedReach(await agentTabs.get(id))) out.push(id)
  return out
}

/** Walnut asks for work: the switch is on, or the person let an ask act in one of their tabs. */
async function agentReach(): Promise<boolean> {
  return await agentOn() || (await handedTabs()).length > 0
}

const TAB_ONLY = 'The person let Walnut act only in the tab they handed over from the side panel; agents are off elsewhere in this browser '
  + '(the extension popup, Settings, "Let Walnut agents use this browser" turns them on).'

/**
 * With the switch off, a command may only act in a handed tab (or list this owner's tabs): no
 * new tab, no taking another, no list of the person's tabs.
 */
async function tabOnlyCheck(c: WireCommand): Promise<void> {
  if (await agentOn()) return
  const a = c.args
  if (c.action === 'tabs' && a.all !== true) return
  if (c.action === 'downloads') return
  const rec = typeof a.tab === 'number' ? await agentTabs.get(a.tab) : undefined
  if (c.action !== 'open' && c.action !== 'take' && c.action !== 'tabs' && inHandedReach(rec)) return
  const tabs = await handedTabs()
  if (!tabs.length) throw new AgentError('The person turned agents off in this browser.', 'browser_off')
  throw new AgentError(TAB_ONLY, 'agents_tab_only', { tabs })
}

export async function isAgentTab(tabId: number | undefined): Promise<AgentTab | undefined> {
  return tabId === undefined ? undefined : agentTabs.get(tabId)
}

const ownerArg = (a: Record<string, unknown>): string => {
  if (typeof a.owner !== 'string' || !a.owner) throw new AgentError('No owner for the tab.', 'bad_request')
  return a.owner
}

/** Every tab of the browser's normal and popup windows, the person's too: where it is and who acts in it, never what is in it. */
async function allTabs(): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = []
  // Popup windows too: a page's window.open makes one.
  const found = [...await more.tabs.query({ windowType: 'normal' }).catch(() => []), ...await more.tabs.query({ windowType: 'popup' }).catch(() => [])]
  // One read of the holdings for every tab (a person with 200 tabs: one read, not 200).
  const held = await agentTabs.snapshot()
  for (const t of found) {
    // A private window's tabs are never listed, nor taken.
    if (t.id === undefined || t.incognito) continue
    const rec = held.get(t.id)
    out.push({ id: t.id, title: t.title, url: t.url, active: t.active === true, windowId: t.windowId, ...(rec ? { owner: rec.owner } : {}) })
  }
  return out.slice(0, 500)
}

/**
 * `take {tab}`: one of the person's tabs becomes the agent's, with the frame and Stop, as a tab
 * they handed over does. Never the tab they are on now, Walnut's or the browser's own pages.
 * A page agents made and left in the agent window is held again as the agents' own.
 */
async function take(c: WireCommand): Promise<Record<string, unknown>> {
  const a = c.args
  const owner = ownerArg(a)
  const tabId = typeof a.tab === 'number' ? a.tab : NaN
  const tab = await more.tabs.get(tabId).catch(() => null)
  const win = tab?.windowId !== undefined ? await more.windows.get(tab.windowId).catch(() => null) : null
  if (!tab || tab.incognito || !win || (win.type !== 'normal' && win.type !== 'popup')) throw new AgentError('No such tab (tabs with all lists them).', 'no_such_tab')
  const had = await agentTabs.get(tabId)
  if (had?.owner === owner) return { ...(await where(tabId)), taken: true }
  if (had) throw new AgentError('Another Walnut task is acting in that tab.', 'not_your_tab')
  if (!/^https?:\/\//i.test(tab.url ?? '')) throw new AgentError('That is a browser page: agents use web pages only (http or https).', 'not_a_web_page')
  const personHere = async () => {
    let here: boolean
    if (isSafari) {
      // Safari names one window as the one used last whoever is in it (person-in.ts), often the
      // agent window: the tab in front of any window of the person's may be the one they look at,
      // and in the agent window the front page says whether they are in it.
      const now = await ext.tabs.get(tabId).catch(() => null)
      here = now?.active === true && (now.windowId !== await agentWindowId() || await personIn(now.windowId))
    } else {
      here = (await ext.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id === tabId
    }
    if (here) throw new AgentError('The person is on that tab right now, or it is the tab in front of a window of theirs: ask them, or have them hand it over from Walnut\'s side panel.', 'person_is_here')
  }
  await personHere()
  await checkPage(c.allow, tab.url ?? '')
  const page = await reached(tabId)
  if (page.walnut) throw new AgentError(WALNUT_PAGE, 'walnut_page')
  await checkPage(c.allow, page.href)
  // Reaching the page can take a few seconds: the person may have come to it meanwhile.
  await personHere()
  if (await agentTabs.get(tabId)) throw new AgentError('Another Walnut task is acting in that tab.', 'not_your_tab')
  const who = typeof a.who === 'string' ? a.who : undefined
  // A page agents made and left in the agent window is the agents' own again, not one taken from
  // the person: it stays where it is (a taken tab in the agent window would give the window up:
  // agent-window-own.ts) and is closed with its task.
  const own = await agentsLeftover(tabId, tab.windowId)
  await agentTabs.set(tabId, { owner, ...(who ? { who } : {}), history: [page.href], ...(own ? {} : { taken: true }) })
  await mark(tabId, true, who)
  return { ...(await where(tabId)), taken: true }
}

async function act(cmd: WireCommand): Promise<unknown> {
  const a = cmd.args
  // A tab the person handed over may use its own site as well.
  const c = typeof a.tab === 'number' ? { ...cmd, allow: allowFor(cmd.allow, await agentTabs.get(a.tab)) } : cmd
  // A page dialog holds the page's script: what needs the page waits until it is answered (agent-dialog.ts).
  await refuseWhileDialog(c.action, a.tab)
  switch (c.action) {
    case 'tabs': {
      if (a.all === true) return { tabs: await allTabs(), all: true }
      const out: Array<{ id: number; url?: string; title?: string; owner: string }> = []
      for (const id of await agentTabs.keys()) {
        const t = await ext.tabs.get(id).catch(() => null)
        const o = await agentTabs.get(id)
        if (!t || !o) { await agentTabs.delete(id); continue }
        out.push({ id, url: t.url, title: t.title, owner: o.owner })
      }
      return { tabs: out }
    }
    case 'take': return take(c)
    case 'downloads': return downloadsAction(ownerArg(a), a)
    case 'open': {
      const url = String(a.url ?? '')
      await checkPage(c.allow, url)
      const owner = ownerArg(a)
      const who = typeof a.who === 'string' ? a.who : undefined
      // record: the tab records its requests and console from before its page loads (agent-net.ts).
      // One holding from the blank tab on: if the person takes it back (Stop, the side panel) or
      // turns agents off while it opens, the open ends there and never hands the tab back to the
      // agent (review 2026-11-07: a pending open with record wrote its owner again after a Stop).
      let recordOut: Record<string, unknown> = {}
      const grant = newGrant()
      const offAt = agentsOffCount()
      let held = false
      const taken = () => new AgentError('The person took that tab back (or turned agents off) while it opened: it is theirs now.', 'not_your_tab')
      const t = await openInAgentWindow(ext, url, a.record === true ? async (id) => {
        const rec = { owner, ...(who ? { who } : {}), history: [url], grant }
        await agentTabs.set(id, rec)
        held = true
        recordOut = await startRecording(id, rec).then(() => ({ recording: true }), (err: unknown) => {
          // A recording ended by the person ends the open too; any other refusal leaves a plain tab.
          if (err instanceof AgentError && (err.code === 'not_your_tab' || err.code === 'recording_cancelled')) throw taken()
          return { recording: false, record_refused: { code: err instanceof AgentError ? err.code : 'browser_error', message: err instanceof Error ? err.message : String(err) } }
        })
      } : undefined)
      if (t.id === undefined) throw new AgentError('The browser did not open the tab.', 'open_failed')
      await noteAgentMade(t.id)
      const ours = await agentTabs.setIf(t.id, (cur) => agentsOffCount() === offAt && (held ? cur?.grant === grant : cur === undefined),
        { owner, ...(who ? { who } : {}), history: [url], grant })
      if (!ours) { await stopRecording(t.id); throw taken() }
      // A page that asks for a passkey as it loads: the watch goes in now, the tab's first load may
      // have started before the tab was this task's (agent-opened.ts puts it into each later one).
      void watchPasskeys(t.id, { at: 'open', owner }).catch(() => false)
      await sleep(100)
      // Its load is this step's wait (step-time.ts): an open out of time says it waited for the page.
      bindClock(t.id, clockOf(c.id))
      await loaded(t.id)
      // What loaded may be Walnut itself under another address (its tunnel, a host's own server).
      if ((await pageCheck(t.id))?.walnut) {
        await agentTabs.delete(t.id)
        await closeTab(t.id)
        throw new AgentError(WALNUT_PAGE, 'walnut_page')
      }
      await mark(t.id, true, who)
      return { ...(await where(t.id)), ...recordOut }
    }
    case 'resize': {
      const { tabId } = await ownTab(a)
      const width = Number(a.width), height = Number(a.height)
      if (!Number.isFinite(width) || !Number.isFinite(height)) throw new AgentError('resize takes a width and a height in pixels.', 'bad_request')
      try {
        return { ...(await resizeAgentWindow(ext, tabId, { width, height, viewport: a.viewport === true })), ...(await where(tabId)) }
      } catch (err) {
        throw new AgentError(err instanceof Error ? err.message : String(err), (err as { code?: string }).code ?? 'resize_failed')
      }
    }
    // Leaving a page: what it would lose and its "Leave site?" go to the agent (agent-leave.ts).
    case 'navigate': return navigateAct(c)
    case 'back': return backAct(c)
    case 'close': return closeAct(c)
    case 'screenshot': case 'zoom': {
      const { tabId, tab, rec } = await ownTab(a)
      return screenshot(c, tabId, tab, rec)
    }
    case 'fill_login': {
      // The login Walnut's vault released for this page (fill-login.ts on the server): filled the
      // way the person's own autofill fills it, and never put in the answer.
      const { tabId, tab } = await ownTab(a)
      await checkPage(c.allow, tab.url ?? '')
      const page = await reached(tabId)
      if (page.walnut) throw new AgentError(WALNUT_PAGE, 'walnut_page')
      await checkPage(c.allow, page.href)
      // An agent's script (evaluate) or real input touched this document since it loaded: what it
      // left in the page could read the password. A new load (navigate, reload) is a clean page.
      if (await tamperedNow(tabId, page.doc)) {
        throw new AgentError('An agent ran its own script or real input in this page since it loaded, so Walnut will not fill a password into it. Reload the page first (navigate to it again), then call fill_login.', 'page_tampered')
      }
      const creds = { ...(typeof a.username === 'string' && a.username ? { username: a.username } : {}), ...(typeof a.password === 'string' ? { password: a.password } : {}) }
      const { rec } = await ownTab(a)
      // No page JavaScript runs for this owner on this site from now on (it could read the password).
      await noteFilled(rec.owner, page.href)
      const filled = await fillFrames(tabId, undefined, creds, 'login', String(a.url ?? ''))
      return { filled, ...(await where(tabId)) }
    }
    case 'fill_code': {
      // The login's one-time code Walnut computed for this page (fill-login.ts, what 'code'): typed
      // into its code field as the person's own code fill does, and never put in the answer. The
      // same page rules as fill_login.
      const { tabId, tab } = await ownTab(a)
      await checkPage(c.allow, tab.url ?? '')
      const page = await reached(tabId)
      if (page.walnut) throw new AgentError(WALNUT_PAGE, 'walnut_page')
      await checkPage(c.allow, page.href)
      if (await tamperedNow(tabId, page.doc)) {
        throw new AgentError('An agent ran its own script or real input in this page since it loaded, so Walnut will not fill a one-time code into it. Reload the page first (navigate to it again), then call fill_code.', 'page_tampered')
      }
      if (typeof a.code !== 'string' || !/^[0-9A-Za-z]{4,10}$/.test(a.code)) throw new AgentError('No code to fill.', 'bad_request')
      const { rec } = await ownTab(a)
      await noteFilled(rec.owner, page.href)
      const filled = await fillFrames(tabId, undefined, { totp: a.code }, 'totp', String(a.url ?? ''))
      return { filled, ...(await where(tabId)) }
    }
  }
  if (NET_OPS.has(c.action)) {
    const { tabId, tab, rec } = await ownTab(a)
    await checkPage(c.allow, tab.url ?? '')
    return netAct(c, tabId, rec)
  }
  if (DEBUGGER_OPS.has(c.action) || (a.trusted === true && TRUSTED_OPS.has(c.action))) {
    const { tabId, tab, rec } = await ownTab(a)
    // Marks the page for fill_login as the debugger acts (agent-trusted.ts run).
    return trustedAct(c, tabId, tab, rec)
  }
  if (PAGE_OPS.has(c.action)) {
    const { tabId, tab, rec } = await ownTab(a)
    // An agent's click, type, press or hover in its own tab goes through the debugger by default
    // (agent-trusted.ts trustedByDefault); where real input cannot take it, the page's events do.
    let found: Parameters<typeof pageOp>[4]
    let why: string | undefined
    if (await trustedByDefault(c, tabId, tab, rec)) {
      const r = await defaultTrustedAct(c, tabId, tab, rec)
      if ('done' in r) return r.done
      found = r.found
      why = r.why
    }
    await checkPage(c.allow, tab.url ?? '')
    await reached(tabId)
    // Real input could not reach the page (its window covered, agent-delivery.ts): the answer says
    // the page's events did it, never that real input did.
    const out = await pageOp(c, tabId, tab, rec, found)
    return why ? { ...out, trusted: false, why } : out
  }
  throw new AgentError(`Unknown action ${c.action}.`, 'bad_action')
}


/**
 * Commands that never need their tab on screen: the page is read or driven through its own
 * document, so the live view may bring another tab of the agent window up meanwhile (and puts
 * this one back in front after). Any other command (a click or a key sent as the person's, a
 * screenshot, an upload) holds its tab in front while it is queued or runs (2026-11-08: an agent
 * reading three tabs in turn kept the one in front "busy" for good, and the view of another of its
 * tabs froze on "Waiting for the next picture").
 */
export const OFF_SCREEN_ACTS = new Set(['navigate', 'back', 'text', 'snapshot', 'find', 'form_values', 'wait', 'evaluate', 'network', 'network_body', 'network_request_body', 'console', 'downloads', 'tabs', 'fill_login', 'fill_code', 'fill_form', 'select'])
const onScreen = new Map<number, number>()
/** Commands queued or running per owner (a group never folds under one). */
const ownerRuns = new Map<string, number>()
setGroupBusy((owner) => (ownerRuns.get(owner) ?? 0) > 0 || watchedOwner(owner))
const holdsScreen = (id: number) => (onScreen.get(id) ?? 0) > 0

/**
 * The person's own commands from the Browser view in Walnut (agent-view.ts): a frame of a tab, and
 * Stop. None waits in a tab's turn (a frame behind an agent's 40 s wait would be no live view).
 * The server sends them only for a person's request, except view_grant, which an agent may ask for
 * too (`person: false`): it only opens a page in the background, the grant stays the person's clicks.
 */
const VIEW_ACTS = new Set(['view_frame', 'view_watch', 'view_stop', 'view_takeover', 'view_handback', 'view_grant', 'view_reveal'])
const push = (body: Record<string, unknown>) => call<PushAnswer>('POST', '/browser/view/push', body, { noSession: true, timeoutMs: 10_000 })

async function viewAct(c: WireCommand): Promise<unknown> {
  if (c.action === 'view_frame') return viewFrame(c, holdsScreen)
  if (c.action === 'view_watch') return viewWatch(c, holdsScreen, push)
  if (c.action === 'view_takeover') return takeOver(c)
  // Open in Chrome (agent-reveal.ts): the tab to the front; a closed one's page opens again as an
  // agent's open does, so only while agents may open tabs in this browser.
  if (c.action === 'view_reveal') {
    return reveal(c, async (url, owner) => {
      // Its group and pill take the task's name (`who`), as an agent's open names them.
      const open: WireCommand = { ...c, action: 'open', args: { url, owner, ...(typeof c.args.who === 'string' ? { who: c.args.who } : {}) } }
      await tabOnlyCheck(open)
      return act(open)
    })
  }
  // "Show it live": the page where the person allows live pictures of a covered window
  // (grant-open.ts). An agent may ask for it too (the server says whose ask it is): then only while
  // agents may use this browser, for a tab that is an agent's, and the page opens in the background.
  if (c.action === 'view_grant') {
    if (c.args.person !== true) {
      await tabOnlyCheck(c)
      if (typeof c.args.tab !== 'number' || !(await agentTabs.get(c.args.tab))) throw new AgentError('That tab is no agent\'s now (closed, or given back with Stop).', 'not_your_tab')
    }
    return openGrant(c)
  }
  if (c.action === 'view_handback') {
    const tabId = typeof c.args.tab === 'number' ? c.args.tab : NaN
    // `if_quiet`: Walnut's own act after a passkey was given, refused (`used`) when the person used the tab since.
    const back = await handBack(tabId, typeof c.args.owner === 'string' ? c.args.owner : undefined, c.args.if_quiet === true)
    return { tab: tabId, handedBack: back === true, ...(back === 'used' ? { used: true } : {}) }
  }
  // Stop: the tab is no agent's any more, as the Stop on the page does; it stays open.
  const tabId = typeof c.args.tab === 'number' ? c.args.tab : NaN
  const rec = await agentTabs.get(tabId)
  if (!rec) return { tab: tabId, stopped: false }
  // Only the holding the person saw: a tab another task took since stays its (Walnut names the owner).
  const want = typeof c.args.owner === 'string' ? c.args.owner : undefined
  if (!(await agentTabs.deleteIf(tabId, (cur) => !want || cur.owner === want))) return { tab: tabId, stopped: false }
  // The person took the tab: theirs now, never tidied away.
  await forgetAgentMade(tabId)
  await stopRecording(tabId)
  await mark(tabId, false)
  await stopIfNoReach()
  return { tab: tabId, stopped: true, ...(personsTab(rec) ? { givenBack: true } : {}) }
}

/** The longest a step runs (the server's own wait): a window its page opens meanwhile is weighed as the tab's. */
const STEP_MS = 40_000
/** Steps that open nothing and must not wait on the page (a dialog holds its script). */
const NO_PATCH_ACTS = new Set(['close', 'dialog'])
/**
 * Every step in a tab: a window its page opens while it runs, and ACTING_MS after (agent.ts run's
 * finally), is weighed as this tab's (agent-opened.ts openerOf); an agent's own tab in the agent
 * window asks the extension for its windows, opened as background tabs there (agent-popups.ts).
 * Never in a tab of the person's window. A passkey request waits for the person in either.
 */
export async function beforeStep(action: string, tabId: number, allow: WireCommand['allow'], clk?: StepClock): Promise<void> {
  opening.set(tabId, Date.now() + STEP_MS + ACTING_MS)
  stepAllow.set(tabId, allow)
  if (NO_PATCH_ACTS.has(action)) return
  // Side by side, each part bounded as a whole (within.ts): the set-up never takes the step's time.
  // A passkey the page asks for from now on waits for the person (agent-passkey.ts): in any tab an agent holds.
  const passkeys = timePart(clk, 'passkeys', watchPasskeys(tabId).catch(() => false))
  // The patch notes when the page asks for a window, so nothing is counted before the step (openedSince reads it after).
  // Whose tab it is counts in the part's time too: it asks the browser several things (the store, the
  // tab, its window, the agent window), and a busy browser took up to 21 s to answer them
  // (2026-12-23 to 12-26: 12 steps out of time whose passkey watch, started beside it, was done in
  // under half a second). Out of time, the step acts without the patch, as when the page does not answer.
  // An answer that comes after the person took the tab, or it was let go, patches nothing (their mark is gone).
  const popups = timePart(clk, 'popups', within((async () => { if (await agentsOwnHere(tabId) && opening.has(tabId)) await popupsAsTabs(tabId, AGENTS_TAB) })(), PATCH_MS, undefined))
  await Promise.all([passkeys, popups])
}

async function run(c: WireCommand): Promise<void> {
  let body: Record<string, unknown>
  // The step's time runs from here (Walnut's `ms` was counted to this hand-over): the checks below count too.
  const arrived = Date.now()
  try {
    if (VIEW_ACTS.has(c.action)) {
      body = { id: c.id, ok: true, result: await viewAct(c) }
      await call('POST', '/browser/result', body, { noSession: true, timeoutMs: 20_000 }).catch(() => undefined)
      return
    }
    // The person may have turned agents off since this poll left (or let them in one tab only).
    await tabOnlyCheck(c)
    // The person took the tab over (agent-takeover.ts): the agent waits until they hand it back.
    const stopped = typeof c.args.tab === 'number' ? drivingRefusal(await agentTabs.get(c.args.tab)) : null
    if (stopped) throw stopped
    const screenTab = typeof c.args.tab === 'number' && !OFF_SCREEN_ACTS.has(c.action) ? c.args.tab : undefined
    if (screenTab !== undefined) onScreen.set(screenTab, (onScreen.get(screenTab) ?? 0) + 1)
    if (typeof c.args.tab === 'number') { noteWorked(c.args.tab); noteUsed(c.args.tab) }
    // Whose tab: its group stays open while the command runs, and folds after (agent-groups.ts);
    // an open names its owner (its new tab joins that group, folded once the agent is quiet).
    const groupOwner = typeof c.args.tab === 'number' ? (await agentTabs.get(c.args.tab).catch(() => undefined))?.owner
      : c.action === 'open' && typeof c.args.owner === 'string' ? c.args.owner : undefined
    if (groupOwner) ownerRuns.set(groupOwner, (ownerRuns.get(groupOwner) ?? 0) + 1)
    const queued = Date.now()
    const clk = startClock(arrived)
    const untrack = trackClock(c.id, clk)
    const work = inTurn(c.args.tab, async () => {
      // Waited past the server's wait for it (a turn before it hung): the agent was told it failed, so it never runs late.
      if (clk.gaveUp || Date.now() - queued > STALE_MS) throw new AgentError('The tab was busy past the time this step had: it was not done. Call it again.', 'page_not_ready')
      bindClock(c.args.tab, clk)
      enter(clk, 'prepare')
      // Taken over while this command waited for its turn.
      const late = typeof c.args.tab === 'number' ? drivingRefusal(await timePart(clk, 'holder', agentTabs.get(c.args.tab))) : null
      if (late) throw late
      // A click or a key acts on the tab in front: a folded group left the agent window's page there.
      if (screenTab !== undefined && c.action !== 'screenshot' && c.action !== 'zoom') await timePart(clk, 'bring_up', bringUpForCommand(screenTab))
      enter(clk, 'wake')
      // A page Chrome counts as hidden (the agent window behind the person's) keeps running while the agent works there (agent-awake.ts).
      const wake = await wakeForStep(c).catch(() => ({ awake: false, why: 'refused' as const }))
      enter(clk, 'prepare')
      // Whatever the step is (a click, a key, an evaluate, a dialog's answer), a tab or window the
      // page opens now is this tab's (agent-opened.ts), and in an agent's own tab it
      // opens as a tab of the agent window, never a popup over the person's (agent-popups.ts).
      if (typeof c.args.tab === 'number') await beforeStep(c.action, c.args.tab, c.allow, clk)
      // Out of time before it acted (its answer said it was not done): it never acts late.
      if (clk.gaveUp) throw new AgentError('The step ran out of time before it acted: it was not done. Call it again.', 'page_not_ready')
      enter(clk, 'act')
      // An acting step says what it changed on the page (agent-change.ts).
      const out = await (CHANGE_ACTS.has(c.action) && typeof c.args.tab === 'number' ? withChange(c.args.tab, c.action, c.args, async () => (await act(c)) as Record<string, unknown>) : act(c))
      // A page Chrome counted as hidden: the answer says whether it runs now, and why not.
      return !QUIET_WHYS.has(wake.why) && out && typeof out === 'object' && !Array.isArray(out) ? { ...(out as Record<string, unknown>), awake: wake } : out
    }, TURN_MS, c.action)
    // The step's bookkeeping ends with its work, even when its answer went first (out of time).
    void work.then(() => undefined, () => undefined).then(() => {
      untrack()
      endClock(c.args.tab, clk)
      if (typeof c.args.tab === 'number') { noteWorked(c.args.tab); opening.set(c.args.tab, Date.now() + ACTING_MS) }
      if (screenTab !== undefined) {
        const n = (onScreen.get(screenTab) ?? 1) - 1
        if (n > 0) onScreen.set(screenTab, n); else onScreen.delete(screenTab)
      }
      if (groupOwner) {
        const n = (ownerRuns.get(groupOwner) ?? 1) - 1
        if (n > 0) ownerRuns.set(groupOwner, n); else ownerRuns.delete(groupOwner)
        noteGroupUse(ext as unknown as GroupApi, groupOwner)
        noteTaskStep(ext as unknown as GroupApi, groupOwner)
        // Its group again, if the sweep ended it while the task was quiet.
        if (typeof c.args.tab === 'number') void regroupQuietTab(c.args.tab).catch(() => undefined)
      }
    }).catch(() => undefined)
    body = { id: c.id, ok: true, result: await inTime(work, c.ms, clk, typeof c.args.tab === 'number' ? c.args.tab : undefined, (a) => new AgentError(a.message, a.code, a.extra)) }
  } catch (err) {
    body = { id: c.id, ok: false, error: { message: err instanceof Error ? err.message : String(err), code: err instanceof AgentError ? err.code : 'browser_error', ...(err instanceof AgentError ? { extra: err.extra } : {}) } }
  }
  await call('POST', '/browser/result', body, { noSession: true, timeoutMs: 20_000 }).catch(() => undefined)
  // The Browser replay (agent-replay.ts): the step's picture, in its tab's turn, after the answer.
  const token = c.allow.record
  if (typeof token === 'string' && token) {
    const answer = body as { ok: boolean; result?: unknown; error?: { code?: string } }
    const opened = c.action === 'open' && answer.ok ? (answer.result as { tab?: unknown } | undefined)?.tab : undefined
    const tabId = typeof c.args.tab === 'number' ? c.args.tab : typeof opened === 'number' ? opened : undefined
    if (tabId !== undefined) void replayStep(token, tabId, answer, c.allow.walnut, replayPost, inTurn)
  }
}

const replayPost = (body: Record<string, unknown>) => call('POST', '/browser/view/replay', body, { noSession: true, timeoutMs: 15_000 })

/** The agent tabs, who holds each, and where each is (a restarted Walnut shows them in the task's Browser view at once). */
async function report(): Promise<Array<{ id: number; owner: string; grant?: string; url?: string; title?: string; window?: string; windowState?: string; handed?: boolean; driving?: boolean }>> {
  const out: Array<{ id: number; owner: string; grant?: string; url?: string; title?: string; window?: string; windowState?: string; handed?: boolean; driving?: boolean }> = []
  for (const [id, o] of await agentTabs.snapshot()) {
    const t = await ext.tabs.get(id).catch(() => null)
    if (t) out.push({ id, owner: o.owner, ...(o.grant ? { grant: o.grant } : {}), url: t.url, title: t.title, ...(await windowOf(ext, t.windowId)), ...(personsTab(o) ? { handed: true } : {}), ...(typeof o.driving === 'number' ? { driving: true } : {}) })
    else await agentTabs.delete(id)
  }
  return out
}

let running = false
/** Which loop is the live one, and when it last began a poll. */
let loopGen = 0
let loopBeat = 0
/**
 * A loop that began no poll for this long is stuck on something that never answered (2026-12-15:
 * the user's extension stopped calling Walnut for 14 hours while its background ran on); the
 * agent alarm (once a minute) starts a new one, and the stuck one stops at its next turn.
 */
export const LOOP_STUCK_MS = 3 * 60_000
/**
 * A loop that ended on a read that did not answer starts again by itself after these waits, one
 * per loop that ended so in a row; after the last it is left to the alarms again, so a background
 * whose reads never answer is still unloaded and loaded fresh. 2026-12-23, the user's Chrome with the Mac at load 180 to 245: the background
 * ran only when the browser handed it an event, so its reads and its timers came due together at
 * the next alarm. Where the alarm was handled first (a loop still running: nothing to start), the
 * time limit then ended the loop, and no poll was open until the alarm after it, 15 to 30 s later:
 * three of six failed steps of those ten minutes waited there. The reads of a background that
 * runs again answer in milliseconds, so the loop asks at once and never waits for an alarm.
 */
export const UNREAD_AGAIN_MS = [0, 1000, 2000, 4000, 5000]
let unreadTimes = 0
/** The one start that waits: an alarm's loop that ends the same way meanwhile adds no second. */
let unreadTimer: ReturnType<typeof setTimeout> | undefined
/** Poll Walnut for work while agents are on and the extension is connected. */
export async function agentLoop(): Promise<void> {
  if (running && Date.now() - loopBeat < LOOP_STUCK_MS) return
  const gen = ++loopGen
  running = true
  loopBeat = Date.now()
  // The first report names the holdings a reload kept (agent-keep.ts), never an empty list.
  await within(keptReady(), 10_000, undefined)
  // From its first poll on, a beat keeps the background loaded, in every browser (agent-alive.ts; a replaced loop's stops).
  let stopBeat: (() => void) | undefined
  let backoff = 1000
  // A read that does not answer ends this loop, never holds it: the next one starts by itself (UNREAD_AGAIN_MS), or with an alarm.
  let unread = false
  const mayPoll = async (): Promise<boolean> => {
    const reach = await within(agentReach(), 10_000, undefined)
    const conn = reach ? await within(connection(), 10_000, undefined) : null
    unread = reach === undefined || conn === undefined
    return !!reach && !!conn
  }
  try {
    while (gen === loopGen && await mayPoll()) {
      loopBeat = Date.now()
      unreadTimes = 0
      stopBeat ??= startBeat(ext, () => gen === loopGen)
      try {
        const caps = [
          // Only the tabs the person handed over (the switch is off): Walnut's status says so.
          ...(await within(agentOn(), 5000, false) ? [] : ['handed-tabs-only']),
          ...((await within(allSites(), 5000, false)) ? ['screenshot'] : []),
          ...(await within(trustedReady(), 5000, false) ? ['trusted-input'] : []),
          ...(more.downloads ? ['downloads'] : []),
          // The Browser view's picture stream and Take over (agent-view.ts, agent-takeover.ts); drag,
          // zoom, labels, typing at a point or slowly, dialog read, scroll in a box (input-v2.ts on the server).
          'view-stream', 'takeover', 'input-v2',
          // Open in Chrome from the Browser view (agent-reveal.ts).
          'reveal',
          // A trusted upload takes a file the person said yes to (agent-upload.ts), and can hand the
          // page a file from disk only with "Allow access to file URLs" on.
          'upload-granted',
          ...(await within(fileAccessOn(), 5000, false) ? ['file-access'] : []),
          // A covered window's frame says whether live pictures could show it, and view_grant opens
          // the page that turns them on (agent-live.ts, grant-open.ts); Chrome only (the debugger).
          ...(isChrome ? ['live-pictures'] : []),
        ]
        // Replaced while it gathered the report (it was stuck): the new loop polls, never both.
        const tabs = await within(report(), 10_000, undefined)
        if (gen !== loopGen) break
        const r = await call<{ commands: WireCommand[]; screenShared?: boolean }>('POST', '/browser/poll', {
          // No report in time (a tab that does not answer): this poll names no tabs, and Walnut keeps what it knew.
          browser: browserName, id: ext.runtime.id, version: ext.runtime.getManifest().version, build: buildOf(ext.runtime.getManifest().version_name) ?? undefined, caps, tabs, waitMs: 25_000,
        }, { noSession: true, timeoutMs: 40_000 })
        backoff = 1000
        // This machine's screen shared: the agent window goes to the Dock (agent-window.ts).
        // No word (the experiment off, an older Walnut): not shared, so no new window is made minimized.
        void noteScreenShare(ext, r.screenShared === true).catch(() => undefined)
        for (const c of r.commands ?? []) void run(c)
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'not_connected' || err.code === 'token_refused' || err.code === 'not_paired' || err.code === 'not_extension')) break
        await sleep(backoff)
        backoff = Math.min(backoff * 2, 30_000)
      }
    }
  } finally {
    stopBeat?.()
    // Agents off or not connected: the background may be unloaded again (not after a read that did not answer).
    if (gen === loopGen) {
      running = false
      if (!unread) endBeat(ext)
      else if (!unreadTimer && unreadTimes < UNREAD_AGAIN_MS.length) {
        // Asked again by the loop itself (an alarm that comes first starts it, and this call finds it running).
        unreadTimer = setTimeout(() => { unreadTimer = undefined; void agentLoop() }, UNREAD_AGAIN_MS[unreadTimes++])
      }
    }
  }
}

/** The person turned agents off: Walnut hears it, and every agent tab is theirs again. */
export async function agentOff(): Promise<void> {
  noteAgentsOff()
  await call('POST', '/browser/off', {}, { noSession: true, timeoutMs: 8000 }).catch(() => undefined)
  for (const id of await agentTabs.keys()) { await mark(id, false); await agentTabs.delete(id); await forgetAgentMade(id); await stopRecording(id) }
}

/** Hand-overs still waiting on Walnut; a take-back meanwhile cancels one. */
const handing = new Map<number, { cancelled: boolean }>()

/**
 * The person let an ask in the side panel act in their tab (their click in the panel): the tab
 * becomes that task's agent tab, with the frame and Stop, its site allowed in this tab alone.
 * Agents may act in this tab only: the browser-wide switch is not touched (tabOnlyCheck).
 */
export async function adoptTab(tabId: number, task: string, who?: string): Promise<{ ok: boolean; error?: string }> {
  const tab = await ext.tabs.get(tabId).catch(() => null)
  const url = tab?.url ?? ''
  const site = siteKey(url)?.domain
  if (!tab || !/^https?:\/\//i.test(url) || !site) return { ok: false, error: 'Walnut acts in web pages only.' }
  // The person's tab may be older than the extension (open before an install or an update): its script is put in now.
  const page = await reachPage(tabId, false)
  if (await walnutCheck.isWalnutPage(url) || (page.ok && page.walnut)) return { ok: false, error: 'Agents never use Walnut\'s own pages.' }
  const owner = `task:${task}`
  const had = await agentTabs.get(tabId)
  // A tab the person handed over is theirs to hand to another of their conversations (New chat in
  // the panel); a tab an agent opened stays that agent's.
  if (had && had.owner !== owner && !had.handed) return { ok: false, error: 'Another Walnut task is acting in this tab. Take it back first.' }
  const flight = { cancelled: false }
  handing.set(tabId, flight)
  try {
    await call('POST', '/browser/adopt', { tab: tabId, task, url }, { noSession: true, timeoutMs: 15_000 })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    if (handing.get(tabId) === flight) handing.delete(tabId)
  }
  if (flight.cancelled) return { ok: false, error: 'Taken back.' }
  await agentTabs.set(tabId, { owner, ...(who ? { who } : {}), history: [url], handed: site })
  // This tab only: the browser-wide switch stays as the person set it (agent loop runs for the tab).
  void agentLoop()
  await mark(tabId, true, who)
  return { ok: true }
}

/** The person took the tab back from the side panel (as Stop on the page does). */
export async function releaseTab(tabId: number): Promise<void> {
  const flight = handing.get(tabId)
  if (flight) flight.cancelled = true
  if (!(await agentTabs.get(tabId))) return
  await agentTabs.delete(tabId)
  await forgetAgentMade(tabId)
  await stopRecording(tabId)
  await mark(tabId, false)
  await stopIfNoReach()
}

/** The last handed tab went back with the switch off: Walnut hears at once that agents are out. */
async function stopIfNoReach(): Promise<void> {
  if (!(await agentReach())) await call('POST', '/browser/off', {}, { noSession: true, timeoutMs: 8000 }).catch(() => undefined)
}

/** At most this many tabs in the side panel's relay list (the panel's own cap: ext-relay-model.ts). */
const RELAY_TABS_MAX = 40
/** The pages each relay row lists (Browser control's recent activity). */
const RELAY_RECENT_MAX = 4

/**
 * The browser relay as the side panel's first page shows it (ExtRelay.tsx): the agents switch, and
 * every tab an agent holds now with its page's title and address, newest first.
 */
export async function relayState(): Promise<{ on: boolean; tabs: Array<{ tab: number; owner: string; who?: string; title?: string; url?: string; handed?: boolean; recent?: string[] }> }> {
  const on = await agentOn()
  const ids = (await agentTabs.keys()).reverse().slice(0, RELAY_TABS_MAX)
  const tabs = []
  for (const id of ids) {
    const rec = await agentTabs.get(id)
    if (!rec?.owner) continue
    const tab = await ext.tabs.get(id).catch(() => null)
    if (!tab) continue
    const url = tab.url && /^https?:/.test(tab.url) ? tab.url : undefined
    // The pages it went to there, newest first (its history, the one record of what an agent did in a tab).
    const recent = (rec.history ?? []).filter((u) => /^https?:/.test(u)).slice(-RELAY_RECENT_MAX).reverse()
    // `handed`: a tab the person handed over himself, never one an agent opened from it (`viaHanded`):
    // the panel lists only his under "Shared earlier" (review round 5, Opus #3).
    tabs.push({ tab: id, owner: rec.owner, ...(rec.who ? { who: rec.who } : {}), ...(tab.title ? { title: tab.title } : {}), ...(url ? { url } : {}), ...(rec.handed ? { handed: true } : {}), ...(recent.length ? { recent } : {}) })
  }
  return { on, tabs }
}

/** Stop all from the side panel: every tab an agent holds goes back (the agents switch stays as it is). */
export async function releaseAllTabs(): Promise<void> {
  for (const id of await agentTabs.keys()) await releaseTab(id)
}

/** Who acts in a tab now (its owner key), for the side panel. */
export async function tabOwnerOf(tabId: number | undefined): Promise<string | undefined> {
  return tabId === undefined ? undefined : (await agentTabs.get(tabId))?.owner
}

/** Messages about agents: the popup's switch and a tab's Stop. */
export async function agentMessage(type: string, sender: Sender): Promise<Record<string, unknown> & { ok: boolean }> {
  switch (type) {
    case 'agent-get': {
      const on = await agentOn()
      const tabs = (await agentTabs.keys()).length
      return { ok: true, on, tabs, screenshots: await allSites() }
    }
    case 'agent-on': {
      await ext.storage.local.set({ agentControl: true })
      void agentLoop()
      return { ok: true }
    }
    case 'agent-off': {
      await ext.storage.local.set({ agentControl: false })
      await agentOff()
      return { ok: true }
    }
    case 'agent-handback': {
      // The pill's Hand back, the person's own click: Walnut hears at once (an agent waiting for them carries on).
      const id = sender.tab?.id
      if (id !== undefined && await handBack(id) === true) await call('POST', '/browser/handback', { tab: id }, { noSession: true, timeoutMs: 8000 }).catch(() => undefined)
      return { ok: true }
    }
    case 'agent-open-holder': {
      // The pill's Walnut, the person's own click: back to the task holding this tab (pill-walnut.ts).
      const tab = sender.tab
      if (tab?.id === undefined) return { ok: false }
      return { ok: true, opened: await openHolder(tab, (await agentTabs.get(tab.id))?.owner) }
    }
    case 'agent-stop': {
      const id = sender.tab?.id
      if (id !== undefined) { await agentTabs.delete(id); await forgetAgentMade(id); await stopRecording(id); await stopIfNoReach() }
      return { ok: true }
    }
  }
  return { ok: false, error: `Unknown message ${type}` }
}

export function initAgent(deps: { isWalnutPage: (url: string) => Promise<boolean> }): void {
  walnutCheck.isWalnutPage = deps.isWalnutPage
  // First: what an extension reload cleared comes back before anything reads it (agent-keep.ts).
  void startKeep()
  watchOpened()
  watchDownloads()
  watchMedia()
  // Only a tab an agent held is let go (agent-shared.ts letGo): any other closed tab costs nothing.
  ext.tabs.onRemoved.addListener((tabId) => { void agentTabs.deleteIf(tabId, () => true); void forgetTampered(tabId) })
  ext.tabs.onUpdated.addListener((tabId, change: { status?: string }) => { if (change.status === 'loading') void tabLoading(tabId) })
  // Each agent tab's own list of addresses, for Back when the browser skips one.
  ext.tabs.onUpdated.addListener((tabId, change: { url?: string }) => {
    const url = change.url
    if (!url) return
    void agentTabs.update(tabId, (rec) => {
      const list = rec.history ?? []
      return list[list.length - 1] === url ? rec : { ...rec, history: [...list, url].slice(-HISTORY_MAX) }
    })
  })
  ext.windows.onRemoved?.addListener((windowId) => {
    void ext.storage.session.get('agentWindow').then((s) => { if (s.agentWindow === windowId) void ext.storage.session.remove('agentWindow') })
  })
  // The background may have been stopped: an alarm, a browser start or the switch brings the loop back.
  watchBeat(ext, agentLoop)
  void Promise.resolve(ext.alarms.create('walnut-agent', { periodInMinutes: 1 })).catch(() => undefined)
  ext.alarms.onAlarm.addListener((a) => {
    if (a.name !== 'walnut-agent') return
    void agentLoop()
    // Tabs it opened that no agent holds any more are closed after a while (agent-tidy.ts), and a
    // task's group no agent holds a tab of ends while still open (agent-group-sweep.ts).
    void tidyLeftovers().catch(() => undefined)
    void sweepTaskGroups().catch(() => undefined)
    // A holding outside the agent window no agent used lately is let go there (agent-idle.ts).
    void keptReady().then(() => releaseIdle()).catch(() => undefined)
  })
  ext.runtime.onStartup?.addListener(() => { void agentLoop(); restoreLeft() })
  // A browser start clears every holding, and so does a reload whose holding no longer names the
  // same tab (agent-keep.ts puts the rest back first), while Chrome keeps the tab groups: a tab of
  // the person's left in its task's group with no holding goes back (agent-groups-person.ts).
  ext.runtime.onInstalled?.addListener(() => restoreLeft())
  watchGrantClose()
  restoreLeft()
  void sweepTaskGroups().catch(() => undefined)
  void agentLoop()
}

/** Every tab of the person's still in a task's group with no holding behind it goes back where it was. */
function restoreLeft(): void {
  void keptReady().then(() => restoreLeftPersonTabs(ext as unknown as GroupApi, async (tabId) => !!(await agentTabs.get(tabId)))).catch(() => undefined)
}

/** For tests: one command as the loop runs it, and the person's Browser view commands. */
export { act as _actForTesting, viewAct as _viewActForTesting }
