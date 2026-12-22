/**
 * What a person (or the server) does to a page of chat panels, as steps a test runs on the rig
 * (panel-rig.ts), each with the panels it is about. The rule the tests hold with them
 * (tests/web/session-panel-draws.test.ts, tests/web/session-panel-draws-random.test.ts):
 *
 *   a step runs the body of no panel it is not about.
 *
 * A step names its own panels (`own`): the one clicked, the one that was full screen before and
 * loses it, a panel that mounts, a panel of Home that mounted while Home was away and reads its
 * chat once Home is on show. Every other mounted panel is a bystander: its body and its chat
 * history's must not run at all, and no other component under it but those the step names, each
 * no more often than the step says (`bystanderRuns`: a part that shows something the step did
 * change, and each part that one draws in turn, as few and as seldom as measured).
 *
 * A step is judged once, with all it set off: `run` gives the page a span of the app's time on
 * the rig's clock (panel-rig.ts STEP_SPAN_MS), so a draw that comes a hold or a poll later is in
 * the step's own count, and one budget covers the click and what follows it.
 */
import { RAN_FOR_NOTHING } from './draw-cause'
import { click, otherWindowWrote, reactProps, setMedia } from './panel-dom'
import { runLong } from './panel-clock'
import { emit, net, taskOf } from './panel-net'
import { bodyRuns, type Draws, type PanelRig } from './panel-rig'

/** The page as the test knows it: what it asked for, to check what is shown against. */
export interface World {
  page: 'home' | 'org'
  /** The Org page's node (a session) as its address last named it; kept while Home is on show, where the rail's Org entry goes back to it. */
  node: string | null
  columns: string[]
  /** What was typed into each session's composer and not sent: every panel of the session holds it (a session may have two). */
  drafts: Map<string, string>
  /** Sessions the fixture holds: for Home's columns, and for the Org page's nodes. A session may be in both. */
  homeSessions: readonly string[]
  orgSessions: readonly string[]
  /** Whether each task is pinned (a server update flips it). */
  pinned: Map<string, boolean>
  toasts: number
  /** Panels of Home mounted while Home was away: each reads its chat when Home is next on show. */
  mountedAway: Set<string>
  /** The router's history as the test walked it: every address moved to, and where it stands in them (Back and Forward move along it). */
  trail: string[]
  at: number
  /** Whether the window is as narrow as a phone, and whether that changed while Home was away. */
  phone: boolean
  layoutMovedAway: boolean
  seq: number
}

/** How often each component may run under a bystander in one step, by name; `'each row'`: once for each message row the panel shows. */
export type Allowance = Readonly<Record<string, number | 'each row'>>

export interface Step {
  /** The kind of step, whatever panel or address it is made on: allowances are kept by it (`allowancesKept`). */
  kind: string
  name: string
  /** The panels the step is about (their keys as mounted after it). A panel of the same session as one of them is about it too. */
  own: string[]
  /** Runs of an own panel's body and its history's together, at most. */
  ownRuns(key: string): number
  /** The components that may run under a bystander, with how often at most: a part that shows what the step changed. Any other name, or one run more, is a fault. */
  bystanderRuns: Allowance
  run(): Promise<void>
  /** Null when the step did what it says; else what is missing (a step that did nothing proves nothing). */
  effect(): string | null
}

/**
 * How often a panel a step is about may run its body and its history's together, from the click
 * to the end of the step's span: what was measured (2026-12-18, both test files) and a small
 * margin, so a panel that starts running its body six times for a click fails here.
 */
/** A panel mounting, or reading its chat as its page first shows it: 11 to 15 measured. */
const MOUNT_RUNS = 18
/** A click in a mounted panel (its Files chip, its expand key, the backdrop), or its own task pinned: 1 or 2 measured. */
const CLICK_RUNS = 3
/** A message sent: 5 measured. */
const SEND_RUNS = 7
/** Text typed: the composer draws, the body does not (0 measured). */
const TYPE_RUNS = 1
/** The window turning as narrow as a phone, or wide again: every panel lays itself out anew, once (1 measured). */
const LAYOUT_RUNS = 2
/** The tab back from the background: a panel may read its chat again (0 measured). */
const TAB_BACK_RUNS = 1

const NONE: Allowance = {}
/**
 * Home going away or coming back: a home panel's body does not run, and the composer's controls
 * row under it draws once (it reads its page's show, to measure itself again when the page
 * returns).
 */
const HOME_FLIP_RUNS: Allowance = { ComposerControlsBarBody: 1 }
/**
 * Home back on show after the window's layout changed behind it (as narrow as a phone, or wide
 * again, while another page was on show): the controls row measures itself again and lays itself
 * out for what it finds, one draw more.
 */
const HOME_FLIP_AFTER_LAYOUT_RUNS: Allowance = { ComposerControlsBarBody: 2 }
/**
 * A task updated by the server, any task: three parts of every panel's header still read the
 * whole task list and draw for it, once each (through useTasksContextSafe): its title
 * (EditableSessionTitle), and the two TaskQuickActions a panel mounts, its phase key and its
 * menu. Known, not fixed here: the bodies do not run. Lower this when those read their own row.
 * (4 runs of TaskQuickActions were read on the first update after the window turned narrow or
 * wide, and with a menu open: each closed menu's placement left a set waiting that ran its owner
 * a second time, hooks/useMenuPlacement.ts; fixed 2026-12-18.)
 */
const TASK_UPDATE_RUNS: Allowance = { EditableSessionTitle: 1, TaskQuickActions: 2 }
/**
 * The same with a panel's task menu open: the menu is TaskQuickActions' own tree, so all of it
 * draws with it, each part as listed. Goes with TASK_UPDATE_RUNS when that part reads its own row.
 */
const TASK_UPDATE_MENU_OPEN_RUNS: Allowance = {
  EditableSessionTitle: 1, TaskQuickActions: 2,
  AdoptWorkerFlyout: 1, Chip: 2, DisclosureChevron: 9, Item: 2, KebabDateRow: 1, KebabGroup: 5, MenuHeading: 2, PanelCountRow: 1, PinMoreFlyout: 1,
  PinShortcutChoices: 1, PinTierButton: 2, QuoteInSessionItem: 1, ReleaseWorkerFlyout: 1, SegmentedControl: 1, SessionKebabSection: 1, SessionMenuOpen: 1,
  TaskActionMenuItems: 2, TaskMenuRows: 1, TaskSnoozeRow: 1, TaskStatusMenuSection: 1, TaskSyncWarning: 1, TeamMenuItems: 1, ViewsBadge: 1, WalnutPickRow: 1,
  WorkspaceMenuSection: 1,
}
/**
 * The task a message names (a task link) renamed: the text that names it draws, once in each
 * chat (its last answer's), beside the two header parts above, and nothing else of any row. A
 * part that shows names hears of the ones it read (stores/entity-label-store.ts LabelReads,
 * `useLabelReader`), and the store moves only for a name that is on show somewhere, so a
 * task no chat names costs no row (step `taskElsewhere`). Until 2026-12-21 the names had one
 * version for all of them and every message row of every chat drew, with its bubble, its
 * pictures and its thread line, and the worker pill and the side questions' drawer beside them
 * (tests/web/entity-label-readers.test.ts).
 */
const LINKED_TASK_RUNS: Allowance = { ...TASK_UPDATE_RUNS, RichMarkdown: 1 }

/**
 * The wall minute turning (utils/minute-clock.ts): the parts of a panel that show a time relative
 * to now draw to move their label. None is listed yet: a chat at rest in the fixture shows none
 * (a closed cron card drew each minute until 2026-12-18).
 */
const MINUTE_RUNS: Allowance = NONE
/**
 * The timers a page sets for longer than a step's span falling due (panel-clock.ts `runLong`):
 * the mark of a subscription limit under every composer looks at the server's clock again an
 * hour on at most (SubscriptionLimitReadout.tsx useLimitClock), and draws for it.
 */
const LONG_TIMER_RUNS: Allowance = { SubscriptionLimitPillHint: 1 }

export const panelKey = (where: 'home' | 'org', sid: string) => `${where}:${sid}`
const sidOf = (key: string) => key.slice(key.indexOf(':') + 1)
const fullscreenKeys = (rig: PanelRig) => rig.panels().filter((k) => rig.panel(k)?.classList.contains('open-walnut-fullscreen'))
const pageOf = (address: string): World['page'] => (address.startsWith('/org') ? 'org' : 'home')
const nodeOf = (address: string) => new URLSearchParams(address.split('?')[1] ?? '').get('node')
const routeOf = (w: World) => (w.page === 'home' ? '/' : w.node ? `/org?node=${w.node}` : '/org')
/** The address the router stands on, as the test walked it. */
export const addressOf = (w: World) => w.trail[w.at]!
/** The panels on the page that is on show. */
export const shownPanels = (w: World) => (w.page === 'home' ? w.columns.map((s) => panelKey('home', s)) : w.node ? [panelKey('org', w.node)] : [])
/** A session no panel shows and no chat names in a message. */
const elsewhere = (rig: PanelRig) => {
  const mounted = new Set(rig.panels().map(sidOf))
  return [...net.sessions.values()].find((x) => !mounted.has(x.id) && x.id !== net.linked)
}
/** A message row of a chat, as the history draws it (SessionChatHistory.tsx): one read from the chat, one sent and not yet confirmed, the prompt a session was started with. */
const MESSAGE_ROW = '[data-msg-role], [data-queue-id], [data-launch-prompt]'
/** What a task update may draw under a bystander, as the page stands: more where a panel's task menu is open. */
const taskUpdate = (rig: PanelRig): Pick<Step, 'kind' | 'bystanderRuns'> => (
  rig.panels().some((k) => rig.panel(k)?.querySelector('button.task-kebab-btn[aria-expanded="true"]'))
    ? { kind: 'taskUpdateMenuOpen', bystanderRuns: TASK_UPDATE_MENU_OPEN_RUNS }
    : { kind: 'taskUpdate', bystanderRuns: TASK_UPDATE_RUNS }
)
const composerOf = (rig: PanelRig, key: string) => rig.panel(key)?.querySelector('textarea.chat-input-textarea') as (HTMLTextAreaElement | null)

export function newWorld(homeSessions: readonly string[], orgSessions: readonly string[], columns: string[]): World {
  return { page: 'home', node: null, columns: [...columns], drafts: new Map(), homeSessions, orgSessions, pinned: new Map(), toasts: 0, mountedAway: new Set(), trail: ['/'], at: 0, phone: false, layoutMovedAway: false, seq: 0 }
}

const base = (kind: string, name: string, own: string[] = [], runs = CLICK_RUNS): Pick<Step, 'kind' | 'name' | 'own' | 'bystanderRuns' | 'ownRuns'> => ({ kind, name, own, bystanderRuns: NONE, ownRuns: () => runs })

/** A new entry of the router's history (a link, `navigate(to)`): what was ahead of it is gone. */
function pushed(w: World, to: string): void {
  w.trail.length = w.at + 1
  w.trail.push(to)
  w.at += 1
}

/**
 * A move of the router to `to`, by whatever makes it (`how`: a link, Back, a click in a panel).
 * What it is about follows from the two addresses: the Org node's panel that mounts, and when the
 * page changes between Home and another, the panels of Home that are full screen (a sheet goes
 * away and comes back with its page) and those that mounted while Home was away (each reads its
 * chat as Home shows). Every other panel is a bystander: on a change of page the composer's
 * controls row under it draws, on any other move nothing does. `column`: a column of Home the
 * same click opens (a session opened from the task bar).
 */
function move(rig: PanelRig, w: World, name: string, to: string, how: () => Promise<void>, also: string[] = [], column: string[] = []): Step {
  const page = pageOf(to)
  const node = page === 'org' ? nodeOf(to) : null
  const flips = page !== w.page
  const mounts = [...(node && !(w.page === 'org' && w.node === node) ? [panelKey('org', node)] : []), ...column]
  const late = flips && page === 'home' ? [...w.mountedAway] : []
  const heavy = new Set([...mounts, ...late])
  const afterLayout = flips && page === 'home' && w.layoutMovedAway
  return {
    kind: !flips ? 'move' : afterLayout ? 'homeFlipAfterLayout' : 'homeFlip',
    name, own: [...mounts, ...(flips ? fullscreenKeys(rig) : []), ...late, ...also],
    ownRuns: (key) => (heavy.has(key) ? MOUNT_RUNS : CLICK_RUNS),
    bystanderRuns: !flips ? NONE : afterLayout ? HOME_FLIP_AFTER_LAYOUT_RUNS : HOME_FLIP_RUNS,
    run: async () => {
      await how()
      w.page = page
      if (page === 'org') w.node = node
      else { w.mountedAway.clear(); w.layoutMovedAway = false }
    },
    effect: () => (rig.address() !== to ? `the address is ${rig.address()}, not ${to}` : mounts.find((k) => !rig.panel(k)) ? `${mounts.find((k) => !rig.panel(k))} did not mount` : null),
  }
}

/** A move by a link: a new entry of the history. */
const go = (rig: PanelRig, w: World, name: string, to: string): Step => move(rig, w, name, to, async () => { await rig.go(to); pushed(w, to) })

/**
 * Every kind of step. Each takes the rig and the world and returns the step, or null where it does
 * not apply now (no panel to click, already on that page).
 */
export const STEPS = {
  /** The rail's Org entry: Home goes away behind the Org page. */
  openOrg(rig: PanelRig, w: World): Step | null {
    if (w.page === 'org') return null
    const to = w.node ? `/org?node=${w.node}` : '/org'
    return go(rig, w, `Home to ${to}`, to)
  },
  /** A channel of the Org page picked: the address's search names another node. */
  pickNode(rig: PanelRig, w: World, node: string): Step | null {
    if (w.page !== 'org' || w.node === node) return null
    return go(rig, w, `Org node ${node} picked`, `/org?node=${node}`)
  },
  /** The address's search changes by a word no panel reads (another page's own state in the URL). */
  searchOnly(rig: PanelRig, w: World): Step {
    const route = routeOf(w)
    const to = `${route}${route.includes('?') ? '&' : '?'}x=${++w.seq}`
    return go(rig, w, `the URL's search alone changes (${to})`, to)
  },
  /** The very address the router stands on, asked for again (a link to where one already is). */
  sameRoute(rig: PanelRig, w: World): Step {
    return go(rig, w, `the same address again (${addressOf(w)})`, addressOf(w))
  },
  /** The page's own address with no other word, as a session opened on Home asks (`navigate('/')` on Home). */
  plainRoute(rig: PanelRig, w: World): Step {
    return go(rig, w, `the page's plain address (${routeOf(w)})`, routeOf(w))
  },
  /** The rail's Home entry: the Org page leaves, Home is on show again. */
  goHome(rig: PanelRig, w: World): Step | null {
    if (w.page === 'home') return null
    return go(rig, w, 'Org to Home', '/')
  },
  /**
   * A press and release of the mouse on the page's own ground with nothing selected, as any click
   * outside a chat is: every chat's selection bar hears the release and the selection's word, and
   * has no pill to take down (web/src/components/sessions/QuotePinSelectionBar.tsx).
   */
  pressNowhere(rig: PanelRig): Step {
    return {
      ...base('pressNowhere', 'a press and release on the page, nothing selected'),
      run: () => rig.run(() => {
        for (const type of ['pointerdown', 'pointerup', 'mouseup']) document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }))
        document.dispatchEvent(new Event('selectionchange'))
      }),
      effect: () => null,
    }
  },
  /** The browser's Back: the address before this one. */
  back(rig: PanelRig, w: World): Step | null {
    if (w.at === 0) return null
    const to = w.trail[w.at - 1]!
    return move(rig, w, `Back to ${to}`, to, async () => { await rig.goBy(-1); w.at -= 1 })
  },
  /** The browser's Forward: the address Back came from. */
  forward(rig: PanelRig, w: World): Step | null {
    if (w.at >= w.trail.length - 1) return null
    const to = w.trail[w.at + 1]!
    return move(rig, w, `Forward to ${to}`, to, async () => { await rig.goBy(1); w.at += 1 })
  },
  /** A toast raised by any part of the app. */
  toast(rig: PanelRig, w: World): Step {
    return {
      ...base('toast', 'a toast is raised'),
      run: async () => { await rig.toast(`The beans are watered (${++w.seq})`); w.toasts += 1 },
      effect: () => (rig.toasts() === w.toasts ? null : `${rig.toasts()} toasts are up, not ${w.toasts}`),
    }
  },
  clearToasts(rig: PanelRig, w: World): Step | null {
    if (w.toasts === 0) return null
    return {
      ...base('clearToasts', 'every toast is dismissed'),
      run: async () => { await rig.clearToasts(); w.toasts = 0 },
      effect: () => (rig.toasts() === 0 ? null : `${rig.toasts()} toasts are still up`),
    }
  },
  /** The app's confirm dialog asked for by something that is no panel's, then cancelled. */
  confirmAsk(rig: PanelRig, w: World): Step | null {
    if (rig.confirmUp()) return null
    let seen = false
    return {
      ...base('confirm', 'a confirm dialog opens and is cancelled'),
      run: async () => { await rig.confirm(`Clear the compost log? (${++w.seq})`); seen = rig.confirmUp(); await rig.dismissConfirm() },
      effect: () => (!seen ? 'the dialog did not open' : rig.confirmUp() ? 'the dialog is still up' : null),
    }
  },
  /** The app's confirm dialog asked for and left up: the steps after it run with a dialog over the page. */
  confirmOpen(rig: PanelRig, w: World): Step | null {
    if (rig.confirmUp()) return null
    return {
      ...base('confirm', 'a confirm dialog opens and stays up'),
      run: () => rig.confirm(`Empty the water butt? (${++w.seq})`),
      effect: () => (rig.confirmUp() ? null : 'the dialog did not open'),
    }
  },
  confirmCancel(rig: PanelRig): Step | null {
    if (!rig.confirmUp()) return null
    return {
      ...base('confirm', 'the confirm dialog is cancelled'),
      run: () => rig.dismissConfirm(),
      effect: () => (rig.confirmUp() ? 'the dialog is still up' : null),
    }
  },
  /** A panel's Files chip: its split view opens (full screen with it) or closes. */
  filesChip(rig: PanelRig, w: World, key: string): Step | null {
    const chip = rig.panel(key)?.querySelector('[data-header-id="files"]')
    if (!chip || !shownPanels(w).includes(key)) return null
    const was = chip.getAttribute('aria-pressed')
    return {
      ...base('filesChip', `${key}: the Files chip`, [key, ...fullscreenKeys(rig)]),
      run: () => rig.run(() => click(chip)),
      effect: () => (rig.panel(key)?.querySelector('[data-header-id="files"]')?.getAttribute('aria-pressed') !== was ? null : 'the Files view did not change'),
    }
  },
  /** A panel's expand key: full screen, or back. */
  expand(rig: PanelRig, w: World, key: string): Step | null {
    const button = rig.panel(key)?.querySelector('.session-panel-expand')
    if (!button || !shownPanels(w).includes(key)) return null
    const was = fullscreenKeys(rig).includes(key)
    return {
      ...base('expand', `${key}: the expand key`, [key, ...fullscreenKeys(rig)]),
      run: () => rig.run(() => click(button)),
      effect: () => (fullscreenKeys(rig).includes(key) !== was ? null : 'full screen did not change'),
    }
  },
  /** The full screen sheet's backdrop: the panel that holds full screen leaves it. */
  backdrop(rig: PanelRig): Step | null {
    const backdrop = document.body.querySelector('.open-walnut-fullscreen-backdrop')
    const held = fullscreenKeys(rig)
    if (!backdrop || !held.length) return null
    return {
      ...base('backdrop', 'the full screen backdrop', held),
      run: () => rig.run(() => click(backdrop)),
      effect: () => (fullscreenKeys(rig).length === 0 ? null : 'a panel is still full screen'),
    }
  },
  /** A column opened on Home lets every full screen sheet go (useFullscreen.tsx yieldFullscreen). */
  yieldFullscreen(rig: PanelRig, leave: (reason: string) => void): Step | null {
    const held = fullscreenKeys(rig)
    if (!held.length) return null
    return {
      ...base('yieldFullscreen', 'full screen yields to a column', held),
      run: () => rig.run(() => leave('column-open')),
      effect: () => (fullscreenKeys(rig).length === 0 ? null : 'a panel is still full screen'),
    }
  },
  /**
   * A session opened from the task bar: its column joins Home and the router is asked for `/` in
   * the same click, from whatever page is on show (from the Org page Home comes back with it).
   */
  taskbarOpen(rig: PanelRig, w: World, sid?: string): Step | null {
    const next = sid ?? w.homeSessions.find((s) => !w.columns.includes(s))
    if (!next || w.columns.includes(next) || w.columns.length >= 4) return null
    const key = panelKey('home', next)
    return move(rig, w, `the task bar opens ${next} on Home`, '/', async () => { w.columns.push(next); await rig.openOnHome([...w.columns]); pushed(w, '/') }, [], [key])
  },
  /** Another chat opened in a new column of Home. */
  openColumn(rig: PanelRig, w: World, sid?: string): Step | null {
    const next = sid ?? w.homeSessions.find((s) => !w.columns.includes(s))
    if (!next || w.columns.includes(next) || w.columns.length >= 4) return null
    const key = panelKey('home', next)
    return {
      ...base('openColumn', `Home opens a column for ${next}`, [key], MOUNT_RUNS),
      run: async () => { w.columns.push(next); if (w.page === 'org') w.mountedAway.add(key); await rig.setColumns([...w.columns]) },
      effect: () => (rig.panel(key) ? null : 'the column did not mount'),
    }
  },
  /** A column of Home closed (the last, or the one named), whatever it has open: its Files view, full screen. */
  closeColumn(rig: PanelRig, w: World, sid?: string): Step | null {
    const gone = sid ?? w.columns[w.columns.length - 1]!
    if (w.columns.length <= 1 || !w.columns.includes(gone)) return null
    const key = panelKey('home', gone)
    const held = fullscreenKeys(rig).includes(key)
    return {
      ...base('closeColumn', `Home closes the column of ${gone}${held ? ' (full screen)' : ''}`),
      run: async () => { w.columns = w.columns.filter((s) => s !== gone); w.mountedAway.delete(key); await rig.setColumns([...w.columns]) },
      effect: () => (rig.panel(key) ? 'the column is still mounted' : null),
    }
  },
  /** Text typed into a panel's composer (React's own handler: linkedom has no input tracker). */
  type(rig: PanelRig, w: World, key: string, text: string): Step | null {
    const box = composerOf(rig, key)
    if (!box || !shownPanels(w).includes(key)) return null
    return {
      ...base('type', `${key}: typing "${text}"`, [key], TYPE_RUNS),
      run: () => rig.run(() => {
        box.value = text
        ;(reactProps(box).onChange as (e: unknown) => void)({ target: box, currentTarget: box })
        w.drafts.set(sidOf(key), text)
      }),
      effect: () => (composerOf(rig, key)?.value === text ? null : `the composer holds "${composerOf(rig, key)?.value}"`),
    }
  },
  /** The composer's send key: what is typed goes to the session. */
  send(rig: PanelRig, w: World, key: string): Step | null {
    const text = w.drafts.get(sidOf(key))
    const button = rig.panel(key)?.querySelector('button.chat-send-btn-icon:not(.chat-stop-btn-icon)')
    if (!text || !button || button.hasAttribute('disabled') || !shownPanels(w).includes(key)) return null
    const sent = () => net.rpcs.filter((r) => r.method === 'session:send').length
    const before = sent()
    return {
      ...base('send', `${key}: sending "${text}"`, [key], SEND_RUNS),
      run: async () => { await rig.run(() => click(button)); w.drafts.set(sidOf(key), '') },
      effect: () => (sent() > before ? null : 'nothing was sent'),
    }
  },
  /** The server says a session no panel shows changed its status. */
  elsewhereStatus(rig: PanelRig): Step {
    return {
      ...base('elsewhereStatus', 'a session shown nowhere changes its status'),
      run: () => rig.run(() => emit('session:status-changed', { sessionId: 'sess-elsewhere', process_status: 'running', work_status: 'in_progress' })),
      effect: () => null,
    }
  },
  /** The server says a task no panel shows was renamed (and no chat names: the fixture's linked task is another step's). */
  taskElsewhere(rig: PanelRig, w: World): Step | null {
    const s = elsewhere(rig)
    if (!s) return null
    return {
      ...base('taskUpdate', 'a task shown in no panel is renamed'), ...taskUpdate(rig),
      run: () => rig.run(() => emit('task:updated', { task: { ...taskOf(s), title: `Turn the compost (${++w.seq})`, updated_at: new Date().toISOString() } })),
      effect: () => null,
    }
  },
  /**
   * The server says the task every chat names in its last answer was renamed: in each chat the
   * text that names it draws (RichMarkdown, once), no bubble, no other row, and no body; and each
   * chat then shows the new name (drawing less by leaving a chat with the old one would pass the
   * count).
   */
  linkedTaskRenamed(rig: PanelRig, w: World): Step | null {
    const s = net.linked ? net.sessions.get(net.linked) : undefined
    if (!s || rig.panels().some((k) => sidOf(k) === s.id)) return null
    const title = `Net the brassicas (${++w.seq})`
    return {
      ...base('linkedTaskRenamed', 'the task every chat names in a message is renamed'), bystanderRuns: LINKED_TASK_RUNS,
      run: () => rig.run(() => emit('task:updated', { task: { ...taskOf(s), title, updated_at: new Date().toISOString() } })),
      effect: () => {
        const stale = rig.panels().filter((key) => {
          const names = [...(rig.panel(key)?.querySelectorAll(`a.task-link[data-task-id="${s.taskId}"]`) ?? [])].map((a) => a.textContent)
          return names.length === 0 || names.some((name) => name !== title)
        })
        return stale.length ? `${stale.join(', ')}: the chat does not show the task's new name "${title}"` : null
      },
    }
  },
  /** The server says a task no panel shows was pinned or unpinned. */
  pinElsewhere(rig: PanelRig, w: World): Step | null {
    const s = elsewhere(rig)
    if (!s) return null
    const next = !w.pinned.get(s.taskId)
    return {
      ...base('taskUpdate', `a task shown in no panel is ${next ? 'pinned' : 'unpinned'}`), ...taskUpdate(rig),
      run: async () => {
        w.pinned.set(s.taskId, next)
        await rig.run(() => emit('task:updated', { task: { ...taskOf(s), pinned: next, pin_order: next ? 1 : undefined, focus_tier: next ? 'focus' : undefined, updated_at: new Date().toISOString() } }))
      },
      effect: () => null,
    }
  },
  /** The server says a panel's task was pinned or unpinned (on another device, by an agent). */
  pinFlip(rig: PanelRig, w: World, key: string): Step | null {
    const s = net.sessions.get(sidOf(key))
    if (!s || !rig.panel(key)) return null
    const next = !w.pinned.get(s.taskId)
    return {
      ...base('taskUpdate', `${key}: its task is ${next ? 'pinned' : 'unpinned'}`, [key]), ...taskUpdate(rig),
      run: async () => {
        w.pinned.set(s.taskId, next)
        await rig.run(() => emit('task:updated', { task: { ...taskOf(s), pinned: next, pin_order: next ? 1 : undefined, focus_tier: next ? 'focus' : undefined, updated_at: new Date().toISOString() } }))
      },
      effect: () => null,
    }
  },
  /** A task link in a panel's chat: the task opens on Home (`navigate('/')`), wherever the click was. */
  taskLink(rig: PanelRig, w: World, key: string): Step | null {
    const link = rig.panel(key)?.querySelector('a.task-link')
    if (!link || !shownPanels(w).includes(key)) return null
    return move(rig, w, `${key}: a task link in its chat`, '/', async () => { await rig.run(() => click(link)); pushed(w, '/') }, [key])
  },
  /**
   * A word of the window's own that changes nothing a chat shows: the network gone or back, the
   * window given or losing the keyboard, a resize to the size it has, another tab's write to the
   * browser's store. A hook of the body that keeps such a word in a state of its own is a store
   * the census of the bodies' stores cannot see (it lists `useSyncExternalStore` alone); it shows
   * here, as a body that runs.
   */
  windowWord(rig: PanelRig, word: 'online' | 'offline' | 'focus' | 'blur' | 'resize' | 'storage' | 'pageshow'): Step {
    return {
      ...base('windowWord', `the window says "${word}"`),
      run: () => rig.run(() => {
        // Another tab wrote a key no chat reads.
        window.dispatchEvent(word === 'storage' ? new StorageEvent('storage', { key: 'garden-shed-light', newValue: 'on', oldValue: null, storageArea: localStorage }) : new Event(word))
      }),
      effect: () => null,
    }
  },
  /**
   * Another window of the app (a popout, another tab) wrote to the browser's store a key the chats
   * do read, for a chat no panel here shows: a kept view, a draft. `next`: the key's new text from
   * the one it holds. Nothing a panel shows changed.
   */
  otherWindow(rig: PanelRig, what: string, key: string, next: (was: string | null) => string): Step {
    let wrote = false
    return {
      ...base('otherWindow', `another window writes ${what} of a chat no panel shows`),
      run: () => rig.run(() => { const was = localStorage.getItem(key); otherWindowWrote(key, next(was)); wrote = localStorage.getItem(key) !== was }),
      effect: () => (wrote ? null : 'the store holds what it held'),
    }
  },
  /**
   * The task menu of a panel's header (its "More actions" key) opened, or closed again: the
   * panel's own. `want`: null when it already is so.
   */
  headerMenu(rig: PanelRig, w: World, key: string, want?: 'open' | 'closed'): Step | null {
    const button = () => rig.panel(key)?.querySelector('button.task-kebab-btn[aria-haspopup="menu"]')
    const first = button()
    if (!first || !shownPanels(w).includes(key)) return null
    const was = first.getAttribute('aria-expanded')
    if (want && (was === 'true') === (want === 'open')) return null
    return {
      ...base('headerMenu', `${key}: its task menu ${was === 'true' ? 'closed' : 'opened'}`, [key]),
      run: () => rig.run(() => click(first)),
      effect: () => (button()?.getAttribute('aria-expanded') !== was ? null : 'the menu did not change'),
    }
  },
  /** The window turns as narrow as a phone, or wide again: one thing every panel shows, so every panel is part of it. */
  phoneLayout(rig: PanelRig, w: World, query: string): Step {
    const next = !w.phone
    return {
      ...base('phoneLayout', `the window is ${next ? 'as narrow as a phone' : 'wide again'}`, rig.panels(), LAYOUT_RUNS),
      run: async () => { w.phone = next; if (w.page !== 'home') w.layoutMovedAway = true; await rig.run(() => setMedia(query, next)) },
      effect: () => null,
    }
  },
  /**
   * The wall minute turns (`advance` moves the test's clock a minute on; the app's minute clock
   * hears it at its next tick): a part that shows a time moves its label, and no panel's body runs.
   */
  minuteTurns(rig: PanelRig, advance: () => void, ticked: () => boolean): Step {
    return {
      ...base('minuteTurns', 'the minute turns'), bystanderRuns: MINUTE_RUNS,
      run: () => rig.run(advance),
      effect: () => (ticked() ? null : 'the app\'s minute clock did not tick'),
    }
  },
  /**
   * The timers set for longer than a step's span fall due: an hour passes, a request's deadline
   * comes. No step sets them off, so they run in this step of their own and nowhere else.
   */
  longTimers(rig: PanelRig): Step {
    let ran = 0
    return {
      ...base('longTimers', 'the timers set for longer than a step fall due'), bystanderRuns: LONG_TIMER_RUNS,
      run: () => rig.run(async () => { ran = await runLong() }),
      effect: () => (ran > 0 ? null : 'no such timer was waiting'),
    }
  },
  /**
   * Nothing is done: the polls of a step's span fall due and the server has nothing new. It
   * answers each with the same reading made again, dated by the ask as the real server dates it
   * (panel-net.ts `readAt`: a git status glance's and a budget's `checkedAt`). No part of any
   * panel runs for the time of a reading alone. Every other step holds the same, for it lets the
   * same polls fall due; this one is that rule by its name, and says so when no poll was answered.
   * `asked`: how many answers each dated poll has had so far.
   */
  readAgain(rig: PanelRig, asked: () => Record<string, number>): Step {
    const before = asked()
    return {
      ...base('readAgain', 'the polls fall due and the server has nothing new'),
      run: () => rig.run(() => {}),
      effect: () => {
        const now = asked()
        const silent = Object.keys(now).filter((k) => !(now[k]! > (before[k] ?? 0)))
        return silent.length ? `no ask of ${silent.join(', ')} was answered in the step` : null
      },
    }
  },
  /** The tab goes to the background and comes back: every panel may ask the server again, and none shows anything else. */
  tabAway(rig: PanelRig): Step {
    const doc = document as unknown as { visibilityState?: string; hidden?: boolean }
    const set = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    return {
      ...base('tabAway', 'the tab goes to the background and comes back', rig.panels(), TAB_BACK_RUNS),
      run: async () => { await rig.run(() => set('hidden')); await rig.run(() => set('visible')) },
      effect: () => (doc.visibilityState === 'visible' ? null : 'the tab is still in the background'),
    }
  },
}

/** By step kind and name: the most a step of that kind allowed the name, and the most it ran under one bystander. */
const kept = new Map<string, Map<string, { cap: number; most: number }>>()

/**
 * The allowances that are no longer needed, or larger than what runs, as sentences: a name a step
 * kind allows that ran under no bystander of any step of that kind in this file, or ran less often
 * than allowed. An allowance is for what does run: when the part is fixed to read its own row
 * alone, the allowance goes with it, or the same fan-out coming back would pass unseen. For the
 * file that makes every kind of step in a set order; a random walk may not come to a kind.
 */
export function allowancesKept(): string[] {
  const out: string[] = []
  for (const [kind, names] of [...kept].sort(([a], [b]) => a.localeCompare(b))) {
    for (const [name, { cap, most }] of [...names].sort(([a], [b]) => a.localeCompare(b))) {
      if (most === 0) out.push(`${kind}: ${name} is allowed and ran under no bystander: take the allowance away`)
      else if (most < cap) out.push(`${kind}: ${name} is allowed ${cap} runs and ran ${most} at most: lower the allowance`)
    }
  }
  return out
}

/**
 * The components that may hold an update React has not rendered once a step's span is over, with
 * the most of its hooks that may hold one (panel-rig.ts `held`, the whole page), however many of
 * it are mounted: a count of queues would grow with every column a walk opens, and would hide a
 * new hook of a component behind the room its instances leave. Any other component, or one more
 * hook of one of these, is a fault of the step.
 *
 * A state set to the value it already holds starts no render, but React keeps the call in the
 * hook's queue, and the component's next draw in another lane runs once more for it alone
 * (web/src/hooks/useSetOnChange.ts tells the rule): a page left with such calls pays for them at
 * its next click. 2026-12-22, Home > Org in the browser: 881 queues at rest, 770 of them on message
 * rows (two switches of Settings each, web/src/hooks/ui-flag.ts; none since).
 *
 * And no queue holds more than one such call: a second one in the same queue is a call made again
 * and again while its component is not drawn (a chat's selection bar took one at every click on
 * the page, web/src/components/sessions/QuotePinSelectionBar.tsx).
 *
 * Ceilings, only ever lowered: the change that takes a call away takes its name away here, or
 * lowers its number, in the same commit. What is left, read on this rig on 2026-12-22:
 */
export const HELD_AT_REST: Readonly<Record<string, number>> = {
  // The folder registry's three states, set with a function that hands back the record it was given (web/src/hooks/useTasks.ts).
  TasksProvider: 3,
  // While a confirm dialog is up (web/src/components/common/ConfirmDialog.tsx).
  ConfirmDialog: 1,
  // A composer's controls row measured at its mount to what it holds (web/src/components/chat/ComposerControlsBar.tsx).
  ComposerControlsBarBody: 2,
}

/**
 * Components whose held updates are this rig's doing and are not judged: the rig's date stands
 * still (session-panel-draws.test.ts holds it two seconds before a minute), so a clock that reads
 * the time at its mount and at every tick sets the time it holds, where a real clock moves on
 * (a queued message's note, web/src/components/sessions/QueuedRowNotes.tsx).
 */
const HELD_BY_THE_STILL_CLOCK = new Set(['QueuedWaitNote'])

/** A name as `takeRan` lists it, without the mark of a run that changed nothing. */
const plain = (name: string) => name.replace(RAN_FOR_NOTHING, '')

/**
 * What a step broke of the rule, as sentences (none: it held).
 *  - `draws`: the counted bodies and the commits since the step began, to the end of its span.
 *  - `ran`: every component whose body ran in that time, by the panel it sits under
 *    (draw-cause.ts `takeRan`: each panel is in a React Profiler of its own key), whoever started
 *    the draw. A run that changed nothing (`Name (ran for nothing)`) counts as a run of `Name`.
 * A bystander ran no component but those the step names, each no more often than it says: its
 * body and its chat history's are never among them, and a part that an allowed part draws in
 * turn is allowed by its own name or is a fault.
 * And the page, at rest after the step, holds an unrendered update only where HELD_AT_REST says.
 */
export function judge(step: Step, draws: Draws, rig: PanelRig, ran: Record<string, Record<string, number>>): string[] {
  const out: string[] = []
  const name = step.name
  const why = step.effect()
  if (why) out.push(`${name}: ${why}`)
  // The hooks of each component that hold an update, each with how many of its instances do.
  const held = new Map<string, { places: string[]; piled: string[] }>()
  for (const [place, { queues, most }] of Object.entries(rig.held())) {
    const component = place.slice(0, place.lastIndexOf('#'))
    if (HELD_BY_THE_STILL_CLOCK.has(component)) continue
    const of = held.get(component) ?? { places: [], piled: [] }
    held.set(component, { places: [...of.places, `${place} in ${queues}`], piled: most > 1 ? [...of.piled, `${place} ${most}`] : of.piled })
  }
  for (const [component, { places, piled }] of [...held].sort(([a], [b]) => a.localeCompare(b))) {
    const most = HELD_AT_REST[component] ?? 0
    if (places.length > most) out.push(`${name}: ${component} holds an update React has not rendered at ${places.length} of its hooks, the page at rest (at most ${most}): ${places.sort().join(', ')} (the hook's place, then the instances that hold one there)`)
    if (piled.length) out.push(`${name}: ${component} holds more than one update in a hook queue, the page at rest: ${piled.sort().join(', ')}`)
  }
  const ownSids = new Set(step.own.map(sidOf))
  let names = kept.get(step.kind)
  if (!names) kept.set(step.kind, (names = new Map()))
  for (const key of rig.panels()) {
    if (ownSids.has(sidOf(key))) {
      // A panel of the session the step is about, in whatever place: the history's count is by
      // session, so two panels of one session are held to twice the runs between them.
      const twins = rig.panels().filter((k) => sidOf(k) === sidOf(key)).length
      const most = Math.max(...step.own.filter((k) => sidOf(k) === sidOf(key)).map((k) => step.ownRuns(k))) * twins
      const runs = bodyRuns(draws, key)
      if (runs > most) out.push(`${name}: ${key} ran its bodies ${runs} times (at most ${most})`)
      continue
    }
    // What ran under this panel, a run for nothing with the runs of the same name.
    const under = new Map<string, number>()
    for (const [n, count] of Object.entries(ran[key] ?? {})) under.set(plain(n), (under.get(plain(n)) ?? 0) + count)
    // Its own body by its place; its history by its session, or, where another panel shows the
    // same session, by whether the history ran under this panel at all.
    const twin = rig.panels().some((k) => k !== key && sidOf(k) === sidOf(key))
    const runs = (draws.bodies[`SessionPanelBody@${placeOf(key)}/${sidOf(key)}`] ?? 0)
      + (twin ? under.get('SessionChatHistory') ?? 0 : draws.bodies[`SessionChatHistory@${sidOf(key)}`] ?? 0)
    if (runs > 0) out.push(`${name}: ${key} is no part of it and ran its bodies ${runs} times`)
    const rows = rig.panel(key)?.querySelectorAll(MESSAGE_ROW).length ?? 0
    const over: string[] = []
    for (const [n, count] of [...under].sort(([a], [b]) => a.localeCompare(b))) {
      const allowed = step.bystanderRuns[n]
      const cap = allowed === undefined ? 0 : allowed === 'each row' ? rows : allowed
      if (count > cap) over.push(allowed === undefined ? `${n} ${count}` : `${n} ${count} (at most ${cap}${allowed === 'each row' ? ': each row it shows, once' : ''})`)
    }
    if (over.length) {
      const allowed = Object.entries(step.bystanderRuns).map(([n, cap]) => `${n} ${cap}`).join(', ')
      out.push(`${name}: ${key} is no part of it and these ran under it: ${over.join(', ')}${allowed ? `; allowed: ${allowed}` : ''}`)
    }
    for (const [n, allowed] of Object.entries(step.bystanderRuns)) {
      const cap = allowed === 'each row' ? rows : allowed
      const was = names.get(n) ?? { cap: 0, most: 0 }
      // A row's allowance is as large as the panel is long, and not every row holds every part: held as used once it ran at all.
      const count = under.get(n) ?? 0
      names.set(n, { cap: Math.max(was.cap, allowed === 'each row' ? 1 : cap), most: Math.max(was.most, allowed === 'each row' ? Math.min(count, 1) : count) })
    }
  }
  return out
}

const placeOf = (key: string) => (key.startsWith('home:') ? 'home-column' : 'org-node')

/** A step's draws on one line, for the test's log. */
export function drawsLine(step: Step, draws: Draws, rig: PanelRig): string {
  const panels = rig.panels().map((k) => `${k}${step.own.includes(k) ? '*' : ''} bodies ${bodyRuns(draws, k)} commits ${draws.commits[k] ?? 0}`)
  return `${step.name} | ${panels.join(' | ')} | all bodies ${draws.bodies.SessionPanelBody ?? 0}+${draws.bodies.SessionChatHistory ?? 0}`
}
