/**
 * A click that is not a chat panel's own runs no body of it.
 *
 * 2026-12-17, the user's page (four chats on Home, three more on the Org page): clicks that have
 * nothing to do with a chat ran the body of every open chat panel, some of them several times
 * each: the rail's Org entry, an Org channel, a task link, a session opened from the taskbar,
 * leaving full screen. A panel's body is a few hundred hooks and its whole tree to compare, so a
 * click meant to show in 100 ms spent its time there. The causes, each a value every panel read
 * though it changes for reasons no panel shows:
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
 * its chat history's, and nothing under it draws but what the step says (a child that shows the
 * thing that changed). The last test pins every context and every external store the two bodies
 * listen to: a new one fails it until it is said why it cannot run a panel for another's change.
 *
 * linkedom lays nothing out, so a draw that follows a real resize (a header folding as its column
 * narrows) is not seen here: that takes a browser, on a page as heavy as the user's.
 * tests/web/session-panel-draws-random.test.ts runs the same steps in random order.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../web/node_modules/react/index.js', async (orig) => (await import('./helpers/draw-cause')).wrapReact(await orig<Record<string, unknown>>()))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, resetNet } from './helpers/panel-net'
import { causesSince, drawMark, drawers, propsChanged, readsOf, resetDraws, stopWatchingDraws, traceDrawers, watchDraws } from './helpers/draw-cause'
import type { PanelRig } from './helpers/panel-rig'
import { drawsLine, judge, newWorld, panelKey, STEPS, type Step, type World } from './helpers/panel-actions'

const A = 'sess-garden-a'
const B = 'sess-garden-b'
const C = 'sess-garden-c'
const N1 = 'sess-garden-n1'
const N2 = 'sess-garden-n2'
const HOME_A = panelKey('home', A)
const HOME_B = panelKey('home', B)

let rig: PanelRig
let world: World
const log: string[] = []

// The clock's date stands still from before the app loads (its minute clock takes its first
// reading as it loads): a new minute draws the parts of every panel that show a time (the cron
// card), in whichever step it happens to fall.
vi.useFakeTimers({ toFake: ['Date'] })
// The document next (React reads it as it loads), then the app's modules, here where the file is
// collected: no hook limit applies to their first import.
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
const leaveFullscreen: (reason: string) => void = (await loadPanelModules()).yieldFullscreen

beforeAll(async () => {
  resetNet()
  addSession(A, 'tomato'); addSession(B, 'bean'); addSession(C, 'kale'); addSession(N1, 'leek'); addSession(N2, 'onion')
  rig = await mountPanelRig({ columns: [A, B] })
  world = newWorld([A, B, C], [N1, N2], [A, B])
}, 600_000)

afterAll(async () => {
  await rig?.unmount()
  vi.useRealTimers()
  console.log(`\n=====PANEL-DRAWS=====\n${log.join('\n')}\n=====END=====`)
})

/**
 * PANEL_DRAWS_WHY=1 logs, for every body that ran in a step, the hook values that differ from its
 * draw before and the props its memo saw change: to read why a body ran, not to judge.
 */
const WHY = !!process.env.PANEL_DRAWS_WHY
if (WHY) watchDraws(/^(SessionPanelBody|SessionChatHistory)\d*$/)

/** Runs the steps in turn; what each broke of the rule. A step that does not apply now is a fault of the test. */
async function walk(steps: Array<() => Step | null>): Promise<string[]> {
  const broken: string[] = []
  for (const make of steps) {
    const step = make()
    if (!step) { broken.push('a step of this test does not apply to the page as it is'); continue }
    rig.take()
    // Every component that runs during the step is noted, to name what drew under a bystander.
    traceDrawers(true)
    const mark = WHY ? drawMark() : 0
    if (WHY) resetDraws()
    let ran: Record<string, number>
    try { await step.run() } finally { ran = drawers(); traceDrawers(false) }
    const draws = rig.take()
    log.push(drawsLine(step, draws, rig))
    if (WHY) {
      for (const c of causesSince(mark)) log.push(`  why ${c.component}: ${c.changed.join(' ; ') || '(no hook value changed)'}`)
      for (const c of propsChanged()) log.push(`  props ${c.component}: ${c.changed.join(', ')}`)
    }
    const said = judge(step, draws, rig, ran)
    // Named in the log whenever a bystander drew at all (but for a mount, which runs everything).
    const bystanderDrew = rig.panels().some((k) => !step.own.includes(k) && (draws.commits[k] ?? 0) > 0)
    if (said.length || (bystanderDrew && step.ownBodyRuns < 20)) log.push(`  ran: ${Object.entries(ran).sort().map(([k, n]) => `${k} ${n}`).join(', ')}`)
    broken.push(...said)
  }
  return broken
}

describe('a change that is not a chat panel\'s own draws nothing in it', () => {
  it('the fixture draws two chats with their rows, and a task link in each', () => {
    for (const key of [HOME_A, HOME_B]) {
      expect(rig.panel(key)?.querySelectorAll('[data-msg-ts]').length, `${key}: message rows`).toBe(6)
      expect(rig.panel(key)?.querySelector('a.task-link'), `${key}: a task link`).not.toBeNull()
    }
  })

  it('a move of the URL that changes no page: a search word, the same address again', async () => {
    expect(await walk([
      () => STEPS.searchOnly(rig, world),
      () => STEPS.sameRoute(rig, world),
      () => STEPS.searchOnly(rig, world),
    ])).toEqual([])
  }, 120_000)

  it('a toast raised and dismissed, a confirm dialog asked and cancelled', async () => {
    expect(await walk([
      () => STEPS.toast(rig, world),
      () => STEPS.toast(rig, world),
      () => STEPS.clearToasts(rig, world),
      () => STEPS.confirmAsk(rig, world),
    ])).toEqual([])
  }, 120_000)

  it('Home to the Org page, its channels picked, and back', async () => {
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
  }, 240_000)

  it('one panel\'s split view and full screen: opened, closed, left by the backdrop, taken by another panel, yielded', async () => {
    expect(await walk([
      () => STEPS.filesChip(rig, world, HOME_A),
      // With its Files view open the panel holds more that could read the URL: a move draws none of it.
      () => STEPS.searchOnly(rig, world),
      () => STEPS.sameRoute(rig, world),
      () => STEPS.filesChip(rig, world, HOME_A),
      () => STEPS.backdrop(rig),
      () => STEPS.filesChip(rig, world, HOME_A),
      () => STEPS.backdrop(rig),
      () => STEPS.expand(rig, world, HOME_A),
      () => STEPS.expand(rig, world, HOME_B),
      () => STEPS.yieldFullscreen(rig, leaveFullscreen),
    ])).toEqual([])
  }, 240_000)

  it('a full screen panel of Home stays so behind the Org page: only it draws for the trip', async () => {
    expect(await walk([
      () => STEPS.expand(rig, world, HOME_A),
      () => STEPS.openOrg(rig, world),
      () => STEPS.pickNode(rig, world, N1),
      () => STEPS.goHome(rig, world),
      () => STEPS.backdrop(rig),
    ])).toEqual([])
  }, 240_000)

  it('a column of Home opened and closed', async () => {
    expect(await walk([
      () => STEPS.openColumn(rig, world),
      () => STEPS.closeColumn(rig, world),
    ])).toEqual([])
  }, 240_000)

  it('typing and sending in one panel', async () => {
    expect(await walk([
      () => STEPS.type(rig, world, HOME_A, 'Two litres for the tomato bed'),
      () => STEPS.type(rig, world, HOME_A, 'Two litres for the tomato bed, please'),
      () => STEPS.send(rig, world, HOME_A),
    ])).toEqual([])
  }, 240_000)

  it('the server\'s word: another session\'s status, another task renamed and pinned, one panel\'s task pinned and unpinned', async () => {
    expect(await walk([
      () => STEPS.elsewhereStatus(rig),
      () => STEPS.taskElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinElsewhere(rig, world),
      () => STEPS.pinFlip(rig, world, HOME_A),
      () => STEPS.pinFlip(rig, world, HOME_A),
    ])).toEqual([])
  }, 240_000)

  it('a task link clicked in a chat, on Home and on the Org page', async () => {
    expect(await walk([
      () => STEPS.taskLink(rig, world, HOME_A),
      () => STEPS.openOrg(rig, world),
      () => STEPS.taskLink(rig, world, panelKey('org', world.node!)),
    ])).toEqual([])
    expect(world.page).toBe('home')
  }, 240_000)
})

/**
 * Every context the panel's body reads, by the file that makes it (`#n`: its place among that
 * file's contexts), and why its value cannot run a panel for a change that is another's.
 */
const BODY_CONTEXTS: Record<string, string> = {
  'FocusBarContext.tsx#1': 'the pins store, one object for the app\'s life: the body hears its own task\'s tier from it (useTaskPinTier)',
  'FocusBarContext.tsx#2': 'the focus bar\'s actions, one object for the app\'s life',
  'Navigation': 'the router\'s navigator (useStableNavigate), one value for the router\'s life',
  'PluginBoxContext.ts#0': 'whether the panel sits in a plugin\'s box: set by where it mounts',
  'RoutePathname.tsx#0': 'the page\'s pathname as a string: read only by a panel outside Home, for its sheet\'s place, and a search word leaves it as it is',
  'RouteShownContext.ts#0': 'Home\'s shown flag: read only while this panel is full screen or its phone layer is up (`use` on that branch), when it does hide and show with its page',
  'RouteShownContext.ts#1': 'Home\'s shown signal, one object for the page\'s life: watched, never drawn for',
  'TaskUndoContext.tsx#0': 'the undoable task actions: a memo of callbacks that never change',
  'TasksContext.tsx#2': 'the task rows store, one object for the app\'s life: the body hears its own task from it',
  'notification-context.ts#1': 'the notification actions, one object for the app\'s life; the toasts and the feed are another context, which the body does not read',
  'phone-layer-scope.ts#0': 'the phone layer the panel sits in: set by where it mounts',
  'reply-thread-line.tsx#0': 'the threads host of the page around the panel (an Org node\'s, a memo): changes with that node\'s own threads only',
  'useConfirm.tsx#0': 'the confirm dialogs\' asks, one object for the app\'s life',
  'useOpenTask.ts#0': 'a popout window\'s own way to open a task: set by where it mounts',
}

/** The same for the chat history's body. */
const HISTORY_CONTEXTS: Record<string, string> = {
  'Navigation': 'the router\'s navigator (useStableNavigate), one value for the router\'s life',
  'RouteShownContext.ts#1': 'Home\'s shown signal, one object for the page\'s life: watched, never drawn for',
  'SessionCommentsContext.ts#0': 'its own panel\'s comments (SessionPanel gives it, a memo)',
  'SessionPinsContext.ts#0': 'its own panel\'s pinned messages (SessionPanel gives it)',
  'SessionThreadsContext.ts#0': 'its own panel\'s threads (SessionPanel gives it)',
  'ThreadPanelToast.tsx#0': 'its own panel\'s thread toast, a memo of two callbacks',
  'reply-thread-line.tsx#0': 'its own panel\'s threads host (SessionPanel gives it, a memo)',
  'tree-half-context.ts#0': 'which half of its own panel\'s tree split it is in',
  'useOpenTask.ts#0': 'a popout window\'s own way to open a task: set by where it mounts',
}

/**
 * Every external store the bodies read, by the hooks that read it (`(body)`: the body itself),
 * with how many reads one draw makes at most. The list as it stood on 2026-12-18. The steps above
 * are what shows that a store answers one panel for another's change (the kept views did: one
 * text for every panel); a store added here is one more answer to check that way: is it read by
 * this panel's own key (its session, task, place, host), or is it one thing every panel shows
 * (the phone layout, an experiment, the engine list)? Anything else runs every panel for one
 * panel's click.
 */
const BODY_STORES: Record<string, number> = {
  '(body)': 24,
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
  'usePhoneLayerWithBar': 6,
  'usePhoneLayerWithBar>usePhoneOverlay': 4,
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
}

const HISTORY_STORES: Record<string, number> = {
  '(body)': 17,
  'useReleaseOffscreenLayers': 1,
  'useSessionStream': 3,
  'useStreamReplyRows': 1,
  'useThreadMapLayout>useThreadMapCollapsed': 1,
  'useThreadReviewPane': 1,
  'useThreadReviewPane>useReviewSidebar>usePageView>useView': 1,
  'useThreadReviewPane>useReviewSidebar>useReviewSidebarCollapsed': 1,
  'useWrittenReplies': 1,
  'useWrittenReplies>useChatCardsOn': 1,
  'useWrittenReplies>useChatCardsOn>useChatCardsView>useView': 1,
}

describe('what the two bodies listen to', () => {
  it('is all listed: a new context or store is said here before it ships', async () => {
    watchDraws(/^(SessionPanelBody|SessionChatHistory)\d*$/)
    try {
      // Every body once as the page rests, then on the branches that read more: a panel full
      // screen, and that panel behind the Org page.
      await rig.redrawAll()
      await walk([() => STEPS.expand(rig, world, HOME_A)])
      await rig.redrawAll()
      await walk([() => STEPS.openOrg(rig, world)])
      await rig.redrawAll()
      await walk([() => STEPS.goHome(rig, world), () => STEPS.backdrop(rig)])
    } finally {
      stopWatchingDraws()
    }
    const body = readsOf('SessionPanelBody')
    const history = readsOf('SessionChatHistory')
    log.push(`\nBODY_CONTEXTS ${JSON.stringify(Object.keys(body.contexts).sort())}`)
    log.push(`HISTORY_CONTEXTS ${JSON.stringify(Object.keys(history.contexts).sort())}`)
    log.push(`BODY_STORES ${JSON.stringify(Object.fromEntries(Object.entries(body.stores).sort()))}`)
    log.push(`HISTORY_STORES ${JSON.stringify(Object.fromEntries(Object.entries(history.stores).sort()))}`)
    const hint = 'a context or store the body reads is not listed (or one listed is gone): say why it cannot run a panel for a change that is not its own, then list it'
    expect(Object.keys(body.contexts).sort(), `the panel body's contexts: ${hint}`).toEqual(Object.keys(BODY_CONTEXTS).sort())
    expect(Object.keys(history.contexts).sort(), `the chat history's contexts: ${hint}`).toEqual(Object.keys(HISTORY_CONTEXTS).sort())
    expect(body.stores, `the panel body's stores: ${hint}`).toEqual(BODY_STORES)
    expect(history.stores, `the chat history's stores: ${hint}`).toEqual(HISTORY_STORES)
  }, 600_000)
})
