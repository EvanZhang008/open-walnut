/**
 * Agents using the person's own browser through the Walnut browser extension
 * (packages/browser-extension): the server is the relay. A connected extension asks for work
 * with a long poll (POST /api/v1/browser/poll), runs each command in its own tabs, and posts
 * the result back (POST /api/v1/browser/result). An agent's command (POST /api/v1/browser/act,
 * the `browser` op, `walnut browser`) waits here for that result.
 *
 * A long poll instead of a socket: it rides the HTTP auth every device already has, works the
 * same in Chrome and Firefox, through the tunnel too, and a browser that sleeps or restarts
 * simply polls again.
 *
 * Tabs belong to who opened them: an agent sees and acts only on the tabs its own task opened
 * (the extension holds the same rule: only tabs in its agent window are ever touched).
 */
import crypto from 'node:crypto'
import { wakeAvailable } from './browser-wake.js'
import { quietError } from './gone-words.js'

export interface ControllerInfo {
  /** The paired device (extension-<hex>). */
  device: string
  /** "Walnut extension (Chrome on Mac)". */
  label: string
  browser: string
  version: string
  /** What this browser can do: 'screenshot', 'trusted-input', ... */
  caps: string[]
  /**
   * The agent tabs it holds and who opened each (the owner key went with `open`): a restarted
   * server learns them back from the next poll.
   */
  tabs?: Array<{ id: number; owner: string; grant?: string } & TabFacts>
}

/** What Walnut knows of an agent tab besides its owner: from the extension's reports and each act's answer. */
export interface TabFacts {
  url?: string
  title?: string
  /** Walnut's agent window, or one of the person's (a tab handed over or taken). */
  window?: 'agent' | 'person'
  windowState?: string
  /** The person took the tab over from the Browser view (Take over) and has it now; agents wait. */
  driving?: boolean
}

/** Why an owner has no browser tab any more (the task's Browser view says so). */
export type TabEndWhy = 'closed' | 'given_back' | 'stopped' | 'gone' | 'browser_left' | 'tidied'

interface Controller extends ControllerInfo {
  lastSeen: number
  /** When it last polled (dropPoll clears lastSeen, never this): a browser that went quiet is named by it. */
  polledAt?: number
  waiter?: { resolve: (cmds: WireCommand[]) => void; timer: ReturnType<typeof setTimeout>; promise: Promise<WireCommand[]> }
  queue: WireCommand[]
}

/** What the extension receives. */
export interface WireCommand {
  id: string
  action: string
  args: Record<string, unknown>
  /** The sites agents may use (the extension checks the tab it acts in against them). */
  /** The sites agents may use, and Walnut's own addresses (`host` or `host:port`), never theirs. */
  /** `record`: the Browser replay's one-use token for this step's picture (replay-store.ts). */
  allow: { any: boolean; sites: string[]; walnut?: string[]; record?: string }
  /**
   * The time Walnut still waits for the answer as the browser takes the command: the extension
   * answers before it runs out and says where the step's time went (packages/browser-extension/src/step-time.ts).
   */
  ms?: number
}

/** When each command's wait ends (send), so the time left goes with it when a poll hands it over. */
const dueAt = new WeakMap<WireCommand, number>()
function withLeft(cmds: WireCommand[], now = Date.now()): WireCommand[] {
  for (const c of cmds) { const due = dueAt.get(c); if (due !== undefined) c.ms = Math.max(0, due - now) }
  return cmds
}

interface Pending {
  device: string
  resolve: (r: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** The tab the command acts on. */
  tab?: number
}

export class BrowserError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly extra: Record<string, unknown> = {}) {
    super(message)
  }
}

/** A controller that has not polled for this long is not connected. */
export const CONNECTED_MS = 45_000
export const POLL_MAX_MS = 25_000
export const DEFAULT_COMMAND_MS = 30_000

const controllers = new Map<string, Controller>()
const pending = new Map<string, Pending>()
/** `${device}:${tabId}` → the owner key (task or session) that opened it. */
const tabOwners = new Map<string, string>()
const tabSetAt = new Map<string, number>()
/** When an agent last acted in each tab (the tidy-up closes a task's tabs it left unused). */
const tabActedAt = new Map<string, number>()
/** When the person last brought each tab up themselves (Open in Chrome): kept a while even for a finished task. */
const tabPersonAt = new Map<string, number>()
/**
 * Each holding of a tab, numbered: a new owner, or the same owner holding it again after a
 * release (the extension's `grant` in its reports tells a re-handover the hub never saw end), gets
 * a new number. A Stop and a frame act only on the holding they started on (review 2026-11-07: a
 * late Stop released the next task's tab; a re-handover showed the last holding's picture).
 */
const tabGens = new Map<string, number>()
const tabGrants = new Map<string, string>()
let genSeq = 0
const newGen = (k: string) => {
  const had = tabGens.has(k)
  tabGens.set(k, ++genSeq)
  if (had) holdingEnded(k)
}
/**
 * Told when a holding of a tab ends (released, closed, or the tab held anew): what lived on that
 * holding (its live pictures, a sign-in ask) ends with it (review 2026-11-08: an ask outlived its
 * holding and showed on the next task's view).
 */
const holdingListeners = new Set<(device: string, tab: number) => void>()
export function onHoldingEnded(fn: (device: string, tab: number) => void): () => void {
  holdingListeners.add(fn)
  return () => { holdingListeners.delete(fn) }
}
function holdingEnded(k: string): void {
  const i = k.lastIndexOf(':')
  const device = k.slice(0, i)
  const tab = Number(k.slice(i + 1))
  for (const fn of holdingListeners) { try { fn(device, tab) } catch { /* a listener's own trouble */ } }
}
/**
 * Tabs a report of their browser has listed. One of them missing from a later report is gone (closed,
 * or one the extension let go of, such as Walnut's own page), at once; only a tab known from an
 * action's answer alone waits out the grace, since a report may have been read before that answer.
 */
const tabReported = new Set<string>()
const TAB_REPORT_GRACE_MS = 60_000
/**
 * Browsers that left on purpose (agents turned off, or the person disconnected the extension), so
 * a command fails at once saying which, instead of waiting for a poll that never comes. A browser
 * that just stopped polling with agents still on is `quiet` (quit, or on macOS its profile's last
 * window closed, which stops the extension): it comes back by itself once a window of it opens.
 */
type GoneWhy = 'off' | 'disconnected' | 'quiet'
const gone = new Map<string, { label: string; at: number; why: 'off' | 'disconnected' }>()
const GONE_MS = 30 * 60_000
/** How long a browser that went quiet is still named (a check the next evening still hears it). */
const QUIET_MS = 48 * 60 * 60_000

const tabFacts = new Map<string, TabFacts>()
/** An owner whose last tab went, and why, for half an hour. */
const ended = new Map<string, { at: number; why: TabEndWhy }>()
const ENDED_MS = 30 * 60_000
/** Each agent tab that ended, whose it was and why, for half an hour: a command naming it later is told what happened (tab-words.ts). */
const tabEnds = new Map<string, { owner: string; at: number; why: TabEndWhy }>()
/** Told when an owner's set of tabs changes (a tab came, went, or moved to it): the route announces it to the web. */
const tabListeners = new Set<(owner: string) => void>()

export function onTabsChanged(fn: (owner: string) => void): () => void {
  tabListeners.add(fn)
  return () => { tabListeners.delete(fn) }
}

/**
 * Told after a browser's poll carried its tab report. After a restart the hub knows no tab until
 * the first report, which rebuilds the holdings; what was kept across the restart (a sign-in ask,
 * core/kept-asks.ts) checks its tab against it then.
 */
const reportListeners = new Set<(device: string) => void>()
export function onTabsReported(fn: (device: string) => void): () => void {
  reportListeners.add(fn)
  return () => { reportListeners.delete(fn) }
}
/** When this process's hub started, and the browsers that polled since (each poll reports its tabs). */
let bootAt = Date.now()
const polledDevices = new Set<string>()
/** How long after a restart a call that names an ask waits for the browser to report again, instead of being refused. */
export const RECONNECT_GRACE_MS = 2 * 60_000

/**
 * Walnut started a moment ago and no browser has polled (and so reported its tabs) yet: no tab an
 * ask was made on is known again so far. A call that names a kept ask waits (routes/browser-v1.ts).
 */
export function awaitingFirstReport(now = Date.now()): boolean {
  return now - bootAt < RECONNECT_GRACE_MS && polledDevices.size === 0 && tabOwners.size === 0
}

/** Something the owner's Browser view shows changed besides its tabs (a sign-in ask): its viewers redraw. */
export function ownerChanged(owner: string): void { tabsChanged(owner) }

function tabsChanged(owner: string | undefined): void {
  if (!owner) return
  for (const fn of tabListeners) { try { fn(owner) } catch { /* a listener's own trouble */ } }
}

function cleanFacts(f: TabFacts): TabFacts {
  return {
    ...(typeof f.url === 'string' ? { url: f.url.slice(0, 4000) } : {}),
    ...(typeof f.title === 'string' ? { title: f.title.slice(0, 300) } : {}),
    ...(f.window === 'agent' || f.window === 'person' ? { window: f.window } : {}),
    ...(typeof f.windowState === 'string' ? { windowState: f.windowState.slice(0, 20) } : {}),
    ...(typeof f.driving === 'boolean' ? { driving: f.driving } : {}),
  }
}

/** Set the facts; the owner hears when whether the person has the tab changed (the Browser view redraws). */
function setFacts(k: string, facts: TabFacts): void {
  const before = tabFacts.get(k)
  const after = { ...before, ...cleanFacts(facts) }
  tabFacts.set(k, after)
  if (!!before?.driving !== !!after.driving) tabsChanged(tabOwners.get(k))
}

/** What an act's answer or a frame says of a tab (its address and title now, its window). */
export function noteTab(device: string, tabId: number, facts: TabFacts): void {
  const k = `${device}:${tabId}`
  if (!tabOwners.has(k)) return
  setFacts(k, facts)
}

/** An agent acted in the tab just now. */
export function noteActed(device: string, tabId: number, now = Date.now()): void {
  const k = `${device}:${tabId}`
  if (tabOwners.has(k)) tabActedAt.set(k, now)
}

/** The person brought the tab up themselves just now (Open in Chrome). */
export function notePersonOpened(device: string, tabId: number, now = Date.now()): void {
  const k = `${device}:${tabId}`
  if (tabOwners.has(k)) tabPersonAt.set(k, now)
}

/** Whether a command to the tab is on its way or running. */
export function tabBusy(device: string, tabId: number): boolean {
  for (const p of pending.values()) if (p.device === device && p.tab === tabId) return true
  return false
}

/** Whether the person has the tab now (they took it over), as the browser last said. */
export function personHasTab(device: string, tabId: number): boolean {
  return tabFacts.get(`${device}:${tabId}`)?.driving === true
}

/** Every tab some owner holds, with when it was taken and last used, for the tidy-up. */
export function heldTabs(): Array<{ device: string; tab: number; owner: string; usedAt: number; driving: boolean; personAt?: number }> {
  const out: Array<{ device: string; tab: number; owner: string; usedAt: number; driving: boolean; personAt?: number }> = []
  for (const [k, owner] of tabOwners) {
    const i = k.lastIndexOf(':')
    out.push({ device: k.slice(0, i), tab: Number(k.slice(i + 1)), owner, usedAt: Math.max(tabSetAt.get(k) ?? 0, tabActedAt.get(k) ?? 0), driving: tabFacts.get(k)?.driving === true, ...(tabPersonAt.has(k) ? { personAt: tabPersonAt.get(k) } : {}) })
  }
  return out
}

/** Whether the browser said it can do this (`view-stream`, `takeover`, ...). */
export function hasCap(device: string, cap: string): boolean {
  return !!controllers.get(device)?.caps.includes(cap)
}

/** The extension asks for work: the queued commands, or wait for one up to `waitMs`. */
export function poll(info: ControllerInfo, waitMs = POLL_MAX_MS): Promise<WireCommand[]> {
  const c: Controller = controllers.get(info.device) ?? { device: info.device, label: info.label, browser: info.browser, version: info.version, caps: info.caps, lastSeen: 0, queue: [] }
  const { tabs: _tabs, ...rest } = info
  Object.assign(c, rest, { lastSeen: Date.now(), polledAt: Date.now() })
  controllers.set(info.device, c)
  gone.delete(info.device)
  polledDevices.add(info.device)
  if (info.tabs) {
    // The report was read before the request left: a tab an open just gave (its result may
    // arrive first) is kept until a report a while later still lacks it.
    const reported = new Set<string>()
    for (const t of info.tabs) {
      if (!Number.isInteger(t.id) || typeof t.owner !== 'string' || !t.owner) continue
      const k = `${info.device}:${t.id}`
      reported.add(k)
      const before = tabOwners.get(k)
      const grant = typeof t.grant === 'string' ? t.grant.slice(0, 80) : undefined
      const regranted = !!grant && tabGrants.has(k) && tabGrants.get(k) !== grant
      if (grant) tabGrants.set(k, grant)
      if (before !== t.owner || regranted || !tabGens.has(k)) newGen(k)
      if (before !== t.owner) { tabOwners.set(k, t.owner); tabSetAt.set(k, Date.now()); ended.delete(t.owner); tabsChanged(before); tabsChanged(t.owner) }
      // A report names every tab the person has: one it does not mark is not theirs now.
      setFacts(k, { ...t, driving: t.driving === true })
      tabReported.add(k)
    }
    for (const k of [...tabOwners.keys()]) {
      if (!k.startsWith(`${info.device}:`) || reported.has(k)) continue
      if (tabReported.has(k) || Date.now() - (tabSetAt.get(k) ?? 0) > TAB_REPORT_GRACE_MS) forgetTab(k, 'gone')
    }
    for (const fn of reportListeners) { try { fn(info.device) } catch { /* a listener's own trouble */ } }
  }
  // A second poll (the background restarted) takes over: the first one gets nothing.
  if (c.waiter) { clearTimeout(c.waiter.timer); c.waiter.resolve([]); c.waiter = undefined }
  if (c.queue.length) return Promise.resolve(withLeft(c.queue.splice(0)))
  let waiter!: NonNullable<Controller['waiter']>
  const promise = new Promise<WireCommand[]>((resolve) => {
    const timer = setTimeout(() => {
      if (c.waiter?.timer === timer) c.waiter = undefined
      c.lastSeen = Date.now()
      resolve([])
    }, Math.max(0, Math.min(POLL_MAX_MS, waitMs)))
    timer.unref?.()
    waiter = { resolve: (cmds) => { c.lastSeen = Date.now(); resolve(cmds) }, timer, promise: undefined as unknown as Promise<WireCommand[]> }
  })
  waiter.promise = promise
  c.waiter = waiter
  return promise
}

/** A waiting poll of the device answers now, with no command (it brings fresh state: screen-share.ts). */
export function wake(device: string): void {
  const c = controllers.get(device)
  if (c?.waiter) { const w = c.waiter; c.waiter = undefined; clearTimeout(w.timer); w.resolve([]) }
}

/** The extension's answer to one command. Only the device the command went to may answer it. */
export function answer(device: string, id: string, ok: boolean, result: unknown, error?: { message?: string; code?: string; extra?: Record<string, unknown> }): boolean {
  const p = pending.get(id)
  if (!p || p.device !== device) return false
  pending.delete(id)
  clearTimeout(p.timer)
  if (ok) p.resolve(result)
  else {
    const code = error?.code || 'browser_error'
    // The extension no longer holds that tab (the person took it back, or closed it).
    if (code === 'not_your_tab' && typeof p.tab === 'number') releaseTab(device, p.tab, 'gone')
    // A step out of time answers so itself, with where its time went (step-time.ts): a timeout, as Walnut's own.
    p.reject(new BrowserError(error?.message || 'The browser could not do that.', code === 'not_your_tab' ? 403 : code === 'browser_timeout' ? 504 : 409, code, error?.extra ?? {}))
  }
  return true
}

const DISCONNECTED = 'The person disconnected this browser from Walnut: nothing reaches it until they connect it again '
  + '(the Walnut extension\'s popup, Connect). Ask them to, if the work needs their browser.'
const OFF = 'The person turned agents off in this browser (the Walnut extension\'s popup, Settings, "Let Walnut agents use this browser").'
/** Why the browser left, as the agent hears it. */
function goneError(why: GoneWhy, left?: { label: string; at: number }): BrowserError {
  if (why === 'quiet') return new BrowserError(quietError(wakeAvailable(), left), 409, 'browser_not_connected')
  return why === 'disconnected' ? new BrowserError(DISCONNECTED, 409, 'browser_disconnected') : new BrowserError(OFF, 409, 'browser_off')
}

/**
 * The browser stopped (the person turned agents off, `off`; disconnected the extension or its
 * device was removed, `disconnected`): nothing waits on it, and the next command hears why.
 */
export function disconnect(device: string, why: 'off' | 'disconnected' = 'off'): void {
  const c = controllers.get(device)
  if (c?.waiter) { clearTimeout(c.waiter.timer); c.waiter.resolve([]); c.waiter = undefined }
  const before = gone.get(device)
  if (c || before) gone.set(device, { label: c?.label ?? before!.label, at: Date.now(), why: before?.why === 'disconnected' ? 'disconnected' : why })
  controllers.delete(device)
  for (const [id, p] of pending) {
    if (p.device !== device) continue
    pending.delete(id)
    clearTimeout(p.timer)
    p.reject(goneError(why))
  }
  for (const k of [...tabOwners.keys()]) if (k.startsWith(`${device}:`)) forgetTab(k, 'browser_left')
}

/**
 * With no browser connected: the one that left on purpose most recently (the last half hour),
 * else the one that last polled and went quiet (the last two days), for the words.
 */
export function lastGone(now = Date.now()): { label: string; at: number; why: GoneWhy } | undefined {
  if (connected(now).length) return undefined
  let best: { label: string; at: number; why: GoneWhy } | undefined
  for (const [d, g] of gone) {
    if (now - g.at > GONE_MS) { gone.delete(d); continue }
    if (!best || g.at > best.at) best = g
  }
  if (best) return best
  for (const c of controllers.values()) {
    const at = c.polledAt
    if (at === undefined || now - at > QUIET_MS) continue
    if (!best || at > best.at) best = { label: c.label, at, why: 'quiet' }
  }
  return best
}

/** The browsers that let agents in now. Which tab is whose stays here: it is no one else's to read. */
export function connected(now = Date.now()): ControllerInfo[] {
  return [...controllers.values()]
    .filter((c) => now - c.lastSeen < CONNECTED_MS || !!c.waiter)
    .map(({ device, label, browser, version, caps }) => ({ device, label, browser, version, caps }))
}

/** The poll that took these commands is gone (its client went away): they wait for the next one. */
export function requeue(device: string, cmds: WireCommand[]): void {
  const c = controllers.get(device)
  if (!c || !cmds.length) return
  const live = cmds.filter((x) => pending.has(x.id))
  if (c.waiter) { const w = c.waiter; c.waiter = undefined; clearTimeout(w.timer); w.resolve(withLeft(live)) } else c.queue.unshift(...live)
}

/**
 * Stop waiting for a poll whose client went away, so nothing is handed to it, and count that
 * browser as gone until it polls again (a background that restarted polls at once; a browser
 * that quit does not, and must not take the next command).
 */
export function dropPoll(device: string, which: Promise<WireCommand[]>): void {
  const c = controllers.get(device)
  if (c?.waiter && c.waiter.promise === which) {
    clearTimeout(c.waiter.timer)
    const w = c.waiter
    c.waiter = undefined
    w.resolve([])
    c.lastSeen = 0
  }
}

/** The connected browser holding this owner's tab (the one named, else any of theirs). */
export function deviceForTab(owner: string, tab?: number): string | undefined {
  const live = new Set(connected().map((c) => c.device))
  for (const [k, o] of tabOwners) {
    if (o !== owner) continue
    const i = k.lastIndexOf(':')
    const device = k.slice(0, i)
    if (live.has(device) && (tab === undefined || Number(k.slice(i + 1)) === tab)) return device
  }
  return undefined
}

/**
 * A moment for a browser to come in: one that just turned agents on (or whose background just
 * started again) polls within a second or two, and a command sent in that gap should not fail.
 */
export async function waitConnected(ms: number): Promise<void> {
  // A browser the person disconnected does not come back by itself: no wait.
  if (lastGone()?.why === 'disconnected') return
  const until = Date.now() + ms
  while (!connected().length && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
}

/** The browser a command goes to: the one named, else the only one, else the most recent. */
export function pickController(device?: string): ControllerInfo {
  const live = connected()
  if (device) {
    const c = live.find((x) => x.device === device || x.label === device)
    if (!c) throw new BrowserError(`No browser named ${device} is connected.`, 404, 'browser_not_connected')
    return c
  }
  if (!live.length) {
    const left = lastGone()
    if (left) throw goneError(left.why, left)
    throw new BrowserError(
      'No browser reaches Walnut now: the browser with the Walnut extension is closed or has no window open, or its agents switch is off (the extension popup, Settings, "Let Walnut agents use this browser").',
      409, 'browser_not_connected')
  }
  return live.sort((a, b) => (controllers.get(b.device)!.lastSeen - controllers.get(a.device)!.lastSeen))[0]
}

/** Send one command and wait for its result. */
export function send(device: string, action: string, args: Record<string, unknown>, allow: WireCommand['allow'], timeoutMs = DEFAULT_COMMAND_MS): Promise<unknown> {
  const c = controllers.get(device)
  if (!c) return Promise.reject(new BrowserError('That browser is not connected.', 409, 'browser_not_connected'))
  const id = crypto.randomUUID()
  const cmd: WireCommand = { id, action, args, allow }
  dueAt.set(cmd, Date.now() + timeoutMs)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      const i = c.queue.indexOf(cmd)
      if (i >= 0) c.queue.splice(i, 1)
      reject(new BrowserError(`The browser did not answer within ${Math.round(timeoutMs / 1000)} s. It may still have done it: snapshot before you try again.`, 504, 'browser_timeout'))
    }, timeoutMs)
    timer.unref?.()
    pending.set(id, { device, resolve, reject, timer, ...(typeof args.tab === 'number' ? { tab: args.tab } : {}) })
    if (c.waiter) { const w = c.waiter; c.waiter = undefined; clearTimeout(w.timer); w.resolve(withLeft([cmd])) } else c.queue.push(cmd)
  })
}

// ── tabs ──

/**
 * A tab whose end is under way (Stop, an agent's close), and why: the extension's next report,
 * which may come in before the command's own answer, then ends it for that reason, not as gone.
 */
const ending = new Map<string, TabEndWhy>()

/** The tab is about to end for `why`; the returned call takes it back (the command failed). */
export function endingTab(device: string, tabId: number, why: TabEndWhy): () => void {
  const k = `${device}:${tabId}`
  ending.set(k, why)
  return () => { if (ending.get(k) === why) ending.delete(k) }
}

function forgetTab(k: string, fallback: TabEndWhy = 'gone'): void {
  const why = ending.get(k) ?? fallback
  ending.delete(k)
  const owner = tabOwners.get(k)
  const held = tabGens.has(k)
  tabOwners.delete(k)
  tabSetAt.delete(k)
  tabActedAt.delete(k)
  tabPersonAt.delete(k)
  tabGens.delete(k)
  tabGrants.delete(k)
  tabReported.delete(k)
  tabFacts.delete(k)
  if (held) holdingEnded(k)
  if (!owner) return
  const now = Date.now()
  for (const [x, e] of tabEnds) if (now - e.at > ENDED_MS) tabEnds.delete(x)
  tabEnds.set(k, { owner, at: now, why })
  if (![...tabOwners.values()].includes(owner)) ended.set(owner, { at: Date.now(), why })
  tabsChanged(owner)
}

export function ownTab(device: string, tabId: number, owner: string, facts?: TabFacts): void {
  const k = `${device}:${tabId}`
  const before = tabOwners.get(k)
  tabOwners.set(k, owner)
  tabSetAt.set(k, Date.now())
  if (before !== owner || !tabGens.has(k)) newGen(k)
  if (facts) tabFacts.set(k, { ...tabFacts.get(k), ...cleanFacts(facts) })
  // Known from this answer: a report read before it may still lack the tab.
  tabReported.delete(k)
  if (before !== owner) {
    ended.delete(owner)
    if (before && ![...tabOwners.values()].includes(before)) ended.set(before, { at: Date.now(), why: 'gone' })
    tabsChanged(before)
    tabsChanged(owner)
  }
}

export function releaseTab(device: string, tabId: number, why: TabEndWhy = 'gone'): void {
  forgetTab(`${device}:${tabId}`, why)
}

/** Which holding of the tab this is now (undefined: nobody holds it). */
export function tabGen(device: string, tabId: number): number | undefined {
  return tabGens.get(`${device}:${tabId}`)
}

/** Release the tab only if `owner` still holds it in the same holding `gen`: true when it did. */
export function releaseTabIf(device: string, tabId: number, owner: string, gen: number | undefined, why: TabEndWhy = 'gone'): boolean {
  const k = `${device}:${tabId}`
  if (tabOwners.get(k) !== owner || tabGens.get(k) !== gen) return false
  forgetTab(k, why)
  return true
}

export interface ViewTab extends TabFacts {
  device: string
  /** "Walnut extension (Chrome on Mac)". */
  browser: string
  tab: number
  /** The browser polled within CONNECTED_MS (a frame can be asked for). */
  connected: boolean
  /** It can take pictures (the extension has the screenshot permission). */
  pictures: boolean
  /** Its frames of a covered window say whether live pictures could show it, and it opens the page that turns them on (view_grant). */
  liveGrant: boolean
}

/**
 * An owner's browser tabs as the task's Browser view shows them, and, with none left, why the
 * last one went (half an hour). Title, address and window come from the extension's own reports.
 */
export function viewOf(owner: string, now = Date.now()): { tabs: ViewTab[]; ended?: { at: string; why: TabEndWhy } } {
  const live = new Set(connected(now).map((c) => c.device))
  const tabs: ViewTab[] = []
  for (const [k, o] of tabOwners) {
    if (o !== owner) continue
    const i = k.lastIndexOf(':')
    const device = k.slice(0, i)
    const c = controllers.get(device)
    tabs.push({ device, browser: c?.label ?? device, tab: Number(k.slice(i + 1)), connected: live.has(device), pictures: !!c?.caps.includes('screenshot'), liveGrant: !!c?.caps.includes('live-pictures'), ...tabFacts.get(k) })
  }
  if (tabs.length) return { tabs }
  const e = ended.get(owner)
  if (e && now - e.at > ENDED_MS) ended.delete(owner)
  return { tabs, ...(e && now - e.at <= ENDED_MS ? { ended: { at: new Date(e.at).toISOString(), why: e.why } } : {}) }
}

export function tabOwner(device: string, tabId: number): string | undefined {
  return tabOwners.get(`${device}:${tabId}`)
}

/** How the tab ended and whose it was, within the last half hour (undefined: held now, or not known). */
export function tabEndOf(device: string, tabId: number, now = Date.now()): { owner: string; why: TabEndWhy } | undefined {
  const k = `${device}:${tabId}`
  const e = tabEnds.get(k)
  if (!e || tabOwners.has(k) || now - e.at > ENDED_MS) return undefined
  return { owner: e.owner, why: e.why }
}

/** The browser of the owner's tab that ended most recently (the last half hour), for a reopen of its page. */
export function lastDeviceOf(owner: string, now = Date.now()): string | undefined {
  let best: { device: string; at: number } | undefined
  for (const [k, e] of tabEnds) {
    if (e.owner !== owner || now - e.at > ENDED_MS) continue
    if (!best || e.at > best.at) best = { device: k.slice(0, k.lastIndexOf(':')), at: e.at }
  }
  return best?.device
}

export function tabsOf(device: string, owner: string): number[] {
  const out: number[] = []
  for (const [k, o] of tabOwners) if (o === owner && k.startsWith(`${device}:`)) out.push(Number(k.slice(device.length + 1)))
  return out
}

export function _resetBrowserHubForTesting(): void {
  for (const c of controllers.values()) if (c.waiter) { clearTimeout(c.waiter.timer); c.waiter.resolve([]) }
  controllers.clear()
  for (const p of pending.values()) clearTimeout(p.timer)
  pending.clear()
  tabOwners.clear()
  tabSetAt.clear()
  tabActedAt.clear()
  tabPersonAt.clear()
  tabGens.clear()
  tabGrants.clear()
  tabReported.clear()
  tabFacts.clear()
  ended.clear()
  tabEnds.clear()
  ending.clear()
  gone.clear()
  polledDevices.clear()
}

/** Tests: what a restart does to the hub (no browser, no tab known, a fresh boot), its listeners kept. */
export function _forgetBrowserHubForRestart(): void {
  _resetBrowserHubForTesting()
  bootAt = Date.now()
}
