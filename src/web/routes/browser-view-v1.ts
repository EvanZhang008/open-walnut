/**
 * The task's Browser view (web: components/sessions/SessionBrowserCard.tsx; 2026-11-07, the user:
 * "if this task is using browser ... we also show a browser screen in the task, it can be a bit
 * slow it is fine, but at least we know"):
 *
 *   GET  /api/v1/browser/view?task=<id>              the task's agent tabs (title, address, window), or why its last one went
 *   GET  /api/v1/browser/view/frame?task=<id>&tab=N&device=D  a picture of the tab now (a person's request only)
 *   POST /api/v1/browser/view/stop { task, tab, device }      the agent's use of the tab ends; the tab stays open (a person's request only)
 *   POST /api/v1/browser/view/takeover { task, tab, device }  Take over: the tab comes forward for the person, agents wait (a person's request only)
 *   POST /api/v1/browser/view/handback { task, tab, device }  Hand back: the agent may use the tab again (a person's request only)
 *   POST /api/v1/browser/view/grant { task, tab, device }     "Show it live": the extension opens its page that turns live pictures on
 *   POST /api/v1/browser/view/reveal { task, tab?, device?, step? }  Open in Chrome: the task's tab comes to the front for the person;
 *        with no tab left, the address of a replay step (default the last) opens in the agent window first (a person's request only)
 *   POST /api/v1/browser/view/push   the extension's pictures while someone watches (browser-view-stream.ts)
 *   POST /api/v1/browser/handback    the extension: the person pressed Hand back on the tab's own pill
 *   POST /api/v1/browser/passkey-given the extension: a passkey Walnut keeps was given in an agent's tab the person has
 *   GET  /api/v1/browser/view/replay?task=<id>          the task's recorded steps, oldest first (a person's request only)
 *   GET  /api/v1/browser/view/replay/frame?task=&id=[&size=thumb]    one step's picture, or its
 *        filmstrip thumbnail, THUMB_W px wide (a person's request only)
 *   POST /api/v1/browser/view/replay  the extension's picture of an agent's step (core/browser-control/replay-store.ts)
 *
 * A tab id is unique within one browser only: a frame and a Stop name the browser (device) too, and
 * one that leaves it out is answered only when it names one tab. A test run gets nothing of the
 * person's browser: no tabs, no frame, no Stop (as /browser/act refuses it).
 *
 * Pictures are taken only while a viewer watches (the web asks only while the view is on screen),
 * never in the background. A browser that streams (`view-stream`) posts them as it takes them
 * (browser-view-stream.ts); an older one is asked for one picture at a time, and two viewers of one
 * tab share one capture. A sign-in the agent asked the person for (request_sign_in,
 * core/browser-control/sign-in-ask.ts) rides on its tab in the tab list. `browser:tabs` tells the web when a task's tabs came or went, so the view appears when
 * the session starts using the browser and says so when it stops; the extension's own reports
 * bring the tabs back after a restart of Walnut or of the extension.
 */
import type { Router, Request, Response, NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { ambientTestRun } from '../../core/test-run.js'
import { endStream, streamFrame, streamPush, _resetBrowserStreamsForTesting } from './browser-view-stream.js'
import { endSignIn, markTaken, openAsk } from '../../core/browser-control/sign-in-ask.js'
import { TAKEN_REMINDS } from '../../core/browser-control/sign-in-late.js'
import { siteKey } from '../../core/vault/url-match.js'

const hub = () => import('../../core/browser-control/hub.js')
const replays = () => import('../../core/browser-control/replay-store.js')
/** The replay's filmstrip thumbnails: this wide (shown at 56 px, sharp on a 2x screen and up close). */
const THUMB_W = 240
const sites = () => import('../../core/browser-control/sites.js')
const images = () => import('../../utils/image-compress.js')

export interface ViewDeps {
  personCaller: (req: Request) => boolean
  run: (res: Response, next: NextFunction, work: () => Promise<unknown>) => Promise<void>
  walnutAddresses: (req: Request) => Promise<string[]>
  /** The extension's own device from its token, else answered 403 (null). */
  extensionOf: (req: Request, res: Response) => string | null
  /** Who holds the tab, as an asker the person reads (the session of its last step, else its task). */
  requesterFor: (owner: string) => Promise<import('../../core/approvals/types.js').ApprovalRequester>
}

/** Who a tab is held for, as browser-v1.ts names it (a task, a session, an agent outside both). */
const OWNER = /^(?:task:[\w.-]{1,120}|session:[\w.-]{1,120}|agent)$/
/** A host name as a browser reports it (a name or an address, no port). */
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$|^\[[0-9a-f:.]{2,45}\]$/i
/** How long the passkey report waits for the approval before it answers (the extension gives it 5 s). */
const RING_MS = 3000

/** A frame shared by every viewer of the tab while it is taken and for this long after. */
const FRAME_SHARE_MS = 900
const FRAME_MS = 8000
/** The capture under way or just taken, per tab (`done`: when it came back). */
const frames = new Map<string, { done?: number; p: Promise<Record<string, unknown>> }>()

/** One `browser:tabs` per task per burst (an open is an own, a report and a note within a moment). */
const ANNOUNCE_MS = 150
const announcing = new Map<string, ReturnType<typeof setTimeout>>()
function announce(owner: string): void {
  if (!owner.startsWith('task:')) return
  const taskId = owner.slice(5)
  if (announcing.has(taskId)) return
  const t = setTimeout(() => {
    announcing.delete(taskId)
    bus.emit(EventNames.BROWSER_TABS_CHANGED, { taskId }, ['web-ui'], { source: 'browser' })
  }, ANNOUNCE_MS)
  t.unref?.()
  announcing.set(taskId, t)
}

const taskOf = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 100) : '')
// A device's name as the hub keeps it (any name a device was given, no control characters).
const deviceOf = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 120 && v.trim() !== '' && !/[\u0000-\u001f]/.test(v) ? v : undefined)
const tabOf = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n >= 0 ? n : undefined
}

type Hub = typeof import('../../core/browser-control/hub.js')

/** The task's tab a frame or Stop names: the browser and the tab; a tab id alone only when it is the task's in one browser. */
function pickTab(h: Hub, owner: string, tab: number, device: string | undefined) {
  const hits = h.viewOf(owner).tabs.filter((t) => t.tab === tab && (!device || t.device === device))
  if (!hits.length) throw new h.BrowserError('That tab is not this task\'s now.', 404, 'not_your_tab')
  if (hits.length > 1) throw new h.BrowserError('That tab id is the task\'s in more than one browser: say which (device).', 409, 'which_browser', { devices: hits.map((t) => t.device) })
  return hits[0]
}

export function mountBrowserView(r: Router, d: ViewDeps): void {
  void hub().then((h) => { h.onTabsChanged(announce) }).catch(() => undefined)

  r.get('/browser/view', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      const taskId = taskOf(req.query.task)
      if (!taskId) throw new h.BrowserError('Which task: ?task=<id>.', 400, 'bad_request')
      // A test run sees none of the person's browser.
      if (ambientTestRun()) return { taskId, tabs: [], browsers: 0, testRun: true }
      const view = h.viewOf(`task:${taskId}`)
      // A sign-in the agent waits for rides on its tab (sign-in-ask.ts).
      const tabs = view.tabs.map((t) => {
        const a = openAsk(t.device, t.tab, `task:${taskId}`)
        return a ? { ...t, signIn: { id: a.id, at: new Date(a.at).toISOString(), ...(a.site ? { site: a.site } : {}), ...(a.note ? { note: a.note } : {}), ...(a.kind ? { kind: a.kind } : {}), ...(a.lapsed ? { lapsed: true } : {}) } } : t
      })
      // The task's recorded steps: the pill offers the replay after its tabs are gone too.
      const replay = await (await replays()).replaySummary(taskId).catch(() => undefined)
      return { taskId, ...view, tabs, browsers: h.connected().length, ...(replay ? { replay } : {}) }
    })
  })

  r.get('/browser/view/frame', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      // A frame is not masked (a password a page shows as text shows in it): the person's alone.
      if (!d.personCaller(req)) throw new h.BrowserError('Only a person watches the live Browser view. An agent takes a screenshot (browser, action screenshot), which draws a shown password as dots.', 403, 'human_only')
      if (ambientTestRun()) throw new h.BrowserError('A test run does not see the person\'s browser.', 409, 'test_run')
      const taskId = taskOf(req.query.task)
      const tab = tabOf(req.query.tab)
      if (!taskId || tab === undefined) throw new h.BrowserError('Which task and tab: ?task=<id>&tab=<n>&device=<browser>.', 400, 'bad_request')
      const owner = `task:${taskId}`
      const known = pickTab(h, owner, tab, deviceOf(req.query.device))
      if (!known.connected) throw new h.BrowserError(`${known.browser} does not answer right now.`, 409, 'browser_not_connected')
      // Per holding: a tab another task took, or this task holds again after a Stop, never gets
      // the picture of an earlier holding (review 2026-11-07).
      const gen = h.tabGen(known.device, tab)
      // The person watching counts as use: the tidy-up never closes a tab under their eyes.
      h.noteActed(known.device, tab)
      const stillHeld = () => h.tabOwner(known.device, tab) === owner && h.tabGen(known.device, tab) === gen
      const notHeld = () => new h.BrowserError('That tab is not this task\'s now.', 404, 'not_your_tab')
      const allowNow = async () => {
        const s = await sites()
        return { ...s.allowOf(await s.readSites()), walnut: await d.walnutAddresses(req) }
      }
      // A browser that streams posts its pictures itself while someone watches (browser-view-stream.ts).
      if (h.hasCap(known.device, 'view-stream')) {
        return streamFrame(req, res, {
          device: known.device, tab, gen, browser: known.browser, stillHeld, notHeld,
          watch: async () => h.send(known.device, 'view_watch', { tab, ms: 6000 }, await allowNow(), FRAME_MS),
        })
      }
      const key = `${owner}\0${known.device}:${tab}\0${gen ?? ''}`
      const held = frames.get(key)
      if (held && (held.done === undefined || Date.now() - held.done < FRAME_SHARE_MS)) return held.p.then((o) => {
        if (!stillHeld()) throw new h.BrowserError('That tab is not this task\'s now.', 404, 'not_your_tab')
        return o
      })
      // Shared from this moment on, before anything is awaited: a second viewer's request joins it.
      const p = (async () => {
        const s = await sites()
        return { ...s.allowOf(await s.readSites()), walnut: await d.walnutAddresses(req) }
      })().then((allow) => h.send(known.device, 'view_frame', { tab }, allow, FRAME_MS)).then(
        (out) => {
          const o = (out ?? {}) as Record<string, unknown>
          // The tab may have gone to the person or another task while the picture was taken: then none.
          if (!stillHeld()) throw new h.BrowserError('That tab is not this task\'s now.', 404, 'not_your_tab')
          h.noteTab(known.device, tab, o)
          return { ...o, tab, device: known.device, browser: known.browser }
        },
        (err: unknown) => {
          // An older extension knows no frames; a busy one answers the next time.
          if (err instanceof h.BrowserError && err.code === 'bad_action') return { tab, browser: known.browser, shown: false, why: 'old_extension', url: known.url, title: known.title, window: known.window }
          if (err instanceof h.BrowserError && err.code === 'browser_timeout') return { tab, browser: known.browser, shown: false, why: 'slow', url: known.url, title: known.title, window: known.window }
          throw err
        },
      )
      // Old pictures are not kept: each holds an image.
      for (const [k, e] of frames) if (e.done !== undefined && Date.now() - e.done > FRAME_SHARE_MS) frames.delete(k)
      const entry: { done?: number; p: typeof p } = { p }
      frames.set(key, entry)
      p.then(() => { entry.done = Date.now() }, () => { if (frames.get(key) === entry) frames.delete(key) })
      return p
    })
  })

  r.post('/browser/view/stop', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      // The person's Stop: a session ends its own use of a tab with close (review 2026-11-07: any
      // session could name any task here and stop its work).
      if (!d.personCaller(req)) throw new h.BrowserError('Stop in the Browser view is the person\'s. An agent gives its own tab back with close.', 403, 'human_only')
      if (ambientTestRun()) throw new h.BrowserError('A test run does not stop work in the person\'s browser.', 409, 'test_run')
      const b = (req.body ?? {}) as { task?: unknown; tab?: unknown; device?: unknown }
      const taskId = taskOf(b.task)
      const tab = tabOf(b.tab)
      if (!taskId || tab === undefined) throw new h.BrowserError('A task and a tab are needed.', 400, 'bad_request')
      const owner = `task:${taskId}`
      let known: ReturnType<typeof pickTab>
      try { known = pickTab(h, owner, tab, deviceOf(b.device)) } catch (err) {
        if (err instanceof h.BrowserError && err.code === 'not_your_tab') return { ok: true, tab, stopped: false }
        throw err
      }
      const s = await sites()
      const allow = { ...s.allowOf(await s.readSites()), walnut: await d.walnutAddresses(req) }
      let out: Record<string, unknown> = {}
      // Only this holding is stopped: the browser and the hub both compare before they let go
      // (review 2026-11-07: a late Stop released the tab the next task had taken meanwhile).
      const gen = h.tabGen(known.device, tab)
      for (const k of [...frames.keys()]) if (k.startsWith(`${owner}\0${known.device}:${tab}\0`)) frames.delete(k)
      endStream(known.device, tab)
      const undo = h.endingTab(known.device, tab, 'stopped')
      try {
        out = (await h.send(known.device, 'view_stop', { tab, owner }, allow, 10_000) ?? {}) as Record<string, unknown>
      } catch (err) {
        undo()
        if (err instanceof h.BrowserError && err.code === 'bad_action') {
          throw new h.BrowserError('This browser\'s Walnut extension is older than the Browser view: use Stop on the page itself, or update the extension (Settings, Browser extension).', 409, 'old_extension')
        }
        throw err
      }
      if (out.stopped === false) {
        undo()
        return { ok: true, ...out, tab, device: known.device, stopped: false }
      }
      // Before the release, which would end the ask as `gone`: the agent hears it was stopped.
      if (endSignIn(known.device, tab, 'stopped', owner)) h.ownerChanged(owner)
      if (!h.releaseTabIf(known.device, tab, owner, gen, 'stopped')) undo()
      log.web.info('browser view stop', { device: known.device, owner, tab, by: 'person' })
      return { ok: true, ...out, tab, device: known.device, stopped: true }
    })
  })

  // Take over and Hand back (the extension's agent-takeover.ts): the person's own clicks in the view.
  const personTab = async (req: Request, h: Hub, verb: string) => {
    if (!d.personCaller(req)) throw new h.BrowserError(`${verb} in the Browser view is the person's: an agent asks them with request_sign_in.`, 403, 'human_only')
    if (ambientTestRun()) throw new h.BrowserError('A test run does not use the person\'s browser.', 409, 'test_run')
    const b = (req.body ?? {}) as { task?: unknown; tab?: unknown; device?: unknown }
    const taskId = taskOf(b.task)
    const tab = tabOf(b.tab)
    if (!taskId || tab === undefined) throw new h.BrowserError('A task and a tab are needed.', 400, 'bad_request')
    const owner = `task:${taskId}`
    const known = pickTab(h, owner, tab, deviceOf(b.device))
    if (!known.connected) throw new h.BrowserError(`${known.browser} does not answer right now.`, 409, 'browser_not_connected')
    if (!h.hasCap(known.device, 'takeover')) throw new h.BrowserError('This browser\'s Walnut extension is older than Take over: update it (Settings, Browser extension), or use the tab in Chrome yourself.', 409, 'old_extension')
    const s = await sites()
    return { owner, tab, known, allow: { ...s.allowOf(await s.readSites()), walnut: await d.walnutAddresses(req) } }
  }

  /** The person takes the tab: from the view's Take over, or their yes on the sign-in's ring (sign-in-ring.ts). */
  const takeOver = async (h: Hub, at: { device: string; tab: number; owner: string }, allow: import('../../core/browser-control/hub.js').WireCommand['allow'], from: 'view' | 'approval' | 'ready') => {
    const out = (await h.send(at.device, 'view_takeover', { tab: at.tab, owner: at.owner }, allow, 15_000) ?? {}) as Record<string, unknown>
    h.noteTab(at.device, at.tab, { driving: true })
    h.noteActed(at.device, at.tab)
    // A sign-in asked of them there waits on them at that computer from now: left unfinished, they
    // are reminded where the tab is (sign-in-late.ts TAKEN_REMINDS says which `from`).
    if (TAKEN_REMINDS[from] === true) markTaken(at.device, at.tab, at.owner)
    log.web.info('browser view take over', { device: at.device, owner: at.owner, tab: at.tab, by: 'person', from })
    return out
  }

  r.post('/browser/view/takeover', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      const { owner, tab, known, allow } = await personTab(req, h, 'Take over')
      const out = await takeOver(h, { device: known.device, tab, owner }, allow, 'view')
      // The sign-in's ring asked for this very step: withdrawn, it was answered here.
      ;(await import('../../core/browser-control/sign-in-ring.js')).signInTaken(known.device, tab, owner)
      return { ok: true, ...out, tab, device: known.device, driving: true }
    })
  })

  /**
   * The browser gives the tab back to the agent. `ifQuiet`: Walnut's own act after a passkey was
   * given (sign-in-given.ts), which the browser does only when the person did nothing in the tab
   * since (`used`: they did; `not_theirs`: they do not have it, and Walnut's record follows).
   */
  const giveBack = async (h: Hub, at: { owner: string; device: string; tab: number }, ifQuiet: boolean): Promise<'back' | 'used' | 'not_theirs'> => {
    const s = await sites()
    const out = (await h.send(at.device, 'view_handback', { tab: at.tab, owner: at.owner, ...(ifQuiet ? { if_quiet: true } : {}) }, s.allowOf(await s.readSites()), 10_000) ?? {}) as Record<string, unknown>
    if (ifQuiet && out.used === true) return 'used'
    h.noteTab(at.device, at.tab, { driving: false })
    if (ifQuiet && out.handedBack !== true) return 'not_theirs'
    h.noteActed(at.device, at.tab)
    log.web.info('browser view hand back', { device: at.device, owner: at.owner, tab: at.tab, ...(ifQuiet ? { by: 'walnut', from: 'passkey_given' } : { by: 'person', from: 'card' }) })
    return 'back'
  }

  // A sign-in's ring, answered yes, is the same Take over (the answer route takes a person's tap only);
  // so is the tab that goes to them as its page asks, in the minutes after they said they are ready.
  void Promise.all([import('../../core/browser-control/sign-in-ring.js'), hub()]).then(([ring, h]) => ring.initSignInRing({
    takeOver: async (at, from) => {
      if (!h.hasCap(at.device, 'takeover') || !h.connected().some((c) => c.device === at.device)) return false
      const s = await sites()
      await takeOver(h, at, s.allowOf(await s.readSites()), from)
      return true
    },
    driving: (at) => h.viewOf(at.owner).tabs.some((t) => t.device === at.device && t.tab === at.tab && t.driving === true),
    handBack: async (at) => { await giveBack(h, at, false) },
    handBackIfQuiet: (at) => giveBack(h, at, true),
    requester: (owner) => d.requesterFor(owner),
  })).catch(() => undefined)

  // The extension: a passkey Walnut keeps was given to the page in an agent's tab the person has
  // (bg-passkey.ts). Noted on the tab's passkey ask: left alone after it, the tab goes back to the
  // agent by itself (sign-in-given.ts). The task is the one Walnut holds the tab for, never one the
  // request names.
  r.post('/browser/passkey-given', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => {
      const h = await hub()
      const b = (req.body ?? {}) as { tab?: unknown; op?: unknown }
      const tab = tabOf(b.tab)
      const owner = tab === undefined ? undefined : h.tabOwner(device, tab)
      if (tab === undefined || !owner) return { ok: true, noted: false, handsBack: false }
      const { passkeyGiven, givenQuietMs } = await import('../../core/browser-control/sign-in-given.js')
      const out = await passkeyGiven(device, tab, owner, b.op === 'create' ? 'create' : 'get')
      if (out.handsBack) {
        // Looked at right when its quiet time is over (the ring's own look every 15 s is the second try).
        const t = setTimeout(() => { void import('../../core/browser-control/sign-in-ring.js').then((ring) => ring.givenDueNow()).catch(() => undefined) }, givenQuietMs() + 250)
        t.unref?.()
      }
      return { ok: true, ...out }
    })
  })

  // The extension: a page in an agent's tab asked for a passkey while the person was not looking
  // at it (agent-passkey-page.ts). Walnut asks them; `asked` tells the extension to hold the request.
  r.post('/browser/passkey', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => {
      const h = await hub()
      const b = (req.body ?? {}) as { tab?: unknown; host?: unknown; owner?: unknown }
      const tab = tabOf(b.tab)
      // The tab's task as Walnut has it; a page that asks as it loads is heard before the answer of
      // its tab's `open` was read here, so then the task is the one the browser itself holds the tab for.
      const owner = tab === undefined ? undefined : h.tabOwner(device, tab) ?? (typeof b.owner === 'string' && OWNER.test(b.owner) ? b.owner : undefined)
      // No task's tab (let go meanwhile), or a browser too old to be taken over: the browser's own answer.
      if (tab === undefined || !owner || !h.hasCap(device, 'takeover')) return { ok: true, asked: false }
      const facts = h.viewOf(owner).tabs.find((t) => t.device === device && t.tab === tab)
      if (facts?.driving) return { ok: true, asked: false }
      // The tab's own address, read by the browser as the page asked: what the person is told, and
      // what a later step is compared with. Never a name from the page.
      const host = typeof b.host === 'string' && HOST.test(b.host) ? b.host.toLowerCase() : facts?.url ? siteKey(facts.url)?.host : undefined
      const input = { owner, device, tab, ...(host ? { host } : {}), ...(facts?.browser ? { browser: facts.browser } : {}), requester: () => d.requesterFor(owner) }
      // They said they are ready a moment ago (their yes after an earlier page stopped waiting,
      // sign-in-late.ts): the tab goes to them now, and the request held on this answer goes with it.
      const ready = await (await import('../../core/browser-control/sign-in-ring.js')).readyTakeOver(input)
      if (ready) return { ok: true, asked: true, request: ready.id }
      const pk = await import('../../core/browser-control/passkey-ask.js')
      const { ask, rang } = pk.askPasskey(input)
      h.noteActed(device, tab)
      h.ownerChanged(owner)
      // The extension holds the page's request on this answer and waits a few seconds for it: the
      // ask is made already, so a slow approval store never turns the answer into "not asked".
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([rang, new Promise((resolve) => { timer = setTimeout(resolve, RING_MS) })]).finally(() => clearTimeout(timer))
      return { ok: true, asked: true, request: ask.id }
    })
  })

  /** An address that reads as a sign-in step: one of these words on its own in the host or the path. */
  const SIGN_IN_ADDRESS = /(?:^|[^a-z])(?:sign-?in|log-?in|logon|auth|authn|authenticate|authorize|oauth2?|challenge|passkeys?|webauthn|sso|mfa|2fa|idp|accounts?)(?:[^a-z]|$)/i
  /** One line a minute for a tab on a site: an agent that goes through many pages there fills no log. */
  const LATE_AGAIN_MS = 60_000
  const lateNoted = new Map<string, number>()
  // The extension: its passkey watch went into an agent's page after the page's own scripts had
  // begun (a busy machine, a page that runs at once). A passkey the page asked for in that moment
  // went to the browser unheard, in a tab nobody looks at, and nothing else can tell: this line is
  // the record of every time it could have happened (docs/reference/browser-control.md).
  r.post('/browser/passkey-watch', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => {
      const h = await hub()
      const b = (req.body ?? {}) as { tab?: unknown; late?: unknown; at?: unknown; ms?: unknown; unheld?: unknown; owner?: unknown; url?: unknown }
      const tab = tabOf(b.tab)
      const at = b.at === 'load' || b.at === 'open' || b.at === 'step' ? b.at : undefined
      // As for a passkey above: a tab's first load is heard before the answer of its `open` was read here.
      const owner = tab === undefined ? undefined : h.tabOwner(device, tab) ?? (typeof b.owner === 'string' && OWNER.test(b.owner) ? b.owner : undefined)
      if (tab === undefined || !owner || !at || b.late !== true) return { ok: true, noted: false }
      const facts = h.viewOf(owner).tabs.find((t) => t.device === device && t.tab === tab)
      // Theirs already: its requests are the browser's own.
      if (facts?.driving) return { ok: true, noted: false }
      // The tab's address as the browser read it (never a name from the page); only its host is kept.
      let page: URL | undefined
      try { page = new URL(typeof b.url === 'string' && b.url.length <= 4096 ? b.url : facts?.url ?? '') } catch { /* no address read yet */ }
      // No site's page (a blank tab before its first address): no passkey is asked for there.
      if (!page || (page.protocol !== 'https:' && page.protocol !== 'http:')) return { ok: true, noted: false }
      const site = page.hostname.toLowerCase()
      // `signIn`: the address reads as a sign-in step, where a page may ask for a passkey as it
      // loads (most late pages never ask for one). `ms`: how long the page had been there unwatched, from its first bytes.
      const signIn = SIGN_IN_ADDRESS.test(site) || SIGN_IN_ADDRESS.test(page.pathname)
      // `unheld`: no "could have": the hold was in the page and a request still went to the browser
      // unheld (no relay heard it in time, or the early hold's time was over before the watch came);
      // `ms` is then when the page made that request. Its line is its own: never folded into a "could have" one.
      const unheld = b.unheld === true
      const now = Date.now()
      const key = `${device}\n${tab}\n${site}\n${signIn}\n${unheld}`
      if (now - (lateNoted.get(key) ?? 0) < LATE_AGAIN_MS) return { ok: true, noted: true, signIn, again: true }
      if (lateNoted.size > 500) for (const [k, t] of lateNoted) if (now - t >= LATE_AGAIN_MS) lateNoted.delete(k)
      lateNoted.set(key, now)
      const ms = typeof b.ms === 'number' && Number.isFinite(b.ms) && b.ms >= 0 ? Math.min(Math.round(b.ms), 86_400_000) : undefined
      log.web.info('browser passkey watch: put in after the page\'s scripts began, a passkey it asked for before that was not held', {
        device, owner, tab, site, at, signIn, ...(ms !== undefined ? { ms } : {}), ...(unheld ? { unheld: true } : {}),
      })
      return { ok: true, noted: true, signIn }
    })
  })

  r.post('/browser/view/handback', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      const { owner, tab, known, allow } = await personTab(req, h, 'Hand back')
      const out = (await h.send(known.device, 'view_handback', { tab, owner }, allow, 10_000) ?? {}) as Record<string, unknown>
      h.noteTab(known.device, tab, { driving: false })
      h.noteActed(known.device, tab)
      // The sign-in the agent waited for is done: its waiting call answers now.
      const ask = endSignIn(known.device, tab, 'done', owner)
      h.ownerChanged(owner)
      log.web.info('browser view hand back', { device: known.device, owner, tab, by: 'person', signIn: !!ask })
      return { ok: true, ...out, tab, device: known.device, driving: false, ...(ask ? { signIn: 'done' } : {}) }
    })
  })

  // Open in Chrome (the extension's agent-reveal.ts): the person's own click brings the task's tab
  // to the front in their browser, the one way besides Take over that the agent window comes forward
  // (2026-11-17, the user: "any time it can jump there"). Unlike Take over the agent keeps the tab.
  // With no tab left (the agent closed it), the page of a replay step opens again in the agent
  // window as the task's tab, then comes forward. The address is read here from the task's own
  // replay, never taken from the request.
  r.post('/browser/view/reveal', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      if (!d.personCaller(req)) throw new h.BrowserError('Open in Chrome is the person\'s own click: an agent never brings a window forward.', 403, 'human_only')
      if (ambientTestRun()) throw new h.BrowserError('A test run does not use the person\'s browser.', 409, 'test_run')
      const b = (req.body ?? {}) as { task?: unknown; tab?: unknown; device?: unknown; step?: unknown }
      const taskId = taskOf(b.task)
      if (!taskId) throw new h.BrowserError('Which task: { task }.', 400, 'bad_request')
      const owner = `task:${taskId}`
      const tab = tabOf(b.tab)
      const s = await sites()
      const allow = { ...s.allowOf(await s.readSites()), walnut: await d.walnutAddresses(req) }
      const ready = (device: string, browser: string) => {
        if (!h.connected().some((c) => c.device === device)) throw new h.BrowserError(`${browser} does not answer right now.`, 409, 'browser_not_connected')
        if (!h.hasCap(device, 'reveal')) throw new h.BrowserError('This browser\'s Walnut extension is older than Open in Chrome: update it (Settings, Browser extension).', 409, 'old_extension')
      }
      // The tab the view follows; else, unless a replay step was picked, the task's one live tab
      // (the followed one closed while another is open: never a third tab for it).
      const asked = deviceOf(b.device)
      const tabs = h.viewOf(owner).tabs.filter((t) => t.connected && (!asked || t.device === asked))
      const live = (tab === undefined ? undefined : tabs.find((t) => t.tab === tab)) ?? (b.step === undefined && tabs.length === 1 ? tabs[0] : undefined)
      if (live) {
        ready(live.device, live.browser)
        try {
          const out = (await h.send(live.device, 'view_reveal', { tab: live.tab, owner }, allow, 10_000) ?? {}) as Record<string, unknown>
          h.notePersonOpened(live.device, live.tab)
          log.web.info('browser view reveal', { device: live.device, owner, tab: live.tab, by: 'person' })
          return { ok: true, ...out, tab: live.tab, device: live.device, revealed: true }
        } catch (err) {
          // The tab went just now (closed, or Stop): open its page again below.
          if (!(err instanceof h.BrowserError) || err.code !== 'not_your_tab') throw err
        }
      }
      // No tab of the task's open: the page of the step the person picked, else the last with an address.
      const steps = await (await replays()).listSteps(taskId)
      const want = typeof b.step === 'string' ? b.step.slice(0, 40) : undefined
      const step = want ? steps.find((x) => x.id === want) : [...steps].reverse().find((x) => !!x.url)
      const url = step?.url
      if (!url || !/^https?:\/\//i.test(url)) throw new h.BrowserError('There is no page of this task to open: its tab is gone and no step has an address.', 404, 'no_page')
      // Quit, or its profile has no window: Walnut opens it itself and waits for it (browser-wake.ts).
      await (await import('../../core/browser-control/browser-wake.js')).wakeIfQuiet(h, 50_000, asked ? { want: asked } : {})
      const browsers = h.connected()
      const last = h.lastDeviceOf(owner)
      const device = asked ?? (last && browsers.some((c) => c.device === last) ? last : browsers.length === 1 ? browsers[0].device : undefined)
      if (!device) {
        if (!browsers.length) throw new h.BrowserError('No browser lets agents in right now: the browser with the Walnut extension is closed, has no window open, or has agents off.', 409, 'browser_not_connected')
        throw new h.BrowserError('More than one browser is connected: say which (device).', 409, 'which_browser', { devices: browsers.map((c) => c.device) })
      }
      ready(device, browsers.find((c) => c.device === device)?.label ?? device)
      // Named as an agent's open is: its tab group and pill read the task's name.
      const who = await import('../../core/task-manager.js').then((m) => m.getTask(taskId)).then((t) => t.title?.slice(0, 80), () => undefined)
      const out = (await h.send(device, 'view_reveal', { url, owner, ...(who ? { who } : {}) }, allow, 30_000) ?? {}) as Record<string, unknown>
      const opened = typeof out.tab === 'number' ? out.tab : undefined
      if (opened !== undefined) {
        h.ownTab(device, opened, owner, { url, ...(typeof out.title === 'string' ? { title: out.title } : {}), window: 'agent' })
        h.notePersonOpened(device, opened)
      }
      log.web.info('browser view reveal', { device, owner, tab: opened, by: 'person', reopened: true, step: step?.id })
      return { ok: true, ...out, device, url, reopened: true, revealed: true }
    })
  })

  // "Show it live" on a covered window (the extension's grant-open.ts): Chrome lets the extension
  // ask for its debugger only inside a click on its own page, so this opens that page; the grant
  // itself is the person's two clicks there. A person's request brings the page up in their window;
  // anyone else's (an agent may ask too) opens it in the background, never focusing anything.
  r.post('/browser/view/grant', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      if (ambientTestRun()) throw new h.BrowserError('A test run does not use the person\'s browser.', 409, 'test_run')
      const b = (req.body ?? {}) as { task?: unknown; tab?: unknown; device?: unknown }
      const taskId = taskOf(b.task)
      const tab = tabOf(b.tab)
      if (!taskId || tab === undefined) throw new h.BrowserError('A task and a tab are needed.', 400, 'bad_request')
      const owner = `task:${taskId}`
      const known = pickTab(h, owner, tab, deviceOf(b.device))
      if (!known.connected) throw new h.BrowserError(`${known.browser} does not answer right now.`, 409, 'browser_not_connected')
      if (!h.hasCap(known.device, 'live-pictures')) throw new h.BrowserError('This browser\'s Walnut extension is older than live pictures: update it (Settings, Browser extension).', 409, 'old_extension')
      const person = d.personCaller(req)
      const s = await sites()
      const allow = { ...s.allowOf(await s.readSites()), walnut: await d.walnutAddresses(req) }
      const out = (await h.send(known.device, 'view_grant', { tab, person }, allow, 10_000) ?? {}) as Record<string, unknown>
      log.web.info('browser view grant page', { device: known.device, owner, tab, by: person ? 'person' : 'agent', opened: out.opened === true })
      return { ok: true, ...out, tab, device: known.device }
    })
  })

  // The extension: the person pressed Hand back on the tab's own pill.
  r.post('/browser/handback', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => {
      const h = await hub()
      const tab = tabOf((req.body as { tab?: unknown } | undefined)?.tab)
      const owner = tab === undefined ? undefined : h.tabOwner(device, tab)
      if (tab === undefined || !owner) return { ok: true, handedBack: false }
      h.noteTab(device, tab, { driving: false })
      const ask = endSignIn(device, tab, 'done', owner)
      h.ownerChanged(owner)
      log.web.info('browser view hand back', { device, owner, tab, by: 'person', from: 'page', signIn: !!ask })
      return { ok: true, handedBack: true }
    })
  })

  // The extension: the person pressed Walnut on the tab's own pill, the browser runs on this machine
  // and has no Walnut tab open: the Mac app comes forward at `to` when this machine has it (open-walnut-app.ts).
  r.post('/browser/open-app', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => {
      // A test run against this server never brings the person's own app forward.
      if (ambientTestRun()) return { ok: true, opened: false }
      const to = (req.body as { to?: unknown } | undefined)?.to
      const { openInWalnutApp } = await import('../../core/browser-control/open-walnut-app.js')
      const opened = typeof to === 'string' && await openInWalnutApp(to).catch((err) => { log.web.warn('browser open app: the app did not open', { error: String(err) }); return false })
      log.web.info('browser open app', { device, to, opened })
      return { ok: true, opened }
    })
  })

  // The Browser replay (replay-store.ts). Its pictures are not masked, as a live frame is not: the person's alone.
  r.get('/browser/view/replay', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      if (!d.personCaller(req)) throw new h.BrowserError('Only a person watches the Browser replay.', 403, 'human_only')
      const taskId = taskOf(req.query.task)
      if (!taskId) throw new h.BrowserError('Which task: ?task=<id>.', 400, 'bad_request')
      const r = await replays()
      const { readSites } = await sites()
      const steps = (await r.listSteps(taskId)).map(({ file, ...s }) => ({ ...s, picture: !!file }))
      return { taskId, steps, days: (await readSites()).replayDays }
    })
  })

  r.get('/browser/view/replay/frame', (req, res, next) => {
    void d.run(res, next, async () => {
      const h = await hub()
      if (!d.personCaller(req)) throw new h.BrowserError('Only a person watches the Browser replay.', 403, 'human_only')
      const taskId = taskOf(req.query.task)
      const id = typeof req.query.id === 'string' ? req.query.id.slice(0, 40) : ''
      if (!taskId || !id) throw new h.BrowserError('Which task and step: ?task=<id>&id=<step>.', 400, 'bad_request')
      const found = await (await replays()).stepPicture(taskId, id)
      if (!found) throw new h.BrowserError('That step has no picture (deleted after the days kept, or never taken).', 404, 'no_picture')
      const pic = req.query.size === 'thumb' ? await (await images()).thumbnailJpeg(found, THUMB_W) : found
      // No thumbnail (image resizing not there yet): the filmstrip leaves that frame empty.
      if (!pic) throw new h.BrowserError('No thumbnail of that step now (image resizing is not available).', 404, 'no_thumbnail')
      // JSON, as the live frame: the web's client adds the device's token, which an <img> would not.
      res.setHeader('Cache-Control', 'private, max-age=3600')
      return { id, image: `data:image/jpeg;base64,${pic.toString('base64')}` }
    })
  })

  r.post('/browser/view/replay', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => (await replays()).acceptStep(await hub(), device, (req.body ?? {}) as Record<string, unknown>))
  })

  // The extension's pictures while someone watches (browser-view-stream.ts).
  r.post('/browser/view/push', (req, res, next) => {
    const device = d.extensionOf(req, res)
    if (!device) return
    void d.run(res, next, async () => streamPush(await hub(), device, (req.body ?? {}) as Record<string, unknown>))
  })
}

export function _resetBrowserViewForTesting(): void {
  frames.clear()
  _resetBrowserStreamsForTesting()
  for (const t of announcing.values()) clearTimeout(t)
  announcing.clear()
}
