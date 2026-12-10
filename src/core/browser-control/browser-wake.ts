/**
 * Walnut opens the person's browser itself when its extension stopped reaching Walnut with agents
 * still on (the browser was quit, or its profile has no window left, which stops the profile's
 * extensions). 2026-11-21, the user, after an agent stopped and asked him to open Chrome:
 * "怎么就连接不到那个 Chrome 了？... 别他妈老问我". Opening a browser needs no hand of his.
 *
 *   - Only a Chrome-family browser on this machine (its polls came from here, browser-v1.ts
 *     noteLocalBrowser), on a Mac, with the experiment `browser_opens_itself` on, from this
 *     machine's own Walnut (never an ephemeral or sandbox copy).
 *   - Only when the last thing that browser did was poll with agents on (a poll that serves only
 *     tabs handed to agents, `handed-tabs-only`, is agents off). Turning agents off or
 *     disconnecting it is the person's (noteLocalGone), and stays theirs across a restart: each
 *     browser's last state is kept on disk (LOCAL_FILE, machine-local, never synced).
 *   - Never while it may only be between polls (it polled in the last minute, or Walnut started a
 *     minute ago): a running extension polls at least every 30 s.
 *   - Which browser and profile: the one whose profile has this extension (its id, from the
 *     extension's poll) installed; with several, the one Chrome used last (Local State
 *     `last_used`, else one open when it last ran).
 *   - A step keeps time for itself: what it waits for the browser comes out of its own budget,
 *     leaving STEP_RESERVE_MS for the step.
 *   - How: `open -g -n -a <app> --args --profile-directory=<profile> --new-window <woke page>`.
 *     -g keeps the person's front app in front; -n hands the command line to a browser already
 *     running (which opens a window of that profile) or starts it. The woke page is a web page of
 *     this Walnut (browser-v1.ts GET /browser/woke), never the extension's own page: Chrome drops a
 *     chrome-extension:// address given for a profile it put away. The extension turns that window
 *     into its keeper and takes it to the Dock (packages/browser-extension/src/profile-keeper.ts).
 *     Tried in Chrome for Testing 2026-11-27/28: running, quit, or with the profile put away; the
 *     front app never changed.
 *   - One wake at a time, at most once a minute; every step meanwhile waits for it. A wake the
 *     browser never answered is not tried again until it polls (an extension disabled or unpaired
 *     there would otherwise open a window every minute).
 */
import { createHash } from 'node:crypto'
import { execFile } from '../../lib/spawn-off-thread.js'
import { access, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { IS_DEMO, IS_EPHEMERAL, TMP_DIR, WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { installRoot } from './extension-install.js'
import { appLaunchEnv } from '../../providers/session-env.js'

/** Chromium browsers on a Mac: the app and its data folder under ~/Library/Application Support. */
export const MAC_BROWSERS: ReadonlyArray<{ app: string; dir: string }> = [
  { app: 'Google Chrome', dir: 'Google/Chrome' },
  { app: 'Microsoft Edge', dir: 'Microsoft Edge' },
  { app: 'Brave Browser', dir: 'BraveSoftware/Brave-Browser' },
  { app: 'Chromium', dir: 'Chromium' },
]

/** The Walnut extension on the Chrome Web Store (web/src/components/passwords/ExtensionInstall.tsx). */
export const STORE_ID = 'ngkloakmnoagffcjhgkjkkmdnomkphgn'

/** Chrome's id for an extension loaded from a folder: its path's SHA-256, the first 32 hex digits as a to p. */
export function unpackedId(dir: string): string {
  return [...createHash('sha256').update(dir).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')
}

/** Walnut's page a woken browser opens (browser-v1.ts serves it; profile-keeper.ts finds it by this path). */
export const WAKE_PATH = '/api/v1/browser/woke'
export const WAKE_EVERY_MS = 60_000
/** How long an agent's step waits for a woken browser to connect. */
export const WAKE_WAIT_MS = 25_000
/** A browser that polled this recently, or a Walnut that started this recently, may only be between polls. */
export const BETWEEN_POLLS_MS = 60_000
/** A browser quiet longer than this is not opened (hub.ts names a quiet browser for two days too). */
export const WAKE_WITHIN_MS = 48 * 60 * 60_000
/** Each local browser's last state, kept across restarts. Machine-local scratch: never synced. */
export const LOCAL_FILE = path.join(TMP_DIR, 'browser-control', 'local-browsers.json')
/** What a step keeps for itself after waiting for a woken browser. */
export const STEP_RESERVE_MS = 20_000

/** One browser on this machine: what it last did, and the wake it has not answered. */
export interface LocalBrowser { extId?: string; browser: string; last: 'on' | 'off' | 'disconnected'; at: number; wokeAt?: number }

const local = new Map<string, LocalBrowser>()
let loaded: Promise<void> | undefined
let savedAt = 0
let saving: Promise<unknown> = Promise.resolve()
/** When this server started (not when this file loaded: that is the first browser request). */
let bootAt = Date.now() - process.uptime() * 1000
let lastWake = 0
/** When `open` last ran and succeeded: steps wait for that browser only. */
let openedAt = 0
let inflight: Promise<WakeResult> | undefined
/** The experiment, as last read (wakeAvailable is asked where nothing may wait). */
let flagOn = false

export interface WakeDeps {
  /** This Walnut's own address as the browser reaches it (http://localhost:<port>). */
  origin?: string
  platform?: string
  home?: string
  /** This is the machine's own Walnut, not an ephemeral or sandbox copy. */
  ownServer?: boolean
  enabled?: () => Promise<boolean>
  run?: (cmd: string, args: string[]) => Promise<void>
  readDir?: (p: string) => Promise<string[]>
  readText?: (p: string) => Promise<string>
  exists?: (p: string) => Promise<boolean>
  /** The browser the step names, or holds a tab in: preferred, and woken even while another is connected. */
  want?: string
  /** Where the browsers' states are kept (LOCAL_FILE); null keeps them in memory only. */
  file?: string | null
  now?: number
}

const isOwnServer = (): boolean => !IS_EPHEMERAL && !IS_DEMO && !/^\/(private\/)?(tmp|var\/folders)(\/|$)/.test(path.resolve(WALNUT_HOME))

function load(file: string | null): Promise<void> {
  if (!file) return Promise.resolve()
  return (loaded ??= readFile(file, 'utf8').then((t) => {
    const o = JSON.parse(t) as Record<string, LocalBrowser>
    for (const [d, r] of Object.entries(o)) {
      if (!local.has(d) && r && typeof r.at === 'number' && (r.last === 'on' || r.last === 'off' || r.last === 'disconnected')) local.set(d, r)
    }
  }).catch(() => undefined))
}

function save(file: string | null, now: number, force: boolean): void {
  // A poll comes every few seconds: its time is written every ten minutes, a change at once.
  if (!file || (!force && now - savedAt < 10 * 60_000)) return
  savedAt = now
  const text = JSON.stringify(Object.fromEntries(local))
  // One write after the other, so an older state never lands last; a whole file or none (rename).
  const part = `${file}.${process.pid}.part`
  saving = saving.then(() => mkdir(path.dirname(file), { recursive: true })).then(() => writeFile(part, text)).then(() => rename(part, file)).catch(() => undefined)
}

async function refreshFlag(deps: WakeDeps): Promise<boolean> {
  const enabled = deps.enabled ?? (async () => {
    const { experimentalEnabled } = await import('../experimental.js')
    const { getConfig } = await import('../config-manager.js')
    return experimentalEnabled((await getConfig()).experimental, 'browser_opens_itself')
  })
  flagOn = await enabled().catch(() => false)
  return flagOn
}

/** A poll from this machine (browser-v1.ts): `extId` is the extension's own id, when it says it. */
export async function noteLocalBrowser(device: string, extId: unknown, browser: unknown, deps: WakeDeps & { caps?: unknown } = {}): Promise<void> {
  const now = deps.now ?? Date.now()
  const file = deps.file === undefined ? LOCAL_FILE : deps.file
  await load(file)
  const before = local.get(device)
  const id = typeof extId === 'string' && /^[a-p]{32}$/.test(extId) ? extId : before?.extId
  const kind = typeof browser === 'string' ? browser.slice(0, 40) : before?.browser ?? 'browser'
  // Agents off with a tab still handed to them: the extension polls for that tab only.
  const last = Array.isArray(deps.caps) && deps.caps.includes('handed-tabs-only') ? 'off' : 'on'
  local.set(device, { ...(id ? { extId: id } : {}), browser: kind, last, at: now })
  save(file, now, !before || before.last !== last || before.extId !== id || before.wokeAt !== undefined)
  void refreshFlag(deps)
}

/** The person turned agents off in that browser, or disconnected it (browser-v1.ts). */
export async function noteLocalGone(device: string, why: 'off' | 'disconnected', deps: WakeDeps = {}): Promise<void> {
  const file = deps.file === undefined ? LOCAL_FILE : deps.file
  await load(file)
  const before = local.get(device)
  if (!before) return
  local.set(device, { ...before, last: why, at: deps.now ?? Date.now() })
  save(file, deps.now ?? Date.now(), true)
}

/** The browser Walnut would open now, and why not when none. */
function candidate(now: number, want?: string): { device: string; b: LocalBrowser } | { why: string } {
  // Firefox keeps its extensions with no window open, and Walnut opens only Chrome-family browsers.
  const named = want ? local.get(want) : undefined
  if (want && !named) return { why: 'that browser is not on this machine' }
  const [device, b] = named ? [want!, named] : [...local.entries()].filter(([, x]) => x.browser === 'chrome').sort((x, y) => y[1].at - x[1].at)[0] ?? []
  if (b && b.browser !== 'chrome') return { why: 'no Chrome-family browser on this machine reached Walnut' }
  if (!device || !b) return { why: 'no Chrome-family browser on this machine reached Walnut' }
  if (b.last !== 'on') return { why: b.last === 'off' ? 'the person turned agents off' : 'the person disconnected it' }
  if (now - b.at > WAKE_WITHIN_MS) return { why: 'quiet for over two days' }
  if (b.wokeAt !== undefined && b.wokeAt > b.at) return { why: 'opened before and it did not connect' }
  return { device, b }
}

/** Walnut would open the browser on an agent's next step (the words an agent reads say so only then). */
export function wakeAvailable(now = Date.now(), platform: string = process.platform): boolean {
  return platform === 'darwin' && flagOn && isOwnServer() && 'device' in candidate(now)
}

/** The same, after reading the experiment and the browsers kept on disk (right after a restart nothing polled yet). */
export async function wakeAvailableNow(deps: WakeDeps = {}): Promise<boolean> {
  if ((deps.platform ?? process.platform) !== 'darwin') return false
  await load(deps.file === undefined ? LOCAL_FILE : deps.file)
  await refreshFlag(deps)
  return wakeAvailable(deps.now ?? Date.now(), deps.platform ?? process.platform)
}

/** The browser and profile that has extension `extId` installed (the one Chrome used last, when several). */
export async function findProfile(extId: string, deps: WakeDeps = {}): Promise<{ app: string; profile: string } | undefined> {
  const home = deps.home ?? os.homedir()
  const readDir = deps.readDir ?? ((p) => readdir(p))
  const readText = deps.readText ?? ((p) => readFile(p, 'utf8'))
  const exists = deps.exists ?? ((p) => access(p).then(() => true, () => false))
  for (const b of MAC_BROWSERS) {
    if (!(await exists(`/Applications/${b.app}.app`)) && !(await exists(path.join(home, 'Applications', `${b.app}.app`)))) continue
    const root = path.join(home, 'Library/Application Support', b.dir)
    const names = (await readDir(root).catch(() => [] as string[])).filter((n) => /^(Default|Profile \d+)$/.test(n))
    const found: string[] = []
    for (const name of names) {
      for (const file of ['Secure Preferences', 'Preferences']) {
        // A string search, never a parse: a profile's preferences run to megabytes.
        const text = await readText(path.join(root, name, file)).catch(() => '')
        if (text.includes(`"${extId}":{`)) { found.push(name); break }
      }
    }
    if (found.length > 1) {
      // Local State: "last_used" is the profile used last; "last_active_profiles" those open when it last ran.
      const state = await readText(path.join(root, 'Local State')).catch(() => '')
      const used = /"last_used":"([^"]*)"/.exec(state)?.[1]
      const recent = /"last_active_profiles":\[([^\]]*)\]/.exec(state)?.[1] ?? ''
      const pick = found.find((n) => n === used) ?? found.find((n) => recent.includes(`"${n}"`))
      log.web.info('browser wake: several profiles have the extension', { found, pick: pick ?? found[0] })
      if (pick) return { app: b.app, profile: pick }
    }
    if (found.length) return { app: b.app, profile: found[0] }
  }
  return undefined
}

/** The command that opens `profile` of `app` in the background with Walnut's woke page at `origin`. */
export function wakeCommand(app: string, profile: string, origin: string): string[] {
  return ['-g', '-n', '-a', app, '--args', `--profile-directory=${profile}`, '--new-window', `${origin}${WAKE_PATH}`]
}

export type WakeResult = { opened: true; app: string; profile: string } | { opened: false; why: string }

/** Open the browser on this machine that went quiet with agents on (one at a time, once a minute). */
export function wakeBrowser(deps: WakeDeps = {}): Promise<WakeResult> {
  if (inflight) return inflight
  const p = doWake(deps).finally(() => { if (inflight === p) inflight = undefined })
  inflight = p
  return p
}

async function doWake(deps: WakeDeps): Promise<WakeResult> {
  const now = deps.now ?? Date.now()
  if ((deps.platform ?? process.platform) !== 'darwin') return { opened: false, why: 'not a Mac' }
  if (!(deps.ownServer ?? isOwnServer())) return { opened: false, why: 'not this machine\'s own Walnut' }
  if (!(await refreshFlag(deps))) return { opened: false, why: 'the experiment is off' }
  const file = deps.file === undefined ? LOCAL_FILE : deps.file
  await load(file)
  const c = candidate(now, deps.want)
  if (!('device' in c)) return { opened: false, why: c.why }
  if (now - Math.max(c.b.at, bootAt) < BETWEEN_POLLS_MS) return { opened: false, why: 'it may only be between polls' }
  if (now - lastWake < WAKE_EVERY_MS) return { opened: false, why: 'opened a moment ago' }
  lastWake = now
  // The id the extension said, else the store's and the one from Walnut's own folder (an older
  // build that did not say it): found on this machine's disk, it is here.
  const ids = [...new Set([c.b.extId, STORE_ID, unpackedId(path.join(installRoot(process.env, 'darwin', deps.home ?? os.homedir()), 'chrome'))].filter((x): x is string => !!x))]
  let found: { app: string; profile: string } | undefined
  for (const id of ids) { found = await findProfile(id, deps); if (found) break }
  if (!found) return { opened: false, why: 'no browser profile on this machine has the extension' }
  local.set(c.device, { ...c.b, wokeAt: now })
  save(file, now, true)
  const run = deps.run ?? ((cmd, args) => new Promise<void>((resolve, reject) => {
    execFile(cmd, args, { timeout: 15_000, env: appLaunchEnv(process.env) }, (err) => (err ? reject(err) : resolve()))
  }))
  const origin = deps.origin ?? process.env.WALNUT_SERVER_URL ?? 'http://localhost:3456'
  try {
    await run('open', wakeCommand(found.app, found.profile, origin))
    openedAt = deps.now ?? Date.now()
  } catch (err) {
    return { opened: false, why: `open failed: ${err instanceof Error ? err.message : String(err)}` }
  }
  return { opened: true, app: found.app, profile: found.profile }
}

/** What wakeIfQuiet reads of the hub (hub.ts). */
export interface WakeHub {
  connected(): unknown[]
  lastGone(): { why: string } | undefined
  waitConnected(ms: number): Promise<void>
}

/**
 * Before an agent's browser step picks a browser (browser-v1.ts act, browser-view-v1.ts): with none
 * connected, Walnut opens the local one that went quiet with agents on and waits for it to connect.
 * A step that comes while another's wake is starting the browser waits for it too. `leftMs`: what
 * is left of the step's own budget.
 */
export async function wakeIfQuiet(h: WakeHub, leftMs: number, deps: WakeDeps = {}): Promise<WakeResult | undefined> {
  const why = h.lastGone()?.why
  const live = h.connected() as Array<{ device?: string }>
  // The browser the step wants is connected, or (naming none) any is: nothing to open.
  if (deps.want ? live.some((c) => c.device === deps.want) : live.length) return undefined
  if (!deps.want && why !== undefined && why !== 'quiet') return undefined
  // Fixed clock in tests (deps.now plus what was waited), the real one otherwise.
  let waited = 0
  const clock = () => (deps.now === undefined ? Date.now() : deps.now + waited)
  const deadline = clock() + leftMs
  const wait = async (ms: number) => { const t = Math.max(0, ms); await h.waitConnected(t); waited += t }
  const at = (): WakeDeps => (deps.now === undefined ? deps : { ...deps, now: clock() })
  let r = await wakeBrowser(at())
  if (!r.opened && r.why === 'it may only be between polls') {
    // It went a moment ago: give it the rest of a minute to poll, then open it.
    const c = candidate(clock(), deps.want)
    const rest = 'device' in c ? BETWEEN_POLLS_MS - (clock() - Math.max(c.b.at, bootAt)) : 0
    if (rest > deadline - clock() - WAKE_WAIT_MS - STEP_RESERVE_MS) return r
    await wait(rest)
    if ((h.connected() as Array<{ device?: string }>).some((x) => !deps.want || x.device === deps.want)) return r
    r = await wakeBrowser(at())
  }
  // Wait for the browser `open` started (this step's, or one a step a moment ago started).
  if (openedAt && clock() - openedAt < WAKE_WAIT_MS) {
    if (r.opened) log.web.info('browser wake', r)
    await wait(Math.min(WAKE_WAIT_MS - (clock() - openedAt), deadline - clock() - STEP_RESERVE_MS))
  }
  return r
}

/** For tests: the writes started so far are on disk. */
export function _flushWakeForTesting(): Promise<unknown> { return saving }

/** For tests. */
export function _resetWakeForTesting(o: { bootAt?: number; flag?: boolean } = {}): void {
  local.clear(); loaded = undefined; savedAt = 0; lastWake = 0; openedAt = 0; inflight = undefined
  bootAt = o.bootAt ?? 0; flagOn = o.flag ?? false
}
