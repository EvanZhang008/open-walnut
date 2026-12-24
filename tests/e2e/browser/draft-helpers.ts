/**
 * Shared helpers for the draft session column ("+" → an empty column, zero network).
 *
 * The one verb "New" work rerouted every launcher entry point (todo toolbar "+",
 * project header "+", pin-tier header "+", the chat "+ Session" pill, `/session`,
 * ⌘⇧Enter) to a DRAFT column instead of the chat-anchored SessionPathSelector.
 * The picker itself is unchanged and still lives INSIDE each draft column, so a
 * spec that used to click the chat pill and drive `.sps-*` selectors only needs a
 * new route in — that is exactly what `openDraftOnCwd` provides.
 *
 * Driving idiom copied verbatim from tests/e2e/browser/session-path-selector.spec.ts
 * and codex-lifecycle.spec.ts: switch to the This Mac host tab when the fixture is in
 * multi-host mode, fill `.sps-search-input` with the absolute path, then
 * Shift+Enter to confirm (an engine is picked afterwards on the composer's model
 * pill, `pickDraftEngine`: the picker only picks a folder and a host). The only difference is
 * SCOPE — every locator is rooted at the draft panel, because several draft
 * columns (plus the chat-anchored picker) can be mounted at once and a bare
 * document-level `.sps-search-input` would grab whichever renders first.
 *
 * WHERE THE PILLS LIVE. The cwd/host + project pills left the composer's controls
 * row for a launch stack (`.draft-launch-bar`) that in the approved v4 layout sits
 * INSIDE `.session-panel-input`, directly above the composer — HOW a session
 * launches is a property of the column, not of the message, but it belongs next to
 * the verbs it configures rather than a panel-height away under the header (where
 * an earlier revision put it). Through BOTH moves the container kept its
 * `.draft-composer-bar` marker class on purpose, so every selector below (and in
 * the ~12 specs that reach the picker through a draft) is unchanged.
 *
 * The second half of this file is the home-strip fixture kit (panel count, seeded
 * columns, task probes) shared with tests/e2e/browser/draft-session-column.spec.ts.
 */

import { expect, type Locator, type Page } from '@playwright/test'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { waitForBoardList } from './home-navigation-helpers'

/** The chat spot's layout key. Absent = open, on Main (web/src/pages/home-panel-flags.ts). */
export const CHAT_VISIBLE_KEY = 'open-walnut-home-chat-visible'

/**
 * Boot with the Ask Walnut slot OPEN, the way a user who opened it once sees the
 * page. Call BEFORE the first navigation.
 *
 * The shared fixture boots with the chat closed (test-server.ts seeds a stored
 * 'false'), so a spec about the slot (or one that types into it) states that
 * premise up front instead of leaning on a default. Both halves are load bearing:
 * - `isolateUiPrefs`: the key is mirrored to the SHARED fixture server, so a
 *   'true' pushed up from here would open the chat for every later spec that
 *   expects it closed, and a 'false' another spec left there would close it here.
 * - absent-only: the init script runs again on every reload, and a spec that
 *   closes the chat and reloads must see its own 'false', not a fresh 'true'.
 */
export async function openChatOnLoad(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await page.addInitScript((key) => {
    try { if (localStorage.getItem(key) === null) localStorage.setItem(key, 'true') } catch { /* storage off */ }
  }, CHAT_VISIBLE_KEY)
}

/**
 * A REAL session panel — neither the pending placeholder nor a draft.
 *
 * Load-bearing for every spec that resolves the panel right after the
 * quick-start response: the strip is wrapped in auto-animate (MainPage's
 * `useAutoAnimate`, duration 320ms), whose FLIP leave-animation keeps the
 * outgoing draft element in the DOM for one more paint AFTER React has dropped
 * it. Measured on the live fixture: at the instant the POST resolves both the
 * draft and the new real panel match `.session-panel:not(.pending-session-panel)`
 * (two elements → Playwright strict-mode violation); by +700ms only the real one
 * remains. Excluding the draft class asserts the same fact without racing an
 * animation — it is NOT a weaker check, since a draft that genuinely failed to
 * resolve is caught by the acceptance suite
 * (tests/e2e/browser/draft-session-column.spec.ts asserts
 * `.draft-session-panel` reaches count 0 after Start).
 *
 * The filter WITHOUT the strip scope, for the callers that supply their own column
 * scope (codex-mobile pins the mobile-active column).
 */
export const REAL_PANEL_IN_COLUMN = '.session-panel:not(.pending-session-panel):not(.draft-session-panel)'

/**
 * The same panel, scoped to the session strip — the form specs should use.
 *
 * The scope is load bearing for exactly the reason `DRAFT_PANEL`'s is: the home
 * page's chat spot is the Ask Walnut slot, and that slot mounts a REAL
 * `SessionPanel` of its own for the selected ask, EARLIER in the DOM. An unscoped
 * `.first()` therefore grabbed the slot's panel instead of the column under test,
 * and an unscoped count assertion counted it too.
 */
export const REAL_PANEL = `.main-page-session-column ${REAL_PANEL_IN_COLUMN}`

/**
 * Every draft COLUMN, scoped to the session strip.
 *
 * The strip scope is load bearing since the home page's chat spot became the Ask
 * Walnut slot (P1 of "remove the main agent"): that slot renders a
 * `.draft-session-panel` of its OWN whenever it has no conversation to show, and
 * it sits earlier in the DOM — so an unscoped `.draft-session-panel` matched the
 * slot's composer instead of the column under test, and an unscoped
 * `toHaveCount(0)` ("the draft resolved into a real panel") failed on a page where
 * the slot happened to be showing its composer.
 */
export const DRAFT_PANEL = '.main-page-session-column .draft-session-panel'

/** Where the tab keeps the place that is full screen (web/src/hooks/fullscreen-owner.ts). */
const FULLSCREEN_PLACE_KEY = 'open-walnut-view:tab.fullscreen'

/**
 * Leave full screen the way the user does: the full-screen panel's own "Exit full screen" control.
 *
 * Full screen and a panel's split view (Board, Files, Changed, Terminal, ...) come back after a
 * reload or another visit as they were left (hooks/fullscreen-owner.ts,
 * components/sessions/panel-view.ts; 2026-11-02, the user asked for it), and opening a split
 * view on a wide window enters full screen. So a test that opened one and then loads Home again
 * gets that panel back over the task list, and its next row click is refused ("main-page-right
 * subtree intercepts pointer events"). Leaving full screen also closes the split view
 * (SessionPanel), so the next visit starts as an untouched Home did before.
 *
 * Call it on the page before a reload or a second visit whose test is about something else, and
 * on a second window of the same browser context once it loaded: it shares the first one's
 * storage, so its panel comes back full screen too (tests/scripts/browser-spec-ratchets.test.ts
 * checks). On a page just loaded it waits for the kept full screen to come back first. Nothing
 * full screen: it does nothing.
 */
export async function leaveFullscreen(page: Page): Promise<void> {
  const sheet = page.locator('.session-panel.open-walnut-fullscreen:not(.open-walnut-fullscreen-away)')
  // about:blank (or a setContent page) has no storage of the app: nothing is kept there.
  const kept = await page.evaluate((key) => {
    try { return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown } catch { return null }
  }, FULLSCREEN_PLACE_KEY).catch(() => null)
  // The panel binds its kept place when it mounts; a place on no panel of this page never comes.
  if (kept) await sheet.first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined)
  if ((await sheet.count()) === 0) return
  await sheet.first().locator('.session-panel-close[aria-label="Exit full screen"]').first().click()
  await expect(sheet).toHaveCount(0, { timeout: 10_000 })
}

/**
 * Open the Ask Walnut slot's ≡ drawer and return it.
 *
 * The slot renders the REGULAR session panel; its only addition is the ≡ button
 * leading that header's title row, which slides in a drawer holding a search
 * box, the asks to switch between, "New quick question", and two small links ("Context",
 * "Fix Walnut"). Nothing else: task/session creation is the draft column
 * (`openDraft`), hiding the slot is the panel's own ×. Specs that need Context or
 * Fix Walnut route in here: open the drawer, click the link (`data-testid`
 * `ask-walnut-inspector` / `ask-walnut-fix`).
 */
export async function openAskWalnutDrawer(page: Page): Promise<Locator> {
  const drawer = page.locator('[data-testid="ask-walnut-drawer"]')
  const menu = page.locator('[data-testid="ask-walnut-menu"]')
  // The slot swaps its loading panel for the CEO draft once the asks load; a press in that
  // moment is lost with the old panel, so the press is made again until the drawer stays.
  await expect(async () => {
    if ((await drawer.count()) === 0) {
      await expect(menu).toBeVisible({ timeout: 5_000 })
      await menu.click()
    }
    await expect(drawer).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 40_000 })
  return drawer
}

/** Every draft column in the strip — the count locator ("the draft is gone"). */
export function draftPanels(page: Page): Locator {
  return page.locator(DRAFT_PANEL)
}

/** The draft column's root. `.first()` = leftmost: drafts insert at the strip head. */
export function draftPanel(page: Page): Locator {
  return draftPanels(page).first()
}

/** The draft's composer textarea (NOT the main chat's — hence the panel scope). */
export function draftComposer(page: Page): Locator {
  return draftPanel(page).locator('.chat-input-textarea')
}

/**
 * A draft's ONE start affordance: the composer's send arrow (Enter by another
 * name). There is no separate "Start ↵" button any more (removed 2026-09-29: it
 * clicked this very arrow). The draft has no Start button of its own in the DOM,
 * so this is also what an assertion about "can it start" should look at; an
 * empty composer is sendable only on a bound or fork draft.
 */
export function draftSend(panel: Locator): Locator {
  return panel.locator('.chat-send-btn-icon')
}

/**
 * The launch row's pills: "Folder/Host: x · host" first, then the Project chip
 * once the draft has a project ("Project: y", or "New project: y" when Start will
 * create it). `.draft-composer-bar` is the container marker that survived every
 * move of this row. A fresh draft has NO project chip (the project follows the
 * folder, and is changed in More), so the chip is addressed by its own class.
 */
export function draftPills(panel: Locator): Locator {
  return panel.locator('.draft-composer-bar .session-action-chip')
}
export const draftCwdPill = (panel: Locator): Locator => draftPills(panel).first()
export const draftProjectPill = (panel: Locator): Locator => panel.locator('.draft-composer-bar .draft-project-chip')
/**
 * What a folder field shows for the absolute `abs` on a host whose HOME is `home`: the home
 * reads `~` (web/src/utils/home-folder.ts tildePath, path-selector/field-home.ts), so a spec
 * names the absolute path and expects the folded one.
 */
export function shownHomePath(abs: string, home: string): string {
  const h = home.replace(/\/+$/, '')
  if (!h || h === '/') return abs
  if (abs === h) return '~'
  return abs.startsWith(`${h}/`) ? `~${abs.slice(h.length)}` : abs
}
/** This server's own HOME, the one its folder fields fold local paths under (GET /api/sessions/working-dirs). */
export async function serverHome(page: Page): Promise<string> {
  const res = await page.request.get('/api/sessions/working-dirs')
  expect(res.ok()).toBe(true)
  const { localHome } = await res.json() as { localHome?: string }
  expect(typeof localHome).toBe('string')
  return localHome!
}
/**
 * Pin an open folder picker to the server's own machine, the ONE way a spec does it.
 *
 * The host tabs render in the same commit as the path list (both come from GET
 * /api/sessions/working-dirs), so this waits for a listed row first: a bare `isVisible()`
 * before that answer read "no tabs" under load, the All tab stayed on, and the field then
 * kept local paths absolute (All has no single home to fold as `~`) or the live listing
 * fanned out to the fixture's dead SSH host (2026-12-05: session-path-selector.spec.ts got
 * `/tmp/walnut-pw-.../ps-fixture/...` where it expected `~/ps-fixture/...`).
 *
 * `required`: the spec's fixture always shows host tabs (the shared fixture server seeds a
 * history row on a host that is not added), so a missing tab fails instead of silently
 * testing the All tab. Without it, a single-host page (no tabs) is left as it is.
 * `press`: how the tab is pressed (a spec that drives only real input passes its own).
 * tests/web/browser-spec-host-tab-pin-guard.test.ts keeps every spec on this helper.
 */
export async function pinLocalHostTab(
  picker: Locator,
  opts: { required?: boolean; press?: (tab: Locator) => Promise<void> } = {},
): Promise<void> {
  await expect(picker.locator('.sps-path-item').first()).toBeVisible({ timeout: 20_000 })
  // The tab names the server's machine: "This Mac", or "This computer" on a server that is no Mac.
  const localTab = picker.locator('.sps-host-tab', { hasText: /^This (Mac|computer)$/ })
  if (!opts.required && !(await localTab.isVisible())) return
  await expect(localTab, "the picker shows the server's own machine as a host tab").toBeVisible()
  await (opts.press ? opts.press(localTab) : localTab.click())
  await expect(localTab).toHaveAttribute('aria-pressed', 'true')
}
/** The folder pill's empty-state copy. */
export const CHOOSE_FOLDER = 'Choose folder and host…'
/** A New task with no folder picked starts in the home folder (draft-home-default.ts). */
export const HOME_FOLDER = 'Folder/Host: Home folder · This Mac'
/** The More menu's Project section (page-scoped: the menu is portalled). */
export const draftMenuProject = (page: Page): Locator => page.locator('[data-testid="draft-menu-project"]')

/** The launch stack (quick chips → pin-tier row → pills), which in v4 lives
 *  INSIDE `.session-panel-input` above the composer. Scoped through that wrapper
 *  so the locator itself encodes the placement. */
export function draftLaunchBar(panel: Locator): Locator {
  return panel.locator('.session-panel-input > .draft-launch-bar')
}

/** Quick-access folder chips (label = folder BASENAME, title = full path). Up to
 *  EIGHT: top 4 by absolute use count + the 4 most recent (see `quickDirsFor` in
 *  web/src/components/sessions/draft-column.ts). Scoped to `.draft-quick-chip` so
 *  the group's caption is never counted as a chip. */
export function draftQuickChips(panel: Locator): Locator {
  return draftLaunchBar(panel).locator('.draft-quick-chips .draft-quick-chip')
}

/** The quick group's CAPTION ("Quick folders"), which sits on its own line ABOVE
 *  the chips (not inline at their left — an inline key indents only the first
 *  wrapped line). A caption, not a control: it exists so eight folder chips read as
 *  their own zone rather than as more launch buttons. */
export function draftQuickKey(panel: Locator): Locator {
  return draftLaunchBar(panel).locator('.draft-quick-block > .draft-quick-key')
}

/** Full paths of the rendered chips, in row order — the chip row's `title` IS the
 *  addressable identity (the visible label is only the basename). */
export async function draftChipPaths(panel: Locator): Promise<string[]> {
  return draftQuickChips(panel)
    .evaluateAll((els) => els.map((el) => el.getAttribute('title') ?? ''))
}

/** One row of GET /api/sessions/working-dirs — the ONLY input the chip row has. */
export interface WorkingDir {
  cwd: string
  host: string | null
  hostLabel?: string
  count: number
  lastUsed: string
}

/** A chip's `title`, exactly as DraftLaunchBar builds it. */
const chipTitle = (d: WorkingDir): string =>
  d.host ? `${d.cwd} (on ${d.hostLabel ?? d.host})` : d.cwd

/**
 * The chip-selection rule, re-derived from the SAME payload the page cached:
 * top 4 by absolute `count` (ties → freshest first), then the 4 most recent of
 * the rest. Membership is a pure function of the payload — the draft's current
 * cwd is IN the row (rendered active), never excluded: exclusion made the row
 * reshuffle right after a pick, and a double-click re-picked the folder just left.
 *
 * Recomputing it rather than hardcoding fixture folder names is what makes the
 * assertion deterministic on a SHARED fixture server: `frequent-directories.json`
 * is live state every other spec's launch mutates (`recordDirectory` bumps a count
 * / appends a row), so any literal expectation would be a time bomb. The claim
 * under test is therefore "the UI ranked the bytes it was handed correctly" — and
 * the caller captures those bytes from the page's own warm response, not from a
 * second GET that could race a concurrent launch.
 */
export function expectedChips(dirs: readonly WorkingDir[]): string[] {
  // One chip per visible name on a host: the label is the folder basename.
  const name = (d: WorkingDir) =>
    `${d.host || '__local__'}::${(d.cwd.replace(/\/+$/, '').split('/').pop() || '/').toLowerCase()}`
  const ms = (d: WorkingDir) => {
    const t = Date.parse(d.lastUsed ?? '')
    return Number.isNaN(t) ? -Infinity : t
  }
  const byRecent = (a: WorkingDir, b: WorkingDir) => ms(b) - ms(a)
  // The name ranks by the use of all its paths; the chip is its path with the
  // highest count decayed by a 7-day half-life (the folder picker's frecency).
  const now = Date.now()
  const score = (d: WorkingDir) => d.count * Math.exp(-(Math.max(0, now - ms(d)) * Math.LN2) / (7 * 86_400_000)) || 0
  const groups = new Map<string, { dir: WorkingDir; count: number }>()
  for (const d of dirs) {
    const g = groups.get(name(d))
    if (!g) groups.set(name(d), { dir: d, count: d.count })
    else {
      g.count += d.count
      if (score(d) > score(g.dir) || (score(d) === score(g.dir) && ms(d) > ms(g.dir))) g.dir = d
    }
  }
  const candidates = [...groups.values()]
  const top = [...candidates].sort((a, b) => (b.count - a.count) || byRecent(a.dir, b.dir)).slice(0, 4)
  const recent = candidates.filter((g) => !top.includes(g)).sort((a, b) => byRecent(a.dir, b.dir)).slice(0, 4)
  return [...top, ...recent].map((g) => chipTitle(g.dir))
}

// NOTE for spec authors: there is no sticky pin-tier pref to preset any more (the
// old `presetStickyTier` helper went with it). EVERY draft opens on Focus, so a
// spec that asserts a tier knows what it started from without touching
// localStorage, and one spec's pick can no longer leak into another's through the
// shared fixture's ui-prefs mirror. To prove a tier SEED was applied, seed a tier
// that is not Focus and read the outcome with `pinnedTierOf` — anything else is
// indistinguishable from the default.

/** Top edge of an element, for the ordering assertions below. */
async function topOf(loc: Locator, what: string): Promise<number> {
  const box = await loc.boundingBox()
  if (!box) throw new Error(`${what} has no bounding box (not rendered?)`)
  return box.y
}

/**
 * Wait until nothing inside `panel` is still animating, so a geometry read
 * measures the SETTLED layout.
 *
 * Load-bearing, not defensive: the session strip is wrapped in auto-animate
 * (MainPage's `useAutoAnimate`, duration 320ms), whose FLIP slide starts the new
 * column at a fraction of its final width. Measured mid-animation the draft column
 * is ~53px wide, which wraps the two pills onto separate lines and puts the cwd
 * pill 15px off the row's left edge — a left-alignment assertion then fails
 * against a layout the user never sees. `getAnimations({ subtree: true })` covers
 * both the FLIP (Web Animations) and any CSS transition on the rows themselves.
 */
async function settleLayout(panel: Locator): Promise<void> {
  await expect.poll(
    () => panel.evaluate((el) => el.getAnimations({ subtree: true }).length),
    { timeout: 10_000, message: 'the draft column never stopped animating' },
  ).toBe(0)
}

/**
 * The approved v4 layout, asserted as GEOMETRY + DOM containment.
 *
 * Load-bearing distinction: a class-existence check ("`.draft-launch-bar` is
 * visible", "`.pin-tier-options` is visible") passed against the PREVIOUS shape
 * too — bar under the header, model select inside its meta row, chips in the body.
 * The v4 re-arrangement is entirely about placement, so each claim here is either
 * a containment check (the bar is a child of the composer wrapper, so it can never
 * drift back up under the header) or a top-edge comparison (rows in the approved
 * order). Nothing here asserts pixel values — only relative order, which is what
 * the mockup actually fixes.
 */
export async function expectV4Stack(panel: Locator): Promise<void> {
  // Geometry only means anything once the column has stopped sliding in.
  await settleLayout(panel)

  // 1. The empty body is ONE block and nothing else. `>*` count, not a :not()
  //    filter: this is what forbids re-introducing chips/buttons there. On a
  //    plain draft that block is the entry fork (two intent cards, Start Task
  //    pre-selected); bound/fork drafts keep the one-line hint instead.
  const body = panel.locator('.draft-session-body')
  await expect(body.locator('> *')).toHaveCount(1)
  await expect(body.locator('.draft-intent-stack, .draft-quick-hint')).toBeVisible()

  // 2. The whole launch stack lives INSIDE the composer wrapper, above the
  //    composer card. `draftLaunchBar` is already scoped to
  //    `.session-panel-input >`, so a non-zero count IS the containment claim.
  const bar = draftLaunchBar(panel)
  await expect(bar).toBeVisible()
  const composer = panel.locator('.session-panel-input > .chat-input-container')
  await expect(composer).toBeVisible()

  // 3. Row order, top → bottom (R6): body hint · quick chips · pills · composer.
  //    Read as top edges so the assertion survives restyling. The chips are the
  //    TOP row — that row's CONTENT churns (top-4 by use + 4 most recent), so it
  //    must not sit where the user aims for the fixed controls; the pills stay
  //    glued to the composer. There is NO tier row between them any more
  //    (removed 2026-09-15, "complicated for people"; the tier lives in the
  //    draft's More menu); the count assertion below keeps the shared tier
  //    picker from growing back into the bar.
  const [hintY, chipsY, pillsY, composerY] = await Promise.all([
    topOf(body.locator('.draft-intent-stack, .draft-quick-hint'), 'the body block'),
    // The whole quick GROUP (its caption + the chips), which is what row 1 is now.
    topOf(bar.locator('.draft-quick-block'), 'the quick-access group'),
    topOf(bar.locator('.draft-composer-bar'), 'the cwd/project pills row'),
    topOf(composer, 'the composer'),
  ])
  expect(hintY, 'the body block sits above the launch stack').toBeLessThan(chipsY)
  expect(chipsY, 'quick-access chips are the TOP row of the stack').toBeLessThan(pillsY)
  expect(pillsY, 'the pills are the LAST row before the composer').toBeLessThan(composerY)
  await expect(bar.locator('.pin-tier-options')).toHaveCount(0)

  // 4. The folder pill starts at the row's left edge. The project chip (present
  //    once there is a project) follows it: on the same line in a wide column,
  //    on the second line under 421px, where the row always takes two lines so
  //    the chip appearing never changes the row's height.
  const row = await bar.locator('.draft-composer-bar').boundingBox()
  const cwd = await draftCwdPill(panel).boundingBox()
  if (!row || !cwd) throw new Error('the pills row did not render')
  expect(Math.abs(cwd.x - row.x), 'the cwd pill starts at the row edge').toBeLessThan(6)
  if (await draftProjectPill(panel).count()) {
    const project = await draftProjectPill(panel).boundingBox()
    if (!project) throw new Error('the project chip did not render')
    if (row.width > 420) {
      expect(project.x, 'the project chip follows the cwd pill').toBeGreaterThan(cwd.x)
      expect(Math.abs(project.y - cwd.y), 'both share one line in a wide column').toBeLessThan(4)
    } else {
      expect(project.y, 'the project chip sits on the second line').toBeGreaterThan(cwd.y)
    }
  }

  // 4b. ONE LEFT EDGE for the whole stack — the caption, the first chip and the
  //     cwd pill all start at the same x (user feedback: "I want them beautifully
  //     aligned"). The inline "Quick" key is what this rules out: it indented only
  //     the FIRST chip line, leaving wrapped rows on a different edge from the row
  //     above them. Compared as first-CHILD edges, not container edges, because a
  //     container can be full-width regardless of where its content starts.
  const quickKey = await bar.locator('.draft-quick-block > .draft-quick-key').boundingBox()
  const firstChip = await bar.locator('.draft-quick-chips .draft-quick-chip').first().boundingBox()
  if (!quickKey || !firstChip) throw new Error('the chips row did not render')
  expect(Math.abs(quickKey.x - cwd.x), 'the caption shares the pills\' left edge').toBeLessThan(3)
  expect(Math.abs(firstChip.x - cwd.x), 'the chips share the pills\' left edge').toBeLessThan(3)
  expect(quickKey.y, 'the caption sits ABOVE the chips, not inline with them')
    .toBeLessThan(firstChip.y)

  // 4c. The provider question is asked ONCE, in the composer's model picker: the
  //     model pill below opens a provider rail (`draftEngineButton`), so neither
  //     the rail nor the model pill is drawn in the bar itself.
  await expect(bar.locator('.provider-rail-item, .draft-model-select')).toHaveCount(0)

  // 5. The launch controls moved into the COMPOSER's controls row, in a running
  //    session's order: the permission-mode pill first (2026-10-01: a launch
  //    could not be seen to be Bypass or Plan until the session was up), the
  //    model select right after it. Containment through `.chat-input-controls`
  //    is the point: in the old shape they were in the bar.
  const modePill = composer.locator('.chat-input-controls .draft-actions-bar .draft-mode-pill')
  const modelSelect = composer.locator('.chat-input-controls .draft-actions-bar .draft-model-select')
  await expect(modePill).toBeVisible()
  await expect(modelSelect).toBeVisible()
  const actions = await composer.locator('.draft-actions-bar').boundingBox()
  const mode = await modePill.boundingBox()
  const model = await modelSelect.boundingBox()
  const send = await draftSend(composer).boundingBox()
  if (!actions || !mode || !model || !send) throw new Error('the composer controls row did not render')
  expect(Math.abs(mode.x - actions.x), 'the mode pill is leftmost in the controls row')
    .toBeLessThan(6)
  expect(model.x, 'the model select follows the mode pill').toBeGreaterThan(mode.x)
  expect(model.x, 'the model select sits before the send arrow').toBeLessThan(send.x)
  // No "Start ↵" twin of the send arrow (removed 2026-09-29).
  await expect(composer.locator('.draft-start-btn')).toHaveCount(0)
}

/**
 * Click the todo toolbar "+" and wait for the draft column to mount.
 *
 * Deliberately does NOT wait for network idle: the whole point of this entry
 * point is that it is synchronous and network-free, so anything that waits on a
 * request here would mask a regression rather than expose it.
 */
export async function openDraft(page: Page): Promise<Locator> {
  await page.locator('.new-launcher-btn').click()
  const panel = draftPanel(page)
  await expect(panel).toBeVisible({ timeout: 10_000 })
  return panel
}

/**
 * Open a draft column and point it at `cwd` through the real folder picker.
 *
 * Steps, all real UI: toolbar "+" → the cwd pill in the draft's launch stack →
 * type the path → Shift+Enter to confirm → (optional) the engine on the
 * composer's model pill. Returns the draft panel so callers can keep working
 * inside it.
 *
 * `cwd` must be an ABSOLUTE path that exists on disk (specs derive it from the
 * fixture root via /api/sessions/working-dirs): a path the live listing calls
 * missing routes ⇧Enter to "create folder & start" instead of a plain confirm.
 */
export async function openDraftOnCwd(
  page: Page,
  cwd: string,
  opts: { engine?: 'Codex' | 'Claude' } = {},
): Promise<Locator> {
  const panel = await openDraft(page)
  await pickDraftFolder(page, panel, cwd, opts)
  return panel
}

/**
 * Point an OPEN draft at `cwd` through the full folder picker (cwd pill → type →
 * Shift+Enter). The picker's onSelect meta replaces the row's wholesale, so this
 * is also the path a seeded tier or an AI-filled date has to survive.
 *
 * `opts.engine` is picked AFTER the folder, on the composer's model pill (the
 * folder picker only picks a folder and a host). After, not before: the pick
 * lands on the folder's host (Local here), where an engine that is local-only is
 * never locked, and a pill pick sets `metaTouched`, so it also wins over the
 * folder's launch memory that the folder pick just applied.
 *
 * A spec that asserts a native (Claude Code) launch passes `engine: 'Claude'`: the
 * fixture's shared folders carry the launch memory of whatever ran there before in
 * the same server (a Codex spec's quick-start), so the default is order-dependent
 * (2026-10-30: two native specs launched Codex after codex-engine.spec.ts).
 */
export async function pickDraftFolder(
  page: Page,
  panel: Locator,
  cwd: string,
  opts: { engine?: 'Codex' | 'Claude' } = {},
): Promise<void> {
  // The folder/host pill: "Folder/Host: <basename> · <host>" once a path is set,
  // "Choose folder and host…" before. Always the FIRST pill of the row.
  await draftCwdPill(panel).click()

  // PAGE-scoped: the picker pops out (portalled to <body>, anchored to the
  // pill) — it is no longer a DOM descendant of the draft panel. Only one
  // picker can be open at a time, so the page-level locator is unambiguous.
  const picker = page.locator('.session-path-selector')
  await expect(picker).toBeVisible({ timeout: 10_000 })

  // Multi-host fixtures render host tabs; pin to the server's machine so a slow/dead SSH host
  // can't leave path validity 'unknown' (and typing never fans the live listing out to the dead
  // fixture SSH host: 400 → console.error → the codex audit fails the test). Single-host mode
  // renders no tabs.
  await pinLocalHostTab(picker)

  // The picker picks a folder and a host, nothing else: the task fields live in
  // the draft's More menu and the engine on the composer's model pill.
  await expect(picker.locator('.pin-tier-options, .provider-rail-item')).toHaveCount(0)

  const input = picker.locator('.sps-search-input')
  await input.fill(cwd)
  await input.press('Shift+Enter')

  // Confirming closes the popover and writes the path onto the draft row — the
  // pill relabels to the folder basename, which is the observable proof the pick
  // landed on THIS draft (a stale pill means onPathChange never fired).
  await expect(picker).toBeHidden()
  await expect(draftCwdPill(panel)).toContainText(basenameOf(cwd))

  if (opts.engine) await pickDraftEngine(page, panel, opts.engine === 'Codex' ? 'codex' : 'claude')
}

/** Folder basename — the cwd pill's label, and (in v4) the WHOLE label of a
 *  quick-access chip (the old "Start in <dir>" prefix is gone). */
export function basenameOf(cwd: string): string {
  return cwd.replace(/\/+$/, '').split('/').pop() || '/'
}

// ── Home-strip fixture kit (shared with draft-session-column.spec.ts) ─────────

/** Every home session column, in strip order. */
export const homeColumns = (page: Page): Locator =>
  page.locator('.main-page-sessions-area > .main-page-session-column')

/** Land on the app and wait for the task panel (every scenario needs a "+"). */
export async function loadHome(page: Page): Promise<void> {
  const primed = requestSettles(page, /\/api\/sessions\/working-dirs/)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
  await waitForBoardList(page)
  // Home warms the working-dirs cache on mount (MainPage), through the page's own request
  // queue. A main thread blocked for over half a second reads as network idle to Playwright
  // while that queue still holds the request, so it left after the load, inside a draft's
  // zero-network open path (2026-11-13: draft-session-column, every CI run).
  await primed()
}

/** Resolves once a request matching `url` (made from now on) has finished or failed. */
function requestSettles(page: Page, url: RegExp): () => Promise<void> {
  let settled = false
  const done = (req: { url(): string }) => { if (url.test(req.url())) settled = true }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  return async () => {
    try {
      await expect.poll(() => settled, { message: `the page's ${url} request settles`, timeout: 30_000 }).toBe(true)
    } finally {
      page.off('requestfinished', done)
      page.off('requestfailed', done)
    }
  }
}

/** Seed the home column queue so `sids` panels mount on load. Call BEFORE goto. */
export async function seedColumns(page: Page, sids: readonly string[]): Promise<void> {
  await page.addInitScript((ids) => {
    try {
      sessionStorage.setItem(
        'open-walnut-home-session-columns',
        JSON.stringify((ids as string[]).map((id) => ({ id, locked: false }))),
      )
    } catch { /* ignore */ }
  }, sids as unknown as string[])
}

/**
 * The same, on the tab's next load only: a load after it draws the chats he left, as a real tab does. seedColumns seeds
 * every load of the page, so after the browser's Back and Forward Home drew the seeded chat first and the one he had a
 * moment later (thread-place-kept-columns, main CI 2026-12-24: the walk read the first). A spec that goes Forward to
 * Home seeds with this one: tests/web/browser-spec-seeded-columns-once-guard.test.ts.
 */
export async function seedColumnsOnce(page: Page, sids: readonly string[]): Promise<void> {
  await page.addInitScript((ids) => {
    try {
      const done = `test-columns-seeded:${ids.join()}`
      if (sessionStorage.getItem(done)) return
      sessionStorage.setItem(done, '1')
      sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(ids.map((id) => ({ id, locked: false }))))
    } catch { /* ignore */ }
  }, [...sids])
}

const panelPicker = (page: Page) =>
  page.locator('#settings-session-panels')

/** One picker button, matched EXACTLY (labels are bare digits). */
const panelBtn = (page: Page, label: string) =>
  panelPicker(page).locator('.settings-segment').filter({ hasText: new RegExp(`^${label}$`) })

/**
 * Pick a panel count through the real Settings UI, then WAIT for it to reach
 * config. Adapted from session-panel-count.spec.ts, and the wait is load-bearing
 * for the same reason: the write is a read-modify-write behind a file lock (~2s),
 * and column eviction is one-way — seeding columns while config still says "2"
 * drops the extras for good.
 */
export async function setPanelMode(page: Page, label: '1' | '2' | '3' | '4' | '5' | 'Auto'): Promise<void> {
  if (!page.url().startsWith('http')) {
    await page.goto('/')
    await page.waitForLoadState('networkidle')
  }
  const settingsLink = page.locator('.sidebar a[href^="/settings"]')
  await expect(settingsLink).toBeVisible({ timeout: 30_000 })
  await settingsLink.click()
  await expect(panelPicker(page)).toBeVisible({ timeout: 20_000 })
  const btn = panelBtn(page, label)
  // The picker shows the EFFECTIVE count, and picking the option already shown
  // writes nothing. Step through a wider count first so config names `label`
  // explicitly (a wider count never evicts a seeded column).
  if ((await btn.getAttribute('aria-checked')) === 'true') {
    const via = panelBtn(page, label === '5' ? 'Auto' : '5')
    await via.click()
    await expect(via).toHaveAttribute('aria-checked', 'true')
  }
  await btn.click()
  await expect(btn).toHaveAttribute('aria-checked', 'true')

  const expected = label === 'Auto' ? 'auto' : label
  const readMode = async () => {
    const res = await page.request.get('/api/config')
    return (await res.json())?.config?.ui?.session_panels
  }
  // Re-CLICK between rounds rather than polling harder: a fetchConfig that lost
  // the read-modify-write race never issues its PUT, and no amount of extra
  // polling conjures one. FOUR rounds × 18s (was 3 × 15s), because the round-trip
  // queues behind the fixture's session health monitor AND behind whatever else is
  // loading this Mac — measured at load ~110 (concurrent agent sessions) the old
  // budget expired while the write was merely slow, i.e. a starvation artifact
  // reported as a product failure. 72s worst case still leaves room inside the
  // callers' per-test timeout for the steps that follow.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await expect.poll(readMode, { timeout: 18_000, intervals: [250, 500, 1000, 2000] }).toBe(expected)
      return
    } catch {
      if (attempt === 3) throw new Error(`session_panels never became ${expected} (last: ${await readMode()})`)
      await btn.click()
    }
  }
}

/**
 * Set the panel count through the config API, for a spec that needs a count and is not about the
 * Settings picker (session-panel-count.spec.ts is). setPanelMode walks the picker: one more whole
 * app load and a Settings visit, about a third of each keyboard-triage test on a CI runner, where
 * that serial file of 46 tests alone outlasted its shard (2026-11-17). Read back before it returns,
 * so a page loaded next never meets the old count. The caller holds the panel count lock.
 */
export async function presetPanelMode(page: Page, label: '1' | '2' | '3' | '4' | '5' | 'Auto'): Promise<void> {
  const expected = label === 'Auto' ? 'auto' : label
  const res = await page.request.put('/api/config', { data: { ui: { session_panels: expected } } })
  expect(res.ok(), `PUT /api/config session_panels=${expected}: ${res.status()}`).toBe(true)
  await expect.poll(async () => ((await (await page.request.get('/api/config')).json()) as { config?: { ui?: { session_panels?: unknown } } })?.config?.ui?.session_panels, { timeout: 18_000 }).toBe(expected)
}

/**
 * This page's config reads are answered with `ui` and `experimental` merged in; the fixture's shared
 * config is never written. One route for both: a second /api/config route registered later answers
 * first, and this one's answer would never reach the page.
 */
export async function answerConfig(page: Page, patch: { ui?: Record<string, unknown>; experimental?: Record<string, boolean> }): Promise<void> {
  await page.route(/\/api\/config(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json() as { config?: { ui?: Record<string, unknown>; experimental?: Record<string, boolean> } }
    if (body.config && patch.ui) body.config.ui = { ...body.config.ui, ...patch.ui }
    if (body.config && patch.experimental) body.config.experimental = { ...body.config.experimental, ...patch.experimental }
    await route.fulfill({ response: res, json: body })
  })
}

/**
 * This page reads the panel count as `label`: its config reads are answered with it, and the
 * fixture's shared value is never written, so no panel count lock is needed (presetPanelMode writes
 * it). For a spec that needs more columns than the fixture's count and is not about the setting.
 * `experimental` goes in the same answer (answerConfig).
 */
export async function answerPanelCount(page: Page, label: '1' | '2' | '3' | '4' | '5', experimental?: Record<string, boolean>): Promise<void> {
  await answerConfig(page, { ui: { session_panels: label }, ...(experimental ? { experimental } : {}) })
}

/** Tasks whose title contains `needle` — the parallel-safe existence probe (the
 *  fixture server is SHARED, so a global row COUNT would race other specs). */
export async function tasksTitled(
  page: Page,
  needle: string,
): Promise<Array<{ id: string; title: string; project?: string }>> {
  // No ?limit: the route now VALIDATES limit (1-200 → 400 above that), and this
  // probe must see every row regardless of fixture size — unbounded is the
  // pre-validation behavior.
  const res = await page.request.get('/api/tasks')
  const body = (await res.json()) as { tasks?: Array<{ id: string; title: string; project?: string }> }
  return (body.tasks ?? []).filter((t) => t.title.includes(needle))
}

/** Click the leftmost still-unlocked panel's lock control. Selected by the exact
 *  aria-label so it can never match the locked twin ("Unlock session panel"). */
export async function lockLeftmostPanel(page: Page): Promise<void> {
  await page
    .locator('.main-page-session-column button[aria-label="Lock session panel to the right"]')
    .first()
    .click()
}

/**
 * Requests that must NOT fire while a draft is merely being opened or
 * reconfigured from the client-side caches.
 *
 * `\/api\/tasks$` is anchored on purpose: it matches the CREATE (POST with no
 * query) while the harmless list refetch (`?fields=list`) is not a violation.
 */
const OPEN_PATH_FORBIDDEN = /\/api\/sessions\/quick-start|\/api\/tasks$|working-dirs|list-dirs/

/**
 * Collect every forbidden request from NOW on — the zero-network guard.
 *
 * Only requests STARTED after this call can land in the returned array (a
 * response to an earlier in-flight request never re-fires 'request'), so the
 * observation window is exactly the interaction under test. Arm it BEFORE the
 * click and assert `toEqual([])` right after the resulting UI appears.
 */
/**
 * What the first frame after a click on New task drew (2026-11-04, the user: "it should instantly
 * show, no delay"). Armed before the click; the reader waits for the page to settle and returns that
 * first frame: frames drawn before the draft was in the page, whether its cards and composer were
 * there, the caret in its composer, its opacity through every ancestor, its width and the other
 * columns' widths beside the settled ones, and every running animation that moves or fades anything
 * (colour changes are left out). A fade-in, a width transition, a fetch or a lazy chunk on the open
 * path all show here. Judge it on the production bundle (serveProductionBundle): React's development
 * build re-attaches the column animator under StrictMode, which hid the fade it ran in production.
 */
export interface FirstDraftFrame {
  framesBefore: number; cards: boolean; composer: boolean; focused: boolean; opacity: number
  width: number; settledWidth: number; columns: number[]; settledColumns: number[]; motion: string[]
  /** Composers on the strip that can show a scrollbar with text shorter than their max height. */
  scrollable: number
}
export async function watchFirstDraftFrame(page: Page): Promise<() => Promise<FirstDraftFrame>> {
  await page.evaluate(() => {
    const w = window as unknown as { __firstDraftFrame?: unknown }
    w.__firstDraftFrame = undefined
    const PAINT_ONLY = /^(color|background(-color)?|border(-[a-z]+)?-color|box-shadow|outline(-color)?|fill|stroke)$/
    const widths = () => [...document.querySelectorAll<HTMLElement>('.main-page-session-column')].map((c) => Math.round(c.getBoundingClientRect().width))
    const motion = () => document.getAnimations().filter((a) => a.playState === 'running').flatMap((a) => {
      const props = 'transitionProperty' in a ? [(a as CSSTransition).transitionProperty]
        : ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((k) => Object.keys(k).filter((p) => !['offset', 'easing', 'composite', 'computedOffset'].includes(p)))
      const moving = [...new Set(props)].filter((p) => !PAINT_ONLY.test(p))
      const t = (a.effect as KeyframeEffect | null)?.target as Element | null
      return moving.length ? [`${moving.join('+')} on .${String(t?.className ?? '').split(' ')[0]}`] : []
    })
    const onClick = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('.new-launcher-btn')) return
      document.removeEventListener('click', onClick, true)
      let framesBefore = 0
      const look = () => {
        const col = document.querySelector<HTMLElement>('.main-page-session-column .draft-session-panel')
        if (!col) { framesBefore++; if (framesBefore < 120) requestAnimationFrame(look); return }
        let opacity = 1
        for (let el: Element | null = col; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity)
        const active = document.activeElement
        const first = {
          framesBefore,
          cards: !!col.querySelector('.draft-intent-cards'),
          composer: !!col.querySelector('.chat-input-textarea'),
          focused: !!active?.classList.contains('chat-input-textarea') && !!active.closest('.main-page-session-column .draft-session-panel'),
          opacity: Math.round(opacity * 1000) / 1000,
          width: Math.round(col.getBoundingClientRect().width),
          columns: widths(),
          motion: motion(),
          scrollable: [...document.querySelectorAll<HTMLTextAreaElement>('.main-page-session-column .chat-input-textarea')]
            .filter((t) => getComputedStyle(t).overflowY !== 'hidden' && t.scrollHeight <= (parseFloat(getComputedStyle(t).maxHeight) || 200)).length,
        }
        setTimeout(() => {
          w.__firstDraftFrame = { ...first, settledWidth: Math.round(col.getBoundingClientRect().width), settledColumns: widths() }
        }, 800)
      }
      requestAnimationFrame(look)
    }
    document.addEventListener('click', onClick, true)
  })
  return async () => {
    await page.waitForFunction(() => (window as unknown as { __firstDraftFrame?: unknown }).__firstDraftFrame !== undefined, null, { timeout: 15_000 })
    return page.evaluate(() => (window as unknown as { __firstDraftFrame: never }).__firstDraftFrame)
  }
}

export function watchForbiddenRequests(page: Page): string[] {
  const seen: string[] = []
  page.on('request', (req) => { if (OPEN_PATH_FORBIDDEN.test(req.url())) seen.push(req.url()) })
  return seen
}

/**
 * The fixture's on-disk path-selector root (`…/ps-fixture`).
 *
 * The tmpdir name is minted per run, so it has to be discovered rather than
 * hardcoded — read from the seeded working-dirs history, the same discovery
 * session-path-selector.spec.ts uses.
 */
export async function discoverFixtureRoot(): Promise<string> {
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  const res = await fetch(`http://localhost:${port}/api/sessions/working-dirs`)
  const body = (await res.json()) as { dirs: Array<{ cwd: string }> }
  const walnut = body.dirs.find((d) => /\/ps-fixture\/projects\/walnut$/.test(d.cwd))
  if (!walnut) throw new Error('ps-fixture/projects/walnut seed missing from working-dirs')
  return walnut.cwd.replace(/\/projects\/walnut$/, '')
}

// ── Decision chips, More and the parse mock (the draft-decisions slice) ───────
//
// The launch bar grew a chip row ABOVE the folder/project pills: one chip per task
// field Walnut (or the user) decided, `✦` on the AI ones, plus a `More` button as the
// LAST element of `.draft-composer-bar`. Both open ONE settings popover
// (`[data-testid=draft-task-menu]`, portalled to <body>). `draftPills` above is
// deliberately unchanged: the chips and More carry no `session-action-chip` class,
// so folder and project stay indices 0 and 1.

export type LegStatus = 'ok' | 'failed' | 'skipped'
export interface ParseLegs { classify: LegStatus; dates: LegStatus }
export type DecisionField = 'pinTier' | 'priority' | 'startDate' | 'dueDate' | 'unread'
/** One quick-parse request as the mock saw it (order = send order). */
export interface ParseCall { index: number; text: string; at: number }
export type ParseBody = Record<string, unknown> | 'error'
/** A per-request answer: its body, an optional delay, and a legs override
 *  (`null` = omit `legs`, i.e. an old server). */
export interface ParseAnswer { body: ParseBody; delayMs?: number; legs?: ParseLegs | null }
export type ParseSource = ParseBody | ((call: ParseCall) => ParseBody | ParseAnswer)
export interface ParseMock {
  calls: ParseCall[]
  /** Swap the answer source for every LATER request (never re-route). */
  set(source: ParseSource): void
}

export const LEGS_OK: ParseLegs = { classify: 'ok', dates: 'ok' }

function isParseAnswer(v: unknown): v is ParseAnswer {
  return typeof v === 'object' && v !== null && 'body' in v
}

/**
 * Answer `POST /api/tasks/quick-parse` from the test.
 *
 * `legs` defaults to both legs `ok`: a reply WITHOUT legs is an old server, and the
 * client then never reverts a field for "not proposed". A revert test written
 * against a legs-less mock would pass for the wrong reason (nothing ever reverts),
 * so the default is the shape a current server sends. A function source answers
 * per request (eager vs trailing by order or text) and may delay one reply, which
 * is how the out-of-order guard is exercised. A request the client aborted while
 * the reply was delayed is swallowed.
 */
export async function mockQuickParse(
  page: Page,
  source: ParseSource,
  opts: { legs?: ParseLegs | null; delayMs?: number } = {},
): Promise<ParseMock> {
  let current = source
  const calls: ParseCall[] = []
  await page.route('**/api/tasks/quick-parse', async (route) => {
    let text = ''
    try { text = String((route.request().postDataJSON() as { text?: unknown })?.text ?? '') } catch { /* no body */ }
    const call: ParseCall = { index: calls.length, text, at: Date.now() }
    calls.push(call)
    const raw = typeof current === 'function' ? current(call) : current
    const answer: ParseAnswer = isParseAnswer(raw) ? raw : { body: raw }
    const delay = answer.delayMs ?? opts.delayMs ?? 0
    if (delay > 0) await new Promise((done) => setTimeout(done, delay))
    if (answer.body === 'error') {
      await route.fulfill({ status: 500, json: { error: 'no provider' } }).catch(() => {})
      return
    }
    const legs = answer.legs !== undefined ? answer.legs : opts.legs !== undefined ? opts.legs : LEGS_OK
    const body: Record<string, unknown> = { title: text.slice(0, 60), ...answer.body }
    if (legs && !('legs' in body)) body.legs = legs
    await route.fulfill({ status: 200, json: body }).catch(() => {})
  })
  return { calls, set: (next) => { current = next } }
}

/** The draft's More button: the last element of `.draft-composer-bar` on a plain
 *  draft, the only control of `.draft-walnut-meta-row` on the Ask Walnut tab. */
export const draftMoreButton = (panel: Locator): Locator => panel.locator('.draft-launch-bar button.draft-more-btn')
/** Every decision chip, in row order (tier, priority, start, due, unread). */
export const draftDecisionChips = (panel: Locator): Locator =>
  panel.locator('.draft-launch-bar .draft-decision-row > button.draft-decision-chip')
export const draftDecisionChip = (panel: Locator, field: DecisionField): Locator =>
  panel.locator(`.draft-launch-bar .draft-decision-row > button.draft-decision-chip[data-field="${field}"]`)
/** The one settings popover (portalled to <body>, so PAGE scoped). */
export const draftTaskMenu = (page: Page): Locator => page.locator('[data-testid="draft-task-menu"]')

/** Open the settings popover from More or from one chip, and return it. */
export async function openDraftSettings(panel: Locator, from: 'more' | DecisionField = 'more'): Promise<Locator> {
  const trigger = from === 'more' ? draftMoreButton(panel) : draftDecisionChip(panel, from)
  await trigger.click()
  const menu = draftTaskMenu(panel.page())
  await expect(menu).toBeVisible({ timeout: 10_000 })
  return menu
}

/** A chip's visible words WITHOUT the ✦ badge and the field key ("Pinned:"),
 *  whitespace collapsed: the value words, which must match the menu's. */
export async function chipLabel(chip: Locator): Promise<string> {
  return chip.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.draft-ai-badge, .draft-decision-key').forEach((b) => b.remove())
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
  })
}

/** Local YYYY-MM-DD `days` from today (the day pills' `title`). */
export function isoDay(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** The date words a chip shows for a date-only value `days` ahead (formatDateTimeDisplay, which
 *  writes a day as every screen does: web/src/utils/time.ts dayDate). */
export function dayWords(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}

/**
 * Page-local config overrides: GET /api/config answers with `agent.quick_parse`,
 * `ui.show_priority` and `ui.session_panels` forced, everything else real. Page-local
 * on purpose: the fixture server is shared by every spec file in a run, and a real
 * write from one file would flip the flag under another file's worker (a spec that
 * only needs a panel count reads its own here, and another spec's count never takes
 * its columns away). Writes still go through. Register BEFORE loadHome. The returned
 * object can be mutated; the next read (a `config:changed` echo) sees the new value.
 */
export async function patchClientConfig(
  page: Page,
  patch: { quickParse?: boolean; showPriority?: boolean; sessionPanels?: string },
): Promise<{ quickParse?: boolean; showPriority?: boolean; sessionPanels?: string }> {
  const state = { ...patch }
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {})
    // A read still in flight when the test ends: the page is gone, nothing to answer.
    const res = await route.fetch().catch(() => null)
    if (!res) return
    const body = (await res.json().catch(() => ({}))) as { config?: { agent?: Record<string, unknown>; ui?: Record<string, unknown> } }
    const config = body.config ?? {}
    if (state.quickParse !== undefined) config.agent = { ...config.agent, quick_parse: state.quickParse }
    if (state.showPriority !== undefined) config.ui = { ...config.ui, show_priority: state.showPriority }
    if (state.sessionPanels !== undefined) config.ui = { ...config.ui, session_panels: state.sessionPanels }
    await route.fulfill({ response: res, json: { ...body, config } }).catch(() => {})
  })
  return state
}

/** Request bodies a draft's exits send, recorded from NOW on. */
export interface DraftRequestLog {
  quickStart: Array<Record<string, any>>
  createTask: Array<Record<string, any>>
  patchTask: Array<{ id: string; body: Record<string, any> }>
  feedback: Array<Record<string, any>>
}

/**
 * Record every launch-side request body: POST /api/sessions/quick-start, the task
 * create (POST /api/tasks, exact path), PATCH /api/tasks/:id and the ledger POST.
 * `blockQuickStart` answers the launch with a 503 instead of spawning a CLI, for
 * the scenarios that only read the body (the draft's own state is the claim).
 */
export async function captureDraftRequests(page: Page, opts: { blockQuickStart?: boolean } = {}): Promise<DraftRequestLog> {
  const log: DraftRequestLog = { quickStart: [], createTask: [], patchTask: [], feedback: [] }
  const json = (raw: () => unknown): Record<string, any> => { try { return (raw() ?? {}) as Record<string, any> } catch { return {} } }
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname
    const m = req.method()
    if (m === 'POST' && path === '/api/sessions/quick-start') log.quickStart.push(json(() => req.postDataJSON()))
    else if (m === 'POST' && path === '/api/tasks') log.createTask.push(json(() => req.postDataJSON()))
    else if (m === 'POST' && path === '/api/tasks/suggest-feedback') log.feedback.push(json(() => req.postDataJSON()))
    else if (m === 'PATCH' && /^\/api\/tasks\/[^/]+$/.test(path)) {
      log.patchTask.push({ id: decodeURIComponent(path.split('/').pop() ?? ''), body: json(() => req.postDataJSON()) })
    }
  })
  if (opts.blockQuickStart) {
    await page.route('**/api/sessions/quick-start', (route) =>
      route.fulfill({ status: 503, json: { error: 'blocked by the test' } }))
  }
  return log
}

/** Wait until `log[key]` has at least `n` entries and return the newest. */
export async function nthRequest<K extends 'quickStart' | 'createTask' | 'feedback'>(
  log: DraftRequestLog, key: K, n = 1, timeout = 20_000,
): Promise<DraftRequestLog[K][number]> {
  await expect.poll(() => log[key].length, { timeout, message: `waiting for ${key} #${n}` }).toBeGreaterThanOrEqual(n)
  return log[key][n - 1]
}

/**
 * GET /api/sessions/working-dirs, real, with `lastLaunch.model` stamped onto the
 * rows whose cwd is listed: the quick-folder chips then carry launch memory, the
 * way tests/e2e/browser/quick-start-launch-memory.spec.ts seeds it (there the whole
 * reply is synthetic; here the fixture's real folders keep existing on disk).
 */
export async function rememberModelFor(page: Page, memory: Record<string, string>): Promise<void> {
  await page.route('**/api/sessions/working-dirs', async (route) => {
    const res = await route.fetch().catch(() => null)
    if (!res) return
    const body = (await res.json().catch(() => ({}))) as { dirs?: Array<Record<string, unknown>> }
    const now = new Date().toISOString()
    const dirs = body.dirs ?? (body.dirs = [])
    for (const [cwd, model] of Object.entries(memory)) {
      // A folder the fixture never launched in gets its own row (it exists on disk).
      let row = dirs.find((d) => d.cwd === cwd)
      if (!row) { row = { cwd, host: null, project: 'Work' }; dirs.unshift(row) }
      Object.assign(row, { lastLaunch: { model }, lastUsed: now, count: Math.max(Number(row.count ?? 0), 50) })
    }
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
}

/** The quick-folder chip for one absolute path (its `title` is the full path). */
export const draftQuickChipFor = (panel: Locator, cwd: string): Locator =>
  draftLaunchBar(panel).locator(`.draft-quick-chips .draft-quick-chip[title="${cwd}"]`)

/** The composer's model pill; `data-model` = the alias the launch will carry ('' = Auto). */
export const draftModelPill = (panel: Locator): Locator => panel.locator('.draft-actions-bar .draft-model-select')

/**
 * Record every `.draft-decision-chip` that leaves the DOM from now on, into
 * `window.__chipRemovals` (field names). The panel is observed as a subtree, so a
 * chip dropped together with its whole row is counted too.
 */
export async function watchChipRemovals(panel: Locator): Promise<() => Promise<string[]>> {
  await panel.evaluate((root) => {
    const w = window as unknown as { __chipRemovals: string[]; __chipObserver?: MutationObserver }
    w.__chipObserver?.disconnect()
    w.__chipRemovals = []
    const obs = new MutationObserver((records) => {
      for (const r of records) {
        r.removedNodes.forEach((n) => {
          if (!(n instanceof Element)) return
          const hits = n.matches('.draft-decision-chip') ? [n] : Array.from(n.querySelectorAll('.draft-decision-chip'))
          for (const h of hits) w.__chipRemovals.push(h.getAttribute('data-field') ?? '?')
        })
      }
    })
    obs.observe(root, { childList: true, subtree: true })
    w.__chipObserver = obs
  })
  return () => panel.page().evaluate(() => (window as unknown as { __chipRemovals: string[] }).__chipRemovals.slice())
}

/**
 * The decision specs' boot: viewport, the todo panel on All, page-local config (parse
 * on, priority shown unless told otherwise), the parse mock, then the initial load.
 */
export async function bootDecisions(
  page: Page,
  source: ParseSource,
  cfg: { quickParse?: boolean; showPriority?: boolean } = { quickParse: true, showPriority: true },
  viewport: { width: number; height: number } = { width: 2400, height: 1000 },
): Promise<ParseMock> {
  await page.setViewportSize(viewport)
  await presetPanelView(page, { section: 'all', project: '' })
  await patchClientConfig(page, cfg)
  const mock = await mockQuickParse(page, source)
  await loadHome(page)
  return mock
}

/**
 * Replace the composer text and wait for the TRAILING parse of exactly that text
 * (it fires PARSE_DEBOUNCE_MS = 350ms after the change; an eager one may fire at
 * once). Only a trailing parse may revert a field, so waiting for it is what makes
 * a "the chip stayed" assertion mean something.
 */
export async function typeAndSettle(page: Page, mock: ParseMock, text: string): Promise<void> {
  const t0 = Date.now()
  await draftComposer(page).fill(text)
  await expect.poll(() => mock.calls.some((c) => c.text === text.trim() && c.at - t0 >= 300),
    { timeout: 15_000, message: `no trailing parse for "${text}"` }).toBe(true)
  await page.waitForTimeout(250)
}

/** The composer model picker (portalled to <body>, so PAGE scoped). Only one
 *  can be open at a time. */
export const draftModelPicker = (page: Page): Locator => page.locator('.model-picker')

/**
 * One engine's button in the provider rail of the draft composer's model picker
 * (`.provider-rail-item[data-provider=<engineId>]`, role tab, `aria-selected`
 * when it is the engine the launch will use). Opens the picker from the model
 * pill when it is not open yet, and leaves it open.
 *
 * Waits for the button itself: before GET /api/engines lands only the
 * compiled-in pair (claude, codex) has a row, the rest appear one commit later.
 * A locked engine (not installed, local-only on a remote host, a fork, Ask
 * Walnut) is still drawn: `provider-rail-item-locked`, `aria-disabled="true"`,
 * and the reason as its `title`.
 */
export async function draftEngineButton(page: Page, panel: Locator, engineId: string): Promise<Locator> {
  const picker = draftModelPicker(page)
  if (!(await picker.isVisible())) await draftModelPill(panel).click()
  await expect(picker).toBeVisible({ timeout: 10_000 })
  const button = picker.locator(`.provider-rail-item[data-provider="${engineId}"]`)
  await expect(button).toBeVisible({ timeout: 15_000 })
  // The picker is placed up from the pill and re-placed when its content grows: an ACP
  // engine's pane opens on "Loading <engine> models…" and the list that replaces it moves the
  // whole picker, rail included. A click aimed during that move presses on one spot and
  // releases on another, so no click fires (the draft opened on a folder whose remembered
  // engine is an ACP one, which a parallel spec's launch writes). Wait for the pane to settle.
  await waitForModelPickerSettled(picker)
  return button
}

/**
 * Show `ids` (or every engine) on the model picker's rail for this page only, the way Settings,
 * Sessions turns engines on: GET /api/engines answers with those marked `inPicker`. The fixture
 * keeps the default list, as a person who installed Walnut sees it (test-server.ts), so a spec
 * that picks another engine on the rail calls this before the page loads the catalog.
 */
export async function showEnginesInPicker(page: Page, ids: readonly string[] | 'all'): Promise<void> {
  await page.route('**/api/engines', async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { engines?: Array<Record<string, unknown>> }
    for (const e of body.engines ?? []) e.inPicker = ids === 'all' || ids.includes(String(e.id))
    await route.fulfill({ response: res, json: body })
  })
}

/** The picker's ACP pane has its list (no "Loading <engine> models…"), so the picker is not
 *  about to be re-placed under the pointer. */
async function waitForModelPickerSettled(picker: Locator): Promise<void> {
  await expect(picker.getByTestId('model-picker-loading')).toHaveCount(0, { timeout: 30_000 })
}

/**
 * Open one fold of the model picker's fold bar ("Cost", "Speed", "Details": everything the
 * picker shows besides its choices lives in one of them, and every open starts with all closed)
 * and return the fold's body. A click on an open fold's toggle closes it, so an open one is left.
 */
export async function openPickerFold(picker: Locator, id: 'cost' | 'speed' | 'details'): Promise<Locator> {
  const toggle = picker.getByTestId(`picker-fold-${id}`)
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  // An ACP pane's list landing re-places the picker: a click aimed during that move is lost.
  await waitForModelPickerSettled(picker)
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  return picker.getByTestId(`picker-fold-body-${id}`)
}

/**
 * Close the open model picker (a draft's or a live session's) and wait until it is gone. A
 * popout (portalled from a pill: `.model-picker-popout`) has no × and closes on Escape; an
 * in-place picker closes with its ×.
 */
export async function closeModelPicker(page: Page): Promise<void> {
  const picker = draftModelPicker(page)
  if (await picker.count()) {
    // A pick just made may have started the new engine's model list loading: the × moves with it.
    await waitForModelPickerSettled(picker)
    if (await picker.evaluate((el) => el.classList.contains('model-picker-popout'))) await page.keyboard.press('Escape')
    else await picker.locator('.model-picker-close').click()
  }
  await expect(picker).toHaveCount(0)
}

/**
 * Pick `engineId` for the draft's launch on the composer's model pill, then close
 * the picker. Fails loudly when the engine is locked (the fixture's probe override
 * did not apply, or the draft sits on a remote host).
 */
export async function pickDraftEngine(page: Page, panel: Locator, engineId: string): Promise<void> {
  // Already the engine the launch uses (the pill says which, `data-engine`): nothing to pick. Opening
  // the picker anyway raced the folder's Claude mode answer: the mode key's word changes when it lands
  // ("Default mode" to "Bypass"), the row reflows under the pointer, and the click on the model key
  // landed on the bar (2026-11-24, session-hold-turn-subagents.spec.ts, a second draft on one page).
  if ((await draftModelPill(panel).getAttribute('data-engine')) === engineId) return
  const button = await draftEngineButton(page, panel, engineId)
  await expect(button, `${engineId} is locked on this draft`).not.toHaveClass(/provider-rail-item-locked/)
  if ((await button.getAttribute('aria-selected')) !== 'true') await button.click()
  await expect(button).toHaveAttribute('aria-selected', 'true')
  await closeModelPicker(page)
}
