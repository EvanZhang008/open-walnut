/**
 * Agents in the person's own browser (core/browser-control/hub.ts):
 *
 *   POST /api/v1/browser/poll     the extension asks for work (its device token only)
 *   POST /api/v1/browser/result   the extension answers one command
 *   POST /api/v1/browser/off      the extension stopped letting agents in
 *   POST /api/v1/browser/act      an agent's command: { action, tab?, device?, ...args }
 *   GET  /api/v1/browser/status   connected browsers, the site setting, the allowed sites
 *   PUT  /api/v1/browser/settings the person's choice: { mode?, removeSite?, replayDays? }
 *   GET  /api/v1/browser/panel    { panel, askPanel, extension: { version, build } }: the build Walnut ships
 *                                 (an extension asking with its token says its own: ?version&build&install)
 *   POST /api/v1/browser/extension/setup { browser } → { dir, build, copied, opened }
 *
 * A site an agent has not used before asks the person first (a Walnut approval), unless they
 * let agents use any site; the act answers 202 `needs_ok` with the approval, and the same act
 * after the person approved goes through. Walnut's own pages and the browser's are never an
 * agent's (the extension refuses them as well).
 */
import os from 'node:os'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { sandboxUntrustedDoc } from '../untrusted-doc.js'
import { isPersonCaller } from './person-caller.js'
import { WHERE_ASKED, askEndOf, askOpenWords, type AskEnd } from '../../core/approvals/types.js'
import { WITHDRAW_WORDS } from '../../core/approvals/withdraw.js'
import { fromThisMachine } from '../middleware/local-trust.js'
import { ambientTestRun } from '../../core/test-run.js'
import { log } from '../../logging/index.js'
import { startTabTidy, _stopTabTidyForTesting, type TidyDeps } from './browser-tab-tidy.js'
import { openAsk } from '../../core/browser-control/sign-in-ask.js'
import { siteKey } from '../../core/vault/url-match.js'
import { keptMap } from '../../core/kept-asks.js'
import { onCredentialsRevoked } from '../../core/device-auth.js'
import { mountBrowserView, _resetBrowserViewForTesting } from './browser-view-v1.js'
import { missingIsNull } from '../../lib/id-ref.js'
import { IS_DEMO } from '../../constants.js'
import { sendBrowserAnswer, sendBrowserRefusal } from './browser-refusal.js'

export const browserV1Router = Router()

browserV1Router.get('/browser/security-alert', async (req, res, next) => {
  try {
    const { checkSecurityAlert, SecurityAlertError } = await import('../../core/browser-control/security-alert.js')
    const { isFollower } = await import('../../core/server-role.js')
    if (isFollower()) { res.status(503).json({ status: 'unavailable', actions: [], next: 'Ask the owning task or supervisor to check on the primary.' }); return }
    try { res.json(await checkSecurityAlert(req.query)) }
    catch (error) {
      if (error instanceof SecurityAlertError) { sendBrowserAnswer(res, error.status, { error: error.message, code: error.code }); return }
      throw error
    }
  } catch (error) { next(error) }
})


const hub = () => import('../../core/browser-control/hub.js')

/**
 * Where Walnut itself answers, besides this machine's loopback (the extension knows that one):
 * its tunnel, the cloud companion, this Mac's LAN and Tailscale addresses. A page there is the
 * person's Walnut, so no agent opens it, whatever it serves (the app, JSON, a file).
 */
let ownCache: { at: number; list: string[] } | null = null
async function walnutAddresses(req: Request): Promise<string[]> {
  if (ownCache && Date.now() - ownCache.at < 60_000) return ownCache.list
  const out = new Set<string>()
  const add = (u: string | undefined, withPort: boolean) => {
    if (!u) return
    try { const x = new URL(u); out.add(withPort && x.port ? `${x.hostname}:${x.port}` : x.hostname) } catch { /* not a URL */ }
  }
  try {
    const { currentExposeStatus } = await import('../../core/expose/status.js')
    add(currentExposeStatus().url, false)
  } catch { /* no tunnel */ }
  try {
    const p = await import('../../core/pairing-targets.js')
    add((await p.getCloudPairingEndpointAsync())?.origin, false)
    const port = req.socket.localPort ?? 0
    for (const t of await p.getPairingTargets(ownUrl(req)!, port)) add(t.origin, t.kind !== 'cloud')
  } catch { /* none known */ }
  ownCache = { at: Date.now(), list: [...out].slice(0, 50) }
  return ownCache.list
}

function isWalnutAddress(list: string[], url: string): boolean {
  try {
    const u = new URL(url)
    return list.includes(u.hostname) || list.includes(`${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`)
  } catch { return false }
}
const sites = () => import('../../core/browser-control/sites.js')

async function run(res: Response, next: NextFunction, work: () => Promise<unknown>): Promise<void> {
  try {
    const out = await work()
    if (res.headersSent) return
    res.json(out)
  } catch (err) {
    const { BrowserError } = await hub()
    if (err instanceof BrowserError) { sendBrowserRefusal(res, err); return }
    next(err)
  }
}

/** The extension's own device (extension-<hex>), from its token. */
function extensionOf(req: Request, res: Response): string | null {
  const d = (req as Request & { deviceName?: string }).deviceName
  if (d && /^extension-[0-9a-f]{6}$/.test(d)) return d
  res.status(403).json({ error: 'Only the Walnut browser extension polls here, with its own token.', code: 'not_extension' })
  return null
}

/** A person, not an agent: what agents may do in the browser is theirs to set. */
function personOnly(req: Request, res: Response): boolean {
  const ok = isPersonCaller(req)
  if (!ok) res.status(403).json({ error: 'Only a person changes which sites agents may use in their browser.', code: 'human_only' })
  return ok
}

async function deviceLabel(device: string): Promise<string> {
  try {
    const { listDevices } = await import('../../core/device-auth.js')
    const d = (await listDevices()).find((x) => x.name === device) as { info?: { deviceName?: string } } | undefined
    return d?.info?.deviceName || device
  } catch { return device }
}

/** One share-change waker per local browser (screen-share.ts). */
const shareWakers = new Map<string, () => void>()
function localShareWake(device: string, wake: () => void, on: (fn: () => void) => () => void): void {
  if (!shareWakers.has(device)) shareWakers.set(device, on(wake))
}

/**
 * The page Walnut opens a quit or windowless browser with (browser-wake.ts): the extension turns
 * its tab into the keeper and takes the window to the Dock (profile-keeper.ts). Static words only.
 */
browserV1Router.get('/browser/woke', (_req, res) => {
  // Sandboxed like any document Walnut serves: the page needs no script.
  sandboxUntrustedDoc(res, 'text/html')
  res.type('html').send('<!doctype html><meta charset="utf-8"><title>Walnut</title><p style="font:15px -apple-system,system-ui,sans-serif;margin:48px">Walnut opened this window so its agents can use this browser. It goes to the Dock by itself.</p>')
})

browserV1Router.post('/browser/poll', (req, res, next) => {
  const device = extensionOf(req, res)
  if (!device) return
  // A browser is here: Walnut tidies the tabs tasks no longer use (browser-tab-tidy.ts).
  startTabTidy(tidyDeps)
  void run(res, next, async () => {
    const b = (req.body ?? {}) as { browser?: unknown; version?: unknown; build?: unknown; caps?: unknown; tabs?: unknown; waitMs?: unknown }
    const h = await hub()
    ;(await import('../../core/browser-control/extension-seen.js')).noteExtension(device, b)
    // Each agent tab, who holds it, and where it is (address, title, window: the task's Browser view; hub.ts cuts them to size).
    const tabs = Array.isArray(b.tabs) ? (b.tabs as Array<{ id?: unknown; owner?: unknown; grant?: unknown; url?: unknown; title?: unknown; window?: unknown; windowState?: unknown; driving?: unknown }>)
      .filter((t) => typeof t?.id === 'number' && typeof t?.owner === 'string')
      .map((t) => ({
        id: t.id as number, owner: t.owner as string,
        ...(typeof t.grant === 'string' ? { grant: t.grant } : {}),
        ...(typeof t.url === 'string' ? { url: t.url } : {}),
        ...(typeof t.title === 'string' ? { title: t.title } : {}),
        ...(t.window === 'agent' || t.window === 'person' ? { window: t.window as 'agent' | 'person' } : {}),
        ...(typeof t.windowState === 'string' ? { windowState: t.windowState } : {}),
        ...(t.driving === true ? { driving: true } : {}),
      })).slice(0, 200) : undefined
    const label = await deviceLabel(device)
    // The extension's own origin keeps it from being a trusted local caller; only where it runs counts here.
    const local = fromThisMachine(req)
    // A browser on this machine Walnut may open again itself when it goes quiet (browser-wake.ts).
    if (local) void (await import('../../core/browser-control/browser-wake.js')).noteLocalBrowser(device, (b as { id?: unknown }).id, b.browser, { caps: b.caps }).catch(() => undefined)
    // A change of the share state answers this browser's waiting poll at once.
    const share = await import('../../core/browser-control/screen-share.js')
    if (local) localShareWake(device, () => h.wake(device), share.onScreenShareChange)
    // The reader starts with the first poll, not after its wait (a share then is heard at once).
    void share.shareStateForPoll(local).catch(() => undefined)
    let gone = false
    let polling: Promise<import('../../core/browser-control/hub.js').WireCommand[]> | undefined
    res.on('close', () => { if (!res.writableFinished) { gone = true; if (polling) h.dropPoll(device, polling) } })
    // Gone before it asked: nothing is handed to it.
    if (res.destroyed || req.socket.destroyed) return undefined
    polling = h.poll({
      device,
      label,
      browser: typeof b.browser === 'string' ? b.browser.slice(0, 40) : 'browser',
      version: typeof b.version === 'string' ? b.version.slice(0, 40) : '',
      caps: Array.isArray(b.caps) ? b.caps.filter((c): c is string => typeof c === 'string').slice(0, 20) : [],
      ...(tabs ? { tabs } : {}),
    }, typeof b.waitMs === 'number' ? b.waitMs : undefined)
    const commands = await polling
    // The extension stopped listening (its background was stopped): the next poll takes them.
    if (gone) { h.requeue(device, commands); return undefined }
    // A browser on this machine hears whether its screen is shared (screen-share.ts): it keeps the agent window minimized then.
    const shared = await share.shareStateForPoll(local)
    return { commands, ...(shared === undefined ? {} : { screenShared: shared }) }
  })
})

browserV1Router.post('/browser/result', (req, res, next) => {
  const device = extensionOf(req, res)
  if (!device) return
  void run(res, next, async () => {
    const b = (req.body ?? {}) as { id?: unknown; ok?: unknown; result?: unknown; error?: { message?: string; code?: string; extra?: Record<string, unknown> } }
    const taken = (await hub()).answer(device, String(b.id ?? ''), b.ok === true, b.result, b.error)
    // A step out of time says where its time went: kept in the log, for the next slow site.
    if (b.ok !== true && typeof b.error?.extra?.phase === 'string') log.web.info('browser step out of time', { device, taken, code: b.error.code, extra: b.error.extra })
    return { ok: taken }
  })
})

// A device removed (the extension's Disconnect, Settings, `walnut device revoke`): its browser is
// gone at once, and an agent's next command says the person disconnected it (no wait for a poll).
onCredentialsRevoked((names) => {
  void hub().then((h) => { for (const n of names) h.disconnect(n, 'disconnected') }).catch(() => undefined)
  void import('../../core/browser-control/browser-wake.js').then((w) => Promise.all(names.map((n) => w.noteLocalGone(n, 'disconnected')))).catch(() => undefined)
  void import('../../core/browser-control/extension-seen.js').then((x) => { for (const n of names) x.forgetExtension(n) }).catch(() => undefined)
})

browserV1Router.post('/browser/off', (req, res, next) => {
  const device = extensionOf(req, res)
  if (!device) return
  void run(res, next, async () => {
    // `why: disconnected`: the extension is about to forget this Walnut (its Disconnect).
    const why = (req.body as { why?: unknown } | undefined)?.why === 'disconnected' ? 'disconnected' : 'off'
    ;(await hub()).disconnect(device, why)
    // Theirs, across a restart too: Walnut never opens this browser again until it polls (browser-wake.ts).
    await (await import('../../core/browser-control/browser-wake.js')).noteLocalGone(device, why)
    log.web.info('browser control off', { device, why })
    return { ok: true }
  })
})

browserV1Router.get('/browser/status', (_req, res, next) => {
  void run(res, next, async () => {
    const f = await (await sites()).readSites()
    const h = await hub()
    const left = h.lastGone()
    const replay = await import('../../core/browser-control/replay-store.js')
    // What Walnut ships, and what each connected extension last said it runs (Settings shows installed, up to date, how it updates).
    const shipped = await (await import('../../core/browser-control/extension-install.js')).bundledExtension()
    const extensions = (await import('../../core/browser-control/extension-seen.js')).extensionsSeen().map((e) => ({ ...e, at: new Date(e.at).toISOString() }))
    return { browsers: h.connected(), extension: shipped, extensions, mode: f.mode, sites: f.sites, replayDays: f.replayDays, replayBytes: await replay.replayBytes(), ...(left ? { gone: { label: left.label, at: new Date(left.at).toISOString(), why: left.why } } : {}), wakes: await (await import('../../core/browser-control/browser-wake.js')).wakeAvailableNow().catch(() => false) }
  })
})

browserV1Router.put('/browser/settings', (req, res, next) => {
  if (!personOnly(req, res)) return
  void run(res, next, async () => {
    const s = await sites()
    const b = (req.body ?? {}) as { mode?: unknown; removeSite?: unknown; replayDays?: unknown }
    let f = await s.readSites()
    if (b.mode === 'ask' || b.mode === 'any') f = await s.setMode(b.mode)
    if (typeof b.removeSite === 'string' && b.removeSite) f = await s.removeSite(b.removeSite)
    const replay = await import('../../core/browser-control/replay-store.js')
    if (b.replayDays !== undefined) {
      if (!(replay.REPLAY_DAY_CHOICES as readonly unknown[]).includes(b.replayDays)) {
        res.status(400).json({ error: `replayDays is one of ${replay.REPLAY_DAY_CHOICES.join(', ')} (0: off).`, code: 'bad_request' })
        return undefined
      }
      const before = f.replayDays
      f = await s.setReplayDays(b.replayDays as number)
      // What is now too old goes at once, not at the next hour (and the pill's counts are read again).
      await replay.sweepReplays()
      log.web.info('browser replay days set', { days: f.replayDays, before })
    }
    return { mode: f.mode, sites: f.sites, replayDays: f.replayDays, replayBytes: await replay.replayBytes() }
  })
})

// ── the side panel ──

/**
 * The side panel asks whether this Walnut has it (an older one answers 404), and the extension
 * which build of it Walnut ships: a folder Walnut set up (extension-install.ts) is brought up to
 * that build first, so the extension can reload itself from it. `askPanel: 2`: the panel view
 * opens as Walnut's own Ask (its drawer of asks, the key button the extension draws its vault
 * popover for), and the toolbar popup opens on it too; an extension that sees no such field keeps
 * its older panel (Ask, Tasks and Passwords tabs) and its vault popup.
 */
browserV1Router.get('/browser/panel', (req, res, next) => {
  void run(res, next, async () => {
    // The extension's own update check says what it runs (extension-seen.ts); the side panel's page asks with no device token.
    const device = (req as Request & { deviceName?: string }).deviceName
    if (device && /^extension-[0-9a-f]{6}$/.test(device)) (await import('../../core/browser-control/extension-seen.js')).noteExtension(device, req.query)
    const x = await import('../../core/browser-control/extension-install.js')
    const bundled = await x.bundledExtension()
    if (bundled && !ambientTestRun()) {
      const done = await x.refreshInstalled(undefined, undefined, ownUrl(req)).catch((err: unknown) => { log.web.warn('browser extension folder refresh failed', { error: err instanceof Error ? err.message : String(err) }); return [] })
      if (done.length) log.web.info('browser extension folder brought up to this build', { browsers: done, build: bundled.build })
    }
    // `folder`: the id the marker in a folder this Walnut keeps carries (only such a copy reloads itself).
    const folder = bundled ? await x.folderId() : null
    return { panel: 1, askPanel: 2, ...(bundled ? { extension: { ...bundled, ...(folder ? { folder } : {}) } } : {}) }
  })
})

/** This server as the extension on this machine reaches it. */
const ownUrl = (req: Request) => (req.socket.localPort ? `http://${IS_DEMO ? '127.0.0.1' : 'localhost'}:${req.socket.localPort}` : undefined)

/**
 * Settings, Browser extension, Set up in Chrome: the extension into its folder on this machine,
 * the folder's path copied and the browser's extensions page opened (on a Mac), so the person
 * only turns on Developer mode and picks the folder. Never in a test run: it is the person's
 * own machine and browser.
 */
browserV1Router.post('/browser/extension/setup', (req, res, next) => {
  void run(res, next, async () => {
    const h = await hub()
    if (ambientTestRun()) throw new h.BrowserError('A test run does not set up the person\'s browser.', 409, 'test_run')
    const browser = (req.body as { browser?: unknown } | undefined)?.browser
    const x = await import('../../core/browser-control/extension-install.js')
    if (browser !== 'chrome' && browser !== 'firefox') throw new h.BrowserError('browser must be chrome or firefox', 400, 'bad_request')
    if (!(await x.bundledExtension())) throw new h.BrowserError('This Walnut was built without the browser extension.', 404, 'no_extension_build')
    const { dir, build } = await x.installExtension(browser, undefined, undefined, ownUrl(req))
    const { copied, opened } = await x.openForSetup(browser, dir)
    log.web.info('browser extension set up', { browser, dir, build, copied, opened })
    return { dir, build, copied, opened }
  })
})

/** A page the person asks about in the side panel: its text goes into a file the ask names. */
browserV1Router.post('/browser/page', (req, res, next) => {
  void run(res, next, async () => {
    const { cleanPageText, savePageText } = await import('../../core/browser-control/page-context.js')
    const page = cleanPageText(req.body)
    if (!page) { res.status(400).json({ error: 'A web page address and its text are needed.', code: 'bad_request' }); return undefined }
    const { WALNUT_HOME } = await import('../../constants.js')
    return { file: await savePageText(page, WALNUT_HOME) }
  })
})

/**
 * The person let the ask in their side panel act in the tab they are on (their click in the
 * extension's own panel): the tab becomes that task's agent tab. Its site is allowed for that
 * tab alone (the extension holds that), never added to the sites every agent may open.
 */
browserV1Router.post('/browser/adopt', (req, res, next) => {
  const device = extensionOf(req, res)
  if (!device) return
  void run(res, next, async () => {
    const h = await hub()
    const b = (req.body ?? {}) as { tab?: unknown; task?: unknown; url?: unknown }
    const tab = typeof b.tab === 'number' && Number.isInteger(b.tab) && b.tab >= 0 ? b.tab : undefined
    const taskId = typeof b.task === 'string' ? b.task.slice(0, 100) : ''
    const url = typeof b.url === 'string' ? b.url.slice(0, 4000) : ''
    if (tab === undefined || !taskId) throw new h.BrowserError('A tab and a task are needed.', 400, 'bad_request')
    const { getTask } = await import('../../core/task-manager.js')
    if (!(await getTask(taskId).catch(missingIsNull))) throw new h.BrowserError('No such task.', 404, 'task_not_found')
    const s = await sites()
    const site = s.siteOf(url)
    if (!site) throw new h.BrowserError('Agents use web pages only (http or https).', 400, 'not_a_web_page')
    if (isWalnutAddress(await walnutAddresses(req), url)) throw new h.BrowserError('Agents never use Walnut\'s own pages in the browser.', 403, 'walnut_page')
    const owner = `task:${taskId}`
    h.ownTab(device, tab, owner)
    handed.set(tabKey(device, tab), { owner, site })
    lastTab.set(owner, { device, tab })
    log.web.info('browser tab adopted', { device, tab, owner, site })
    return { ok: true, tab, site }
  })
})

// ── an agent's command ──

export const ACTIONS = [
  'tabs', 'open', 'navigate', 'back', 'close', 'snapshot', 'text', 'find', 'form_values', 'click', 'hover', 'type', 'fill_form', 'select', 'press',
  'scroll', 'wait', 'screenshot', 'upload', 'downloads', 'take', 'fill_login', 'fill_code', 'dialog', 'evaluate',
  'network', 'network_body', 'network_request_body', 'console', 'resize', 'request_sign_in', 'drag', 'zoom', 'click_label',
] as const
type Action = typeof ACTIONS[number]
/** Actions that go to a page, so the page's site must be allowed. */
export const ON_TAB = new Set<Action>([
  'navigate', 'back', 'close', 'snapshot', 'text', 'find', 'form_values', 'click', 'hover', 'type', 'fill_form', 'select', 'press', 'scroll', 'wait',
  'screenshot', 'upload', 'fill_login', 'fill_code', 'dialog', 'evaluate', 'network', 'network_body', 'network_request_body', 'console', 'resize', 'request_sign_in',
  'drag', 'zoom', 'click_label',
])
/** Actions whose step may buy, send or delete (the page judges; outward-asks.ts asks the person): a drag's press and release, a dialog's OK too. */
const OUTWARD_ACTS = new Set<Action>(['click', 'press', 'type', 'drag', 'dialog'])
/** Steps the Browser replay keeps a picture of (replay-store.ts): the ones that change the page. */
export const REPLAY_ACTS = new Set<Action>(['open', 'navigate', 'back', 'click', 'hover', 'type', 'fill_form', 'select', 'press', 'scroll', 'drag', 'upload', 'dialog'])
/** Actions the extension answers for the owner as a whole (its tabs, its downloads, a tab to take). */
export const FOR_OWNER = new Set<Action>(['tabs', 'downloads', 'take'])
const TIMEOUT: Partial<Record<Action, number>> = { open: 45_000, navigate: 45_000, back: 30_000, wait: 40_000, screenshot: 30_000, zoom: 30_000, downloads: 40_000, take: 30_000, network_body: 30_000, network_request_body: 30_000 }
/** A full-page screenshot scrolls through the page, two captures a second. */
const FULL_SCREENSHOT_MS = 50_000
/** The tab each owner used last: the browser its next command goes to (never which tab: tab-words.ts). */
const lastTab = new Map<string, { device: string; tab: number }>()
/** Who last acted for each owner: the asker of what Walnut asks the person for it (a sign-in of theirs: sign-in-ring.ts). */
const lastRequester = new Map<string, import('../../core/approvals/types.js').ApprovalRequester>()
async function requesterFor(owner: string): Promise<import('../../core/approvals/types.js').ApprovalRequester> {
  const known = lastRequester.get(owner)
  if (known) return known
  // After a restart, before the task's next step: its task, by name.
  const out: import('../../core/approvals/types.js').ApprovalRequester = { host: os.hostname() || 'this computer', local: true }
  if (owner.startsWith('task:')) {
    out.taskId = owner.slice(5)
    try { out.taskTitle = (await (await import('../../core/task-manager.js')).getTask(out.taskId)).title } catch { /* a task gone since: the id is enough */ }
  } else if (owner.startsWith('session:')) out.sessionId = owner.slice(8)
  return out
}
/**
 * The tabs the person handed over from the side panel, and the site each was on: an agent may go
 * on in that site in that tab with no ask (the extension allows it there alone too), while the
 * tab is still the task's.
 */
const handed = new Map<string, { owner: string; site: string }>()
const tabKey = (device: string, tab: number) => `${device}\0${tab}`
/** A site an owner asked the person for, until it is decided (kept across a restart: core/kept-asks.ts). */
const siteAsks = keptMap<{ id: string; at: number; until?: number }>('browser-site-asks')
/** A site the person refused an owner, until when. */
const siteDenied = keptMap<number>('browser-site-denied')
/**
 * A site ask is open until the person answers (its approval's end: `until`; one an older Walnut kept
 * has none and was open 10 minutes), and its answer is kept 50 minutes more for the agent's next
 * call, so a pending ask is never asked a second time.
 */
const SITE_ASK_MS = 10 * 60_000
function sweepSites(now = Date.now()): void {
  for (const [k, a] of siteAsks) if (now > (a.until ?? a.at + SITE_ASK_MS) + 5 * SITE_ASK_MS) siteAsks.delete(k)
  for (const [k, until] of siteDenied) if (until <= now) siteDenied.delete(k)
}

/**
 * The site is allowed, or the person is asked: approved → allowed from now on (and this act
 * goes through); still pending → the same ask again (held up to `wait_ms` for the answer);
 * denied → refused, and not asked again for an hour.
 */
async function siteGate(req: Request, owner: string, url: string, holdMs: number): Promise<{ ok: true } | { ok: false; status: number; body: Record<string, unknown> }> {
  const s = await sites()
  const site = s.siteOf(url)
  if (!site) return { ok: false, status: 400, body: { error: 'Agents use web pages only (http or https).', code: 'not_a_web_page' } }
  if (s.isAllowed(await s.readSites(), url)) return { ok: true }
  const key = `${owner}\0${site}`
  const denied = { ok: false as const, status: 403, body: { error: `The person did not let agents use ${site}. Do not ask again unless they say so.`, code: 'site_denied', site } }
  sweepSites()
  if ((siteDenied.get(key) ?? 0) > Date.now()) return denied
  const store = await import('../../core/approvals/store.js')
  let id = siteAsks.get(key)?.id
  let a = id ? await store.getApproval(id) : undefined
  if (!a || (a.status !== 'pending' && a.status !== 'approved' && a.status !== 'denied')) {
    const { requesterOf } = await import('./approvals-v1.js')
    const requester = await requesterOf(req, (req.body ?? {}) as Record<string, unknown>)
    const made = await store.createApproval({
      what: `Let Walnut agents use ${site} in your browser?`,
      detail: `${requester.taskTitle ? `"${requester.taskTitle}" wants to open ${url}` : `An agent wants to open ${url}`} in the Walnut agent window of your browser. `
        + `Approve once and agents may use ${site} until you remove it in Settings, Browser extension.`,
      detailRole: 'summary',
      // Open until the person answers, while they are away too; the asking session is told the answer.
      outsideSwitch: true, timeoutMs: SITE_ASK_MS, untilBack: true, requester, testRun: ambientTestRun(),
    })
    id = made.approval.id
    siteAsks.set(key, { id, at: Date.now(), until: askEndOf(made.approval).until })
    a = await store.getApproval(id)
  }
  // The asker may hold for the answer (wait_ms), a second at a time.
  const until = Date.now() + Math.max(0, Math.min(holdMs, Number((req.body as { wait_ms?: unknown } | undefined)?.wait_ms) || 0))
  while (a?.status === 'pending' && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000))
    a = await store.getApproval(id!)
  }
  // This call hands the agent the answer itself: its session needs no note about it (tell-asker.ts).
  if (a && (a.status === 'approved' || a.status === 'denied')) await store.noteAskerRead(a.id)
  if (a?.status === 'approved') {
    siteAsks.delete(key)
    await s.allowSite(site, `approval:${id}`)
    return { ok: true }
  }
  if (a?.status === 'denied') {
    siteAsks.delete(key)
    siteDenied.set(key, Date.now() + 60 * 60_000)
    return denied
  }
  return { ok: false, status: 202, body: needsOk(site, id!, a ? askEndOf(a) : undefined) }
}

function needsOk(site: string, approvalId: string, end?: AskEnd): Record<string, unknown> {
  return {
    // `request` as every other wait answers it: the next call names the ask it waits on.
    status: 'needs_ok', site, approvalId, request: approvalId,
    ...(end ? { expiresAt: new Date(end.until).toISOString(), ...(end.untilBack ? { untilBack: true } : {}) } : {}),
    error: `Waiting for the person to let agents use ${site} (a notification on their Mac and phone).${end ? ` ${askOpenWords(end)}` : ''} ${WITHDRAW_WORDS(approvalId)}`,
    code: 'site_needs_ok',
  }
}

/** The whole act answers within this, under the op's own 75 s. */
const ACT_BUDGET_MS = 70_000

browserV1Router.post('/browser/act', (req, res, next) => {
  void run(res, next, async () => {
    const deadline = Date.now() + ACT_BUDGET_MS
    const left = () => deadline - Date.now()
    let b = (req.body ?? {}) as Record<string, unknown>
    const h = await hub()
    if (!ACTIONS.includes(String(b.action ?? '') as Action)) throw new h.BrowserError(`Unknown action "${String(b.action ?? '')}". One of: ${ACTIONS.join(', ')}.`, 400, 'bad_action')
    // A number from an annotated screenshot is a click on its element: the same click everywhere (an ask for the person's yes included).
    if (b.action === 'click_label') {
      if (typeof b.label !== 'number' || !Number.isInteger(b.label) || b.label < 1) throw new h.BrowserError('click_label takes label: a number from screenshot with annotate.', 400, 'bad_request')
      b = { ...b, action: 'click' }
    }
    const action = String(b.action) as Action
    // What a test run does must stay inside Walnut: the person's browser is not.
    if (ambientTestRun()) throw new h.BrowserError('A test run does not use the person\'s browser.', 409, 'test_run')
    const { requesterOf } = await import('./approvals-v1.js')
    const requester = await requesterOf(req, b)
    // A task's tabs are its own; a caller Walnut cannot place (a script, an agent outside a
    // task) shares one set of tabs apart from the person's own.
    const owner = requester.taskId ? `task:${requester.taskId}` : requester.sessionId ? `session:${requester.sessionId}`
      : isPersonCaller(req) ? 'person' : 'agent'
    lastRequester.set(owner, requester)
    const s = await sites()
    const args = (await import('../../core/browser-control/act-args.js')).cleanArgs(b)

    let tab: number | undefined = typeof b.tab === 'number' ? b.tab : typeof b.tab === 'string' && /^\d+$/.test(b.tab) ? Number(b.tab) : undefined
    // A tab is in one browser: its commands go there, whichever browser polled last.
    const last = lastTab.get(owner)
    const live = new Set(h.connected().map((x) => x.device))
    const lastHolds = !!last && live.has(last.device) && h.tabOwner(last.device, tab ?? last.tab) === owner
    const held = typeof b.device === 'string' ? undefined
      : lastHolds ? last!.device
        : ON_TAB.has(action) || action === 'tabs' || action === 'downloads' ? h.deviceForTab(owner, action === 'downloads' ? undefined : tab) : undefined
    // Walnut restarted a moment ago (a deploy) and no browser has reported its tabs again: a call
    // that names its ask waits for the browser instead of being refused (core/kept-asks.ts).
    if (typeof b.request === 'string' && b.request && h.awaitingFirstReport()) {
      const until = Date.now() + Math.max(0, Math.min(25_000, Number(b.wait_ms) || 0, left() - 5000))
      while (h.awaitingFirstReport() && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
      if (h.awaitingFirstReport()) {
        res.status(202).json({
          status: 'needs_ok', code: 'browser_reconnecting', request: b.request.slice(0, 100),
          error: 'Walnut restarted a moment ago and waits for the browser to connect again; the ask still stands',
        })
        return undefined
      }
    }
    if (!h.connected().length) await h.waitConnected(3000)
    // Quit, or its profile has no window: Walnut opens it itself and waits for it (browser-wake.ts).
    const want = typeof b.device === 'string' ? b.device : held
    await (await import('../../core/browser-control/browser-wake.js')).wakeIfQuiet(h, left(), want ? { want } : {})
    const c = h.pickController(typeof b.device === 'string' ? b.device : held)
    if (ON_TAB.has(action)) {
      const tw = await import('../../core/browser-control/tab-words.js')
      if (tab === undefined) {
        // Never a guess (the tab used last was another executor's: tab-words.ts): the task's only
        // tab, else the task's tabs listed, in every connected browser.
        const mine = h.viewOf(owner).tabs.filter((t) => t.connected && (typeof b.device !== 'string' || t.device === c.device))
        if (mine.length > 1) throw new h.BrowserError(tw.whichTabWords(mine), 400, 'which_tab', { tabs: mine.map((t) => t.tab) })
        tab = tw.defaultTab(h.tabsOf(c.device, owner))
        if (tab === undefined) throw new h.BrowserError('Open a page first (action "open"): agents act only in tabs they opened.', 400, 'which_tab', { tabs: [] })
      }
      const o = h.tabOwner(c.device, tab)
      if (o !== owner) throw new h.BrowserError(o ? 'That tab belongs to another task: tabs lists yours, open <url> starts a new one.' : tw.notYourTabWords(tab, h.tabEndOf(c.device, tab), owner), 403, 'not_your_tab')
      args.tab = tab
    }
    // What an older extension would get wrong is refused before it reaches it (input-v2.ts).
    const v2 = await import('../../core/browser-control/input-v2.js')
    const needs = v2.needsInputV2(action, args)
    if (needs && !h.hasCap(c.device, v2.INPUT_V2)) throw new h.BrowserError(v2.outdatedWords(needs, c.label), 409, 'extension_outdated', { needs })
    // A trusted upload of a file on the browser's machine: the person says yes to the files that are
    // not the task's own downloads (upload-grants.ts), and only those go with it (`granted_paths`).
    if (action === 'upload' && args.trusted === true && Array.isArray(args.paths) && args.paths.length && h.hasCap(c.device, 'upload-granted')) {
      const held = await uploadGate(req, res, b, args, { device: c.device, owner, tab, requester, left })
      if (held) return undefined
    }
    // The person signs in themselves (Take over in the task's Browser view), the agent waits: never a request to the page.
    if (action === 'request_sign_in') return signInAct(res, b, { device: c.device, label: c.label, owner, tab: tab!, left: left() })
    const own = await walnutAddresses(req)
    if ((action === 'open' || action === 'navigate') && typeof args.url === 'string') {
      if (isWalnutAddress(own, args.url)) throw new h.BrowserError('Agents never use Walnut\'s own pages in the browser: use Walnut\'s ops instead.', 403, 'walnut_page')
      const given = tab !== undefined ? handed.get(tabKey(c.device, tab)) : undefined
      const inHanded = action === 'navigate' && given?.owner === owner && given.site === s.siteOf(args.url)
      if (!inHanded) {
        const g = await siteGate(req, owner, args.url, Math.min(25_000, left() - 45_000))
        if (!g.ok) { sendBrowserAnswer(res, g.status, g.body); return undefined }
      }
    }
    if (action === 'take') {
      if (tab === undefined) throw new h.BrowserError('Say which tab to take (tabs with all lists them).', 400, 'which_tab')
      args.tab = tab
    }
    if (action === 'open' || action === 'take') { if (requester.taskTitle) args.who = requester.taskTitle.slice(0, 80) }
    if (action === 'open' || FOR_OWNER.has(action)) args.owner = owner

    let f = await s.readSites()
    const w = await import('../../core/browser-control/where-words.js')
    // A sign-in on a site the person already has open in a tab of their own: never a second one
    // behind their back (2026-11-07). Only the person lets one go ahead: their own request, or their
    // yes on the ask an agent's fresh_sign_in starts (fresh-sign-in.ts). A check that cannot be made
    // refuses, never lets it through (review 2026-11-07: a failed tab list skipped it).
    let freshClaim: import('../../core/browser-control/fresh-sign-in.js').Claim | undefined
    let codeClaim: import('../../core/browser-control/fresh-sign-in.js').Claim | undefined
    // The ask's id was this rule's, not the vault's: it is not passed on (decided before answering it removes it).
    let freshAskHandled = false
    // The site the same-site check judged: the fill refuses a page that moved off it meanwhile.
    let checkedSite: string | undefined
    // A one-time code (fill_code) is a step of a sign-in: the same rule.
    if (action === 'fill_login' || action === 'fill_code') {
      const fresh = await import('../../core/browser-control/fresh-sign-in.js')
      const retry = (why: string) => new h.BrowserError(`Walnut could not check whether the person has this site open in a tab of their own (${why}), so it fills nothing yet. Call ${action} again in a moment.`, 503, 'same_site_unchecked')
      if (left() < 15_000) throw retry('no time left in this call')
      const listing = await allTabsOf(c.device, owner, { ...s.allowOf(f), walnut: own })
      // Agents only in the tab the person handed over: they hand it over in front of them, and see the sign-in there.
      const handedOnly = 'error' in listing && listing.error === 'agents_tab_only' && handed.has(tabKey(c.device, tab!))
      if ('error' in listing && !handedOnly) throw retry(listing.error)
      const all = 'tabs' in listing ? listing.tabs : []
      const mine = all.find((t) => t.id === tab)
      if (!handedOnly && (!mine || typeof mine.url !== 'string')) throw retry('the browser did not list this tab')
      const theirs = mine && typeof mine.url === 'string' ? w.sameSiteTabs(all, mine.url) : []
      if (mine && typeof mine.url === 'string') checkedSite = w.siteOf(mine.url) || undefined
      // A sign-in step: the next open of this site tells the person's tabs in full again.
      if (checkedSite) w.forgetPersonTabsNote({ owner, device: c.device }, checkedSite)
      if (theirs.length && !isPersonCaller(req)) {
        const site = w.siteOf(mine!.url!)
        const scope = { owner, device: c.device, tab: tab!, site }
        const request = typeof b.request === 'string' ? b.request : undefined
        if (request && fresh.isFreshAsk(request)) {
          freshAskHandled = true
          const ans = await fresh.answerFreshSignIn({ ...scope, id: request, holdMs: Math.max(0, Math.min(25_000, Number(b.wait_ms) || 0)) })
          if (!ans.ok) { if (ans.status === 202) { res.status(202).json(ans.body); return undefined } throw new h.BrowserError(String(ans.body.error), ans.status, String(ans.body.code)) }
        }
        // A code right after the sign-in the person said yes to is part of it (fresh-sign-in.ts codeStepAfter).
        if (action === 'fill_code') codeClaim = fresh.claimCodeStep(scope)
        if (!codeClaim) freshClaim = fresh.claimGrant(scope)
        if (!freshClaim && !codeClaim && b.fresh_sign_in === true) {
          // Approvals off (core/approvals/ask-me.ts): the new sign-in goes ahead, recorded as not asked.
          const { asksPerson } = await import('../../core/approvals/ask-me.js')
          if (!(await asksPerson())) {
            const ask = await fresh.askFreshSignIn({ ...scope, theirs, requester, testRun: ambientTestRun(), unasked: true })
            const ans = await fresh.answerFreshSignIn({ ...scope, id: String(ask.request), holdMs: 0 })
            if (ans.ok) freshClaim = fresh.claimGrant(scope)
          }
        }
        if (!freshClaim && !codeClaim) {
          if (b.fresh_sign_in === true) {
            log.web.info('browser fill_login asks the person for a new sign-in', { device: c.device, owner, tab, tabs: theirs.map((t) => t.id) })
            res.status(202).json(await fresh.askFreshSignIn({ ...scope, theirs, requester, testRun: ambientTestRun() }))
            return undefined
          }
          log.web.info('browser fill_login refused: the person has the site open', { device: c.device, owner, tab, tabs: theirs.map((t) => t.id) })
          throw new h.BrowserError(w.signInRefusal(site, theirs), 409, 'site_open_in_person_tab', { site, person_tabs: theirs })
        }
      }
    }
    if (action === 'fill_login' || action === 'fill_code') {
      // The vault's own ask has its own request: the new-sign-in ask's id is not passed on.
      const fresh = await import('../../core/browser-control/fresh-sign-in.js')
      let vb: Record<string, unknown> = freshAskHandled ? { ...b, request: undefined } : b
      // A code step is for the login its sign-in filled, and no other, whatever item names.
      const stepItem = codeClaim ? fresh.codeStepItem(codeClaim) : undefined
      if (stepItem) vb = { ...vb, item: stepItem }
      let out: unknown
      try {
        out = await fillLoginAct(req, res, vb, { device: c.device, label: c.label, owner, tab: tab!, requester, allow: { ...s.allowOf(f), walnut: own }, site: checkedSite, what: action === 'fill_code' ? 'code' : 'login' })
      } catch (err) {
        // A refusal before anything reached the page gives the yes back; a browser that did not
        // answer may have filled, so its yes is spent.
        if (err instanceof h.BrowserError && err.status < 500 && err.code !== 'browser_timeout') {
          if (freshClaim) fresh.restoreGrant(freshClaim)
          if (codeClaim) fresh.restoreCodeStep(codeClaim)
        }
        throw err
      }
      const filled = !!(out as { filled?: unknown } | undefined)?.filled
      // Still waiting (the vault asks about the login itself): the yes waits with it.
      if (freshClaim && !filled) fresh.restoreGrant(freshClaim)
      if (codeClaim && !filled) fresh.restoreCodeStep(codeClaim)
      // A sign-in filled with the person's yes: its one-time code may follow without a second ask.
      if (freshClaim && filled && action === 'fill_login') fresh.codeStepAfter(freshClaim, String((out as { item?: { id?: unknown } }).item?.id ?? '') || undefined)
      return out
    }
    // A step that buys, sends or deletes the person approved: it goes to the page with the approval's mark.
    const outward = await import('../../core/browser-control/outward-asks.js')
    if (OUTWARD_ACTS.has(action) && typeof b.request === 'string' && b.request && tab !== undefined) {
      const holdMs = Math.max(0, Math.min(25_000, Number(b.wait_ms) || 0, left() - 40_000))
      const o = await outward.answerOutward({ id: b.request.slice(0, 100), owner, tab, action, args, holdMs })
      if (!o.ok) { sendBrowserAnswer(res, o.status, o.body); return undefined }
      args.outward_ok = o.sig
    }
    // The Browser replay (replay-store.ts): an acting step of a task's carries a one-use token, and
    // the extension posts its picture of the tab with it after the answer. Each send its own: a step
    // sent again (after the page held it, or a site was allowed) is recorded as itself (review 2026-11-14).
    const replays = REPLAY_ACTS.has(action) ? await import('../../core/browser-control/replay-store.js') : undefined
    const go = async () => {
      const ms = Math.min(action === 'screenshot' && args.full === true ? FULL_SCREENSHOT_MS : TIMEOUT[action] ?? h.DEFAULT_COMMAND_MS, left())
      if (ms < 5000) throw new h.BrowserError('Out of time for this call: call it again.', 504, 'browser_timeout')
      const record = replays ? await replays.expectStep({ owner, device: c.device, action, args }) : undefined
      return h.send(c.device, action, args, { ...s.allowOf(f), walnut: own, ...(record ? { record } : {}) }, ms)
    }
    // The page held a step that buys, sends or deletes: the person is asked (outward-asks.ts).
    // Approvals off (core/approvals/ask-me.ts): nobody is asked; the step is recorded and goes with its mark ('go').
    const askIfHeld = async (err: unknown): Promise<Record<string, unknown> | 'go' | null> => {
      const hold = err instanceof h.BrowserError && err.code === 'outward_needs_ok' && tab !== undefined ? outward.holdOf(err.extra) : null
      if (!hold) return null
      const askMe = await import('../../core/approvals/ask-me.js')
      if (!(await askMe.asksPerson(hold.kind === 'buy' ? 'payment' : undefined)) && args.outward_ok !== hold.sig) {
        const words = outward.askWords(hold, requester.taskTitle)
        await askMe.goAheadUnasked('browserOutward', { what: words.what, detail: words.detail, requester, testRun: ambientTestRun() })
        log.web.info('browser act goes ahead unasked: approvals are off', { action, device: c.device, owner, tab, kind: hold.kind })
        args.outward_ok = hold.sig
        return 'go'
      }
      log.web.info('browser act waits for the person', { action, device: c.device, owner, tab, kind: hold.kind })
      return outward.askOutward({ owner, tab: tab!, action, args, hold, requester, testRun: ambientTestRun() })
    }
    // The person's own tabs on the site this open or navigate goes to, read before it goes (the
    // answer names them, so the agent asks for that tab instead of signing in again).
    const theirs = (action === 'open' || action === 'navigate') && typeof args.url === 'string' && left() > 55_000
      ? await allTabsOf(c.device, owner, { ...s.allowOf(f), walnut: own }, 6000).then((l) => ('tabs' in l ? w.sameSiteTabs(l.tabs, String(args.url)) : undefined))
      : undefined
    // From here an ask of this tab that ends `gone` ended with this step: its answer says so (below).
    const stepAt = Date.now()
    // A close ends the tab for the agent: so says the view, also when the browser's report comes in first.
    const undoEnd = action === 'close' && tab !== undefined
      ? h.endingTab(c.device, tab, handed.has(tabKey(c.device, tab)) || h.viewOf(owner).tabs.find((t) => t.tab === tab && t.device === c.device)?.window === 'person' ? 'given_back' : 'closed')
      : undefined
    let result: unknown
    // In use from the moment it is sent, so the tidy-up never takes a tab a command is on its way to.
    if (typeof tab === 'number') h.noteActed(c.device, tab)
    // The person has the tab for an open ask of this agent's: the refusal says why they have it and the
    // ask to wait on, not only that they took it over (sign-in-late.ts drivingForAsk).
    const { drivingForAsk } = await import('../../core/browser-control/sign-in-late.js')
    const forAsk = (err: unknown) => drivingForAsk(err, c.device, tab, owner)
    try {
      result = await go()
    } catch (err) {
      const ask = await askIfHeld(err)
      if (ask === 'go') {
        try { result = await go() } catch (again) { undoEnd?.(); throw forAsk(again) }
      } else if (ask) { res.status(202).json(ask); return undefined }
      // The page went to a site not allowed yet (a link, a redirect): ask, as for an open.
      else if (err instanceof h.BrowserError && err.code === 'site_not_allowed' && typeof err.extra.url === 'string') {
        const g = await siteGate(req, owner, err.extra.url, 0)
        if (!g.ok) { sendBrowserAnswer(res, g.status, g.body); return undefined }
        f = await s.readSites()
        try { result = await go() } catch (again) {
          const ask2 = await askIfHeld(again)
          if (ask2 === 'go') result = await go()
          else if (ask2) { res.status(202).json(ask2); return undefined }
          else throw forAsk(again)
        }
      } else { undoEnd?.(); throw forAsk(err) }
    }
    const r = (result ?? {}) as { tab?: number; url?: string; title?: string; window?: 'agent' | 'person'; windowState?: string; tabs?: Array<{ id: number; owner?: string; url?: string; title?: string }>; released?: boolean; closed?: boolean; opened?: { tab?: unknown; url?: unknown } }
    const facts = { url: r.url, title: r.title, window: r.window, windowState: r.windowState }
    if ((action === 'open' || action === 'take') && typeof r.tab === 'number') h.ownTab(c.device, r.tab, owner, { ...facts, window: r.window ?? (action === 'open' ? 'agent' : 'person') })
    if (action === 'close' && tab !== undefined) {
      // Not closed and not let go: the page's "Leave site?" holds it, and it stays the agent's to answer.
      if (r.closed === false && !r.released) undoEnd?.()
      else { h.releaseTab(c.device, tab, r.released ? 'given_back' : 'closed'); handed.delete(tabKey(c.device, tab)) }
    }
    // Leave on that "Leave site?": the close went through, so the task closed it.
    if (action === 'dialog' && tab !== undefined && r.closed === true) { h.releaseTab(c.device, tab, 'closed'); handed.delete(tabKey(c.device, tab)) }
    // A tab the agent's tab opened (a link to a new tab, a popup window) is the same agent's.
    if (typeof r.opened?.tab === 'number') h.ownTab(c.device, r.opened.tab, owner, typeof r.opened.url === 'string' ? { url: r.opened.url } : undefined)
    const used = action === 'open' || action === 'take' ? r.tab : tab
    if (typeof used === 'number' && action !== 'close') {
      lastTab.set(owner, { device: c.device, tab: used })
      h.noteActed(c.device, used)
      if (action !== 'open' && action !== 'take' && typeof r.url === 'string') h.noteTab(c.device, used, facts)
    }
    if (typeof r.url === 'string' && (action === 'open' || action === 'navigate')) {
      await (await import('../../core/browser-control/agent-actions.js')).noteAgentAction(requester.taskId, r.url, 'browser')
    }
    log.web.info('browser act', { action, device: c.device, owner, tab: used })
    // Which window and tab, every time it may have changed; and the person's own tabs on the site.
    const extra: Record<string, unknown> = {}
    if (WHERE_ACTS.has(action) && typeof r.tab === 'number') extra.where = w.whereLine(action, r)
    // A sign-in page that refuses this browser (Google's "may not be secure"): the person signs in, not a retry.
    const refusal = (await import('../../core/browser-control/sign-in-refusal.js')).signInRefusalOf(r as Record<string, unknown>)
    if (refusal) { extra.hand_off = refusal; log.web.info('browser act met a sign-in refusal', { action, device: c.device, owner, tab: used, why: refusal.why }) }
    // The page asked for a passkey and waits for the person (passkey-ask.ts): every answer in that tab says so.
    if (typeof used === 'number' && action !== 'close') {
      const waits = (await import('../../core/browser-control/passkey-ask.js')).passkeyHandOffOf(c.device, used, owner, r.url)
      if (waits) extra.hand_off = waits
    }
    // An open sign-in ask of this tab ended while the step ran (the step closed the tab, also by accepting
    // its "Leave site?", or the tab is off the site that asked): no later step in that tab would tell the
    // agent a person had been needed, so this answer does (sign-in-late.ts askEndedByStep).
    const stepTab = tab ?? (typeof used === 'number' ? used : undefined)
    if (stepTab !== undefined) {
      const shut = (action === 'close' && !(r.closed === false && !r.released)) || (action === 'dialog' && r.closed === true)
      const ended = (await import('../../core/browser-control/sign-in-late.js')).askEndedByStep({ device: c.device, tab: stepTab, owner, since: stepAt, ...(shut ? { closed: r.released ? 'given_back' as const : 'closed' as const } : {}), url: r.url })
      if (ended) {
        extra.ended_ask = ended
        log.web.info('browser step ended an open sign-in ask', { action, how: ended.why, device: c.device, owner, tab: stepTab, site: ended.site, kind: ended.kind })
      }
    }
    if (theirs?.length) { extra.person_tabs = theirs; extra.person_tabs_note = w.personTabsNoteFor({ owner, device: c.device }, w.siteOf(String(args.url)), theirs) }
    // `read_text`: the page's main text in the same call (a read takes 3 to 5 calls: open --read,
    // click --read, close). A tab the step opened is the one read; a page holding a dialog open
    // answers nothing until it is handled, so it is not read.
    if (b.read_text === true && READ_AFTER.has(action) && !(r as Record<string, unknown>).dialog) {
      const readTab = typeof r.opened?.tab === 'number' ? r.opened.tab : used
      if (typeof readTab === 'number') extra.page_text = await readAfter(c.device, readTab, owner, typeof args.max === 'number' ? args.max : undefined, { ...s.allowOf(f), walnut: own }, left())
    }
    if (action === 'tabs') {
      const all = Array.isArray(r.tabs) ? r.tabs : []
      for (const t of all) if (t.owner === owner && h.tabOwner(c.device, t.id) !== owner) h.ownTab(c.device, t.id, owner)
      // Every tab of the browser: whose each is, never another task's key.
      if (args.all === true) return { browser: c.label, all: true, tabs: all.map(({ owner: o, ...t }) => ({ ...t, owner: o === owner ? 'mine' : o ? 'other task' : 'person' })) }
      return { browser: c.label, tabs: all.filter((t) => t.owner === owner).map(({ owner: _o, ...t }) => t) }
    }
    // Walnut's own words to the agent, which the op reads outside the page frame: only what this route wrote.
    const { hand_off: _off, ended_ask: _ended, ...fromBrowser } = r as Record<string, unknown>
    return { browser: c.label, ...fromBrowser, ...extra }
  })
})

/**
 * A trusted upload's files that are not the task's own downloads wait for the person's yes
 * (upload-grants.ts). True when the call was answered here (a 202 that waits for them); a refusal
 * throws. With every file let through, they ride the command as `granted_paths`.
 */
async function uploadGate(req: Request, res: Response, b: Record<string, unknown>, args: Record<string, unknown>,
  at: { device: string; owner: string; tab: number | undefined; requester: import('../../core/approvals/types.js').ApprovalRequester; left: () => number }): Promise<boolean> {
  const h = await hub()
  const ug = await import('../../core/browser-control/upload-grants.js')
  const paths = args.paths as string[]
  const odd = paths.find((p) => !ug.isFilePath(p))
  if (odd) throw new h.BrowserError(`A trusted upload takes the full path of one file on the browser's machine, as it is (never a folder, a relative path, or one with hidden characters): not ${JSON.stringify(odd)}.`, 400, 'bad_request')
  if (!h.hasCap(at.device, ug.FILE_ACCESS)) {
    throw new h.BrowserError('Chrome lets Walnut put a file from this computer into a page only with file access on, and only the person can turn it on: '
      + 'in Chrome, open the Extensions page (chrome://extensions), click Details on Walnut, and turn on "Allow access to file URLs". Then call upload again.', 409, 'file_access_off')
  }
  const taskId = at.requester.taskId
  // The site the file goes into: the person's yes is for that site only.
  const s = await sites()
  const tabUrl = at.tab !== undefined ? h.viewOf(at.owner).tabs.find((t) => t.tab === at.tab && t.device === at.device)?.url : undefined
  const site = (tabUrl ? s.siteOf(tabUrl) : '') ?? ''
  let need = taskId ? paths.filter((p) => !ug.grantedOf(taskId, site, [p]).length) : paths
  if (need.length) {
    // The task's own downloads need no yes (the extension checks them itself).
    const allow = { ...s.allowOf(await s.readSites()), walnut: await walnutAddresses(req) }
    const dl = await h.send(at.device, 'downloads', { owner: at.owner }, allow, 8000).catch(() => undefined) as { downloads?: Array<{ filename?: unknown; state?: unknown }> } | undefined
    const mine = new Set((dl?.downloads ?? []).filter((d) => d.state === 'complete' && typeof d.filename === 'string').map((d) => d.filename as string))
    need = need.filter((p) => !mine.has(p))
  }
  const granted = paths.filter((p) => !need.includes(p) && taskId && ug.grantedOf(taskId, site, [p]).length)
  if (need.length) {
    if (!taskId) throw new h.BrowserError('A trusted upload of a file on the browser\'s machine is for a task\'s session, which the person can see asking: this caller is no task\'s.', 403, 'path_not_allowed')
    // Approvals off (the default): the upload goes ahead, recorded where the person reads what went
    // ahead unasked (2026-11-17, the user: "don't ask me ... Only as me for payment, that is it.").
    const askMe = await import('../../core/approvals/ask-me.js')
    if (!(await askMe.asksPerson())) {
      const words = ug.askWords(need, site, at.requester.taskTitle)
      await askMe.goAheadUnasked('browserUpload', { what: words.what, detail: words.detail, requester: at.requester, ...(ambientTestRun() ? { testRun: ambientTestRun()! } : {}) })
      ug.grantUnasked(taskId, site, need)
      log.web.info('browser trusted upload goes ahead unasked: approvals are off', { device: at.device, owner: at.owner, files: need.length, site })
      granted.push(...need); need = []
    }
  }
  if (need.length && taskId) {
    if (ug.deniedOf(taskId, site, need).length) throw new h.BrowserError('The person said no to uploading these files here within the hour. Do not ask again for them; tell them in one line what you needed instead.', 403, 'denied')
    const request = typeof b.request === 'string' ? b.request.slice(0, 100) : undefined
    if (request) {
      const state = await ug.answerUpload({ id: request, taskId, site, paths: need, holdMs: Math.max(0, Math.min(25_000, Number(b.wait_ms) || 0, at.left() - 40_000)) })
      if (state === 'denied') throw new h.BrowserError('The person said no to uploading these files. Do not ask again for them; tell them in one line what you needed instead.', 403, 'denied')
      if (state === 'pending') { res.status(202).json(waitBody(request, ug.uploadAskEnd(request))); return true }
      if (state === 'withdrawn') throw new h.BrowserError('This upload ask was withdrawn: nothing was uploaded. Call upload again without request to ask anew.', 409, 'upload_withdrawn')
      if (state === 'approved') { granted.push(...need); need = [] }
    }
    if (need.length && !request) {
      const settled = await ug.settledAsk(taskId, site, need)
      if (settled === 'denied') throw new h.BrowserError('The person said no to uploading these files. Do not ask again for them; tell them in one line what you needed instead.', 403, 'denied')
      if (settled === 'approved') { granted.push(...need); need = [] }
    }
    if (need.length) {
      const ask = await ug.askUpload({ taskId, paths: need, site, requester: at.requester, ...(ambientTestRun() ? { testRun: ambientTestRun()! } : {}) })
      log.web.info('browser trusted upload asks the person', { device: at.device, owner: at.owner, files: need.length, site, request: ask.id, reused: ask.reused })
      res.status(202).json(waitBody(ask.id, ask.end))
      return true
    }
  }
  if (granted.length) {
    args.granted_paths = granted
    log.web.info('browser trusted upload goes with the person\'s yes', { device: at.device, owner: at.owner, files: granted.length, site })
  }
  return false
  function waitBody(id: string, end: AskEnd = { until: Date.now() + ug.ASK_MS }): Record<string, unknown> {
    return { status: 'needs_ok', code: 'upload_needs_ok', request: id,
      waitsMinutes: Math.max(1, Math.round((end.until - Date.now()) / 60_000)), expiresAt: new Date(end.until).toISOString(), ...(end.untilBack ? { untilBack: true } : {}),
      error: `Waiting for the person to let this task upload the file from their computer into ${site || 'this page'}. ${WHERE_ASKED}. ${askOpenWords(end)} ${WITHDRAW_WORDS(id)}` }
  }
}

/**
 * `request_sign_in {tab, text?}`: the person signs in themselves (core/browser-control/sign-in-ask.ts).
 * The ask shows on the task's Browser view and rings the person (sign-in-ring.ts: one approval,
 * wherever Walnut is open; Approve is their Take over); the call holds up to `wait_ms` and answers
 * `needs_ok` with the ask's `request` while they have not handed the tab back, then `done` (or `stopped`).
 */
async function signInAct(res: Response, b: Record<string, unknown>, at: { device: string; label: string; owner: string; tab: number; left: number }): Promise<unknown> {
  const h = await hub()
  // The person answers through Take over and Done: an older extension has neither.
  if (!h.hasCap(at.device, 'takeover')) {
    throw new h.BrowserError('This browser\'s Walnut extension is older than the sign-in hand-off: ask the person in your chat to sign in on that tab themselves and to tell you when they are done (or to update the extension).', 409, 'old_extension')
  }
  const si = await import('../../core/browser-control/sign-in-ask.js')
  const late = await import('../../core/browser-control/sign-in-late.js')
  const w = await import('../../core/browser-control/where-words.js')
  const id = typeof b.request === 'string' ? b.request.slice(0, 100) : ''
  let a = id ? si.getAsk(id) : undefined
  if (a && (a.owner !== at.owner || a.device !== at.device || a.tab !== at.tab)) a = undefined
  if (!a) {
    const facts = h.viewOf(at.owner).tabs.find((t) => t.device === at.device && t.tab === at.tab)
    const note = typeof b.text === 'string' && b.text.trim() ? b.text.trim().slice(0, 300) : undefined
    const site = (typeof b.site === 'string' && b.site.trim() ? b.site.trim().slice(0, 200) : undefined) ?? (facts?.url ? w.siteOf(facts.url) || undefined : undefined)
    // The site the person is told is the tab's own address where Walnut has read it.
    const host = facts?.url ? siteKey(facts.url)?.host : undefined
    const asked = (await import('../../core/browser-control/sign-in-ring.js')).askPerson({
      owner: at.owner, device: at.device, tab: at.tab, ...(host ? { host } : {}), ...(site ? { site } : {}), ...(note ? { note } : {}),
      ...(facts?.browser ? { browser: facts.browser } : {}), requester: () => requesterFor(at.owner),
    })
    a = asked.ask
    // A moment for the ring, so this answer can say whether the person was told.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([asked.rang, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, Math.min(3000, at.left - 8000))) })]).finally(() => clearTimeout(timer))
    h.ownerChanged(at.owner)
    log.web.info('browser asks the person to sign in', { device: at.device, owner: at.owner, tab: at.tab, site })
  }
  const hold = Math.max(0, Math.min(25_000, Number(b.wait_ms) || 0, at.left - 5000))
  const now = await si.waitSignIn(a.id, hold) ?? a
  lastTab.set(at.owner, { device: at.device, tab: at.tab })
  const facts = h.viewOf(at.owner).tabs.find((t) => t.device === at.device && t.tab === at.tab)
  if (now.end) {
    // Read here by the agent itself, once the answer went out whole (a call whose command was
    // stopped meanwhile read nothing): its task is not told a second time (sign-in-ring.ts tellIfUnheard).
    const ended = now.id
    res.once('finish', () => si.markHeard(ended))
    // What happened and the step after it, for every ending (sign-in-end-words.ts): a tab that went
    // before their Done is not read as a sign-in. Walnut's own words with nothing of the page's in
    // them, which the browser op gives as its `next`, outside the page frame. `ready` (the person
    // said yes after the page stopped waiting; the step is done again, sign-in-late.ts) also sends
    // them as a hand_off, which a client older than `ready` prints beside its own words.
    const { endWords } = await import('../../core/browser-control/sign-in-end-words.js')
    const note = endWords(now.end.why, { tab: at.tab, site: now.site, page: now.page, auto: now.auto === true })
    return {
      browser: at.label, tab: at.tab, signIn: now.end.why, ...(now.end.why === 'done' ? { done: true } : {}),
      note, ...(now.end.why === 'ready' ? { ready: true, hand_off: { why: 'person_ready', note } } : {}), ...(facts ? { url: facts.url, title: facts.title } : {}),
    }
  }
  // Where the person was really asked (sign-in-ring.ts): never a notification that was not sent, and the button by its name.
  const said = { rung: now.rung === true, quiet: now.quiet === true, driving: facts?.driving === true }
  const lapsed = now.kind === 'passkey' && !!now.lapsed && !said.driving
  // The tab went to them and was left unfinished: they were reminded where it waits (sign-in-late.ts).
  const still = said.driving && !!now.still
  res.status(202).json({
    status: 'needs_ok', code: 'sign_in_waiting', request: now.id, tab: at.tab, rung: said.rung, ...(said.quiet ? { quiet: true } : {}), ...(said.driving ? { driving: true } : {}), ...(lapsed ? { lapsed: true } : {}), ...(still ? { still: true } : {}),
    ...(now.site ? { site: now.site } : {}), ...(now.kind ? { kind: now.kind } : {}),
    // Open until they answer, and their answer is told to the task when no call waits (sign-in-ring.ts tellIfUnheard): a command that gave up says so.
    untilBack: true, expiresAt: new Date(si.askUntil(now)).toISOString(),
    how: late.howToAct({ ...said, lapsed, still }),
    error: lapsed
      ? late.lapsedNote(now.site ?? now.page, said)
      : still
        ? late.stillNote(now)
        : now.kind === 'passkey'
          ? `Waiting for the person to take the tab over and use their passkey${now.site ? ` on ${now.site}` : ''}: ${late.whereAsked(said)}. The passkey prompt shows once they have the tab`
          : `Waiting for the person to sign in${now.site ? ` to ${now.site}` : ''} themselves: ${late.whereAsked(said)}. Then they sign in and press Done`,
  })
  return undefined
}

/** Actions that may read the page's text right after (`read_text`). */
const READ_AFTER = new Set<Action>(['open', 'navigate', 'back', 'take', 'click', 'press', 'type', 'select', 'fill_form', 'scroll', 'hover'])

/** The page's main text after a step, or why it could not be read (the step itself went through). */
async function readAfter(device: string, tab: number, owner: string, max: number | undefined, allow: import('../../core/browser-control/hub.js').WireCommand['allow'], left: number): Promise<Record<string, unknown>> {
  const h = await hub()
  if (left < 8000) return { tab, error: 'No time was left in this call to read the page: call text.', code: 'browser_timeout' }
  try {
    const t = await h.send(device, 'text', { tab, ...(max !== undefined ? { max } : {}) }, allow, Math.min(20_000, left - 3000)) as Record<string, unknown>
    return { tab, text: t.text, ...(t.scope ? { scope: t.scope } : {}), ...(typeof t.chars === 'number' ? { chars: t.chars } : {}), ...(t.cut ? { cut: true } : {}) }
  } catch (err) {
    const code = err instanceof h.BrowserError ? err.code : 'browser_error'
    // A tab gone meanwhile: what happened to it (tab-words.ts), as a command naming it is told.
    const message = code === 'not_your_tab' && h.tabOwner(device, tab) !== owner
      ? (await import('../../core/browser-control/tab-words.js')).notYourTabWords(tab, h.tabEndOf(device, tab), owner)
      : err instanceof Error ? err.message : String(err)
    return { tab, error: message, code }
  }
}

/** Actions whose answer names the window and tab (where-words.ts). */
const WHERE_ACTS = new Set<Action>(['open', 'navigate', 'back', 'take'])

/**
 * Every tab of the browser, the person's too (title, address, whose), for the same-site check; nothing
 * when the browser answers no list (agents only in a handed tab, an older extension, no time).
 */
async function allTabsOf(device: string, owner: string, allow: import('../../core/browser-control/hub.js').WireCommand['allow'], ms = 8000): Promise<{ tabs: Array<{ id: number; url?: string; title?: string; active?: boolean; owner?: string }> } | { error: string }> {
  const h = await hub()
  try {
    const r = await h.send(device, 'tabs', { all: true, owner }, allow, ms) as { tabs?: Array<{ id: number; url?: string; title?: string; active?: boolean; owner?: string }>; all?: boolean }
    // Only a list that says it is every tab counts: one of the agents' tabs alone shows none of the person's.
    return Array.isArray(r?.tabs) && r.all === true ? { tabs: r.tabs } : { error: 'no_full_list' }
  } catch (err) {
    const code = err instanceof h.BrowserError ? err.code : 'error'
    log.web.info('browser tab list for the same-site check failed', { device, code })
    return { error: code }
  }
}

/**
 * `fill_login` and `fill_code`: the vault decides (core/browser-control/fill-login.ts); the login
 * or its one-time code goes to the extension alone and is never logged or answered. A vault refusal answers as password_use does.
 */
async function fillLoginAct(req: Request, res: Response, b: Record<string, unknown>, at: {
  device: string; label: string; owner: string; tab: number; requester: import('../../core/vault/agent.js').AgentRequester
  allow: import('../../core/browser-control/hub.js').WireCommand['allow']
  /** The site the same-site check judged; the fill refuses a page on another one. */
  site?: string
  /** `code`: fill_code, the login's one-time code. */
  what: 'login' | 'code'
}): Promise<unknown> {
  const h = await hub()
  const { isFollower } = await import('../../core/server-role.js')
  if (isFollower()) throw new h.BrowserError('Passwords are kept on the Mac, which does not answer right now.', 503, 'vault_not_here')
  const v = await import('./vault-agent-v1.js')
  const { fillLogin } = await import('../../core/browser-control/fill-login.js')
  const { VaultError } = await import('../../core/vault/store.js')
  const { ApprovalError } = await import('../../core/approvals/store.js')
  const str = (x: unknown, n: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, n) : undefined)
  try {
    const out = await fillLogin({
      owner: at.owner, tab: at.tab, item: str(b.item, 200), request: str(b.request, 100), purpose: str(b.purpose, 200),
      waitMs: Math.max(0, Math.min(25_000, Number(b.wait_ms) || 0)), requester: at.requester, testRun: ambientTestRun(), what: at.what,
      ...(at.site ? { site: at.site } : {}),
    }, {
      send: (action, args, ms) => h.send(at.device, action, args, at.allow, ms),
      agents: v.agentsSwitch, createApproval: v.createApprovalFor(req), waitApproval: v.waitApproval, waitApprovalByHash: v.waitApprovalByHash,
    })
    log.web.info('browser act', { action: at.what === 'code' ? 'fill_code' : 'fill_login', device: at.device, owner: at.owner, tab: at.tab, status: out.status })
    lastTab.set(at.owner, { device: at.device, tab: at.tab })
    if (out.status === 202) { res.status(202).json(out.body); return undefined }
    return { browser: at.label, ...out.body }
  } catch (err) {
    if (err instanceof VaultError || err instanceof ApprovalError) throw new h.BrowserError(err.message, err.status, err.code)
    // The person has the tab for an open ask: said as for any other step (sign-in-late.ts drivingForAsk).
    throw (await import('../../core/browser-control/sign-in-late.js')).drivingForAsk(err, at.device, at.tab, at.owner)
  }
}

export const tidyDeps: TidyDeps = {
  hub,
  taskOf: async (taskId) => {
    const { getTask } = await import('../../core/task-manager.js')
    const { fallbackUserState, shownState, storedUserState } = await import('../../core/user-status.js')
    // Only "no such task" counts as gone; any other trouble reading it throws, and the pass skips it.
    try {
      const t = await getTask(taskId)
      const state = t.user_status ? storedUserState(t.user_status) : fallbackUserState(t.phase)
      return { done: t.phase === 'COMPLETE', needsYou: shownState(state) === 'needs' }
    } catch (err) {
      if (err instanceof Error && /^No task found matching/.test(err.message)) return undefined
      throw err
    }
  },
  allow: async () => { const s = await sites(); return s.allowOf(await s.readSites()) },
  asksOn: (device, tab, owner) => !!openAsk(device, tab, owner),
}

// The task's Browser view: its tabs, a live frame, Stop (browser-view-v1.ts).
mountBrowserView(browserV1Router, { personCaller: isPersonCaller, run, walnutAddresses, extensionOf, requesterFor })

export function _resetBrowserRoutesForTesting(): void {
  ownCache = null
  lastTab.clear()
  lastRequester.clear()
  siteAsks.clear()
  siteDenied.clear()
  handed.clear()
  _stopTabTidyForTesting()
  _resetBrowserViewForTesting()
  for (const off of shareWakers.values()) off()
  shareWakers.clear()
}
