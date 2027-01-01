/**
 * A click that is not a chat panel's own runs no body of it.
 *
 * Several chat panels can be open at once, on Home and on the Org page. A click that has nothing
 * to do with a chat must not run the body of every open panel: the rail's Org entry, an Org
 * channel, a task link, a session opened from the taskbar, leaving full screen. A panel's body is
 * a few hundred hooks and its whole tree to compare, so a click meant to show in 100 ms would
 * spend its time there. The possible causes, each a value every panel could read though it changes
 * for reasons no panel shows:
 *  - the router's location (useNavigate and useLocation in the body): new on every move of the
 *    URL, a search word or `navigate('/')` on Home included;
 *  - the home page's shown flag (RouteShownContext, read at seven places of the body): Home going
 *    away behind another page, and coming back;
 *  - the notifications' whole value, read for `notify` alone: every toast and every feed change;
 *  - the confirm dialogs' value, a new object on each draw of their provider: every dialog opened
 *    or closed anywhere;
 *  - the panels' kept views, one text for all of them: one panel's split view opening or closing;
 *  - the focus bar's whole value, read for one task's pin: any task pinned or moved between tiers.
 *
 * Here real panels are mounted with real React under the app's own providers and the home page's
 * own wrapping (helpers/panel-rig.ts), and each kind of change is made in turn
 * (helpers/panel-actions.ts). The rule: a panel the change is not about runs neither its body nor
 * its chat history's, and nothing under it runs but the parts the step names (a child that shows
 * the thing that changed), each no more often than the step says. Every such allowance is held
 * from both sides: one run more fails the step, and a part that no longer runs as often as
 * allowed fails the test that reads the allowances back (`allowancesKept`), so none outlives
 * its reason.
 *
 * A step is read once, with all it set off. The app's timers are the rig's own
 * (helpers/panel-clock.ts): each step is given a span of the app's time longer than any hold or
 * poll a panel sets (panel-rig.ts STEP_SPAN_MS, with the timers it was read from), so a draw
 * that comes three seconds after a click is in that click's count, and no real time is waited.
 * A timer set for longer waits apart and runs in a step of its own; the last test of the first
 * group lists each one, so a new long timer in a panel is seen.
 *
 * The last test pins every context and every external store the panel's parts listen to (its
 * wrapper, its body, the chat history's shell and body): a new one fails it until it is said why
 * it cannot run a panel for another's change.
 *
 * linkedom lays nothing out, so a draw that follows a real resize (a header folding as its column
 * narrows) is not seen here: that takes a browser, on a page with many open panels.
 * tests/web/session-panel-draws-random.test.ts runs the same steps in random order.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('../../web/node_modules/react/index.js', async (orig) => (await import('./helpers/draw-cause')).wrapReact(await orig<Record<string, unknown>>()))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet } from './helpers/panel-net'
import { causesSince, drawMark, forgetDraws, propsChanged, readsOf, resetDraws, resetSets, setsMade, stopWatchingDraws, takeDrawers, takePasses, takeRan, traceDrawers, traceSets, watchDraws } from './helpers/draw-cause'
import { holdTimers, longTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'
import { allowancesKept, drawsLine, judge, newWorld, panelKey, STEPS, type Step, type World } from './helpers/panel-actions'

const A = 'sess-garden-a'
const B = 'sess-garden-b'
const C = 'sess-garden-c'
const N1 = 'sess-garden-n1'
const N2 = 'sess-garden-n2'
/** Shown in no panel: the task every chat names in its last answer. */
const SHED = 'sess-garden-shed'
const HOME_A = panelKey('home', A)
const HOME_B = panelKey('home', B)

/**
 * The timers a page of chats sets for longer than a step's span (panel-rig.ts STEP_SPAN_MS), by
 * where each is set, with the longest it sets there and why no step waits for it. Any other, or
 * one of these grown longer, fails the file's last test.
 */
const LONG_TIMERS: Record<string, { ms: number; why: string }> = {
  'SubscriptionLimitReadout.tsx': { ms: 3_600_000, why: 'the mark of a subscription limit looks at the server\'s clock again when its frame next changes, an hour on at most (useLimitClock); what it draws is held by the step that runs these timers (panel-actions.ts LONG_TIMER_RUNS)' },
  'client.ts': { ms: 60_000, why: 'how long a request of low priority may wait for a connection before it is given up (MAX_LOW_QUEUE_WAIT_MS): cleared when the request starts, and the rig answers every request at once' },
  'deadline-signal.ts deadlineSignal': { ms: 90_000, why: 'a request\'s own deadline (an abort of its signal): nothing hears it once the request is answered' },
  'session-open-latency.ts startWait': { ms: 120_000, why: 'an open whose history never became current is ended after CURRENT_WAIT_MS (a `not current` row and a budget sample): it draws nothing' },
}

/**
 * A test's limit: on the rig's clock the slowest takes 2 s, and 7 s with every cause traced, on a
 * host at twice its cores in load (2026-12-18), so a test that is still going after this is stuck.
 */
const STEP_TEST_MS = 60_000

let rig: PanelRig
let world: World
const log: string[] = []
/** The components that started a draw while the page mounted and read its chats, by panel. */
let mounted: Record<string, Record<string, number>> = {}

// The clock's date stands still from before the app's modules load (its minute clock takes its
// first reading as it loads): a new minute draws the parts of every panel that show a time (the
// cron card), in whichever step it happens to fall. The last test moves the clock by hand.
// It is held two seconds before a wall minute: the app's minute clock arms its timer to the next
// minute by the date, so here it ticks every two seconds of the app's time and reads the same date.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
// The app's timers are the rig's from before its modules load (helpers/panel-clock.ts): a step is
// given a span of the app's time, and what it set off runs inside it.
holdTimers(STEP_SPAN_MS)
// The document, then the app's modules, here where the file is collected: no hook limit applies
// to their first import. (React itself is loaded before both, by the imports above; the helpers
// import no module of the app but through `loadPanelModules`, which the first test holds.)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
const leaveFullscreen: (reason: string) => void = (await loadPanelModules()).yieldFullscreen
const { PHONE_LAYOUT_QUERY } = await import('../../web/src/hooks/usePhoneLayout')
const { minuteNow } = await import('../../web/src/utils/minute-clock')
const { viewKey } = await import('../../web/src/utils/view-memory')
const { draftKey } = await import('../../web/src/utils/drafts')

beforeAll(async () => {
  resetNet()
  addSession(A, 'tomato'); addSession(B, 'bean'); addSession(C, 'kale'); addSession(N1, 'leek'); addSession(N2, 'onion'); addSession(SHED, 'chard')
  net.linked = SHED
  // Every component that starts a draw from here on is noted by the panel it sits under: a bystander's are read after each step.
  traceDrawers(true)
  rig = await mountPanelRig({ columns: [A, B] })
  world = newWorld([A, B, C], [N1, N2], [A, B])
  mounted = takeDrawers()
}, STEP_TEST_MS)

afterAll(async () => {
  traceDrawers(false)
  stopWatchingDraws()
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
  console.log(`\n=====PANEL-DRAWS=====\n${log.join('\n')}\n=====END=====`)
})

/**
 * PANEL_DRAWS_WHY=1 logs, for every body that ran in a step, the hook values that differ from its
 * draw before, the props its memo saw change, and every state setter of a body that was called
 * (with whether it was given the value it held): to read why a body ran, not to judge.
 */
const WHY = !!process.env.PANEL_DRAWS_WHY
// PANEL_DRAWS_WATCH names the components to read that way, when not the two bodies (names, comma separated).
if (WHY) { watchDraws(new RegExp(`^(${(process.env.PANEL_DRAWS_WATCH ?? 'SessionPanelBody,SessionChatHistory').split(',').join('|')})\\d*$`)); traceSets(true) }

let whyMark = 0

/** PANEL_DRAWS_WHY: why each body ran since `mark`, the props its memo saw change, the state setters called. */
function logWhy(mark: number): void {
  for (const c of causesSince(mark)) log.push(`  why ${c.component}: ${c.changed.join(' ; ') || '(no hook value changed)'}${c.via ? `\n      via ${c.via}` : ''}`)
  for (const c of propsChanged()) log.push(`  props ${c.component}: ${c.changed.join(', ')}`)
  for (const c of setsMade()) log.push(`  set ${c.where} same=${c.same} from ${c.from}`)
  resetDraws()
  resetSets()
  whyMark = drawMark()
}

/**
 * The page as every test finds it, whatever the test before left (one that failed half way, or
 * none: a test run alone): Home on show with its first two columns, nothing full screen, the
 * window wide. What it takes to get there is no step of the test and is not read. What drew since
 * the last step was judged is: every step ends with its whole span, so nothing may.
 */
async function atRest(): Promise<void> {
  const stray = rig.take()
  expect({ bodies: stray.bodies, commits: stray.commits }, 'what drew between two tests, with no step made').toEqual({ bodies: {}, commits: {} })
  if (world.page !== 'home') await STEPS.goHome(rig, world)!.run()
  await STEPS.backdrop(rig)?.run()
  while (world.columns.length > 2) await STEPS.closeColumn(rig, world)!.run()
  if (world.phone) await STEPS.phoneLayout(rig, world, PHONE_LAYOUT_QUERY).run()
  await STEPS.confirmCancel(rig)?.run()
  await STEPS.clearToasts(rig, world)?.run()
  for (const key of rig.panels()) await STEPS.headerMenu(rig, world, key, 'closed')?.run()
  rig.take()
  takeRan()
  takeDrawers()
  takePasses()
}

/**
 * Runs the steps in turn; what each broke of the rule. A step that does not apply now is a fault
 * of the test. A step's `run` ends with its span of the app's time (panel-rig.ts STEP_SPAN_MS),
 * so the draws read after it are all it set off, and it is judged once with them.
 */
async function walk(steps: Array<() => Step | null>): Promise<string[]> {
  const broken: string[] = []
  for (const make of steps) {
    const step = make()
    if (!step) { broken.push('a step of this test does not apply to the page as it is'); continue }
    await step.run()
    const draws = rig.take()
    const ran = takeRan()
    const started = takeDrawers()
    log.push(drawsLine(step, draws, rig))
    if (WHY) logWhy(whyMark)
    // Named in the log whenever a bystander drew at all.
    const passes = takePasses()
    const line = (of: Record<string, number> | undefined) => Object.entries(of ?? {}).sort().map(([k, n]) => `${k} ${n}`).join(', ')
    for (const key of rig.panels()) {
      if (step.own.includes(key)) continue
      if (line(ran[key])) log.push(`  ran under ${key}: ${line(ran[key])} | started by: ${line(started[key]) || '(a parent outside the panel)'}`)
      if (line(passes[key])) log.push(`  React passed through ${key} with no component to run: ${line(passes[key])}`)
    }
    broken.push(...judge(step, draws, rig, ran))
  }
  return broken
}

/** A node of the Org page is on show: picked now when the page has none yet (a test run alone). */
const someNode = () => (world.node ? STEPS.searchOnly(rig, world) : STEPS.pickNode(rig, world, N1))
/** Another node of the Org page than the one on show. */
const otherNode = () => STEPS.pickNode(rig, world, world.node === N1 ? N2 : N1)

describe('a change that is not a chat panel\'s own draws nothing in it', () => {
  it('the helpers load no module of the app before the clock is held and the document is there', () => {
    // A static import of web/src in a helper would run before this file's body: with the real
    // clock, and with no document.
    // By its path or by the `@/` alias, with names or for its side effects alone, imported or
    // exported onward: each loads the module as the helper loads.
    const APP_IMPORT = /^\s*(?:import|export)\s(?!type\s)(?:[^'"]*?from\s+)?['"](?:@\/|[^'"]*web\/src\/)[^'"]*['"]/gm
    for (const line of [
      'import { minuteNow } from \'@/utils/minute-clock\'', 'import \'@/stores/entity-label-store\'', 'import \'../../../web/src/utils/drafts\'',
      'import { viewKey } from "../../../web/src/utils/view-memory"', 'export { minuteNow } from \'@/utils/minute-clock\'', 'import x, { y } from \'@/a\'',
    ]) expect(line.match(APP_IMPORT), `the guard's own reading of: ${line}`).not.toBeNull()
    for (const line of ['import type { Task } from \'@/types\'', 'import { act } from \'../../../web/node_modules/react/index.js\'', 'const m = await import(\'../../../web/src/utils/drafts\')']) {
      expect(line.match(APP_IMPORT), `the guard's own reading of: ${line}`).toBeNull()
    }
    for (const helper of ['panel-rig.ts', 'panel-actions.ts', 'panel-net.ts', 'panel-dom.ts', 'panel-clock.ts', 'draw-cause.ts']) {
      const text = fs.readFileSync(path.resolve('tests/web/helpers', helper), 'utf-8')
      expect(text.match(APP_IMPORT) ?? [], `${helper}: a static import of the app`).toEqual([])
    }
  })

  it('the fixture draws two chats with their rows, and a task link in each', () => {
    for (const key of [HOME_A, HOME_B]) {
      expect(rig.panel(key)?.querySelectorAll('[data-msg-ts]').length, `${key}: message rows`).toBe(6)
      expect(rig.panel(key)?.querySelector('a.task-link'), `${key}: a task link`).not.toBeNull()
      // The note of who draws is alive: a panel's body drew for its own session's record as it arrived.
      expect(Object.keys(mounted[key] ?? {}), `${key}: the components that drew while it read its chat`).toContain('SessionPanelBody')
    }
  })

  it('a move of the URL that changes no page: the same address again, a search word, the page\'s plain address', async () => {
    await atRest()
    expect(await walk([
      // `navigate('/')` on `/`, as a session opened on Home asks.
      () => STEPS.sameRoute(rig, world),
      () => STEPS.searchOnly(rig, world),
      () => STEPS.sameRoute(rig, world),
      () => STEPS.plainRoute(rig, world),
      () => STEPS.searchOnly(rig, world),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('a toast raised and dismissed, a confirm dialog asked and cancelled', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.toast(rig, world),
      () => STEPS.toast(rig, world),
      () => STEPS.clearToasts(rig, world),
      () => STEPS.confirmAsk(rig, world),
      // And with the dialog left up over the page.
      () => STEPS.confirmOpen(rig, world),
      () => STEPS.searchOnly(rig, world),
      () => STEPS.toast(rig, world),
      () => STEPS.clearToasts(rig, world),
      () => STEPS.confirmCancel(rig),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('Home to the Org page, its channels picked, and back', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.openOrg(rig, world),
      () => STEPS.pickNode(rig, world, N1),
      () => STEPS.searchOnly(rig, world),
      () => STEPS.pickNode(rig, world, N2),
      () => STEPS.sameRoute(rig, world),
      () => STEPS.toast(rig, world),
      () => STEPS.clearToasts(rig, world),
      () => STEPS.confirmAsk(rig, world),
      () => STEPS.goHome(rig, world),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('the browser\'s Back and Forward over the same pages', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.openOrg(rig, world),
      someNode,
      otherNode,
      () => STEPS.goHome(rig, world),
      () => STEPS.back(rig, world),
      () => STEPS.back(rig, world),
      () => STEPS.back(rig, world),
      () => STEPS.forward(rig, world),
      () => STEPS.forward(rig, world),
      () => STEPS.forward(rig, world),
      () => STEPS.back(rig, world),
      // A link from the middle of the history: what was ahead is gone.
      () => STEPS.goHome(rig, world),
      () => STEPS.back(rig, world),
      () => STEPS.forward(rig, world),
    ])).toEqual([])
    expect(world.page).toBe('home')
  }, STEP_TEST_MS)

  it('Home coming back on show starts no request before its frame is painted', async () => {
    await atRest()
    expect(await walk([() => STEPS.openOrg(rig, world), someNode])).toEqual([])
    rig.takeShowWork()
    expect(await walk([() => STEPS.goHome(rig, world)])).toEqual([])
    // Each panel of Home polls its session's servers while Home is on show (useSessionServers):
    // the poll starts a task after the commit that shows Home, not inside its layout effect.
    const inside = rig.takeShowWork()
    log.push(`requests started inside the commit that shows Home: ${JSON.stringify(inside)}`)
    expect(inside).toEqual([])
  }, STEP_TEST_MS)

  it('one panel\'s split view and full screen: opened, closed, left by the backdrop, taken by another panel, yielded', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.filesChip(rig, world, HOME_A),
      // With its Files view open the panel holds more that could read the URL: a move draws none of it.
      () => STEPS.searchOnly(rig, world),
      () => STEPS.sameRoute(rig, world),
      () => STEPS.plainRoute(rig, world),
      () => STEPS.filesChip(rig, world, HOME_A),
      () => STEPS.backdrop(rig),
      () => STEPS.filesChip(rig, world, HOME_A),
      () => STEPS.backdrop(rig),
      () => STEPS.expand(rig, world, HOME_A),
      () => STEPS.expand(rig, world, HOME_B),
      () => STEPS.yieldFullscreen(rig, leaveFullscreen),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('a full screen panel of Home stays so behind the Org page: only it draws for the trip', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.expand(rig, world, HOME_A),
      () => STEPS.openOrg(rig, world),
      otherNode,
      () => STEPS.goHome(rig, world),
      () => STEPS.backdrop(rig),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('a column of Home opened and closed: as it is, with its Files view open, and while it is full screen', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.openColumn(rig, world),
      () => STEPS.closeColumn(rig, world),
      () => STEPS.openColumn(rig, world),
      () => STEPS.filesChip(rig, world, panelKey('home', C)),
      () => STEPS.closeColumn(rig, world, C),
      () => STEPS.openColumn(rig, world),
      () => STEPS.backdrop(rig) ?? STEPS.searchOnly(rig, world),
      () => STEPS.expand(rig, world, panelKey('home', C)),
      () => STEPS.closeColumn(rig, world, C),
    ])).toEqual([])
    expect(document.body.querySelector('.open-walnut-fullscreen-backdrop'), 'a backdrop left by a panel that is gone').toBeNull()
  }, STEP_TEST_MS)

  it('the tab in the background and back, and the window as narrow as a phone and wide again', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.tabAway(rig),
      () => STEPS.phoneLayout(rig, world, PHONE_LAYOUT_QUERY),
      () => STEPS.searchOnly(rig, world),
      () => STEPS.toast(rig, world),
      () => STEPS.clearToasts(rig, world),
      () => STEPS.elsewhereStatus(rig),
      // A task update right after the window turned, and one more: the same parts, as often
      // (a closed menu's placement once left its owner a second run for the first of the two).
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.phoneLayout(rig, world, PHONE_LAYOUT_QUERY),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('the window\'s own words that change nothing a chat shows: the network, the keyboard, a resize to the same size, another tab\'s write', async () => {
    await atRest()
    expect(await walk((['offline', 'online', 'blur', 'focus', 'resize', 'storage', 'pageshow'] as const).map((word) => () => STEPS.windowWord(rig, word)))).toEqual([])
  }, STEP_TEST_MS)

  it('a press and release on the page with nothing selected, three times over: no chat draws, and none is left with a call it never rendered', async () => {
    await atRest()
    expect(await walk([() => STEPS.pressNowhere(rig), () => STEPS.pressNowhere(rig), () => STEPS.pressNowhere(rig)])).toEqual([])
  }, STEP_TEST_MS)

  it('a panel\'s task menu left open while the page changes around it', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.headerMenu(rig, world, HOME_A, 'open'),
      () => STEPS.searchOnly(rig, world),
      () => STEPS.toast(rig, world),
      () => STEPS.clearToasts(rig, world),
      () => STEPS.elsewhereStatus(rig),
      () => STEPS.taskElsewhere(rig, world),
      () => STEPS.openOrg(rig, world),
      someNode,
      () => STEPS.goHome(rig, world),
      // Whether the trip closed the menu is the menu's own business: it is closed here if it stayed.
      () => STEPS.headerMenu(rig, world, HOME_A, 'closed') ?? STEPS.searchOnly(rig, world),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('text typed in an Org node\'s panel, then a column of Home opened and closed behind it', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.openOrg(rig, world),
      someNode,
      () => STEPS.type(rig, world, panelKey('org', world.node!), 'Stake the beans'),
      () => STEPS.openColumn(rig, world, C),
      () => STEPS.searchOnly(rig, world),
      () => STEPS.closeColumn(rig, world, C),
      () => STEPS.goHome(rig, world),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('the wall minute turns: no chat draws for it', async () => {
    await atRest()
    // Every panel mounts a cron card, closed; it took the minute clock all the same and drew each
    // minute (2026-12-18). The date moves a minute on, and the clock's next tick reads it. Before
    // any message is sent here: a panel with a send it still waits on reads its chat again as
    // time passes, which is its own.
    const before = minuteNow()
    expect(await walk([() => STEPS.minuteTurns(rig, () => { vi.setSystemTime(Date.now() + 60_000) }, () => minuteNow() - before >= 60_000)])).toEqual([])
  }, STEP_TEST_MS)

  it('the timers longer than a step fall due (an hour passes, a request\'s deadline comes): the limit mark under each composer, and no body', async () => {
    await atRest()
    expect(await walk([() => STEPS.longTimers(rig), () => STEPS.searchOnly(rig, world), () => STEPS.longTimers(rig)])).toEqual([])
  }, STEP_TEST_MS)

  // 2026-12-21: the git status is asked again every 30 s and a budget every 15 s, and the server
  // answers with the reading it has and the time it was made. Told as a new reading for its time
  // alone, the git status drew every chip and row that shows it, and a budget the whole body of
  // each chat of its session; an answer landing while a page was being switched to made React
  // render the switch again (a chat's body ran twice to mount). The rig's server answered these
  // asks with nothing, so no step saw it; it now dates each reading by the ask (panel-net.ts).
  it('the polls fall due and the server has nothing new: its readings carry a later time, and no part of a panel draws', async () => {
    await atRest()
    const asked = () => ({
      'the git status': net.fetched.filter((url) => url.includes('/api/sessions/git-status')).length,
      'a budget': net.fetched.filter((url) => url.includes('/api/usage/sessions/')).length,
    })
    expect(await walk([() => STEPS.readAgain(rig, asked), () => STEPS.readAgain(rig, asked)])).toEqual([])
  }, STEP_TEST_MS)

  it('typing and sending in one panel', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.type(rig, world, HOME_A, 'Two litres for the tomato bed'),
      () => STEPS.type(rig, world, HOME_A, 'Two litres for the tomato bed, please'),
      () => STEPS.send(rig, world, HOME_A),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('the server\'s word: another session\'s status, another task renamed and pinned, one panel\'s task pinned and unpinned', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.elsewhereStatus(rig),
      () => STEPS.taskElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinFlip(rig, world, HOME_A),
      () => STEPS.pinFlip(rig, world, HOME_A),
      // The task each chat names in a message: the text that names it draws once in each chat and shows the new name, no other row, no body.
      () => STEPS.linkedTaskRenamed(rig, world),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('a task link clicked in a chat, on Home and on the Org page', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.taskLink(rig, world, HOME_A),
      () => STEPS.openOrg(rig, world),
      someNode,
      () => STEPS.taskLink(rig, world, panelKey('org', world.node!)),
    ])).toEqual([])
    expect(world.page).toBe('home')
  }, STEP_TEST_MS)

  it('a session opened from the task bar: its column and the move to Home in one click, on Home and from the Org page', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.taskbarOpen(rig, world, C),
      () => STEPS.closeColumn(rig, world, C),
      () => STEPS.openOrg(rig, world),
      someNode,
      () => STEPS.taskbarOpen(rig, world, C),
      () => STEPS.closeColumn(rig, world, C),
    ])).toEqual([])
    expect(world.page).toBe('home')
  }, STEP_TEST_MS)

  it('another window\'s write of a key the chats read, for a chat no panel here shows: a kept view, a draft', async () => {
    await atRest()
    // A popout or another tab shares this window's store. One text holds every panel's kept
    // view, so a write for any chat changes the key each panel reads its own view from.
    const withView = (was: string | null) => {
      let pairs: unknown[] = []
      try { const held = JSON.parse(was ?? '[]'); if (Array.isArray(held)) pairs = held } catch { /* a text that is no list holds no pair */ }
      return JSON.stringify([...pairs, [`popout:sess-garden-far-${++world.seq}`, { view: 'files' }]])
    }
    expect(await walk([
      // With a view of its own kept under the same key: the panel reads its pair, not the text.
      () => STEPS.filesChip(rig, world, HOME_A),
      () => STEPS.otherWindow(rig, 'the kept view', viewKey('panel', 'view'), withView),
      () => STEPS.otherWindow(rig, 'the kept view', viewKey('panel', 'view'), withView),
      () => STEPS.backdrop(rig),
      () => STEPS.otherWindow(rig, 'a draft', draftKey('session', 'sess-garden-far'), () => `Prune the plum (${++world.seq})`),
      () => STEPS.otherWindow(rig, 'a draft', draftKey('session', 'sess-garden-far'), () => `Prune the plum (${++world.seq})`),
    ])).toEqual([])
  }, STEP_TEST_MS)

  it('text typed in a chat that is a column of Home and the Org page\'s node: both boxes hold it, and no other composer runs', async () => {
    await atRest()
    expect(await walk([
      () => STEPS.type(rig, world, HOME_B, 'Net the cabbages'),
      () => STEPS.openOrg(rig, world),
      () => STEPS.pickNode(rig, world, A) ?? STEPS.searchOnly(rig, world),
      () => STEPS.type(rig, world, panelKey('org', A), 'Stake the beans before Friday'),
      () => STEPS.goHome(rig, world),
      () => STEPS.type(rig, world, HOME_A, 'Stake the beans before Friday, and the peas'),
    ])).toEqual([])
    // The draft sync is on (the rig starts it as the app does): a box of the same chat follows.
    const box = (key: string) => (rig.panel(key)?.querySelector('textarea.chat-input-textarea') as HTMLTextAreaElement | null)?.value
    expect(box(HOME_A)).toBe('Stake the beans before Friday, and the peas')
    expect(box(HOME_B)).toBe('Net the cabbages')
  }, STEP_TEST_MS)

  it('every allowance is used in full: a part allowed to draw for a change still does, as often as allowed', async () => {
    await atRest()
    // Each kind of step that allows a bystander anything, made here so the test stands alone.
    expect(await walk([
      () => STEPS.taskElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.linkedTaskRenamed(rig, world),
      () => STEPS.openOrg(rig, world),
      someNode,
      // The window turns as narrow as a phone behind Home, and Home comes back to it.
      () => STEPS.phoneLayout(rig, world, PHONE_LAYOUT_QUERY),
      () => STEPS.goHome(rig, world),
      () => STEPS.phoneLayout(rig, world, PHONE_LAYOUT_QUERY),
      () => STEPS.openOrg(rig, world),
      () => STEPS.goHome(rig, world),
      () => STEPS.longTimers(rig),
    ])).toEqual([])
    expect(allowancesKept()).toEqual([])
  }, STEP_TEST_MS)

  it('no timer a panel sets outlasts a step\'s span, but those listed', () => {
    log.push(`LONG_TIMERS ${JSON.stringify(longTimers())}`)
    // Those seen in whatever part of this file ran: a test run alone sets fewer.
    const unlisted = Object.fromEntries(Object.entries(longTimers()).filter(([from, ms]) => !((LONG_TIMERS[from]?.ms ?? 0) >= ms)))
    expect(unlisted, 'a timer set for longer than a step\'s span (panel-rig.ts STEP_SPAN_MS) runs in some later step, and what it draws is read against that one: say why no step need wait for it and list it with its length, or lengthen the span').toEqual({})
  })
})

/**
 * Every context the panel's body reads, by the file that makes it (`#n`: its place among that
 * file's contexts), how many reads of it one draw makes at most, and why its value cannot run a
 * panel for a change that is another's. One more read of a context listed here fails as a new
 * context does: a read on every draw beside the one made on a branch is a new listener.
 */
const BODY_CONTEXTS: Record<string, { reads: number; why: string }> = {
  'FocusBarContext.tsx#1': { reads: 1, why: 'the pins store, one object for the app\'s life: the body hears its own task\'s tier from it (useTaskPinTier)' },
  'FocusBarContext.tsx#2': { reads: 1, why: 'the focus bar\'s actions, one object for the app\'s life' },
  'Navigation': { reads: 2, why: 'the router\'s navigator (useStableNavigate), one value for the router\'s life' },
  'PluginBoxContext.ts#0': { reads: 2, why: 'whether the panel sits in a plugin\'s box: set by where it mounts' },
  'RoutePathname.tsx#0': { reads: 1, why: 'the page\'s pathname as a string: read only by a panel outside Home, for its sheet\'s place, and a search word leaves it as it is' },
  'RoutePathname.tsx#1': { reads: 1, why: 'the router\'s pathname as last committed, one object for the router\'s life: read on a click (a sheet going full screen), never drawn for' },
  'RouteShownContext.ts#0': { reads: 1, why: 'Home\'s shown flag: read only while this panel is full screen or its phone layer is up (`use` on that branch), when it does hide and show with its page' },
  'RouteShownContext.ts#1': { reads: 8, why: 'Home\'s shown signal, one object for the page\'s life: watched, never drawn for' },
  'TaskUndoContext.tsx#0': { reads: 1, why: 'the undoable task actions: a memo of callbacks that never change' },
  'TasksContext.tsx#2': { reads: 6, why: 'the task rows store, one object for the app\'s life: the body hears its own task from it' },
  'file-open-host.ts#0': { reads: 1, why: 'the way a file opens beside the page around the panel: set by where it mounts, one callback for that page\'s life' },
  'notification-context.ts#1': { reads: 2, why: 'the notification actions, one object for the app\'s life; the toasts and the feed are another context, which the body does not read' },
  'phone-layer-scope.ts#0': { reads: 3, why: 'the phone layer the panel sits in: set by where it mounts (read by each layer it adds: its own, an open view, the chat over the Threads)' },
  'reply-thread-line.tsx#0': { reads: 1, why: 'the threads host of the page around the panel (an Org node\'s, a memo): changes with that node\'s own threads only' },
  'useConfirm.tsx#0': { reads: 1, why: 'the confirm dialogs\' asks, one object for the app\'s life' },
  'useOpenTask.ts#0': { reads: 1, why: 'a popout window\'s own way to open a task: set by where it mounts' },
}

/** The same for the chat history's body. */
const HISTORY_CONTEXTS: Record<string, { reads: number; why: string }> = {
  'Navigation': { reads: 2, why: 'the router\'s navigator (useStableNavigate), one value for the router\'s life' },
  'file-open-host.ts#0': { reads: 2, why: 'the way a file opens beside this chat, one callback for the panel\'s life (SessionPanel openFileHere): called on a click, never drawn for' },
  'RouteShownContext.ts#1': { reads: 2, why: 'Home\'s shown signal, one object for the page\'s life: watched, never drawn for' },
  'SessionCommentsContext.ts#0': { reads: 1, why: 'its own panel\'s comments (SessionPanel gives it, a memo)' },
  'SessionPinsContext.ts#0': { reads: 1, why: 'its own panel\'s pinned messages (SessionPanel gives it)' },
  'SessionThreadsContext.ts#0': { reads: 1, why: 'its own panel\'s threads (SessionPanel gives it)' },
  'ThreadPanelToast.tsx#0': { reads: 1, why: 'its own panel\'s thread toast, a memo of two callbacks' },
  'reply-thread-line.tsx#0': { reads: 2, why: 'its own panel\'s threads host (SessionPanel gives it, a memo)' },
  'reply-thread-line.tsx#1': { reads: 1, why: 'where the chat\'s threads are kept, one object for the same task; the history asks it one thing (card-rows.ts useCardRows): which older cards he has not read' },
  'tree-half-context.ts#0': { reads: 1, why: 'which half of its own panel\'s tree split it is in' },
  'useOpenTask.ts#0': { reads: 1, why: 'a popout window\'s own way to open a task: set by where it mounts' },
}

/**
 * Every external store the bodies read, by the hooks that read it (`(body)`: the body itself),
 * with how many reads one draw makes at most. The list as it stood on 2026-12-18. The steps above
 * are what shows that a store answers one panel for another's change (the kept views did: one
 * text for every panel); a store added here is one more answer to check that way: is it read by
 * this panel's own key (its session, task, place, host), or is it one thing every panel shows
 * (the phone layout, an experiment, the engine list)? Anything else runs every panel for one
 * panel's click.
 * 2026-12-22: the three switches of Settings the chat history reads (web/src/hooks/ui-flag.ts:
 * Walnut's additions always shown, the hidden parts' engine and its unseen mark) are stores now,
 * where each was a state set from an effect: one value for every chat, changed in Settings.
 * 2026-12-23: whether a thread card floats over this chat (web/src/components/org/card-over-chat.ts),
 * asked by this panel's own session id: a card over another chat gives this one the same answer.
 * 2026-12-24: the modes the mode key goes through (web/src/hooks/useEnabledModes.ts), a config value
 * every panel shows alike, changed in Settings: a store now, where it was a state set from an effect.
 * 2026-12-26: where the threads this chat's own list does not hold live (web/src/components/sessions/thread-refs-store.ts,
 * read by card-rows.ts), asked by the ids of this chat's own cards: another chat's answer changes nothing here.
 * 2026-12-27: the lines about takes that became no message (web/src/voice/unsent-lines.ts shownIn), asked by
 * this chat's own session id: a line of another chat gives this one the same array.
 * 2026-12-31: why this panel's own pod sends nothing in (web/src/components/pods/PodWakingLine.tsx),
 * read from its own task's row and its own host's link.
 * 2027-01-01: whether the strip of artifacts is on (the experiment artifacts_shown), which the panel's menu asks for its
 * first link: one value for every panel, changed in Settings.
 */
const BODY_STORES: Record<string, number> = {
  '(body)': 27,
  'useBoardTab': 1,
  'useChatCardsView>useView': 1,
  'useEngineSettingsEntry': 2,
  'useEngineSwitchPick': 2,
  'useEngineSwitchPick>useHostEngineAvailability': 1,
  'useFallbackModels>useModelOptions': 1,
  'useFullscreen': 2,
  'useIdleCompacting': 1,
  'useLatestUpdateEntry>useRecapTip': 1,
  'useMacSessionAway': 1,
  'useMainQuickPlusActions': 1,
  'usePanelView>useView': 1,
  'usePhoneLayerWithBar': 9,
  'usePhoneLayerWithBar>usePhoneOverlay': 6,
  'usePodLineSaysWhy': 2,
  'usePureLeaderRow': 1,
  'usePureLeaderRow>useAutoLeads': 1,
  'useResolvedSessionRecord': 1,
  'useResolvedSessionRecord>useSessionStatus': 1,
  'useSessionBudgetUsage': 1,
  'useSessionBudgetUsage>useSessionStatus': 1,
  'useSessionControls': 2,
  'useSessionHostHasProblem': 1,
  'useSessionLetters': 1,
  'useSessionPaneApps>useAppCatalog': 4,
  'useSessionPaneApps>useAppCatalog>useSidebarDefault': 1,
  'useSessionPanelCloses>useNoticeDismiss': 5,
  'useSessionStatus': 1,
  'useSessionSupervision': 1,
  'useTaskPinTier': 1,
  'useTreeSplit>usePageView>useView': 2,
  'useVoiceConversation': 1,
}

const HISTORY_STORES: Record<string, number> = {
  // One of them the replies read aloud in voice mode (voice/read-aloud-rows.ts): its snapshot is this session's own set, so another session's words run nothing here.
  '(body)': 18,
  'useCardRows': 2,
  'useChatCardsOn': 1,
  'useChatCardsOn>useChatCardsView>useView': 1,
  // Whether a find over the whole page wants every row (older-rows-rest.ts): true only on a chat that owes some, which then draws them.
  'useOlderRowsWanted': 1,
  'useReleaseOffscreenLayers': 1,
  'useSessionStream': 3,
  'useThreadMapLayout>useThreadMapCollapsed': 1,
  'useThreadReviewPane>useReviewSidebar>usePageView>useView': 1,
  'useThreadReviewPane>useReviewSidebar>useReviewSidebarCollapsed': 1,
  'useWrittenReplies': 3,
}

/**
 * The panel's own wrapper (the memo the page mounts) and the chat history's shell (around its
 * body): what each listens to runs it, and with it the compare of everything it hands its body.
 * Each reads no context, and one store: the experiments' flags, for whether a chat's scroll box
 * is kept across a switch (useKeptChatScrollers): one answer for every panel, changed in Settings.
 */
const PANEL_CONTEXTS: Record<string, { reads: number; why: string }> = {}
const PANEL_STORES: Record<string, number> = { '(body)': 1 }
const SHELL_CONTEXTS: Record<string, { reads: number; why: string }> = {}
const SHELL_STORES: Record<string, number> = { '(body)': 1 }

describe('what a panel\'s parts listen to', () => {
  it('is all listed: a new context or store is said here before it ships', async () => {
    await atRest()
    // This test's own draws alone, whatever ran before it (a run with PANEL_DRAWS_WHY watches from the start).
    forgetDraws()
    watchDraws(/^(SessionPanel|SessionPanelBody|SessionChatHistoryShell|SessionChatHistory)\d*$/)
    const redraw = async () => { await rig.redrawAll(); takeRan(); takeDrawers() }
    try {
      // Every body once as the page rests, then on the branches that read more: a panel full
      // screen, and that panel behind the Org page with a node of its own on show.
      await redraw()
      expect(await walk([() => STEPS.expand(rig, world, HOME_A)])).toEqual([])
      await redraw()
      expect(await walk([() => STEPS.openOrg(rig, world), someNode])).toEqual([])
      await redraw()
      expect(await walk([() => STEPS.goHome(rig, world), () => STEPS.backdrop(rig)])).toEqual([])
    } finally {
      if (!WHY) stopWatchingDraws()
    }
    const body = readsOf('SessionPanelBody')
    const history = readsOf('SessionChatHistory')
    const panel = readsOf('SessionPanel')
    const shell = readsOf('SessionChatHistoryShell')
    log.push(`\nPANEL_CONTEXTS ${JSON.stringify(Object.fromEntries(Object.entries(panel.contexts).sort()))}`)
    log.push(`PANEL_STORES ${JSON.stringify(Object.fromEntries(Object.entries(panel.stores).sort()))}`)
    log.push(`SHELL_CONTEXTS ${JSON.stringify(Object.fromEntries(Object.entries(shell.contexts).sort()))}`)
    log.push(`SHELL_STORES ${JSON.stringify(Object.fromEntries(Object.entries(shell.stores).sort()))}`)
    log.push(`BODY_CONTEXTS ${JSON.stringify(Object.fromEntries(Object.entries(body.contexts).sort()))}`)
    log.push(`HISTORY_CONTEXTS ${JSON.stringify(Object.fromEntries(Object.entries(history.contexts).sort()))}`)
    log.push(`BODY_STORES ${JSON.stringify(Object.fromEntries(Object.entries(body.stores).sort()))}`)
    log.push(`HISTORY_STORES ${JSON.stringify(Object.fromEntries(Object.entries(history.stores).sort()))}`)
    const hint = 'a context or store the body reads is not listed (or one listed is gone): say why it cannot run a panel for a change that is not its own, then list it'
    const readsIn = (of: Record<string, { reads: number }>) => Object.fromEntries(Object.entries(of).map(([k, v]) => [k, v.reads]))
    expect(body.contexts, `the panel body's contexts, with the reads one draw makes of each at most: ${hint}`).toEqual(readsIn(BODY_CONTEXTS))
    expect(history.contexts, `the chat history's contexts, with the reads one draw makes of each at most: ${hint}`).toEqual(readsIn(HISTORY_CONTEXTS))
    expect(body.stores, `the panel body's stores: ${hint}`).toEqual(BODY_STORES)
    expect(history.stores, `the chat history's stores: ${hint}`).toEqual(HISTORY_STORES)
    expect(panel.contexts, `the panel wrapper's contexts: ${hint}`).toEqual(readsIn(PANEL_CONTEXTS))
    expect(panel.stores, `the panel wrapper's stores: ${hint}`).toEqual(PANEL_STORES)
    expect(shell.contexts, `the chat history shell's contexts: ${hint}`).toEqual(readsIn(SHELL_CONTEXTS))
    expect(shell.stores, `the chat history shell's stores: ${hint}`).toEqual(SHELL_STORES)
  }, STEP_TEST_MS)
})
